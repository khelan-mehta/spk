/**
 * ================================================================
 * SMART PARKING SYSTEM — ESP32 FIRMWARE
 * ================================================================
 * 
 * Target Hardware:
 *   - ESP32-CAM (AI Thinker module) — Entry/Exit Gate
 *   - OV2640 Camera
 *   - SG90 Servo Motor (Gate)
 *   - HC-SR04 Ultrasonic Sensor (Vehicle Presence)
 *   - I2C LCD 16x2 (Status Display)
 * 
 * Libraries Required (install via Arduino Library Manager):
 *   - ESP32 Arduino Core 2.x
 *   - ArduinoJson 6.x
 *   - ESP32Servo
 *   - LiquidCrystal_I2C
 *   - esp32cam (esp32-camera driver)
 * 
 * ================================================================
 */

#include "esp_camera.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <ESP32Servo.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>        // NVS for persistent storage
#include "esp_task_wdt.h"       // Watchdog timer

// ─────────────────────────────────────────────
// CONFIGURATION — Edit these before flashing
// ─────────────────────────────────────────────

// WiFi Credentials
#define WIFI_SSID           "Chaklu 5G"
#define WIFI_PASSWORD       "Jorukagulam69"

// Backend Server
#define SERVER_BASE_URL     "http://192.168.1.8:5000"  // Change to your server IP
#define API_ENTRY_UPLOAD    "/api/entry/upload-image"
#define API_ENTRY_CONFIRM   "/api/entry/confirm-slot"
#define API_EXIT_SCAN       "/api/exit/scan-plate"
#define API_EXIT_CONFIRM    "/api/exit/confirm-exit"
#define API_HEARTBEAT       "/api/entry/heartbeat"

// Device Credentials (from backend /api/admin/devices POST)
#define DEVICE_ID           "ESP-ENTRY-001"
#define DEVICE_API_KEY      "your-raw-api-key-from-seed"

// Device Type: "ENTRY" or "EXIT"
#define DEVICE_TYPE         "ENTRY"

// Hardware Pins (AI-Thinker ESP32-CAM)
#define SERVO_PIN           12    // GPIO12 — Gate servo
#define TRIG_PIN            13    // HC-SR04 Trigger
#define ECHO_PIN            15    // HC-SR04 Echo
#define STATUS_LED_PIN      33    // Onboard LED
#define LCD_SDA             14    // I2C SDA
#define LCD_SCL             2     // I2C SCL (avoid GPIO0/boot)

// Timing
#define WIFI_TIMEOUT_MS         15000
#define HTTP_TIMEOUT_MS         10000
#define GATE_OPEN_DURATION_MS   5000
#define VEHICLE_DETECT_DIST_CM  80
#define HEARTBEAT_INTERVAL_MS   60000  // 1 minute
#define RETRY_DELAY_MS          3000
#define MAX_RETRIES             3
#define WATCHDOG_TIMEOUT_S      30

// Servo Positions
#define GATE_CLOSED_ANGLE   0
#define GATE_OPEN_ANGLE     90

// ─────────────────────────────────────────────
// CAMERA CONFIGURATION (AI-Thinker ESP32-CAM)
// ─────────────────────────────────────────────
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22

// ─────────────────────────────────────────────
// GLOBAL OBJECTS
// ─────────────────────────────────────────────
Servo gateServo;
LiquidCrystal_I2C lcd(0x27, 16, 2);
Preferences prefs;

// State Variables
bool gateIsOpen = false;
bool vehiclePresent = false;
unsigned long lastHeartbeatTime = 0;
unsigned long gateOpenedAt = 0;
String currentSessionId = "";
String currentSlotId = "";

// ─────────────────────────────────────────────
// FORWARD DECLARATIONS
// ─────────────────────────────────────────────
bool initCamera();
bool connectWiFi();
bool detectVehicle();
bool captureAndUpload();
bool confirmGateOpened(String sessionId);
void openGate();
void closeGate();
void displayLCD(String line1, String line2 = "");
void blinkLED(int times, int delayMs = 200);
void sendHeartbeat();
void handleFailure(String reason);

