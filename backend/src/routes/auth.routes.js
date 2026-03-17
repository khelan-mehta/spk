const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { AdminUser } = require('../models');
const { authenticate } = require('../middlewares/auth.middleware');
const { adminLimiter } = require('../middlewares/rateLimiter');

// POST /api/auth/login
router.post('/login', adminLimiter, async (req, res) => {
  console.log("hit");
  
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, error: 'Email and password required' });
  }

  const admin = await AdminUser.findOne({ email: email.toLowerCase(), isActive: true });
  console.log(admin);
  
  if (!admin) {
    return res.status(401).json({ success: false, error: 'Invalid credentials' });
  }

  // Check account lockout
  if (admin.lockedUntil && admin.lockedUntil > new Date()) {
    return res.status(423).json({ success: false, error: 'Account temporarily locked. Try again later.' });
  }

  const validPassword = await bcrypt.compare(password, admin.passwordHash);

  if (!validPassword) {
    // Increment failed attempts
    const attempts = (admin.loginAttempts || 0) + 1;
    const update = { loginAttempts: attempts };
    if (attempts >= 5) update.lockedUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 min lockout
    await AdminUser.findOneAndUpdate({ _id: admin._id }, update);
    return res.status(401).json({ success: false, error: 'Invalid credentials' });
  }

  // Reset failed attempts on success
  await AdminUser.findOneAndUpdate(
    { _id: admin._id },
    { loginAttempts: 0, lockedUntil: null, lastLogin: new Date() }
  );

  const token = jwt.sign(
    { adminId: admin.adminId, email: admin.email, role: admin.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );

  res.json({
    success: true,
    data: {
      token,
      admin: {
        adminId: admin.adminId,
        email: admin.email,
        fullName: admin.fullName,
        role: admin.role,
      },
    },
  });
});

// GET /api/auth/me
router.get('/me', authenticate, (req, res) => {
  res.json({
    success: true,
    data: {
      adminId: req.admin.adminId,
      email: req.admin.email,
      fullName: req.admin.fullName,
      role: req.admin.role,
    },
  });
});

// POST /api/auth/change-password
router.post('/change-password', authenticate, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword || newPassword.length < 8) {
    return res.status(400).json({ success: false, error: 'Valid passwords required (min 8 chars)' });
  }

  const admin = await AdminUser.findOne({ adminId: req.admin.adminId });
  const valid = await bcrypt.compare(currentPassword, admin.passwordHash);

  if (!valid) {
    return res.status(401).json({ success: false, error: 'Current password incorrect' });
  }

  const hash = await bcrypt.hash(newPassword, 12);
  await AdminUser.findOneAndUpdate({ adminId: req.admin.adminId }, { passwordHash: hash });

  res.json({ success: true, message: 'Password updated successfully' });
});

module.exports = router;
