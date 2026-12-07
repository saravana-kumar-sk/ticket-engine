import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import pinoHttp from 'pino-http';
import pino from 'pino';
import { setupSwagger } from './openapi/swagger.js';
import { router } from './routes/index.js';
import { errorHandler } from './middleware/error.handler.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export const logger = pino({
  level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
});

export function createApp() {
  const app = express();

  // Behind a cloud load balancer (Render, Railway, …): trust the first proxy hop so
  // rate limits see the real client IP instead of the proxy's.
  if (process.env.TRUST_PROXY !== 'false') app.set('trust proxy', 1);

  // Security headers
  app.use(helmet());

  // CORS
  app.use(cors({
    origin: process.env.CORS_ORIGIN ?? '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    exposedHeaders: ['X-Idempotent-Replay'],
  }));

  // Request logging
  if (process.env.NODE_ENV !== 'test') {
    app.use(pinoHttp({ logger }));
  }

  // JSON body parser
  app.use(express.json());

  // Global rate limiter
  app.use(rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 500,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' },
  }));

  // Health check (before auth middleware)
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  // Web UI (plain HTML/JS in apps/express-api/public) at "/"
  app.use(express.static(PUBLIC_DIR));

  // Swagger UI
  setupSwagger(app);

  // API routes
  app.use('/api/v1', router);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
}