// ─────────────────────────────────────────────
// SETUP
// ─────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  Serial.println("\n\n=== SmartPark ESP32 Firmware v1.0.0 ===");
  Serial.println("Device Type: " DEVICE_TYPE);
  Serial.println("Device ID: " DEVICE_ID);

  // Watchdog timer — reboot if stuck for 30s
  esp_task_wdt_init(WATCHDOG_TIMEOUT_S, true);
  esp_task_wdt_add(NULL);

  // Pin setup
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, LOW);

  // Servo setup
  gateServo.attach(SERVO_PIN);
  gateServo.write(GATE_CLOSED_ANGLE);
  Serial.println("Gate closed (servo initialized)");

  // LCD setup (I2C)
  Wire.begin(LCD_SDA, LCD_SCL);
  lcd.init();
  lcd.backlight();
  displayLCD("SmartPark", "Initializing...");

  // Initialize NVS
  prefs.begin("smartpark", false);

  // Initialize camera
  displayLCD("SmartPark", "Init Camera...");
  if (!initCamera()) {
    Serial.println("[ERROR] Camera initialization failed!");
    displayLCD("CAMERA ERROR", "Restarting...");
    blinkLED(10, 100);
    delay(3000);
    ESP.restart();
  }
  Serial.println("[OK] Camera initialized");

  // Connect to WiFi
  displayLCD("SmartPark", "Connecting WiFi");
  if (!connectWiFi()) {
    Serial.println("[ERROR] WiFi connection failed!");
    displayLCD("WIFI FAILED", "Check Config");
    blinkLED(5, 500);
    // Continue in offline mode — queue scans (not implemented in this version)
    delay(5000);
    ESP.restart();
  }

  displayLCD("SmartPark", "Ready!");
  blinkLED(3, 300);
  Serial.println("\n[READY] System initialized and waiting for vehicles...");
}

// ─────────────────────────────────────────────
// MAIN LOOP
// ─────────────────────────────────────────────
void loop() {
  esp_task_wdt_reset(); // Feed watchdog

  // Periodic heartbeat
  if (millis() - lastHeartbeatTime > HEARTBEAT_INTERVAL_MS) {
    sendHeartbeat();
    lastHeartbeatTime = millis();
  }

  // Auto-close gate if still open
  if (gateIsOpen && (millis() - gateOpenedAt > GATE_OPEN_DURATION_MS)) {
    Serial.println("[GATE] Auto-closing gate after timeout");
    closeGate();
  }

#if defined(DEVICE_TYPE) && DEVICE_TYPE == "ENTRY"
  handleEntryLogic();
#else
  handleExitLogic();
#endif

  delay(500);
}

// ─────────────────────────────────────────────
// ENTRY GATE LOGIC
// ─────────────────────────────────────────────
void handleEntryLogic() {
  if (gateIsOpen) return; // Don't scan while gate is open

  bool vehicle = detectVehicle();

  if (vehicle && !vehiclePresent) {
    // New vehicle just arrived
    vehiclePresent = true;
    Serial.println("[ENTRY] Vehicle detected!");
    displayLCD("Vehicle Detected", "Please wait...");
    blinkLED(2, 100);

    delay(1500); // Allow vehicle to stop fully

    // Attempt scan with retry
    bool success = false;
    for (int attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      Serial.printf("[ENTRY] Scan attempt %d/%d\n", attempt, MAX_RETRIES);
      displayLCD("Scanning Plate", "Attempt " + String(attempt) + "/" + String(MAX_RETRIES));

      success = captureAndUpload();
      if (success) break;

      if (attempt < MAX_RETRIES) {
        displayLCD("Retrying...", String(MAX_RETRIES - attempt) + " left");
        delay(RETRY_DELAY_MS);
      }
    }

    if (!success) {
      handleFailure("Plate recognition failed after " + String(MAX_RETRIES) + " attempts");
      vehiclePresent = false;
    }

  } else if (!vehicle && vehiclePresent) {
    vehiclePresent = false;
    Serial.println("[ENTRY] Vehicle cleared zone");
    if (!gateIsOpen) displayLCD("SmartPark", "Ready!");
  }
}

