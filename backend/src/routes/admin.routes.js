const express = require('express');
const adminRouter = express.Router();
const analyticsRouter = express.Router();

const { authenticate, requireRole } = require('../middlewares/auth.middleware');
const { ParkingSession, Payment, ParkingSlot, Car, AnalyticsSnapshot, ESPDevice } = require('../models');
const { getOccupancyStats } = require('../services/allocationEngine.service');
const dayjs = require('dayjs');

// ──────────────────────────────────────────────
// ADMIN ROUTES
// ──────────────────────────────────────────────

// GET /api/admin/analytics — dashboard KPIs
adminRouter.get('/analytics', authenticate, async (req, res) => {
  const today = dayjs().startOf('day').toDate();
  const tomorrow = dayjs().endOf('day').toDate();
  const lastMonth = dayjs().subtract(30, 'day').toDate();

  const [todaySessions, monthSessions, todayRevenue, monthRevenue, occupancy] = await Promise.all([
    ParkingSession.countDocuments({ entryTime: { $gte: today } }),
    ParkingSession.countDocuments({ entryTime: { $gte: lastMonth } }),
    ParkingSession.aggregate([
      { $match: { entryTime: { $gte: today }, paymentStatus: 'PAID' } },
      { $group: { _id: null, total: { $sum: '$totalAmount' } } },
    ]),
    ParkingSession.aggregate([
      { $match: { entryTime: { $gte: lastMonth }, paymentStatus: 'PAID' } },
      { $group: { _id: null, total: { $sum: '$totalAmount' } } },
    ]),
    getOccupancyStats(),
  ]);

  const avgDurationResult = await ParkingSession.aggregate([
    { $match: { entryTime: { $gte: lastMonth }, duration: { $gt: 0 } } },
    { $group: { _id: null, avg: { $avg: '$duration' } } },
  ]);

  res.json({
    success: true,
    data: {
      todaySessions,
      monthSessions,
      todayRevenue: todayRevenue[0]?.total || 0,
      monthRevenue: monthRevenue[0]?.total || 0,
      occupancy,
      avgDurationMinutes: Math.round(avgDurationResult[0]?.avg || 0),
      timestamp: new Date(),
    },
  });
});

// GET /api/admin/revenue-report
adminRouter.get('/revenue-report', authenticate, async (req, res) => {
  const { period = 'daily', startDate, endDate } = req.query;
  const start = startDate ? new Date(startDate) : dayjs().subtract(30, 'day').toDate();
  const end = endDate ? new Date(endDate) : new Date();

  const groupBy = period === 'monthly'
    ? { year: { $year: '$entryTime' }, month: { $month: '$entryTime' } }
    : { year: { $year: '$entryTime' }, month: { $month: '$entryTime' }, day: { $dayOfMonth: '$entryTime' } };

  const report = await ParkingSession.aggregate([
    { $match: { entryTime: { $gte: start, $lte: end }, paymentStatus: 'PAID' } },
    { $group: { _id: groupBy, revenue: { $sum: '$totalAmount' }, sessions: { $sum: 1 }, avgDuration: { $avg: '$duration' } } },
    { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1 } },
  ]);

  res.json({ success: true, data: report });
});

// GET /api/admin/occupancy-rate
adminRouter.get('/occupancy-rate', authenticate, async (req, res) => {
  const stats = await getOccupancyStats();
  const snapshots = await AnalyticsSnapshot.find({ period: 'HOURLY' })
    .sort({ date: -1 })
    .limit(24)
    .lean();

  res.json({ success: true, data: { current: stats, history: snapshots } });
});

// GET /api/admin/cars — car registry
adminRouter.get('/cars', authenticate, async (req, res) => {
  const { page = 1, limit = 20, plate, blacklisted } = req.query;
  const query = {};
  if (plate) query.plateNumber = { $regex: plate.toUpperCase(), $options: 'i' };
  if (blacklisted !== undefined) query.blacklistStatus = blacklisted === 'true';

  const cars = await Car.find(query)
    .sort({ lastSeen: -1 })
    .skip((page - 1) * limit)
    .limit(parseInt(limit))
    .lean();

  const total = await Car.countDocuments(query);
  res.json({ success: true, data: { cars, total } });
});

