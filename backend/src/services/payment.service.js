/**
 * STRIPE PAYMENT SERVICE
 * Handles full payment lifecycle:
 * - Payment intent creation
 * - Webhook verification
 * - Refunds
 * - Receipt generation
 */

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { v4: uuidv4 } = require('uuid');
const { Payment, ParkingSession } = require('../models');
const { releaseSlot } = require('./allocationEngine.service');
const logger = require('../config/logger');

/**
 * Create a Stripe Payment Intent for a parking session
 */
const createPaymentIntent = async (sessionId, plateNumber) => {
  const session = await ParkingSession.findOne({ sessionId });

  if (!session) {
    throw new PaymentError('Session not found', 'SESSION_NOT_FOUND');
  }

  if (session.paymentStatus === 'PAID') {
    throw new PaymentError('Session already paid', 'ALREADY_PAID');
  }

  const amountInPaise = Math.round(session.totalAmount * 100); // Convert ₹ to paise

  if (amountInPaise < 100) { // Minimum ₹1
    // Free session - mark as waived
    await ParkingSession.findOneAndUpdate({ sessionId }, { paymentStatus: 'WAIVED' });
    return { free: true, sessionId };
  }

  // Create or retrieve Stripe PaymentIntent
  const paymentIntent = await stripe.paymentIntents.create({
    amount: amountInPaise,
    currency: process.env.CURRENCY || 'inr',
    payment_method_types: ['card'],
    metadata: {
      sessionId,
      plateNumber: plateNumber || session.plateNumber,
      slotId: session.slotId,
      environment: process.env.NODE_ENV,
    },
    description: `Parking fee for ${session.plateNumber} - Slot ${session.slotId}`,
    statement_descriptor_suffix: 'PARKING',
  });

  // Store payment record
  const paymentId = `PAY-${uuidv4().substring(0, 8).toUpperCase()}`;
  const payment = new Payment({
    paymentId,
    sessionId,
    plateNumber: session.plateNumber,
    stripePaymentIntentId: paymentIntent.id,
    amount: amountInPaise,
    amountDisplay: session.totalAmount,
    currency: process.env.CURRENCY || 'inr',
    status: 'CREATED',
  });

  await payment.save();

  logger.info(`Payment intent created: ${paymentIntent.id} for session ${sessionId}`);

  return {
    paymentId,
    clientSecret: paymentIntent.client_secret,
    amount: amountInPaise,
    amountDisplay: session.totalAmount,
    currency: process.env.CURRENCY || 'inr',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
  };
};

/**
 * Handle Stripe webhook events
 */
const handleWebhook = async (rawBody, signature) => {
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    logger.error(`Webhook signature verification failed: ${err.message}`);
    throw new PaymentError('Invalid webhook signature', 'INVALID_SIGNATURE');
  }

  logger.info(`Webhook received: ${event.type}`);

  switch (event.type) {
    case 'payment_intent.succeeded':
      await handlePaymentSuccess(event.data.object);
      break;

    case 'payment_intent.payment_failed':
      await handlePaymentFailure(event.data.object);
      break;

    case 'charge.refunded':
      await handleRefund(event.data.object);
      break;

    default:
      logger.info(`Unhandled webhook event: ${event.type}`);
  }

  return { received: true };
};

/**
 * Process successful payment — release slot, update records
 */
const handlePaymentSuccess = async (paymentIntent) => {
  const { sessionId } = paymentIntent.metadata;

  // Update payment record
  const payment = await Payment.findOneAndUpdate(
    { stripePaymentIntentId: paymentIntent.id },
    {
      status: 'SUCCEEDED',
      receiptUrl: paymentIntent.charges?.data[0]?.receipt_url,
      last4: paymentIntent.charges?.data[0]?.payment_method_details?.card?.last4,
      brand: paymentIntent.charges?.data[0]?.payment_method_details?.card?.brand,
      webhookVerified: true,
    },
    { new: true }
  );

  if (!payment) {
    logger.error(`Payment record not found for intent: ${paymentIntent.id}`);
    return;
  }

  // Update session
  const session = await ParkingSession.findOneAndUpdate(
    { sessionId },
    { paymentStatus: 'PAID', sessionStatus: 'COMPLETED' },
    { new: true }
  );

  if (session?.slotId) {
    await releaseSlot(session.slotId);
    logger.info(`Slot released after payment: ${session.slotId}`);
  }

  // Update car stats
  const { Car } = require('../models');
  await Car.findOneAndUpdate(
    { plateNumber: session?.plateNumber },
    {
      $inc: { totalVisits: 1, totalSpent: payment.amountDisplay },
      lastSeen: new Date(),
    }
  );

  logger.info(`Payment succeeded for session: ${sessionId}`);
};

const handlePaymentFailure = async (paymentIntent) => {
  await Payment.findOneAndUpdate(
    { stripePaymentIntentId: paymentIntent.id },
    { status: 'FAILED', webhookVerified: true }
  );

  const { sessionId } = paymentIntent.metadata;
  await ParkingSession.findOneAndUpdate({ sessionId }, { paymentStatus: 'FAILED' });

  logger.warn(`Payment failed for intent: ${paymentIntent.id}`);
};

const handleRefund = async (charge) => {
  await Payment.findOneAndUpdate(
    { stripePaymentIntentId: charge.payment_intent },
    { status: 'REFUNDED', refundAmount: charge.amount_refunded / 100 }
  );
};

/**
 * Get payment status for frontend polling
 */
const getPaymentStatus = async (sessionId) => {
  const payment = await Payment.findOne({ sessionId }).sort({ createdAt: -1 });
  const session = await ParkingSession.findOne({ sessionId });

  return {
    sessionId,
    paymentStatus: session?.paymentStatus,
    sessionStatus: session?.sessionStatus,
    payment: payment ? {
      paymentId: payment.paymentId,
      status: payment.status,
      amount: payment.amountDisplay,
      receiptUrl: payment.receiptUrl,
    } : null,
  };
};

class PaymentError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
  }
}

module.exports = { createPaymentIntent, handleWebhook, getPaymentStatus, PaymentError };