// ─────────────────────────────────────────────
// EXIT GATE LOGIC
// ─────────────────────────────────────────────
void handleExitLogic() {
  if (gateIsOpen) return;

  bool vehicle = detectVehicle();

  if (vehicle && !vehiclePresent) {
    vehiclePresent = true;
    Serial.println("[EXIT] Vehicle at exit detected!");
    displayLCD("Scanning...", "Please wait");

    bool success = false;
    for (int attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      success = captureAndScanExit();
      if (success) break;
      delay(RETRY_DELAY_MS);
    }

    if (!success) {
      handleFailure("Exit scan failed");
      vehiclePresent = false;
    }
  } else if (!vehicle && vehiclePresent) {
    vehiclePresent = false;
    if (!gateIsOpen) displayLCD("SmartPark", "Exit Ready");
  }
}

// ─────────────────────────────────────────────
// CAPTURE IMAGE AND UPLOAD TO BACKEND (ENTRY)
// ─────────────────────────────────────────────
bool captureAndUpload() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[ERROR] WiFi not connected");
    connectWiFi();
    return false;
  }

  // Capture frame
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) {
    Serial.println("[ERROR] Camera capture failed");
    return false;
  }

  Serial.printf("[CAMERA] Captured %d bytes (%dx%d)\n", fb->len, fb->width, fb->height);

  // Build multipart form-data
  HTTPClient http;
  String url = String(SERVER_BASE_URL) + API_ENTRY_UPLOAD;

  http.begin(url);
  http.setTimeout(HTTP_TIMEOUT_MS);

  // Set device credentials headers
  http.addHeader("X-Device-ID", DEVICE_ID);
  http.addHeader("X-Device-API-Key", DEVICE_API_KEY);

  // Build boundary
  String boundary = "ESP32Boundary" + String(millis());
  String contentType = "multipart/form-data; boundary=" + boundary;
  http.addHeader("Content-Type", contentType);

  // Build body
  String bodyStart = "--" + boundary + "\r\n"
                   "Content-Disposition: form-data; name=\"image\"; filename=\"plate.jpg\"\r\n"
                   "Content-Type: image/jpeg\r\n\r\n";
  String bodyEnd = "\r\n--" + boundary + "--\r\n";

  // Combine into uint8_t buffer
  size_t totalLen = bodyStart.length() + fb->len + bodyEnd.length();
  uint8_t *body = (uint8_t*)malloc(totalLen);
  if (!body) {
    esp_camera_fb_return(fb);
    Serial.println("[ERROR] Memory allocation failed");
    return false;
  }

  memcpy(body, bodyStart.c_str(), bodyStart.length());
  memcpy(body + bodyStart.length(), fb->buf, fb->len);
  memcpy(body + bodyStart.length() + fb->len, bodyEnd.c_str(), bodyEnd.length());

  esp_camera_fb_return(fb); // Return frame buffer ASAP

  int httpCode = http.POST(body, totalLen);
  free(body);

  String response = http.getString();
  http.end();

  if (httpCode != 201) {
    Serial.printf("[ERROR] HTTP %d: %s\n", httpCode, response.c_str());

    // Handle blacklisted vehicle
    if (httpCode == 403) {
      displayLCD("ACCESS DENIED", "Vehicle Blocked");
      blinkLED(6, 200);
      delay(4000);
    }
    // Handle full capacity
    else if (httpCode == 503) {
      displayLCD("PARKING FULL", "Sorry!");
      delay(4000);
    }
    return false;
  }

  // Parse JSON response
  StaticJsonDocument<512> doc;
  DeserializationError err = deserializeJson(doc, response);

  if (err || !doc["success"]) {
    Serial.println("[ERROR] JSON parse error or success=false");
    return false;
  }

  const char* sessionId = doc["data"]["sessionId"];
  const char* slotId = doc["data"]["slotId"];
  const char* plate = doc["data"]["plateNumber"];
  int level = doc["data"]["level"];
  const char* directions = doc["data"]["directions"];
  int confidence = doc["data"]["ocrConfidence"];

  currentSessionId = String(sessionId);
  currentSlotId = String(slotId);

  Serial.printf("[SUCCESS] Plate: %s | Slot: %s | Confidence: %d%%\n", plate, slotId, confidence);

  // Display on LCD
  displayLCD("SLOT: " + currentSlotId, String(plate));
  delay(500);
  displayLCD(directions, "OCR: " + String(confidence) + "%");

  // Open gate
  openGate();

  // Confirm slot occupied after gate opens
  delay(1000);
  confirmGateOpened(currentSessionId);

  return true;
}