// PUT /api/admin/cars/:plate/blacklist
adminRouter.put('/cars/:plate/blacklist', authenticate, requireRole('SUPER_ADMIN', 'ADMIN'), async (req, res) => {
  const { blacklistStatus, blacklistReason } = req.body;
  const car = await Car.findOneAndUpdate(
    { plateNumber: req.params.plate.toUpperCase() },
    { blacklistStatus, blacklistReason },
    { new: true }
  );
  if (!car) return res.status(404).json({ success: false, error: 'Vehicle not found' });
  res.json({ success: true, data: car });
});

// GET /api/admin/devices — ESP32 devices
adminRouter.get('/devices', authenticate, async (req, res) => {
  const devices = await ESPDevice.find({}).lean();
  res.json({ success: true, data: devices });
});

// POST /api/admin/devices — register new ESP32
adminRouter.post('/devices', authenticate, requireRole('SUPER_ADMIN'), async (req, res) => {
  const bcrypt = require('bcryptjs');
  const { v4: uuidv4 } = require('uuid');

  const { deviceType, gateId, level, location } = req.body;
  const deviceId = `ESP-${uuidv4().substring(0, 8).toUpperCase()}`;
  const rawApiKey = uuidv4();
  const hashedKey = await bcrypt.hash(rawApiKey, 10);

  const device = new ESPDevice({ deviceId, deviceType, gateId, level, location, apiKey: hashedKey });
  await device.save();

  res.status(201).json({
    success: true,
    data: {
      deviceId,
      rawApiKey, // Only shown once — store securely on ESP32
      message: 'Store the rawApiKey securely on your ESP32 device. It will not be shown again.',
    },
  });
});

// ──────────────────────────────────────────────
// ANALYTICS ROUTES
// ──────────────────────────────────────────────

// GET /api/analytics/daily
analyticsRouter.get('/daily', authenticate, async (req, res) => {
  const { days = 30 } = req.query;
  const startDate = dayjs().subtract(parseInt(days), 'day').toDate();

  const data = await ParkingSession.aggregate([
    { $match: { entryTime: { $gte: startDate }, paymentStatus: 'PAID' } },
    {
      $group: {
        _id: {
          year: { $year: '$entryTime' },
          month: { $month: '$entryTime' },
          day: { $dayOfMonth: '$entryTime' },
        },
        revenue: { $sum: '$totalAmount' },
        sessions: { $sum: 1 },
        avgDuration: { $avg: '$duration' },
      },
    },
    { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1 } },
  ]);

  res.json({ success: true, data });
});

// GET /api/analytics/monthly
analyticsRouter.get('/monthly', authenticate, async (req, res) => {
  const { months = 12 } = req.query;
  const startDate = dayjs().subtract(parseInt(months), 'month').toDate();

  const data = await ParkingSession.aggregate([
    { $match: { entryTime: { $gte: startDate }, paymentStatus: 'PAID' } },
    {
      $group: {
        _id: { year: { $year: '$entryTime' }, month: { $month: '$entryTime' } },
        revenue: { $sum: '$totalAmount' },
        sessions: { $sum: 1 },
        avgDuration: { $avg: '$duration' },
      },
    },
    { $sort: { '_id.year': 1, '_id.month': 1 } },
  ]);

  res.json({ success: true, data });
});

// GET /api/analytics/peak-hours
analyticsRouter.get('/peak-hours', authenticate, async (req, res) => {
  const startDate = dayjs().subtract(7, 'day').toDate();

  const data = await ParkingSession.aggregate([
    { $match: { entryTime: { $gte: startDate } } },
    {
      $group: {
        _id: { hour: { $hour: '$entryTime' } },
        sessions: { $sum: 1 },
        avgRevenue: { $avg: '$totalAmount' },
      },
    },
    { $sort: { '_id.hour': 1 } },
  ]);

  res.json({ success: true, data });
});

module.exports = { adminRouter, analyticsRouter };
