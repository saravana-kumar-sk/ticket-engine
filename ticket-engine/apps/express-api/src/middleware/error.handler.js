import { DomainError } from '@ticket-engine/core';
import { logger } from '../app.js';

/**
 * Global Express 5 error handler.
 * Express 5 natively supports async route errors without wrappers.
 */
export function errorHandler(err, req, res, _next) {
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({
      error: err.message,
      ...(err.details !== undefined && { details: err.details }),
    });
  }

  // Unexpected errors
  logger.error({ err, path: req.path, method: req.method }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error' });
}