// ─────────────────────────────────────────────
// EXIT GATE SCAN
// ─────────────────────────────────────────────
bool captureAndScanExit() {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) return false;

  HTTPClient http;
  String url = String(SERVER_BASE_URL) + API_EXIT_SCAN;

  http.begin(url);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.addHeader("X-Device-ID", DEVICE_ID);
  http.addHeader("X-Device-API-Key", DEVICE_API_KEY);

  String boundary = "ESP32Exit" + String(millis());
  http.addHeader("Content-Type", "multipart/form-data; boundary=" + boundary);

  String bodyStart = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"image\"; filename=\"plate.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n";
  String bodyEnd = "\r\n--" + boundary + "--\r\n";

  size_t totalLen = bodyStart.length() + fb->len + bodyEnd.length();
  uint8_t *body = (uint8_t*)malloc(totalLen);
  if (!body) { esp_camera_fb_return(fb); return false; }

  memcpy(body, bodyStart.c_str(), bodyStart.length());
  memcpy(body + bodyStart.length(), fb->buf, fb->len);
  memcpy(body + bodyStart.length() + fb->len, bodyEnd.c_str(), bodyEnd.length());
  esp_camera_fb_return(fb);

  int httpCode = http.POST(body, totalLen);
  free(body);
  String response = http.getString();
  http.end();

  if (httpCode != 200) {
    Serial.printf("[EXIT ERROR] HTTP %d\n", httpCode);

    if (httpCode == 404) {
      displayLCD("NO ACTIVE", "SESSION FOUND");
    } else if (httpCode == 402) {
      // Payment required — show QR / payment URL
      displayLCD("PAYMENT REQD", "See Display");
    }
    delay(3000);
    return false;
  }

  StaticJsonDocument<512> doc;
  deserializeJson(doc, response);

  String sessionId = doc["data"]["sessionId"].as<String>();
  String plate = doc["data"]["plateNumber"].as<String>();
  int totalFee = doc["data"]["feeBreakdown"]["totalAmount"];

  currentSessionId = sessionId;

  Serial.printf("[EXIT] Session: %s | Plate: %s | Fee: Rs.%d\n", sessionId.c_str(), plate.c_str(), totalFee);

  if (totalFee == 0) {
    // Grace period — open gate immediately
    displayLCD("FREE EXIT", plate);
    openGate();

    // Confirm exit
    confirmExit(sessionId);
  } else {
    displayLCD("FEE: Rs." + String(totalFee), "PAY TO EXIT");
    // Poll for payment confirmation (polling loop)
    waitForPaymentAndOpen(sessionId);
  }

  return true;
}

