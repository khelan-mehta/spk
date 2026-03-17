// ============================================================
// PARKING ROUTES
// ============================================================
const express = require('express');
const parkingRouter = express.Router();
const { ParkingSlot } = require('../models');
const { authenticate, requireRole } = require('../middlewares/auth.middleware');
const { getOccupancyStats } = require('../services/allocationEngine.service');
const { emitSlotUpdate } = require('../services/socket.service');

// GET /api/parking/grid — full grid for frontend visualization
parkingRouter.get('/grid', async (req, res) => {
  const { level } = req.query;
  const query = level ? { level: parseInt(level) } : {};

  const slots = await ParkingSlot.find(query)
    .select('slotId level row number coordinates status slotType vehiclePlate nearEntrance')
    .lean();

  const levels = [...new Set(slots.map(s => s.level))].sort();

  res.json({
    success: true,
    data: {
      slots,
      levels,
      totalSlots: slots.length,
    },
  });
});

// GET /api/parking/slots — with filters
parkingRouter.get('/slots', async (req, res) => {
  const { status, level, slotType, page = 1, limit = 50 } = req.query;
  const query = {};
  if (status) query.status = status;
  if (level) query.level = parseInt(level);
  if (slotType) query.slotType = slotType;

  const slots = await ParkingSlot.find(query)
    .skip((page - 1) * limit)
    .limit(parseInt(limit))
    .lean();

  const total = await ParkingSlot.countDocuments(query);

  res.json({ success: true, data: { slots, total, page: parseInt(page), pages: Math.ceil(total / limit) } });
});

// GET /api/parking/occupancy
parkingRouter.get('/occupancy', async (req, res) => {
  const stats = await getOccupancyStats();
  res.json({ success: true, data: stats });
});

// PUT /api/parking/manual-override — admin only
parkingRouter.put('/manual-override', authenticate, requireRole('SUPER_ADMIN', 'ADMIN'), async (req, res) => {
  const { slotId, status, reason } = req.body;

  if (!['AVAILABLE', 'MAINTENANCE'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Only AVAILABLE or MAINTENANCE allowed for manual override' });
  }

  const slot = await ParkingSlot.findOneAndUpdate(
    { slotId },
    { status, vehiclePlate: status === 'AVAILABLE' ? null : undefined, lastUpdated: new Date() },
    { new: true }
  );

  if (!slot) return res.status(404).json({ success: false, error: 'Slot not found' });

  emitSlotUpdate({ slotId, status, overriddenBy: req.admin.adminId, reason });

  res.json({ success: true, data: slot });
});

module.exports = parkingRouter;

// ============================================================
// SESSION ROUTES
// ============================================================
const sessionRouter = express.Router();
const { ParkingSession } = require('../models');

// GET /api/sessions/active
sessionRouter.get('/active', authenticate, async (req, res) => {
  const { page = 1, limit = 20, search } = req.query;
  const query = { sessionStatus: 'ACTIVE' };
  if (search) query.plateNumber = { $regex: search, $options: 'i' };

  const sessions = await ParkingSession.find(query)
    .sort({ entryTime: -1 })
    .skip((page - 1) * limit)
    .limit(parseInt(limit))
    .lean();

  const total = await ParkingSession.countDocuments(query);

  res.json({ success: true, data: { sessions, total } });
});

// GET /api/sessions/history
sessionRouter.get('/history', authenticate, async (req, res) => {
  const { page = 1, limit = 20, plate, startDate, endDate, status } = req.query;
  const query = {};
  if (plate) query.plateNumber = { $regex: plate.toUpperCase(), $options: 'i' };
  if (status) query.sessionStatus = status;
  if (startDate || endDate) {
    query.entryTime = {};
    if (startDate) query.entryTime.$gte = new Date(startDate);
    if (endDate) query.entryTime.$lte = new Date(endDate);
  }

  const sessions = await ParkingSession.find(query)
    .sort({ entryTime: -1 })
    .skip((page - 1) * limit)
    .limit(parseInt(limit))
    .lean();

  const total = await ParkingSession.countDocuments(query);

  res.json({ success: true, data: { sessions, total, page: parseInt(page), pages: Math.ceil(total / limit) } });
});

// GET /api/sessions/:sessionId
sessionRouter.get('/:sessionId', authenticate, async (req, res) => {
  const session = await ParkingSession.findOne({ sessionId: req.params.sessionId });
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  res.json({ success: true, data: session });
});

module.exports = parkingRouter;
