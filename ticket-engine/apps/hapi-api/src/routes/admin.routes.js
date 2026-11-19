import Joi from '@hapi/joi';
import { eventService, pool } from '@ticket-engine/core';

/** @type {import('@hapi/hapi').ServerRoute[]} */
export const adminRoutes = [
  {
    method: 'GET',
    path: '/api/v1/admin/analytics',
    options: {
      auth: {
        strategy: 'jwt',
        scope: ['ORGANIZER', 'ADMIN'],
      },
      validate: {
        query: Joi.object({
          limit: Joi.number().integer().positive().max(50).default(10),
        }),
        failAction: 'error',
      },
      description: 'Get event analytics for the authenticated organizer',
      tags: ['api', 'admin'],
    },
    async handler(request) {
      return eventService.getEventAnalytics({
        organizerId: request.auth.credentials.id,
        limit: request.query.limit,
      });
    },
  },
  {
    method: 'GET',
    path: '/api/v1/admin/audit-logs',
    options: {
      auth: {
        strategy: 'jwt',
        scope: ['ADMIN'],
      },
      validate: {
        query: Joi.object({
          entityType: Joi.string().max(50),
          actorId: Joi.string().uuid(),
          page: Joi.number().integer().positive().default(1),
          limit: Joi.number().integer().positive().max(100).default(50),
        }),
        failAction: 'error',
      },
      description: 'List audit logs (ADMIN only)',
      tags: ['api', 'admin'],
    },
    async handler(request) {
      const { entityType, actorId, page, limit } = request.query;
      const offset = (page - 1) * limit;
      const params = [limit, offset];
      const conditions = [];

      if (entityType) {
        params.push(entityType);
        conditions.push(`entity_type = $${params.length}`);
      }
      if (actorId) {
        params.push(actorId);
        conditions.push(`actor_id = $${params.length}`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const { rows } = await pool.query(
        `SELECT * FROM audit_logs ${where} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
        params
      );
      return rows;
    },
  },
  {
    method: 'GET',
    path: '/api/v1/admin/users',
    options: {
      auth: {
        strategy: 'jwt',
        scope: ['ADMIN'],
      },
      validate: {
        query: Joi.object({
          role: Joi.string().valid('CUSTOMER', 'ORGANIZER', 'ADMIN'),
          page: Joi.number().integer().positive().default(1),
          limit: Joi.number().integer().positive().max(100).default(20),
        }),
        failAction: 'error',
      },
      description: 'List all users (ADMIN only)',
      tags: ['api', 'admin'],
    },
    async handler(request) {
      const { role, page, limit } = request.query;
      const offset = (page - 1) * limit;
      const params = [limit, offset];
      let where = '';

      if (role) {
        params.push(role);
        where = `WHERE role = $${params.length}`;
      }

      const { rows } = await pool.query(
        `SELECT id, name, email, role, created_at FROM users ${where} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
        params
      );
      return rows;
    },
  },
];
