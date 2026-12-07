import 'dotenv/config';
import { createApp, logger } from './app.js';
import { pool } from '@ticket-engine/core';

// PORT is set by cloud hosts (Render, Railway, Koyeb …); PORT_EXPRESS for local dev.
const PORT = parseInt(process.env.PORT ?? process.env.PORT_EXPRESS ?? '3000', 10);

const app = createApp();
const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, 'Express API listening');
});

async function shutdown(signal) {
  logger.info({ signal }, 'Graceful shutdown initiated');
  server.close(async () => {
    logger.info('HTTP server closed');
    try {
      await pool.end();
      logger.info('Database pool closed');
    } catch (err) {
      logger.error({ err }, 'Error closing database pool');
    }
    process.exit(0);
  });

  // Force exit if shutdown takes too long
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
