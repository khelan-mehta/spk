# ESP32 Hardware Integration Guide
## Smart Parking System — Step-by-Step Setup

---

## 1. Hardware Required (Per Gate Unit)

| Component | Model | Quantity | Approx Cost |
|---|---|---|---|
| ESP32-CAM | AI-Thinker (OV2640) | 1 | ₹450 |
| Servo Motor | MG996R (heavy duty) | 1 | ₹250 |
| Ultrasonic Sensor | HC-SR04 | 1 | ₹40 |
| I2C LCD Display | 16x2 with PCF8574 | 1 | ₹120 |
| FTDI USB-Serial | FT232RL | 1 (shared) | ₹200 |
| 5V/3A Power Supply | DC adapter | 1 | ₹200 |
| Logic Level Converter | 4-channel bidirectional | 1 | ₹60 |
| Jumper Wires | M-M, M-F, F-F | set | ₹50 |
| Breadboard | 830-point | 1 | ₹80 |
| **Total Per Gate** | | | **~₹1,450** |

You need **2 units minimum** — one ENTRY gate, one EXIT gate.

---

## 2. Complete Wiring Connections

### ESP32-CAM → Servo Motor (SG90/MG996R)
```
ESP32-CAM GPIO12  →  Servo Signal (Orange/Yellow wire)
5V (external)     →  Servo VCC (Red wire)
GND               →  Servo GND (Brown/Black wire)

⚠️ Never power servo from ESP32's 3.3V — use external 5V.
```

### ESP32-CAM → HC-SR04 (via Logic Level Converter)
```
HC-SR04 VCC   →  5V
HC-SR04 GND   →  GND
HC-SR04 Trig  →  Level Converter HV1 → LV1 → ESP32 GPIO13
HC-SR04 Echo  →  Level Converter HV2 → LV2 → ESP32 GPIO15
Level HV      →  5V
Level LV      →  3.3V (ESP32)
```

### ESP32-CAM → I2C LCD (16x2)
```
LCD VCC  →  5V
LCD GND  →  GND
LCD SDA  →  ESP32 GPIO14
LCD SCL  →  ESP32 GPIO2

Note: ESP32-CAM's default I2C pins conflict with camera.
Use GPIO14/2 as software I2C with Wire.begin(14, 2).
```

### FTDI Programmer (for flashing only — remove after deployment)
```
FTDI TX   →  ESP32-CAM U0R (GPIO3)
FTDI RX   →  ESP32-CAM U0T (GPIO1)
FTDI GND  →  ESP32-CAM GND
FTDI 3.3V →  ESP32-CAM 3.3V

To enter flash mode: Hold GPIO0 to GND, press RESET, release GPIO0
```

---

## 3. Arduino IDE Setup

### Step 3.1 — Install Arduino IDE
Download Arduino IDE 2.x from https://www.arduino.cc/en/software

### Step 3.2 — Add ESP32 Board Package
1. Open Arduino IDE
2. Go to **File → Preferences**
3. In "Additional Board Manager URLs" add:
   ```
   https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
   ```
4. Go to **Tools → Board → Boards Manager**
5. Search "esp32" and install **esp32 by Espressif Systems** (version 2.x)

### Step 3.3 — Select Board
Go to **Tools → Board → ESP32 Arduino → AI Thinker ESP32-CAM**

### Step 3.4 — Configure Settings
```
Board:       AI Thinker ESP32-CAM
Upload Speed: 115200
Flash Mode:  DIO
Partition:   Huge APP (3MB No OTA/1MB SPIFFS)
```

### Step 3.5 — Install Required Libraries
Go to **Tools → Manage Libraries** and install:

| Library | Version | Author |
|---|---|---|
| ArduinoJson | 6.x | Benoit Blanchon |
| ESP32Servo | latest | Kevin Harrington |
| LiquidCrystal_I2C | 1.1.2 | Frank de Brabander |

The camera driver is built into the ESP32 board package — no separate install needed.

---

## 4. Backend Setup (Required Before Flashing)

### Step 4.1 — Install dependencies
```bash
cd smart-parking-system
npm install
cd backend
npm install
```

### Step 4.2 — Setup environment
```bash
cp .env.example .env
# Edit .env with your MongoDB URI, Stripe keys, Plate Recognizer API key
```

### Step 4.3 — Start MongoDB
```bash
# If using local MongoDB:
mongod --dbpath /data/db

# Or use MongoDB Atlas (set MONGODB_URI in .env)
```

### Step 4.4 — Seed the database
```bash
cd backend
npm run seed
```
This creates:
- Admin account: admin@smartparking.com / Admin@1234
- 100 parking slots (2 levels)
- **Entry device credentials** (save the rawApiKey!)
- **Exit device credentials** (save the rawApiKey!)

### Step 4.5 — Start the backend server
```bash
npm run dev
# Server starts at http://localhost:5000
# Find your PC's local IP: ip addr | grep 192.168
```

---

## 5. Firmware Configuration & Flashing

### Step 5.1 — Open firmware
1. Open Arduino IDE
2. File → Open → navigate to `firmware/smart_parking_esp32/smart_parking_esp32.ino`

### Step 5.2 — Edit configuration at top of file
```cpp
// ── YOUR WIFI ──
#define WIFI_SSID           "YOUR_WIFI_SSID"
#define WIFI_PASSWORD       "YOUR_WIFI_PASSWORD"

// ── YOUR SERVER IP (find with: ipconfig on Windows / ip addr on Linux) ──
#define SERVER_BASE_URL     "http://192.168.1.100:5000"

// ── FROM DATABASE SEED OUTPUT (ENTRY gate) ──
#define DEVICE_ID           "ESP-ENTRY-001"
#define DEVICE_API_KEY      "paste-rawApiKey-here"
#define DEVICE_TYPE         "ENTRY"
```

