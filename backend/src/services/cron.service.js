/**
 * CRON SERVICE
 * Scheduled background tasks:
 * - Overstay detection
 * - Analytics snapshots
 * - Stale reservation cleanup
 * - Heartbeat monitoring
 */

const cron = require('node-cron');
const { ParkingSession, ParkingSlot, ESPDevice, AnalyticsSnapshot } = require('../models');
const { emitAlert } = require('./socket.service');
const logger = require('../config/logger');
const dayjs = require('dayjs');

const startCronJobs = () => {
  // Every 5 minutes: detect overstay sessions
  cron.schedule('*/5 * * * *', detectOverstaySessions);

  // Every 3 minutes: clean up expired reservations (no-show after 5 min)
  cron.schedule('*/3 * * * *', cleanExpiredReservations);

  // Every 10 minutes: check device heartbeats
  cron.schedule('*/10 * * * *', checkDeviceHeartbeats);

  // Hourly: create analytics snapshot
  cron.schedule('0 * * * *', createHourlySnapshot);

  // Daily at midnight: create daily snapshot
  cron.schedule('0 0 * * *', createDailySnapshot);

  logger.info('Cron jobs started');
};

const detectOverstaySessions = async () => {
  try {
    const threshold = dayjs().subtract(24, 'hour').toDate();

    const overstaySessions = await ParkingSession.find({
      sessionStatus: 'ACTIVE',
      entryTime: { $lt: threshold },
    });

    for (const session of overstaySessions) {
      await ParkingSession.findOneAndUpdate(
        { sessionId: session.sessionId },
        { sessionStatus: 'OVERSTAY' }
      );

      emitAlert({
        type: 'OVERSTAY',
        severity: 'warning',
        message: `Vehicle ${session.plateNumber} has been parked for over 24 hours in slot ${session.slotId}`,
        sessionId: session.sessionId,
        timestamp: new Date(),
      });
    }

    if (overstaySessions.length > 0) {
      logger.info(`Detected ${overstaySessions.length} overstay sessions`);
    }
  } catch (error) {
    logger.error('Overstay detection error:', error.message);
  }
};

const cleanExpiredReservations = async () => {
  try {
    const expiryTime = dayjs().subtract(5, 'minute').toDate();

    const expiredSlots = await ParkingSlot.find({
      status: 'RESERVED',
      lastUpdated: { $lt: expiryTime },
    });

    for (const slot of expiredSlots) {
      await ParkingSlot.findOneAndUpdate(
        { slotId: slot.slotId, status: 'RESERVED' },
        { status: 'AVAILABLE', vehiclePlate: null, sessionId: null }
      );

      // Cancel the associated session if it exists
      if (slot.vehiclePlate) {
        await ParkingSession.findOneAndUpdate(
          { plateNumber: slot.vehiclePlate, sessionStatus: 'ACTIVE', slotId: slot.slotId },
          { sessionStatus: 'ABANDONED' }
        );
      }

      logger.info(`Expired reservation cleaned: ${slot.slotId}`);
    }
  } catch (error) {
    logger.error('Reservation cleanup error:', error.message);
  }
};

const checkDeviceHeartbeats = async () => {
  try {
    const threshold = dayjs().subtract(15, 'minute').toDate();

    const offlineDevices = await ESPDevice.find({
      isOnline: true,
      lastHeartbeat: { $lt: threshold },
    });

    for (const device of offlineDevices) {
      await ESPDevice.findOneAndUpdate(
        { deviceId: device.deviceId },
        { isOnline: false }
      );

      emitAlert({
        type: 'DEVICE_OFFLINE',
        severity: 'error',
        message: `Gate device ${device.deviceId} (${device.gateId}) appears to be offline`,
        deviceId: device.deviceId,
        timestamp: new Date(),
      });
    }
  } catch (error) {
    logger.error('Heartbeat check error:', error.message);
  }
};

const createHourlySnapshot = async () => {
  try {
    const now = dayjs();
    const hourStart = now.startOf('hour').toDate();
    const hourEnd = now.toDate();

    const sessions = await ParkingSession.find({
      entryTime: { $gte: hourStart, $lt: hourEnd },
    });

    const revenue = sessions
      .filter(s => s.paymentStatus === 'PAID')
      .reduce((acc, s) => acc + (s.totalAmount || 0), 0);

    const avgDuration = sessions.length
      ? sessions.reduce((acc, s) => acc + (s.duration || 0), 0) / sessions.length
      : 0;

    await AnalyticsSnapshot.create({
      date: hourStart,
      period: 'HOURLY',
      totalSessions: sessions.length,
      totalRevenue: revenue,
      avgDuration: Math.round(avgDuration),
    });
  } catch (error) {
    logger.error('Hourly snapshot error:', error.message);
  }
};

const createDailySnapshot = async () => {
  try {
    const yesterday = dayjs().subtract(1, 'day');
    const dayStart = yesterday.startOf('day').toDate();
    const dayEnd = yesterday.endOf('day').toDate();

    const sessions = await ParkingSession.find({
      entryTime: { $gte: dayStart, $lte: dayEnd },
    });

    const paidSessions = sessions.filter(s => s.paymentStatus === 'PAID');
    const revenue = paidSessions.reduce((acc, s) => acc + (s.totalAmount || 0), 0);
    const avgDuration = sessions.length
      ? sessions.reduce((acc, s) => acc + (s.duration || 0), 0) / sessions.length
      : 0;

    await AnalyticsSnapshot.create({
      date: dayStart,
      period: 'DAILY',
      totalSessions: sessions.length,
      totalRevenue: revenue,
      avgDuration: Math.round(avgDuration),
      paymentFailures: sessions.filter(s => s.paymentStatus === 'FAILED').length,
    });

    logger.info(`Daily snapshot created for ${yesterday.format('YYYY-MM-DD')}`);
  } catch (error) {
    logger.error('Daily snapshot error:', error.message);
  }
};

module.exports = { startCronJobs };
