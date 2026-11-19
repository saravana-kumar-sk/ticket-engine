import 'dotenv/config';
import Hapi from '@hapi/hapi';
import pino from 'pino';
import { pool } from '@ticket-engine/core';
import { registerAuthPlugin } from './plugins/auth.plugin.js';
import { allRoutes } from './routes/index.js';
import { onPreResponse } from './extensions/on-pre-response.js';

const logger = pino({
  level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
});

const PORT = parseInt(process.env.PORT_HAPI ?? '3001', 10);
const HOST = process.env.HOST ?? '0.0.0.0';

export async function buildServer() {
  const server = Hapi.server({
    port: PORT,
    host: HOST,
    routes: {
      cors: {
        origin: ['*'],
        headers: ['Accept', 'Authorization', 'Content-Type', 'Idempotency-Key'],
        exposedHeaders: ['X-Idempotent-Replay'],
      },
      response: {
        modify: true,
        options: {
          allowUnknown: false,
          abortEarly: false,
        },
      },
    },
  });

  // Register auth scheme and strategy
  await registerAuthPlugin(server);

  // Error translation lifecycle extension
  server.ext('onPreResponse', onPreResponse);

  // Health route (no auth)
  server.route({
    method: 'GET',
    path: '/health',
    options: { auth: false },
    handler() {
      return { status: 'ok', uptime: process.uptime() };
    },
  });

  // Register all application routes
  server.route(allRoutes);

  return server;
}

async function start() {
  const server = await buildServer();

  await server.start();
  logger.info({ port: PORT }, 'Hapi API listening');

  async function shutdown(signal) {
    logger.info({ signal }, 'Graceful shutdown initiated');
    await server.stop({ timeout: 10000 });
    logger.info('Hapi server stopped');
    try {
      await pool.end();
      logger.info('Database pool closed');
    } catch (err) {
      logger.error({ err }, 'Error closing pool');
    }
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  pino().error({ err }, 'Failed to start Hapi API');
  process.exit(1);
});
