'use strict';
require('express-async-errors');
require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const { Server } = require('socket.io');

const connectDB = require('./config/database');
const logger = require('./config/logger');
const { globalErrorHandler, notFoundHandler } = require('./middlewares/errorHandler');
const { generalLimiter } = require('./middlewares/rateLimiter');

// Route imports
const authRoutes = require('./routes/auth.routes');
const entryRoutes = require('./routes/entry.routes');
const exitRoutes = require('./routes/exit.routes');
const paymentRoutes = require('./routes/payment.routes');
const parkingRoutes = require('./routes/parking.routes');
const sessionRoutes = require('./routes/session.routes');
const { adminRouter, analyticsRouter } = require('./routes/admin.routes');

const { initSocketHandlers } = require('./services/socket.service');
const { startCronJobs } = require('./services/cron.service');

console.log('authRoutes:', typeof authRoutes);
console.log('entryRoutes:', typeof entryRoutes);
console.log('exitRoutes:', typeof exitRoutes);
console.log('paymentRoutes:', typeof paymentRoutes);
console.log('parkingRoutes:', typeof parkingRoutes);
console.log('sessionRoutes:', typeof sessionRoutes);
console.log('adminRouter:', typeof adminRouter);
console.log('analyticsRouter:', typeof analyticsRouter);

const app = express();
const httpServer = http.createServer(app);

// ──────────────────────────────────────────────
// Socket.IO Setup
// ──────────────────────────────────────────────
const io = new Server(httpServer, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:5173'],
    methods: ['GET', 'POST'],
    credentials: true,
  },
});
app.set('io', io);
initSocketHandlers(io);

// ──────────────────────────────────────────────
// Core Middlewares
// ──────────────────────────────────────────────
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(compression());
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:5173'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
}));
app.use(morgan('combined', { stream: { write: (msg) => logger.http(msg.trim()) } }));

// Raw body for Stripe webhooks (must be before express.json)
app.use('/api/payment/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// General rate limiter
app.use('/api/', generalLimiter);

// Static uploads
app.use('/uploads', express.static('uploads'));

// ──────────────────────────────────────────────
// Health Check
// ──────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV,
    version: '1.0.0',
  });
});

// ──────────────────────────────────────────────
// API Routes
// ──────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/entry', entryRoutes);
app.use('/api/exit', exitRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/parking', parkingRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/admin', adminRouter);
app.use('/api/analytics', analyticsRouter);

// ──────────────────────────────────────────────
// Error Handling
// ──────────────────────────────────────────────
app.use(notFoundHandler);
app.use(globalErrorHandler);

// ──────────────────────────────────────────────
// Bootstrap
// ──────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

const bootstrap = async () => {
  try {
    await connectDB();
    startCronJobs();

    httpServer.listen(PORT, "0.0.0.0", () => {
      logger.info(`🚀 Smart Parking Backend running on port ${PORT}`);
      logger.info(`🌍 Environment: ${process.env.NODE_ENV}`);
      logger.info(`📡 WebSocket server ready`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

bootstrap();

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully...');
  httpServer.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
});

module.exports = app;
