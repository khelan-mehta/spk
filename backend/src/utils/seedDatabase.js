/**
 * DATABASE SEEDER
 * Creates:
 * - Default super admin
 * - 100 parking slots (2 levels, 50 each)
 * - Sample car records
 * - Sample ESP32 devices
 */

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

const { AdminUser, ParkingSlot, Car, ESPDevice } = require('../models');

const seed = async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/smart_parking');
  console.log('Connected to MongoDB');

  // Clear existing data
  await Promise.all([
    AdminUser.deleteMany({}),
    ParkingSlot.deleteMany({}),
    Car.deleteMany({}),
    ESPDevice.deleteMany({}),
  ]);
  console.log('Cleared existing data');

  // ── Create Super Admin ──
  const passwordHash = await bcrypt.hash('Admin@1234', 12);
  await AdminUser.create({
    adminId: `ADM-${uuidv4().substring(0, 8).toUpperCase()}`,
    email: 'admin@smartparking.com',
    passwordHash,
    fullName: 'System Administrator',
    role: 'SUPER_ADMIN',
    isActive: true,
  });
  console.log('✅ Admin created: admin@smartparking.com / Admin@1234');

  // ── Create Parking Slots (2 levels × 5 rows × 10 slots = 100 total) ──
  const slots = [];
  const slotTypes = ['STANDARD', 'STANDARD', 'STANDARD', 'STANDARD', 'VIP',
                     'STANDARD', 'HANDICAPPED', 'EV_CHARGING', 'STANDARD', 'STANDARD'];

  for (let level = 1; level <= 2; level++) {
    for (let rowIdx = 0; rowIdx < 5; rowIdx++) {
      const row = String.fromCharCode(65 + rowIdx); // A, B, C, D, E
      for (let num = 1; num <= 10; num++) {
        const slotId = `L${level}-${row}${String(num).padStart(2, '0')}`;
        slots.push({
          slotId,
          level,
          row,
          number: num,
          coordinates: { x: (rowIdx * 60) + 30, y: ((num - 1) * 40) + 20 },
          status: 'AVAILABLE',
          slotType: slotTypes[num - 1],
          nearEntrance: num <= 2 && rowIdx === 0,
          floor: level === 1 ? 'GROUND' : 'UPPER',
        });
      }
    }
  }

  await ParkingSlot.insertMany(slots);
  console.log(`✅ Created ${slots.length} parking slots across 2 levels`);

  // ── Create Sample Cars ──
  const sampleCars = [
    { plateNumber: 'MH12AB1234', vehicleType: 'CAR', ownerName: 'Rahul Sharma', totalVisits: 15, totalSpent: 750 },
    { plateNumber: 'GJ01CD5678', vehicleType: 'SUV', ownerName: 'Priya Patel', isVIP: true, totalVisits: 32, totalSpent: 2400 },
    { plateNumber: 'KA09EF9012', vehicleType: 'TWO_WHEELER', ownerName: 'Arjun Kumar', totalVisits: 8, totalSpent: 200 },
    { plateNumber: 'DL8CAB3456', vehicleType: 'CAR', ownerName: 'Neha Gupta', totalVisits: 5, totalSpent: 350 },
    { plateNumber: 'TN22GH7890', vehicleType: 'TRUCK', ownerName: 'Vijay Logistics', totalVisits: 2, totalSpent: 800 },
    { plateNumber: 'MH14XX0001', vehicleType: 'CAR', ownerName: 'Test Blacklisted', blacklistStatus: true, blacklistReason: 'Payment fraud' },
  ];

  await Car.insertMany(sampleCars.map(c => ({ ...c, createdAt: new Date() })));
  console.log('✅ Created sample car records');

  // ── Create ESP32 Devices ──
  // Fixed keys for dev/testing – replace with uuidv4() in production
  const rawKey1 = 'entry-api-key-smartpark-001';
  const rawKey2 = 'exit-api-key-smartpark-002';
  const hash1 = await bcrypt.hash(rawKey1, 10);
  const hash2 = await bcrypt.hash(rawKey2, 10);

  await ESPDevice.insertMany([
    {
      deviceId: 'ESP-ENTRY-001',
      deviceType: 'ENTRY_GATE',
      gateId: 'GATE-ENTRY-1',
      level: 1,
      apiKey: hash1,
      location: 'Main Entry Gate',
      firmwareVersion: '1.0.0',
    },
    {
      deviceId: 'ESP-EXIT-001',
      deviceType: 'EXIT_GATE',
      gateId: 'GATE-EXIT-1',
      level: 1,
      apiKey: hash2,
      location: 'Main Exit Gate',
      firmwareVersion: '1.0.0',
    },
  ]);

  console.log('\n========================================');
  console.log('✅ ESP32 Devices Created:');
  console.log(`  Entry Device ID: ESP-ENTRY-001`);
  console.log(`  Entry API Key: ${rawKey1}`);
  console.log(`  Exit Device ID: ESP-EXIT-001`);
  console.log(`  Exit API Key: ${rawKey2}`);
  console.log('  ⚠️  Store these keys securely on your ESP32!');
  console.log('========================================\n');

  await mongoose.disconnect();
  console.log('✅ Database seeded successfully!');
  process.exit(0);
};

seed().catch(err => {
  console.error('Seed error:', err);
  process.exit(1);
});
