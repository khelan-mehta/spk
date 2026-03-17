// ============================================================
// EXIT ROUTES
// ============================================================
const express = require('express');
const exitRouter = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const { authenticateDevice } = require('../middlewares/auth.middleware');
const { recognizePlate } = require('../services/plateRecognition.service');
const { endSession, calculateFee } = require('../services/billing.service');
const { createPaymentIntent } = require('../services/payment.service');
const { ParkingSession, ParkingSlot } = require('../models');
const { emitSlotUpdate, emitSessionCompleted, emitPaymentUpdate } = require('../services/socket.service');
const logger = require('../config/logger');

const storage = multer.memoryStorage();
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

// POST /api/exit/scan-plate
exitRouter.post('/scan-plate', authenticateDevice, upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No image provided' });
  }

  const recognition = await recognizePlate(req.file.buffer, 'in');
  const { plate } = recognition;

  // Find active session for this plate
  const session = await ParkingSession.findOne({
    plateNumber: plate,
    sessionStatus: { $in: ['ACTIVE', 'OVERSTAY'] },
  }).sort({ entryTime: -1 });

  if (!session) {
    return res.status(404).json({
      success: false,
      error: 'No active session found for this vehicle',
      plateNumber: plate,
    });
  }

  const feeBreakdown = calculateFee(session);

  res.json({
    success: true,
    data: {
      plateNumber: plate,
      sessionId: session.sessionId,
      slotId: session.slotId,
      entryTime: session.entryTime,
      currentTime: new Date(),
      feeBreakdown,
      ocrConfidence: recognition.confidence,
    },
  });
});

// POST /api/exit/calculate-fee
exitRouter.post('/calculate-fee', async (req, res) => {
  const { sessionId } = req.body;

  const session = await ParkingSession.findOne({ sessionId });
  if (!session) {
    return res.status(404).json({ success: false, error: 'Session not found' });
  }

  const feeBreakdown = calculateFee(session);

  res.json({ success: true, data: { sessionId, feeBreakdown } });
});

// POST /api/exit/create-payment-intent
exitRouter.post('/create-payment-intent', async (req, res) => {
  const { sessionId } = req.body;

  const session = await ParkingSession.findOne({ sessionId, sessionStatus: { $in: ['ACTIVE', 'OVERSTAY'] } });

  if (!session) {
    return res.status(404).json({ success: false, error: 'Active session not found' });
  }

  // Finalize session with exit time
  const exitResult = await endSession(sessionId, null, req.device?.gateId);

  if (exitResult.feeBreakdown.totalAmount === 0) {
    // Free — release slot immediately
    const { releaseSlot } = require('../services/allocationEngine.service');
    await releaseSlot(session.slotId);
    emitSlotUpdate({ slotId: session.slotId, status: 'AVAILABLE', vehiclePlate: null });

    return res.json({
      success: true,
      data: { free: true, sessionId, message: 'No charge — within grace period' },
    });
  }

  const paymentData = await createPaymentIntent(sessionId, session.plateNumber);

  res.json({ success: true, data: paymentData });
});

// POST /api/exit/confirm-exit (after payment — open gate)
exitRouter.post('/confirm-exit', authenticateDevice, async (req, res) => {
  const { sessionId } = req.body;

  const session = await ParkingSession.findOne({ sessionId });

  if (!session) {
    return res.status(404).json({ success: false, error: 'Session not found' });
  }

  if (session.paymentStatus !== 'PAID' && session.paymentStatus !== 'WAIVED') {
    return res.status(402).json({ success: false, error: 'Payment not completed', code: 'PAYMENT_REQUIRED' });
  }

  emitSlotUpdate({ slotId: session.slotId, status: 'AVAILABLE', vehiclePlate: null });
  emitSessionCompleted({ sessionId, plateNumber: session.plateNumber });

  logger.info(`Exit confirmed for session ${sessionId}`);

  res.json({
    success: true,
    data: {
      message: 'Exit confirmed. Gate opening.',
      sessionId,
      gateCommand: 'OPEN',
      duration: 3000, // ms gate stays open
    },
  });
});

// ──────────────────────────────────────────────
// POST /api/exit/manual-scan
// Called by ESP32 with keyboard-typed plate number at exit
// Finds active session, calculates fee, returns bill
// ──────────────────────────────────────────────
exitRouter.post('/manual-scan', authenticateDevice, async (req, res) => {
  const { plateNumber } = req.body;

  if (!plateNumber) {
    return res.status(400).json({ success: false, error: 'plateNumber is required' });
  }

  const plate = plateNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');

  // Find active session
  const session = await ParkingSession.findOne({
    plateNumber: plate,
    sessionStatus: { $in: ['ACTIVE', 'OVERSTAY'] },
  }).sort({ entryTime: -1 });

  if (!session) {
    return res.status(404).json({
      success: false,
      error: 'No active session for this vehicle',
      plateNumber: plate,
    });
  }

  const feeBreakdown = calculateFee(session);

  // If within grace period, free exit
  if (feeBreakdown.totalAmount === 0) {
    await endSession(session.sessionId, null, req.device?.gateId);
    const { releaseSlot } = require('../services/allocationEngine.service');
    await releaseSlot(session.slotId);
    emitSlotUpdate({ slotId: session.slotId, status: 'AVAILABLE', vehiclePlate: null });

    return res.json({
      success: true,
      data: {
        free: true,
        sessionId: session.sessionId,
        plateNumber: plate,
        message: 'No charge - within grace period',
      },
    });
  }

  // Has fee - finalize session and create payment intent
  const exitResult = await endSession(session.sessionId, null, req.device?.gateId);
  const paymentData = await createPaymentIntent(session.sessionId, plate);

  res.json({
    success: true,
    data: {
      free: false,
      plateNumber: plate,
      sessionId: session.sessionId,
      slotId: session.slotId,
      entryTime: session.entryTime,
      exitTime: new Date(),
      feeBreakdown: exitResult.feeBreakdown,
      payment: paymentData,
    },
  });
});

module.exports = exitRouter;
