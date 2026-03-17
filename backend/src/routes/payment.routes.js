const express = require('express');
const router = express.Router();
const { handleWebhook, getPaymentStatus } = require('../services/payment.service');
const { paymentLimiter } = require('../middlewares/rateLimiter');
const logger = require('../config/logger');

// POST /api/payment/webhook — Stripe webhook (raw body required)
router.post('/webhook', async (req, res) => {
  const signature = req.headers['stripe-signature'];

  if (!signature) {
    return res.status(400).json({ success: false, error: 'No stripe signature' });
  }

  try {
    await handleWebhook(req.body, signature);
    res.json({ received: true });
  } catch (error) {
    logger.error('Webhook error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
});

// GET /api/payment/status/:sessionId
router.get('/status/:sessionId', paymentLimiter, async (req, res) => {
  const status = await getPaymentStatus(req.params.sessionId);
  res.json({ success: true, data: status });
});

module.exports = router;
