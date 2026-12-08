import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { bookingService } from '@ticket-engine/core';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.middleware.js';

export const bookingsRouter = Router();

const createBookingSchema = z.object({
  eventId: z.number().int().positive(),
  seatsBooked: z.number().int().positive().max(20),
  ticketTier: z.enum(['STANDARD', 'VIP']).optional().default('STANDARD'),
});

// All booking routes require authentication
bookingsRouter.use(requireAuth);

bookingsRouter.post(
  '/',
  validate({ body: createBookingSchema }),
  async (req, res) => {
    const idempotencyKey = req.headers['idempotency-key'];
    if (!idempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key header is required' });
    }
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length > 128) {
      return res.status(400).json({ error: 'Idempotency-Key must be a string <= 128 chars' });
    }

    // Compute request hash to detect key reuse with different payload
    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ eventId: req.body.eventId, seatsBooked: req.body.seatsBooked, userId: req.user.id, ticketTier: req.body.ticketTier }))
      .digest('hex');

    const result = await bookingService.createBooking({
      idempotencyKey,
      userId: req.user.id,
      eventId: req.body.eventId,
      seatsBooked: req.body.seatsBooked,
      ticketTier: req.body.ticketTier,
      requestHash,
    });

    if (result.replayed) {
      res.set('X-Idempotent-Replay', 'true');
      return res.status(200).json(result);
    }

    res.status(201).json(result);
  }
);

bookingsRouter.get('/my', async (req, res) => {
  const page = parseInt(req.query.page ?? '1', 10);
  const limit = parseInt(req.query.limit ?? '20', 10);
  const bookings = await bookingService.listUserBookings({
    userId: req.user.id,
    page,
    limit,
  });
  res.json(bookings);
});

bookingsRouter.delete('/:id', async (req, res) => {
  const result = await bookingService.cancelBooking({
    bookingId: req.params.id,
    userId: req.user.id,
    role: req.user.role,
  });
  res.json(result);
});
