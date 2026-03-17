/**
 * SESSION & BILLING ENGINE
 * 
 * Handles:
 * - Session lifecycle management
 * - Fee calculation with grace period
 * - Peak hour surcharges
 * - Overstay penalties
 * - Rate tier management
 */

const dayjs = require('dayjs');
const { v4: uuidv4 } = require('uuid');
const { ParkingSession } = require('../models');
const logger = require('../config/logger');

// ──────────────────────────────────────────────
// RATE CONFIGURATION
// ──────────────────────────────────────────────
const getRateConfig = () => ({
  baseRatePerHour: parseFloat(process.env.BASE_RATE_PER_HOUR) || 50,     // ₹50/hr
  peakMultiplier: parseFloat(process.env.PEAK_RATE_MULTIPLIER) || 1.5,   // 1.5x during peak
  gracePeriodMinutes: parseInt(process.env.GRACE_PERIOD_MINUTES) || 10,  // 10 min free
  overstayPenaltyPerHour: parseFloat(process.env.OVERSTAY_PENALTY_PER_HOUR) || 20,
  peakHoursStart: parseInt(process.env.PEAK_HOURS_START) || 8,           // 8 AM
  peakHoursEnd: parseInt(process.env.PEAK_HOURS_END) || 20,              // 8 PM
  vehicleRateModifiers: {
    TWO_WHEELER: 0.5,   // Half rate
    CAR: 1.0,
    SUV: 1.2,
    TRUCK: 2.0,
    VAN: 1.5,
  },
  minimumCharge: 20,  // ₹20 minimum
  maxDailyCharge: 500, // ₹500 max per day
});

// ──────────────────────────────────────────────
// SESSION MANAGEMENT
// ──────────────────────────────────────────────

/**
 * Start a new parking session
 */
const startSession = async ({ plateNumber, slotId, vehicleType = 'CAR', entryImageUrl, entryGateId, ocrConfidence }) => {
  const config = getRateConfig();
  const sessionId = `SES-${uuidv4().substring(0, 8).toUpperCase()}`;

  const session = new ParkingSession({
    sessionId,
    plateNumber: plateNumber.toUpperCase(),
    slotId,
    vehicleType,
    entryImageUrl,
    entryGateId,
    ocrConfidence,
    entryTime: new Date(),
    rateApplied: config.baseRatePerHour * (config.vehicleRateModifiers[vehicleType] || 1),
    sessionStatus: 'ACTIVE',
    paymentStatus: 'PENDING',
  });

  await session.save();
  logger.info(`Session started: ${sessionId} for ${plateNumber}`);
  return session;
};

/**
 * Calculate fee for a session
 */
const calculateFee = (session, exitTime = new Date()) => {
  const config = getRateConfig();

  const entry = dayjs(session.entryTime);
  const exit = dayjs(exitTime);
  const durationMinutes = exit.diff(entry, 'minute');

  // Grace period check
  if (durationMinutes <= config.gracePeriodMinutes) {
    return {
      durationMinutes,
      billableMinutes: 0,
      billableHours: 0,
      baseAmount: 0,
      peakSurcharge: 0,
      overstayPenalty: 0,
      totalAmount: 0,
      gracePeriodApplied: true,
      breakdown: 'Within grace period — no charge',
    };
  }

  // Billable duration (round up to nearest 30 min)
  const billableMinutes = durationMinutes - config.gracePeriodMinutes;
  const billableHours = Math.ceil(billableMinutes / 30) * 0.5; // 30-min slots

  // Vehicle rate modifier
  const vehicleModifier = config.vehicleRateModifiers[session.vehicleType] || 1.0;
  const effectiveRate = session.rateApplied || (config.baseRatePerHour * vehicleModifier);

  // Base amount
  let baseAmount = billableHours * effectiveRate;

  // Peak hour surcharge calculation
  const peakSurcharge = calculatePeakSurcharge(entry, exit, effectiveRate, config);

  // Overstay penalty (>24 hours)
  const overstayPenalty = durationMinutes > 1440
    ? Math.floor((durationMinutes - 1440) / 60) * config.overstayPenaltyPerHour
    : 0;

  // Total with minimum and maximum caps
  let totalAmount = Math.max(
    baseAmount + peakSurcharge + overstayPenalty,
    config.minimumCharge
  );

  // Daily cap (per day, not absolute max for multi-day stays)
  const days = Math.ceil(durationMinutes / 1440);
  const maxAllowed = config.maxDailyCharge * days;
  totalAmount = Math.min(totalAmount, maxAllowed);

  // Round to nearest rupee
  totalAmount = Math.round(totalAmount);

  return {
    durationMinutes,
    durationDisplay: formatDuration(durationMinutes),
    billableMinutes,
    billableHours,
    baseAmount: Math.round(baseAmount),
    peakSurcharge: Math.round(peakSurcharge),
    overstayPenalty: Math.round(overstayPenalty),
    totalAmount,
    gracePeriodApplied: false,
    ratePerHour: effectiveRate,
    vehicleModifier,
    breakdown: buildBreakdown(billableHours, effectiveRate, peakSurcharge, overstayPenalty, totalAmount),
  };
};

/**
 * Calculate peak hour surcharge
 * Prorated based on how many hours fall within peak window
 */
const calculatePeakSurcharge = (entry, exit, rate, config) => {
  const peakStart = config.peakHoursStart;
  const peakEnd = config.peakHoursEnd;
  const surchargeRate = rate * (config.peakMultiplier - 1);

  let peakMinutes = 0;
  let current = entry.clone();

  while (current.isBefore(exit)) {
    const hour = current.hour();
    if (hour >= peakStart && hour < peakEnd) {
      peakMinutes++;
    }
    current = current.add(1, 'minute');
    // Limit iteration for very long stays
    if (current.diff(entry, 'hour') > 48) break;
  }

  return (peakMinutes / 60) * surchargeRate;
};

/**
 * End a session and lock for payment
 */
const endSession = async (sessionId, exitImageUrl, exitGateId) => {
  const session = await ParkingSession.findOne({ sessionId, sessionStatus: 'ACTIVE' });

  if (!session) {
    throw new SessionError(`Active session not found: ${sessionId}`, 'SESSION_NOT_FOUND');
  }

  const exitTime = new Date();
  const feeBreakdown = calculateFee(session, exitTime);

  session.exitTime = exitTime;
  session.exitImageUrl = exitImageUrl;
  session.exitGateId = exitGateId;
  session.duration = feeBreakdown.durationMinutes;
  session.totalAmount = feeBreakdown.totalAmount;
  session.gracePeriodUsed = feeBreakdown.gracePeriodApplied;
  session.peakHourSurcharge = feeBreakdown.peakSurcharge;
  session.overstayPenalty = feeBreakdown.overstayPenalty;
  session.sessionStatus = feeBreakdown.totalAmount === 0 ? 'COMPLETED' : 'ACTIVE'; // keep active until paid
  session.paymentStatus = feeBreakdown.totalAmount === 0 ? 'WAIVED' : 'PENDING';

  await session.save();

  return { session, feeBreakdown };
};

const formatDuration = (minutes) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
};

const buildBreakdown = (hours, rate, peak, overstay, total) => {
  const lines = [`${hours} hrs × ₹${rate}/hr`];
  if (peak > 0) lines.push(`Peak surcharge: ₹${Math.round(peak)}`);
  if (overstay > 0) lines.push(`Overstay penalty: ₹${Math.round(overstay)}`);
  lines.push(`Total: ₹${total}`);
  return lines.join(' | ');
};

class SessionError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
  }
}

module.exports = { startSession, endSession, calculateFee, getRateConfig, SessionError };