// ─────────────────────────────────────────────
// POLL FOR PAYMENT THEN OPEN GATE
// ─────────────────────────────────────────────
void waitForPaymentAndOpen(String sessionId) {
  Serial.println("[EXIT] Waiting for payment confirmation...");
  unsigned long startWait = millis();
  const unsigned long PAYMENT_TIMEOUT = 120000; // 2 minutes

  while (millis() - startWait < PAYMENT_TIMEOUT) {
    esp_task_wdt_reset();

    HTTPClient http;
    http.begin(String(SERVER_BASE_URL) + "/api/payment/status/" + sessionId);
    http.addHeader("X-Device-ID", DEVICE_ID);
    http.addHeader("X-Device-API-Key", DEVICE_API_KEY);
    http.setTimeout(5000);

    int code = http.GET();
    String resp = http.getString();
    http.end();

    if (code == 200) {
      StaticJsonDocument<256> doc;
      deserializeJson(doc, resp);
      String payStatus = doc["data"]["paymentStatus"].as<String>();

      if (payStatus == "PAID" || payStatus == "WAIVED") {
        Serial.println("[EXIT] Payment confirmed! Opening gate.");
        displayLCD("PAYMENT DONE!", "Gate Opening...");
        openGate();
        confirmExit(sessionId);
        return;
      } else if (payStatus == "FAILED") {
        displayLCD("PAYMENT FAILED", "Try Again");
        delay(4000);
        return;
      }
    }

    // Show waiting animation
    int secondsLeft = (PAYMENT_TIMEOUT - (millis() - startWait)) / 1000;
    displayLCD("Waiting " + String(secondsLeft) + "s", "Scan QR to Pay");
    delay(3000);
  }

  displayLCD("TIMEOUT", "Call Operator");
  Serial.println("[EXIT] Payment timeout reached");
}

// ─────────────────────────────────────────────
// CONFIRM GATE OPENED (ENTRY)
// ─────────────────────────────────────────────
bool confirmGateOpened(String sessionId) {
  HTTPClient http;
  http.begin(String(SERVER_BASE_URL) + API_ENTRY_CONFIRM);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-ID", DEVICE_ID);
  http.addHeader("X-Device-API-Key", DEVICE_API_KEY);

  String body = "{\"sessionId\":\"" + sessionId + "\"}";
  int code = http.POST(body);
  http.end();

  Serial.printf("[CONFIRM] Entry gate confirmed. HTTP %d\n", code);
  return code == 200;
}

// ─────────────────────────────────────────────
// CONFIRM EXIT (EXIT GATE)
// ─────────────────────────────────────────────
bool confirmExit(String sessionId) {
  HTTPClient http;
  http.begin(String(SERVER_BASE_URL) + API_EXIT_CONFIRM);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-ID", DEVICE_ID);
  http.addHeader("X-Device-API-Key", DEVICE_API_KEY);

  String body = "{\"sessionId\":\"" + sessionId + "\"}";
  int code = http.POST(body);
  http.end();

  Serial.printf("[CONFIRM] Exit confirmed. HTTP %d\n", code);
  return code == 200;
}

// ─────────────────────────────────────────────
// HEARTBEAT
// ─────────────────────────────────────────────
void sendHeartbeat() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWiFi();
    return;
  }

  HTTPClient http;
  http.begin(String(SERVER_BASE_URL) + API_HEARTBEAT);
  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-ID", DEVICE_ID);
  http.addHeader("X-Device-API-Key", DEVICE_API_KEY);

  int code = http.POST("{}");
  http.end();

  Serial.printf("[HEARTBEAT] Sent. HTTP %d | Free heap: %d bytes\n", code, ESP.getFreeHeap());
}

// ─────────────────────────────────────────────
// VEHICLE DETECTION (Ultrasonic)
// ─────────────────────────────────────────────
bool detectVehicle() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  long duration = pulseIn(ECHO_PIN, HIGH, 30000); // 30ms timeout
  float distance = (duration * 0.034) / 2; // cm

  if (duration == 0) return false; // Sensor error

  Serial.printf("[SENSOR] Distance: %.1f cm\n", distance);
  return distance < VEHICLE_DETECT_DIST_CM && distance > 2;
}

// ─────────────────────────────────────────────
// GATE CONTROL
// ─────────────────────────────────────────────
void openGate() {
  Serial.println("[GATE] Opening...");
  gateServo.write(GATE_OPEN_ANGLE);
  gateIsOpen = true;
  gateOpenedAt = millis();
  digitalWrite(STATUS_LED_PIN, HIGH);
  displayLCD("GATE OPEN", "Drive Through!");
}

