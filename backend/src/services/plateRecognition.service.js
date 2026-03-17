/**
 * PLATE RECOGNITION SERVICE
 * Uses Plate Recognizer API (platerecognizer.com) for ANPR
 * Falls back to mock in development
 */

const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');
const logger = require('../config/logger');

/**
 * Recognize license plate from image buffer or file path
 * @param {Buffer|string} imageSource - Image buffer or file path
 * @param {string} region - Country/region code (e.g., 'in' for India)
 * @returns {Promise<{plate: string, confidence: number, region: string, vehicleType: string}>}
 */
const recognizePlate = async (imageSource, region = 'in') => {
  try {
    // Development mock
    if (process.env.NODE_ENV === 'development' && !process.env.PLATE_RECOGNIZER_API_KEY) {
      logger.warn('Using mock plate recognition (no API key)');
      return mockRecognition();
    }

    const formData = new FormData();

    if (Buffer.isBuffer(imageSource)) {
      formData.append('upload', imageSource, {
        filename: 'plate.jpg',
        contentType: 'image/jpeg',
      });
    } else {
      formData.append('upload', fs.createReadStream(imageSource));
    }

    formData.append('regions', region);
    formData.append('config', JSON.stringify({
      region: 'strict',
      mode: 'fast',
    }));

    const response = await axios.post(
      process.env.PLATE_RECOGNIZER_API_URL,
      formData,
      {
        headers: {
          Authorization: `Token ${process.env.PLATE_RECOGNIZER_API_KEY}`,
          ...formData.getHeaders(),
        },
        timeout: 10000, // 10 second timeout
      }
    );

    const results = response.data.results;

    if (!results || results.length === 0) {
      throw new PlateRecognitionError('No license plate detected in image', 'NO_PLATE_DETECTED');
    }

    // Get highest confidence result
    const best = results.reduce((prev, curr) =>
      curr.score > prev.score ? curr : prev
    );

    const plate = best.plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const confidence = Math.round(best.score * 100);

    if (confidence < 60) {
      throw new PlateRecognitionError(
        `Low confidence plate detection: ${confidence}%`,
        'LOW_CONFIDENCE',
        { plate, confidence }
      );
    }

    logger.info(`Plate recognized: ${plate} (${confidence}% confidence)`);

    return {
      plate,
      confidence,
      region: best.region?.code || region,
      vehicleType: mapVehicleType(best.vehicle?.type),
      boundingBox: best.box,
      raw: best,
    };

  } catch (error) {
    if (error instanceof PlateRecognitionError) throw error;

    if (error.response?.status === 402) {
      throw new PlateRecognitionError('Plate recognition quota exceeded', 'QUOTA_EXCEEDED');
    }
    if (error.code === 'ECONNABORTED') {
      throw new PlateRecognitionError('Plate recognition API timeout', 'API_TIMEOUT');
    }

    logger.error('Plate recognition error:', error.message);
    throw new PlateRecognitionError('Plate recognition service unavailable', 'SERVICE_ERROR');
  }
};

/**
 * Validate plate format for Indian plates
 * Format: XX00XX0000 or XX-00-XX-0000
 */
const validatePlateFormat = (plate) => {
  const indianPattern = /^[A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{4}$/;
  const cleanPlate = plate.replace(/[-\s]/g, '').toUpperCase();
  return {
    isValid: indianPattern.test(cleanPlate),
    normalized: cleanPlate,
  };
};

const mapVehicleType = (type) => {
  const map = {
    Motorcycle: 'TWO_WHEELER',
    Car: 'CAR',
    Bus: 'TRUCK',
    Truck: 'TRUCK',
    Van: 'VAN',
  };
  return map[type] || 'CAR';
};

const mockRecognition = () => {
  const mockPlates = ['MH12AB1234', 'GJ01CD5678', 'KA09EF9012', 'DL8CAB3456', 'TN22GH7890'];
  const plate = mockPlates[Math.floor(Math.random() * mockPlates.length)];
  return {
    plate,
    confidence: Math.floor(Math.random() * 20) + 80,
    region: 'in',
    vehicleType: 'CAR',
    isMock: true,
  };
};

class PlateRecognitionError extends Error {
  constructor(message, code, data = {}) {
    super(message);
    this.name = 'PlateRecognitionError';
    this.code = code;
    this.data = data;
  }
}

module.exports = { recognizePlate, validatePlateFormat, PlateRecognitionError };
