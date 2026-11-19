import Joi from '@hapi/joi';
import { authService } from '@ticket-engine/core';

/** @type {import('@hapi/hapi').ServerRoute[]} */
export const authRoutes = [
  {
    method: 'POST',
    path: '/api/v1/auth/register',
    options: {
      auth: false,
      validate: {
        payload: Joi.object({
          name: Joi.string().min(1).max(255).required(),
          email: Joi.string().email().required(),
          password: Joi.string().min(8).max(128).required(),
          role: Joi.string().valid('CUSTOMER', 'ORGANIZER').default('CUSTOMER'),
        }),
        failAction: 'error',
      },
      description: 'Register a new user',
      tags: ['api', 'auth'],
    },
    async handler(request, h) {
      const result = await authService.register(request.payload);
      return h.response(result).code(201);
    },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/login',
    options: {
      auth: false,
      validate: {
        payload: Joi.object({
          email: Joi.string().email().required(),
          password: Joi.string().min(1).required(),
        }),
        failAction: 'error',
      },
      description: 'Login and receive JWT',
      tags: ['api', 'auth'],
    },
    async handler(request) {
      const result = await authService.login(request.payload);
      return result;
    },
  },
];
