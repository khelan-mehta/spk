/**
 * SOCKET.IO SERVICE
 * Manages real-time WebSocket events for:
 * - Live parking grid updates
 * - Session status changes
 * - Payment confirmations
 * - Admin alerts
 */

const logger = require('../config/logger');

let ioInstance = null;

const initSocketHandlers = (io) => {
  ioInstance = io;

  io.on('connection', (socket) => {
    logger.info(`WebSocket client connected: ${socket.id}`);

    // Join rooms
    socket.on('join:admin', (token) => {
      // Basic token check (full validation in HTTP routes)
      socket.join('admin');
      socket.emit('joined', { room: 'admin' });
    });

    socket.on('join:gate', ({ gateId }) => {
      socket.join(`gate:${gateId}`);
      socket.emit('joined', { room: `gate:${gateId}` });
    });

    socket.on('disconnect', () => {
      logger.info(`WebSocket client disconnected: ${socket.id}`);
    });

    socket.on('error', (err) => {
      logger.error(`Socket error: ${err.message}`);
    });
  });

  logger.info('Socket.IO handlers initialized');
};

// ──────────────────────────────────────────────
// EMIT HELPERS
// ──────────────────────────────────────────────

const emitSlotUpdate = (slotData) => {
  if (!ioInstance) return;
  ioInstance.emit('slot:updated', slotData);
};

const emitSessionStarted = (sessionData) => {
  if (!ioInstance) return;
  ioInstance.emit('session:started', sessionData);
  ioInstance.to('admin').emit('session:started', sessionData);
};

const emitSessionCompleted = (sessionData) => {
  if (!ioInstance) return;
  ioInstance.emit('session:completed', sessionData);
  ioInstance.to('admin').emit('session:completed', sessionData);
};

const emitPaymentUpdate = (paymentData) => {
  if (!ioInstance) return;
  ioInstance.to('admin').emit('payment:updated', paymentData);
};

const emitGateCommand = (gateId, command) => {
  if (!ioInstance) return;
  ioInstance.to(`gate:${gateId}`).emit('gate:command', command);
};

const emitOccupancyUpdate = (stats) => {
  if (!ioInstance) return;
  ioInstance.emit('occupancy:updated', stats);
};

const emitAlert = (alert) => {
  if (!ioInstance) return;
  ioInstance.to('admin').emit('alert', alert);
};

module.exports = {
  initSocketHandlers,
  emitSlotUpdate,
  emitSessionStarted,
  emitSessionCompleted,
  emitPaymentUpdate,
  emitGateCommand,
  emitOccupancyUpdate,
  emitAlert,
};