void closeGate() {
  Serial.println("[GATE] Closing...");
  gateServo.write(GATE_CLOSED_ANGLE);
  gateIsOpen = false;
  currentSessionId = "";
  currentSlotId = "";
  vehiclePresent = false;
  digitalWrite(STATUS_LED_PIN, LOW);
  displayLCD("SmartPark", "Ready!");
}

// ─────────────────────────────────────────────
// WIFI CONNECTION
// ─────────────────────────────────────────────
bool connectWiFi() {
  Serial.printf("[WiFi] Connecting to %s...\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED) {
    if (millis() - start > WIFI_TIMEOUT_MS) {
      Serial.println("[WiFi] Connection timeout");
      return false;
    }
    delay(500);
    Serial.print(".");
  }

  Serial.printf("\n[WiFi] Connected! IP: %s | RSSI: %d dBm\n",
    WiFi.localIP().toString().c_str(), WiFi.RSSI());
  return true;
}

// ─────────────────────────────────────────────
// CAMERA INITIALIZATION
// ─────────────────────────────────────────────
bool initCamera() {
  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0       = Y2_GPIO_NUM;
  config.pin_d1       = Y3_GPIO_NUM;
  config.pin_d2       = Y4_GPIO_NUM;
  config.pin_d3       = Y5_GPIO_NUM;
  config.pin_d4       = Y6_GPIO_NUM;
  config.pin_d5       = Y7_GPIO_NUM;
  config.pin_d6       = Y8_GPIO_NUM;
  config.pin_d7       = Y9_GPIO_NUM;
  config.pin_xclk     = XCLK_GPIO_NUM;
  config.pin_pclk     = PCLK_GPIO_NUM;
  config.pin_vsync    = VSYNC_GPIO_NUM;
  config.pin_href     = HREF_GPIO_NUM;
  config.pin_sscb_sda = SIOD_GPIO_NUM;
  config.pin_sscb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn     = PWDN_GPIO_NUM;
  config.pin_reset    = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;

  // Higher quality for better OCR
  if (psramFound()) {
    config.frame_size   = FRAMESIZE_VGA;  // 640x480
    config.jpeg_quality = 10;             // 0-63, lower = better
    config.fb_count     = 2;
  } else {
    config.frame_size   = FRAMESIZE_QVGA; // 320x240 (no PSRAM)
    config.jpeg_quality = 15;
    config.fb_count     = 1;
  }

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("[CAMERA] Init error 0x%x\n", err);
    return false;
  }

  // Apply image sensor settings for license plate
  sensor_t *s = esp_camera_sensor_get();
  s->set_brightness(s, 1);       // Slightly brighter
  s->set_contrast(s, 1);         // More contrast
  s->set_saturation(s, 0);       // Neutral saturation
  s->set_sharpness(s, 2);        // Sharper for plate text
  s->set_whitebal(s, 1);         // Auto white balance
  s->set_awb_gain(s, 1);
  s->set_exposure_ctrl(s, 1);    // Auto exposure
  s->set_aec2(s, 1);
  s->set_ae_level(s, 0);
  s->set_agc_gain(s, 0);
  s->set_gainceiling(s, GAINCEILING_2X);

  // Warm up camera — discard first few frames
  for (int i = 0; i < 3; i++) {
    camera_fb_t *fb = esp_camera_fb_get();
    if (fb) esp_camera_fb_return(fb);
    delay(100);
  }

  return true;
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
void displayLCD(String line1, String line2) {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(line1.substring(0, 16));
  if (line2.length() > 0) {
    lcd.setCursor(0, 1);
    lcd.print(line2.substring(0, 16));
  }
}

void blinkLED(int times, int delayMs) {
  for (int i = 0; i < times; i++) {
    digitalWrite(STATUS_LED_PIN, HIGH);
    delay(delayMs);
    digitalWrite(STATUS_LED_PIN, LOW);
    delay(delayMs);
  }
}

void handleFailure(String reason) {
  Serial.println("[FAILURE] " + reason);
  displayLCD("SCAN FAILED", "See Operator");
  blinkLED(4, 300);
  delay(3000);
  displayLCD("SmartPark", "Ready!");
}