For the EXIT gate, create a second copy and use:
```cpp
#define DEVICE_ID           "ESP-EXIT-001"
#define DEVICE_API_KEY      "paste-exit-rawApiKey-here"
#define DEVICE_TYPE         "EXIT"
```

### Step 5.3 — Flash Entry Gate
1. Connect FTDI programmer (see wiring above)
2. Hold GPIO0 to GND on ESP32-CAM
3. Press RESET button
4. Release GPIO0 (now in bootloader mode)
5. Select correct COM port in Arduino IDE
6. Click Upload (→)
7. Wait for "Done uploading"
8. Press RESET to boot normally

### Step 5.4 — Flash Exit Gate
Repeat with the EXIT gate configuration.

---

## 6. Plate Recognizer API Setup

1. Register at **https://platerecognizer.com**
2. Free tier: 2500 API calls/month
3. Copy your API token
4. Add to `.env`:
   ```
   PLATE_RECOGNIZER_API_KEY=your_token_here
   ```

**Alternative (free, self-hosted): OpenALPR**
```bash
# If you want fully offline OCR
docker run -it openalpr/openalpr
```
Modify `plateRecognition.service.js` to call local OpenALPR endpoint instead.

---

## 7. Stripe Payment Setup

1. Create account at **https://stripe.com**
2. Go to Developers → API Keys
3. Copy Secret Key and Publishable Key
4. Add to `.env`:
   ```
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_PUBLISHABLE_KEY=pk_test_...
   ```
5. For webhooks (local testing):
   ```bash
   npm install -g stripe
   stripe listen --forward-to localhost:5000/api/payment/webhook
   # Copy the webhook signing secret shown
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```

---

## 8. Frontend Setup & Launch

```bash
cd frontend
npm install
```

Create `.env` file:
```
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_your_key
VITE_API_URL=http://localhost:5000
```

Start frontend:
```bash
npm run dev
# Opens at http://localhost:5173
```

Login with:
- Email: admin@smartparking.com
- Password: Admin@1234

---

## 9. End-to-End System Test

### Test Entry Flow:
1. Open Serial Monitor (115200 baud) on Entry ESP32
2. Hold an object within 80cm of HC-SR04
3. Watch Serial Monitor:
   ```
   [ENTRY] Vehicle detected!
   [CAMERA] Captured 45234 bytes (640x480)
   [SUCCESS] Plate: MH12AB1234 | Slot: L1-A01 | Confidence: 87%
   [GATE] Opening...
   ```
4. Check frontend dashboard — occupancy should update instantly
5. Check Active Sessions page — new session should appear

### Test Exit Flow:
1. On exit ESP32, trigger HC-SR04
2. System scans plate, finds active session, calculates fee
3. LCD shows fee amount
4. Pay via Stripe test card: `4242 4242 4242 4242`
5. Gate opens, slot freed

### Stripe Test Cards:
```
Successful payment:  4242 4242 4242 4242
Declined:            4000 0000 0000 9995
Insufficient funds:  4000 0000 0000 9995
```

---

## 10. Deployment to Production

### Backend (Render.com / Railway / VPS):
```bash
# Build and push to GitHub
git init && git add . && git commit -m "initial"

# On Render.com:
# New Web Service → Connect GitHub repo
# Build Command: cd backend && npm install
# Start Command: cd backend && npm start
# Add environment variables in dashboard
```

### Frontend (Vercel):
```bash
cd frontend
npm run build
# Deploy dist/ folder to Vercel or Netlify
# Set VITE_STRIPE_PUBLISHABLE_KEY in Vercel env vars
```

### Database (MongoDB Atlas):
1. Create free cluster at mongodb.com/atlas
2. Get connection string
3. Update MONGODB_URI_PROD in backend .env

### Update ESP32 for Production:
```cpp
// Change to your production server URL
#define SERVER_BASE_URL "https://your-api.onrender.com"
```
Flash both ESP32 devices with the production URL.

---

## 11. Troubleshooting

| Problem | Solution |
|---|---|
| Camera not initializing | Check PSRAM — ESP32-CAM needs OV2640 with PSRAM |
| WiFi not connecting | Verify SSID/password, 2.4GHz only (not 5GHz) |
| Gate servo not moving | External 5V power required, not ESP32's pin |
| LCD not showing | Check I2C address (0x27 or 0x3F), run I2C scanner |
| HTTP 401 from server | API key mismatch — re-seed and copy key exactly |
| HTTP 404 on routes | Backend not running, or wrong SERVER_BASE_URL |
| OCR confidence < 60% | Improve lighting, camera angle (15-30° from horizontal) |
| HC-SR04 always false | Logic level converter required for 5V sensor on 3.3V ESP32 |
| Gate closes too fast | Change `GATE_OPEN_DURATION_MS` value |
| Watchdog reboot loop | Network issue causing HTTP timeout — check server reachability |

---

## 12. Camera Placement Guidelines

```
Optimal License Plate Camera Angle:
────────────────────────────────────
        [CAMERA]
           │ 
           │ 15-30°
           │╲
           │  ╲
──────────────────── Ground level
   ←──── 2-4 meters ────→
              [LICENSE PLATE]

- Height: 0.8m - 1.2m from ground
- Angle: 15-30° downward tilt
- Distance: 2-4 meters from vehicle
- Lighting: Add IR LED strip for night operation
- Lens: C/CS mount with variable focus for clarity
```

---

*Guide version 1.0.0 | SmartPark System*
