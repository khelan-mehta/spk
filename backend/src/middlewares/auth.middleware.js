// ============================================================
// MIDDLEWARES
// ============================================================

const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { AdminUser } = require('../models');
const logger = require('../config/logger');

// ──────────────────────────────────────────────
// JWT AUTH MIDDLEWARE
// ──────────────────────────────────────────────
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const admin = await AdminUser.findOne({ adminId: decoded.adminId, isActive: true });

    if (!admin) {
      return res.status(401).json({ success: false, error: 'Invalid or expired token' });
    }

    req.admin = admin;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, error: 'Token expired' });
    }
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }
};

// Role-based access control
const requireRole = (...roles) => (req, res, next) => {
  if (!req.admin) {
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }

  if (!roles.includes(req.admin.role)) {
    logger.warn(`Unauthorized role access: ${req.admin.email} tried ${req.path}`);
    return res.status(403).json({ success: false, error: 'Insufficient permissions' });
  }

  next();
};

// ESP32 device authentication using API key
const authenticateDevice = async (req, res, next) => {
  try {
    const apiKey = req.headers['x-device-api-key'];
    const deviceId = req.headers['x-device-id'];

    if (!apiKey || !deviceId) {
      return res.status(401).json({ success: false, error: 'Device credentials required' });
    }

    const { ESPDevice } = require('../models');
    const bcrypt = require('bcryptjs');
    const device = await ESPDevice.findOne({ deviceId });

    if (!device || !(await bcrypt.compare(apiKey, device.apiKey))) {
      return res.status(401).json({ success: false, error: 'Invalid device credentials' });
    }

    // Update heartbeat
    await ESPDevice.findOneAndUpdate(
      { deviceId },
      { lastHeartbeat: new Date(), isOnline: true, ipAddress: req.ip }
    );

    req.device = device;
    next();
  } catch (error) {
    logger.error('Device auth error:', error.message);
    return res.status(500).json({ success: false, error: 'Authentication error' });
  }
};

module.exports = { authenticate, requireRole, authenticateDevice };
