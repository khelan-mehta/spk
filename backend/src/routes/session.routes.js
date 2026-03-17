const express = require('express');
const router = express.Router();
const { ParkingSession } = require('../models');
const { authenticate } = require('../middlewares/auth.middleware');
const { calculateFee } = require('../services/billing.service');

// GET /api/sessions/active
router.get('/active', authenticate, async (req, res) => {
  const { page = 1, limit = 20, search } = req.query;
  const query = { sessionStatus: { $in: ['ACTIVE', 'OVERSTAY'] } };
  if (search) query.plateNumber = { $regex: search.toUpperCase(), $options: 'i' };

  const sessions = await ParkingSession.find(query)
    .sort({ entryTime: -1 })
    .skip((page - 1) * limit)
    .limit(parseInt(limit))
    .lean();

  // Attach live fee calculation
  const enriched = sessions.map(s => ({
    ...s,
    liveFee: calculateFee(s),
  }));

  const total = await ParkingSession.countDocuments(query);
  res.json({ success: true, data: { sessions: enriched, total } });
});

// GET /api/sessions/history
router.get('/history', authenticate, async (req, res) => {
  const { page = 1, limit = 20, plate, startDate, endDate, status, paymentStatus } = req.query;
  const query = { sessionStatus: { $ne: 'ACTIVE' } };

  if (plate) query.plateNumber = { $regex: plate.toUpperCase(), $options: 'i' };
  if (status) query.sessionStatus = status;
  if (paymentStatus) query.paymentStatus = paymentStatus;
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
router.get('/:sessionId', authenticate, async (req, res) => {
  const session = await ParkingSession.findOne({ sessionId: req.params.sessionId });
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  res.json({ success: true, data: session });
});

module.exports = router;
