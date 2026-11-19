import { Router } from 'express';
import { z } from 'zod';
import { eventService } from '@ticket-engine/core';
import { validate } from '../middleware/validate.js';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';

export const eventsRouter = Router();

const createEventSchema = z.object({
  title: z.string().min(1).max(500),
  venue: z.string().min(1).max(500),
  eventDate: z.string().datetime(),
  totalSeats: z.number().int().positive(),
  pricePaise: z.number().int().nonnegative(),
});

const listEventsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
});

// Public: list events
eventsRouter.get('/', validate({ query: listEventsQuerySchema }), async (req, res) => {
  const { page, limit } = res.locals.query;
  const result = await eventService.listEvents({ page, limit });
  res.json(result);
});

// Public: get single event
eventsRouter.get('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid event id' });
  const event = await eventService.getEvent(id);
  res.json(event);
});

// Protected: create event (ORGANIZER or ADMIN only)
eventsRouter.post(
  '/',
  requireAuth,
  requireRole('ORGANIZER', 'ADMIN'),
  validate({ body: createEventSchema }),
  async (req, res) => {
    const event = await eventService.createEvent({
      ...req.body,
      organizerId: req.user.id,
    });
    res.status(201).json(event);
  }
);

// Protected: update event (ORGANIZER who owns it, or ADMIN)
eventsRouter.patch(
  '/:id',
  requireAuth,
  requireRole('ORGANIZER', 'ADMIN'),
  async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid event id' });
    const event = await eventService.updateEvent(id, req.body, req.user.id);
    res.json(event);
  }
);
