/**
 * ENTRY ROUTES
 * Handles vehicle entry flow:
 * 1. ESP32 uploads image
 * 2. Backend does OCR → allocate slot → respond with slot info
 * 3. ESP32 confirms gate opened → slot marked OCCUPIED
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');

const { authenticateDevice } = require('../middlewares/auth.middleware');
const { entryLimiter } = require('../middlewares/rateLimiter');
const { recognizePlate } = require('../services/plateRecognition.service');
const { allocateSlot } = require('../services/allocationEngine.service');
const { startSession } = require('../services/billing.service');
const { Car, ParkingSlot } = require('../models');
const { emitSlotUpdate, emitSessionStarted, emitOccupancyUpdate } = require('../services/socket.service');
const { getOccupancyStats } = require('../services/allocationEngine.service');
const logger = require('../config/logger');

// ──────────────────────────────────────────────
// Multer — memory storage for immediate processing
// ──────────────────────────────────────────────
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
    }
  },
});

// ──────────────────────────────────────────────
// POST /api/entry/upload-image
// Called by ESP32 to submit camera image
// ──────────────────────────────────────────────
router.post(
  '/upload-image',
  entryLimiter,
  authenticateDevice,
  upload.single('image'),
  async (req, res) => {
    const requestId = uuidv4();
    logger.info(`Entry scan request ${requestId} from device ${req.device.deviceId}`);

    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No image provided', requestId });
    }

    // 1. Run plate recognition
    const recognition = await recognizePlate(req.file.buffer, 'in');
    const { plate, confidence, vehicleType } = recognition;

    // 2. Check blacklist
    const carRecord = await Car.findOne({ plateNumber: plate });
    if (carRecord?.blacklistStatus) {
      logger.warn(`Blacklisted vehicle attempted entry: ${plate}`);
      return res.status(403).json({
        success: false,
        error: 'Vehicle is blacklisted',
        code: 'BLACKLISTED',
        plateNumber: plate,
        requestId,
      });
    }

    // 3. Upsert car record
    await Car.findOneAndUpdate(
      { plateNumber: plate },
      { $set: { vehicleType: vehicleType || 'CAR', lastSeen: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );

    // 4. Allocate slot
    const slot = await allocateSlot({
      plateNumber: plate,
      vehicleType: carRecord?.vehicleType || vehicleType || 'CAR',
      isVIP: carRecord?.isVIP || false,
    });

    // 5. Save image to disk
    const uploadsDir = path.join(process.cwd(), 'uploads', 'entry');
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

    const filename = `${Date.now()}-${plate}-entry.jpg`;
    const filepath = path.join(uploadsDir, filename);
    fs.writeFileSync(filepath, req.file.buffer);
    const imageUrl = `/uploads/entry/${filename}`;

    // 6. Start session
    const session = await startSession({
      plateNumber: plate,
      slotId: slot.slotId,
      vehicleType: carRecord?.vehicleType || vehicleType || 'CAR',
      entryImageUrl: imageUrl,
      entryGateId: req.device.gateId,
      ocrConfidence: confidence,
    });

    // 7. Emit real-time updates
    emitSlotUpdate({ slotId: slot.slotId, status: 'RESERVED', vehiclePlate: plate });
    emitSessionStarted({ sessionId: session.sessionId, plateNumber: plate, slotId: slot.slotId });

    const occupancy = await getOccupancyStats();
    emitOccupancyUpdate(occupancy);

    logger.info(`Entry processed: ${plate} → Slot ${slot.slotId} (Session: ${session.sessionId})`);

    res.status(201).json({
      success: true,
      requestId,
      data: {
        plateNumber: plate,
        ocrConfidence: confidence,
        slotId: slot.slotId,
        level: slot.level,
        row: slot.row,
        number: slot.number,
        slotType: slot.slotType,
        sessionId: session.sessionId,
        entryTime: session.entryTime,
        directions: `Level ${slot.level}, Row ${slot.row}, Slot ${slot.number}`,
        displayMessage: `Welcome! Please proceed to Slot ${slot.slotId}`,
      },
    });
  }
);

// ──────────────────────────────────────────────
// POST /api/entry/confirm-slot
// Called by ESP32 after gate is physically opened
// Marks slot from RESERVED → OCCUPIED
// ──────────────────────────────────────────────
router.post('/confirm-slot', authenticateDevice, async (req, res) => {
  const { sessionId, plateNumber } = req.body;

  if (!sessionId) {
    return res.status(400).json({ success: false, error: 'sessionId is required' });
  }

  const { confirmSlotOccupied } = require('../services/allocationEngine.service');
  const { ParkingSession } = require('../models');

  const session = await ParkingSession.findOne({ sessionId });

  if (!session) {
    return res.status(404).json({ success: false, error: 'Session not found' });
  }

  const slot = await confirmSlotOccupied(session.slotId, session.plateNumber, sessionId);

  if (!slot) {
    logger.warn(`Slot confirm failed: ${session.slotId} may have already changed status`);
    return res.status(409).json({ success: false, error: 'Slot confirmation failed' });
  }

  emitSlotUpdate({ slotId: slot.slotId, status: 'OCCUPIED', vehiclePlate: session.plateNumber });

  res.json({
    success: true,
    data: {
      message: 'Gate confirmed. Slot is now OCCUPIED.',
      slotId: slot.slotId,
      sessionId,
    },
  });
});

// ──────────────────────────────────────────────
// POST /api/entry/heartbeat
// ESP32 sends periodic heartbeat
// ──────────────────────────────────────────────
router.post('/heartbeat', authenticateDevice, async (req, res) => {
  res.json({
    success: true,
    serverTime: new Date().toISOString(),
    deviceId: req.device.deviceId,
  });
});

// ──────────────────────────────────────────────
// POST /api/entry/manual-entry
// Called by ESP32 with keyboard-typed plate number
// Replaces camera upload + OCR with direct text input
// ──────────────────────────────────────────────
router.post(
  '/manual-entry',
  entryLimiter,
  authenticateDevice,
  async (req, res) => {
    const requestId = uuidv4();
    const { plateNumber, vehicleType } = req.body;

    if (!plateNumber || plateNumber.length < 4) {
      return res.status(400).json({
        success: false,
        error: 'Valid plate number is required (min 4 chars)',
        requestId,
      });
    }

    const plate = plateNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');
    logger.info(`Manual entry ${requestId}: ${plate} from ${req.device.deviceId}`);

    // Check blacklist
    const carRecord = await Car.findOne({ plateNumber: plate });
    if (carRecord?.blacklistStatus) {
      return res.status(403).json({
        success: false,
        error: 'Vehicle is blacklisted',
        code: 'BLACKLISTED',
        plateNumber: plate,
        requestId,
      });
    }

    // Upsert car record
    await Car.findOneAndUpdate(
      { plateNumber: plate },
      {
        $set: { vehicleType: vehicleType || 'CAR', lastSeen: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    // Allocate slot
    const slot = await allocateSlot({
      plateNumber: plate,
      vehicleType: carRecord?.vehicleType || vehicleType || 'CAR',
      isVIP: carRecord?.isVIP || false,
    });

    // Start session (no image URL needed)
    const session = await startSession({
      plateNumber: plate,
      slotId: slot.slotId,
      vehicleType: carRecord?.vehicleType || vehicleType || 'CAR',
      entryImageUrl: null,
      entryGateId: req.device.gateId,
      ocrConfidence: 1.0,
    });

    // Emit real-time updates
    emitSlotUpdate({ slotId: slot.slotId, status: 'RESERVED', vehiclePlate: plate });
    emitSessionStarted({ sessionId: session.sessionId, plateNumber: plate, slotId: slot.slotId });

    const occupancy = await getOccupancyStats();
    emitOccupancyUpdate(occupancy);

    logger.info(`Manual entry done: ${plate} -> Slot ${slot.slotId} (Session: ${session.sessionId})`);

    res.status(201).json({
      success: true,
      requestId,
      data: {
        plateNumber: plate,
        ocrConfidence: 1.0,
        slotId: slot.slotId,
        level: slot.level,
        row: slot.row,
        number: slot.number,
        slotType: slot.slotType,
        sessionId: session.sessionId,
        entryTime: session.entryTime,
        directions: `Level ${slot.level}, Row ${slot.row}, Slot ${slot.number}`,
        displayMessage: `Welcome! Proceed to ${slot.slotId}`,
      },
    });
  }
);

module.exports = router;
