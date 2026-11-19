import Joi from '@hapi/joi';
import { eventService } from '@ticket-engine/core';

/** @type {import('@hapi/hapi').ServerRoute[]} */
export const eventRoutes = [
  {
    method: 'GET',
    path: '/api/v1/events',
    options: {
      auth: false,
      validate: {
        query: Joi.object({
          page: Joi.number().integer().positive().default(1),
          limit: Joi.number().integer().positive().max(100).default(20),
        }),
        failAction: 'error',
      },
      description: 'List all events (paginated)',
      tags: ['api', 'events'],
    },
    async handler(request) {
      const { page, limit } = request.query;
      return eventService.listEvents({ page, limit });
    },
  },
  {
    method: 'GET',
    path: '/api/v1/events/{id}',
    options: {
      auth: false,
      validate: {
        params: Joi.object({
          id: Joi.number().integer().positive().required(),
        }),
        failAction: 'error',
      },
      description: 'Get a single event by ID',
      tags: ['api', 'events'],
    },
    async handler(request) {
      return eventService.getEvent(request.params.id);
    },
  },
  {
    method: 'POST',
    path: '/api/v1/events',
    options: {
      auth: {
        strategy: 'jwt',
        scope: ['ORGANIZER', 'ADMIN'],
      },
      validate: {
        payload: Joi.object({
          title: Joi.string().min(1).max(500).required(),
          venue: Joi.string().min(1).max(500).required(),
          eventDate: Joi.string().isoDate().required(),
          totalSeats: Joi.number().integer().positive().required(),
          pricePaise: Joi.number().integer().min(0).required(),
        }),
        failAction: 'error',
      },
      description: 'Create a new event (ORGANIZER/ADMIN)',
      tags: ['api', 'events'],
    },
    async handler(request, h) {
      const event = await eventService.createEvent({
        ...request.payload,
        organizerId: request.auth.credentials.id,
      });
      return h.response(event).code(201);
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/events/{id}',
    options: {
      auth: {
        strategy: 'jwt',
        scope: ['ORGANIZER', 'ADMIN'],
      },
      validate: {
        params: Joi.object({
          id: Joi.number().integer().positive().required(),
        }),
        payload: Joi.object({
          title: Joi.string().min(1).max(500),
          venue: Joi.string().min(1).max(500),
          eventDate: Joi.string().isoDate(),
          pricePaise: Joi.number().integer().min(0),
        }).min(1),
        failAction: 'error',
      },
      description: 'Update an event (ORGANIZER who owns it, or ADMIN)',
      tags: ['api', 'events'],
    },
    async handler(request) {
      return eventService.updateEvent(
        request.params.id,
        request.payload,
        request.auth.credentials.id
      );
    },
  },
];
