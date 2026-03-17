const logger = require('../config/logger');

const globalErrorHandler = (err, req, res, next) => {
  logger.error(`${req.method} ${req.path} - ${err.message}`, { stack: err.stack });

  // Known custom errors
  if (err.name === 'AllocationError') {
    const statusMap = { FULL_CAPACITY: 503, ALREADY_PARKED: 409, SLOT_NOT_FOUND: 404 };
    return res.status(statusMap[err.code] || 400).json({ success: false, error: err.message, code: err.code });
  }

  if (err.name === 'PlateRecognitionError') {
    return res.status(422).json({ success: false, error: err.message, code: err.code, data: err.data });
  }

  if (err.name === 'SessionError') {
    return res.status(404).json({ success: false, error: err.message, code: err.code });
  }

  if (err.name === 'PaymentError') {
    const statusMap = { ALREADY_PAID: 409, SESSION_NOT_FOUND: 404, INVALID_SIGNATURE: 400 };
    return res.status(statusMap[err.code] || 400).json({ success: false, error: err.message, code: err.code });
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const errors = Object.values(err.errors).map(e => e.message);
    return res.status(400).json({ success: false, error: 'Validation failed', errors });
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    const field = Object.keys(err.keyPattern)[0];
    return res.status(409).json({ success: false, error: `${field} already exists` });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }

  // Default server error
  const isDev = process.env.NODE_ENV === 'development';
  res.status(err.status || 500).json({
    success: false,
    error: isDev ? err.message : 'Internal server error',
    ...(isDev && { stack: err.stack }),
  });
};

const notFoundHandler = (req, res) => {
  res.status(404).json({ success: false, error: `Route ${req.method} ${req.path} not found` });
};

module.exports = { globalErrorHandler, notFoundHandler };
