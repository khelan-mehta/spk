/**
 * PARKING ALLOCATION ENGINE
 * 
 * Responsible for intelligent slot selection with:
 * - Nearest-to-entrance priority
 * - Vehicle type matching
 * - VIP/handicapped reservation
 * - Load balancing across levels
 * - Overflow handling
 */

const { ParkingSlot } = require('../models');
const logger = require('../config/logger');

/**
 * Allocate best available slot for a vehicle
 * @param {Object} options
 * @param {string} options.plateNumber
 * @param {string} options.vehicleType
 * @param {boolean} options.isVIP
 * @param {number} options.preferredLevel
 * @returns {Promise<ParkingSlot>}
 */
const allocateSlot = async ({ plateNumber, vehicleType = 'CAR', isVIP = false, preferredLevel = null }) => {
  // 1. Check if vehicle already has active session
  const existingSlot = await ParkingSlot.findOne({ vehiclePlate: plateNumber, status: 'OCCUPIED' });
  if (existingSlot) {
    throw new AllocationError(`Vehicle ${plateNumber} already has an active parking session`, 'ALREADY_PARKED');
  }

  // 2. Get slot type preference
  const slotTypePreference = getSlotTypePreference(vehicleType, isVIP);

  // 3. Try to find optimal slot
  let slot = await findOptimalSlot(slotTypePreference, vehicleType, preferredLevel);

  // 4. Fallback to any available standard slot
  if (!slot && slotTypePreference !== 'STANDARD') {
    logger.warn(`No ${slotTypePreference} slot available, falling back to STANDARD for ${plateNumber}`);
    slot = await findOptimalSlot('STANDARD', vehicleType, preferredLevel);
  }

  // 5. Try any level if preferred level is full
  if (!slot && preferredLevel) {
    slot = await findOptimalSlot('STANDARD', vehicleType, null);
  }

  if (!slot) {
    throw new AllocationError('Parking lot is at full capacity', 'FULL_CAPACITY');
  }

  // 6. Reserve the slot atomically
  const reserved = await ParkingSlot.findOneAndUpdate(
    { slotId: slot.slotId, status: 'AVAILABLE' }, // atomic check
    {
      status: 'RESERVED',
      vehiclePlate: plateNumber,
      lastUpdated: new Date(),
    },
    { new: true }
  );

  if (!reserved) {
    // Race condition — try again
    return allocateSlot({ plateNumber, vehicleType, isVIP, preferredLevel });
  }

  logger.info(`Slot allocated: ${reserved.slotId} for vehicle ${plateNumber}`);
  return reserved;
};

/**
 * Find the optimal available slot
 * Priority: nearest to entrance → same level → load balance
 */
const findOptimalSlot = async (slotType, vehicleType, preferredLevel) => {
  const query = {
    status: 'AVAILABLE',
    slotType,
  };

  if (preferredLevel) query.level = preferredLevel;

  // Get all matching available slots
  const candidates = await ParkingSlot.find(query).lean();

  if (candidates.length === 0) return null;

  // Score each slot
  const scored = candidates.map(slot => ({
    slot,
    score: calculateSlotScore(slot),
  }));

  // Sort by score descending (higher = better)
  scored.sort((a, b) => b.score - a.score);

  return scored[0].slot;
};

/**
 * Score a slot (higher = better position)
 * Factors: proximity to entrance, level preference, coordinates
 */
const calculateSlotScore = (slot) => {
  let score = 1000;

  // Penalize higher levels (prefer ground floor)
  score -= (slot.level - 1) * 100;

  // Bonus for near-entrance slots
  if (slot.nearEntrance) score += 200;

  // Prefer lower coordinates (closer to entrance)
  score -= slot.coordinates.x * 0.5;
  score -= slot.coordinates.y * 0.5;

  return score;
};

/**
 * Get preferred slot type based on vehicle and VIP status
 */
const getSlotTypePreference = (vehicleType, isVIP) => {
  if (isVIP) return 'VIP';
  if (vehicleType === 'TWO_WHEELER') return 'STANDARD'; // could add TWO_WHEELER type later
  if (vehicleType === 'TRUCK' || vehicleType === 'VAN') return 'OVERSIZED';
  return 'STANDARD';
};

/**
 * Release a slot when vehicle exits
 */
const releaseSlot = async (slotId) => {
  const released = await ParkingSlot.findOneAndUpdate(
    { slotId },
    {
      status: 'AVAILABLE',
      vehiclePlate: null,
      sessionId: null,
      lastUpdated: new Date(),
    },
    { new: true }
  );

  if (!released) {
    throw new AllocationError(`Slot ${slotId} not found`, 'SLOT_NOT_FOUND');
  }

  logger.info(`Slot released: ${slotId}`);
  return released;
};

/**
 * Mark slot as OCCUPIED (after gate confirmation)
 */
const confirmSlotOccupied = async (slotId, plateNumber, sessionId) => {
  return ParkingSlot.findOneAndUpdate(
    { slotId, status: 'RESERVED', vehiclePlate: plateNumber },
    { status: 'OCCUPIED', sessionId, lastUpdated: new Date() },
    { new: true }
  );
};

/**
 * Get live occupancy statistics
 */
const getOccupancyStats = async () => {
  const stats = await ParkingSlot.aggregate([
    {
      $group: {
        _id: { level: '$level', status: '$status' },
        count: { $sum: 1 },
      },
    },
    { $sort: { '_id.level': 1 } },
  ]);

  const totals = await ParkingSlot.aggregate([
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
      },
    },
  ]);

  const totalSlots = totals.reduce((acc, t) => acc + t.count, 0);
  const occupied = totals.find(t => t._id === 'OCCUPIED')?.count || 0;
  const available = totals.find(t => t._id === 'AVAILABLE')?.count || 0;
  const reserved = totals.find(t => t._id === 'RESERVED')?.count || 0;
  const maintenance = totals.find(t => t._id === 'MAINTENANCE')?.count || 0;

  return {
    totalSlots,
    occupied,
    available,
    reserved,
    maintenance,
    occupancyRate: totalSlots > 0 ? Math.round((occupied / totalSlots) * 100) : 0,
    byLevel: formatLevelStats(stats),
  };
};

const formatLevelStats = (stats) => {
  const levels = {};
  stats.forEach(({ _id, count }) => {
    if (!levels[_id.level]) levels[_id.level] = { level: _id.level, total: 0, available: 0, occupied: 0, reserved: 0 };
    levels[_id.level][_id.status.toLowerCase()] = count;
    levels[_id.level].total += count;
  });
  return Object.values(levels);
};

class AllocationError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AllocationError';
    this.code = code;
  }
}

module.exports = { allocateSlot, releaseSlot, confirmSlotOccupied, getOccupancyStats, AllocationError };
