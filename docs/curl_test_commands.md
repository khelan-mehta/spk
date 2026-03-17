# Curl Commands to Test the Server

Base URL: `http://localhost:3000`

---

## Credentials & Device Info

### Admin Login
- **Email:** `admin@smartparking.com`
- **Password:** `Admin@1234`

### ESP32 Devices

| Device | Device ID | API Key | Gate | Location |
|--------|-----------|---------|------|----------|
| Entry Gate | `ESP-ENTRY-001` | `entry-api-key-smartpark-001` | GATE-ENTRY-1 | Main Entry Gate |
| Exit Gate | `ESP-EXIT-001` | `exit-api-key-smartpark-002` | GATE-EXIT-1 | Main Exit Gate |

### Sample Plate Numbers (seeded)
`MH12AB1234`, `GJ01CD5678`, `KA09EF9012`, `DL8CAB3456`, `TN22GH7890`, `MH14XX0001` (blacklisted)

---

## Auth

### 1. Health Check

```bash
curl http://localhost:3000/health
```

### 2. Admin Login (get JWT token)

```bash
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email": "admin@smartparking.com", "password": "Admin@1234"}'
```

### 3. Get Current Admin Profile

```bash
curl http://localhost:3000/api/auth/me \
  -H "Authorization: Bearer <TOKEN>"
```

### 4. Change Admin Password

```bash
curl -X POST http://localhost:3000/api/auth/change-password \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <TOKEN>" \
  -d '{"currentPassword": "Admin@1234", "newPassword": "NewPass@5678"}'
```

---

## Parking

### 5. Get Parking Grid

```bash
curl http://localhost:3000/api/parking/grid
```

### 6. Get Parking Slots (filtered)

```bash
curl "http://localhost:3000/api/parking/slots?status=AVAILABLE&level=1&page=1&limit=10"
```

### 7. Get Parking Occupancy

```bash
curl http://localhost:3000/api/parking/occupancy
```

### 8. Manual Override Slot Status (admin)

```bash
curl -X PUT http://localhost:3000/api/parking/manual-override \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <TOKEN>" \
  -d '{"slotId": "L1-A01", "status": "MAINTENANCE", "reason": "Cleaning"}'
```

---

## Entry Gate (ESP32)

### 9. Manual Entry

```bash
curl -X POST http://localhost:3000/api/entry/manual-entry \
  -H "Content-Type: application/json" \
  -H "x-device-id: ESP-ENTRY-001" \
  -H "x-device-api-key: entry-api-key-smartpark-001" \
  -d '{"plateNumber": "MH12AB1234", "vehicleType": "CAR"}'
```

### 10. Upload Entry Image (OCR)

```bash
curl -X POST http://localhost:3000/api/entry/upload-image \
  -H "x-device-id: ESP-ENTRY-001" \
  -H "x-device-api-key: entry-api-key-smartpark-001" \
  -F "image=@/path/to/plate-photo.jpg"
```

### 11. Confirm Slot Assignment

```bash
curl -X POST http://localhost:3000/api/entry/confirm-slot \
  -H "Content-Type: application/json" \
  -H "x-device-id: ESP-ENTRY-001" \
  -H "x-device-api-key: entry-api-key-smartpark-001" \
  -d '{"sessionId": "<SESSION_ID>", "plateNumber": "MH12AB1234"}'
```

### 12. Device Heartbeat

```bash
curl -X POST http://localhost:3000/api/entry/heartbeat \
  -H "x-device-id: ESP-ENTRY-001" \
  -H "x-device-api-key: entry-api-key-smartpark-001"
```

---

## Exit Gate (ESP32)

### 13. Manual Scan at Exit

```bash
curl -X POST http://localhost:3000/api/exit/manual-scan \
  -H "Content-Type: application/json" \
  -H "x-device-id: ESP-EXIT-001" \
  -H "x-device-api-key: exit-api-key-smartpark-002" \
  -d '{"plateNumber": "MH12AB1234"}'
```

### 14. Calculate Fee

```bash
curl -X POST http://localhost:3000/api/exit/calculate-fee \
  -H "Content-Type: application/json" \
  -d '{"sessionId": "<SESSION_ID>"}'
```

### 15. Confirm Exit

```bash
curl -X POST http://localhost:3000/api/exit/confirm-exit \
  -H "Content-Type: application/json" \
  -H "x-device-id: ESP-EXIT-001" \
  -H "x-device-api-key: exit-api-key-smartpark-002" \
  -d '{"sessionId": "<SESSION_ID>"}'
```

---

## Sessions

### 16. Get Active Sessions

```bash
curl "http://localhost:3000/api/sessions/active?page=1&limit=20" \
  -H "Authorization: Bearer <TOKEN>"
```

### 17. Get Session History

```bash
curl "http://localhost:3000/api/sessions/history?page=1&limit=20&startDate=2026-03-01&endDate=2026-03-09" \
  -H "Authorization: Bearer <TOKEN>"
```

### 18. Get Session by ID

```bash
curl http://localhost:3000/api/sessions/<SESSION_ID> \
  -H "Authorization: Bearer <TOKEN>"
```

---

## Admin & Analytics

### 19. Get Analytics Dashboard

```bash
curl http://localhost:3000/api/admin/analytics \
  -H "Authorization: Bearer <TOKEN>"
```

### 20. Get Revenue Report

```bash
curl "http://localhost:3000/api/admin/revenue-report?period=daily&startDate=2026-03-01&endDate=2026-03-09" \
  -H "Authorization: Bearer <TOKEN>"
```

### 21. Get Occupancy Rate

```bash
curl http://localhost:3000/api/admin/occupancy-rate \
  -H "Authorization: Bearer <TOKEN>"
```

### 22. List Cars

```bash
curl "http://localhost:3000/api/admin/cars?page=1&limit=20" \
  -H "Authorization: Bearer <TOKEN>"
```

### 23. Blacklist a Car

```bash
curl -X PUT http://localhost:3000/api/admin/cars/MH12AB1234/blacklist \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <TOKEN>" \
  -d '{"blacklistStatus": true, "blacklistReason": "Repeated violations"}'
```

### 24. List Registered Devices

```bash
curl http://localhost:3000/api/admin/devices \
  -H "Authorization: Bearer <TOKEN>"
```

### 25. Get Peak Hours Analytics

```bash
curl http://localhost:3000/api/analytics/peak-hours \
  -H "Authorization: Bearer <TOKEN>"
```
