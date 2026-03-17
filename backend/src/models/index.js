// ============================================================
// MODELS INDEX - All MongoDB Schemas for Smart Parking System
// ============================================================

const mongoose = require('mongoose');
const { Schema } = mongoose;

// ──────────────────────────────────────────────
// CAR MODEL
// ──────────────────────────────────────────────
const carSchema = new Schema({
  plateNumber: {
    type: String,
    required: [true, 'Plate number is required'],
    unique: true,
    uppercase: true,
    trim: true,
    index: true,
  },
  vehicleType: {
    type: String,
    enum: ['TWO_WHEELER', 'CAR', 'SUV', 'TRUCK', 'VAN'],
    default: 'CAR',
  },
  ownerName: { type: String, trim: true },
  ownerEmail: { type: String, lowercase: true, trim: true },
  ownerPhone: { type: String, trim: true },
  blacklistStatus: { type: Boolean, default: false },
  blacklistReason: { type: String },
  isVIP: { type: Boolean, default: false },
  totalVisits: { type: Number, default: 0 },
  totalSpent: { type: Number, default: 0 },
  lastSeen: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

carSchema.pre('save', function (next) { this.updatedAt = Date.now(); next(); });
carSchema.index({ blacklistStatus: 1 });
carSchema.index({ isVIP: 1 });

// ──────────────────────────────────────────────
// PARKING SLOT MODEL
// ──────────────────────────────────────────────
const parkingSlotSchema = new Schema({
  slotId: {
    type: String,
    required: true,
    unique: true,
    index: true,
    // Format: L1-A01, L2-B15, etc. (Level-Row+Number)
  },
  level: { type: Number, required: true, min: 1 },
  row: { type: String, required: true }, // A, B, C...
  number: { type: Number, required: true },
  coordinates: {
    x: { type: Number, required: true },
    y: { type: Number, required: true },
  },
  status: {
    type: String,
    enum: ['AVAILABLE', 'RESERVED', 'OCCUPIED', 'MAINTENANCE'],
    default: 'AVAILABLE',
    index: true,
  },
  slotType: {
    type: String,
    enum: ['STANDARD', 'VIP', 'HANDICAPPED', 'EV_CHARGING', 'OVERSIZED'],
    default: 'STANDARD',
  },
  vehiclePlate: { type: String, uppercase: true, sparse: true },
  sessionId: { type: String, sparse: true },
  reservedUntil: { type: Date }, // For time-based reservation
  lastUpdated: { type: Date, default: Date.now },
  nearEntrance: { type: Boolean, default: false },
  floor: { type: String }, // GROUND, BASEMENT, UPPER
});

parkingSlotSchema.pre('save', function (next) { this.lastUpdated = Date.now(); next(); });
parkingSlotSchema.index({ level: 1, status: 1 });
parkingSlotSchema.index({ slotType: 1, status: 1 });
parkingSlotSchema.index({ 'coordinates.x': 1, 'coordinates.y': 1 });

// ──────────────────────────────────────────────
// PARKING SESSION MODEL
// ──────────────────────────────────────────────
const parkingSessionSchema = new Schema({
  sessionId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  plateNumber: {
    type: String,
    required: true,
    uppercase: true,
    index: true,
  },
  slotId: { type: String, required: true },
  entryImageUrl: { type: String },
  exitImageUrl: { type: String },
  entryTime: { type: Date, required: true, default: Date.now },
  exitTime: { type: Date },
  duration: { type: Number }, // in minutes
  rateApplied: { type: Number }, // rate per hour at time of parking
  peakHourSurcharge: { type: Number, default: 0 },
  gracePeriodUsed: { type: Boolean, default: false },
  overstayPenalty: { type: Number, default: 0 },
  totalAmount: { type: Number },
  paymentStatus: {
    type: String,
    enum: ['PENDING', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'],
    default: 'PENDING',
    index: true,
  },
  sessionStatus: {
    type: String,
    enum: ['ACTIVE', 'COMPLETED', 'ABANDONED', 'OVERSTAY'],
    default: 'ACTIVE',
    index: true,
  },
  vehicleType: { type: String },
  entryGateId: { type: String },
  exitGateId: { type: String },
  ocrConfidence: { type: Number }, // OCR confidence score
  manuallyOverridden: { type: Boolean, default: false },
  overriddenBy: { type: String }, // admin ID
  notes: { type: String },
}, { timestamps: true });

parkingSessionSchema.index({ entryTime: -1 });
parkingSessionSchema.index({ sessionStatus: 1, paymentStatus: 1 });
parkingSessionSchema.index({ plateNumber: 1, sessionStatus: 1 });

// ──────────────────────────────────────────────
// PAYMENT MODEL
// ──────────────────────────────────────────────
const paymentSchema = new Schema({
  paymentId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  sessionId: {
    type: String,
    required: true,
    index: true,
  },
  plateNumber: { type: String, uppercase: true },
  stripePaymentIntentId: { type: String, unique: true, sparse: true },
  stripeCustomerId: { type: String },
  amount: { type: Number, required: true }, // in smallest currency unit (paise/cents)
  amountDisplay: { type: Number }, // human-readable
  currency: { type: String, default: 'inr' },
  status: {
    type: String,
    enum: ['CREATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REFUNDED', 'CANCELLED'],
    default: 'CREATED',
    index: true,
  },
  receiptUrl: { type: String },
  refundId: { type: String },
  refundAmount: { type: Number },
  refundReason: { type: String },
  paymentMethod: { type: String }, // card, upi, netbanking
  last4: { type: String },
  brand: { type: String },
  metadata: { type: Schema.Types.Mixed },
  webhookVerified: { type: Boolean, default: false },
}, { timestamps: true });

// ──────────────────────────────────────────────
// ADMIN USER MODEL
// ──────────────────────────────────────────────
const adminUserSchema = new Schema({
  adminId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    index: true,
  },
  passwordHash: { type: String, required: true },
  fullName: { type: String },
  role: {
    type: String,
    enum: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER'],
    default: 'OPERATOR',
  },
  isActive: { type: Boolean, default: true },
  lastLogin: { type: Date },
  loginAttempts: { type: Number, default: 0 },
  lockedUntil: { type: Date },
  permissions: [{ type: String }],
  refreshTokens: [{ token: String, expiresAt: Date }],
}, { timestamps: true });

// ──────────────────────────────────────────────
// ESP32 DEVICE MODEL
// ──────────────────────────────────────────────
const espDeviceSchema = new Schema({
  deviceId: { type: String, required: true, unique: true, index: true },
  deviceType: { type: String, enum: ['ENTRY_GATE', 'EXIT_GATE'], required: true },
  gateId: { type: String },
  level: { type: Number },
  apiKey: { type: String, required: true }, // hashed device API key
  isOnline: { type: Boolean, default: false },
  lastHeartbeat: { type: Date },
  firmwareVersion: { type: String },
  ipAddress: { type: String },
  totalScans: { type: Number, default: 0 },
  failedScans: { type: Number, default: 0 },
  location: { type: String },
}, { timestamps: true });

// ──────────────────────────────────────────────
// ANALYTICS SNAPSHOT MODEL (for fast queries)
// ──────────────────────────────────────────────
const analyticsSnapshotSchema = new Schema({
  date: { type: Date, required: true, index: true },
  period: { type: String, enum: ['HOURLY', 'DAILY', 'MONTHLY'], required: true },
  totalSessions: { type: Number, default: 0 },
  totalRevenue: { type: Number, default: 0 },
  avgDuration: { type: Number, default: 0 },
  peakOccupancy: { type: Number, default: 0 },
  peakOccupancyTime: { type: Date },
  avgOccupancyRate: { type: Number, default: 0 },
  paymentFailures: { type: Number, default: 0 },
  ocrFailures: { type: Number, default: 0 },
  slotUtilization: { type: Schema.Types.Mixed },
}, { timestamps: true });

analyticsSnapshotSchema.index({ date: -1, period: 1 });

// ──────────────────────────────────────────────
// EXPORTS
// ──────────────────────────────────────────────
const Car = mongoose.model('Car', carSchema);
const ParkingSlot = mongoose.model('ParkingSlot', parkingSlotSchema);
const ParkingSession = mongoose.model('ParkingSession', parkingSessionSchema);
const Payment = mongoose.model('Payment', paymentSchema);
const AdminUser = mongoose.model('AdminUser', adminUserSchema);
const ESPDevice = mongoose.model('ESPDevice', espDeviceSchema);
const AnalyticsSnapshot = mongoose.model('AnalyticsSnapshot', analyticsSnapshotSchema);

module.exports = { Car, ParkingSlot, ParkingSession, Payment, AdminUser, ESPDevice, AnalyticsSnapshot };
