import { Router } from 'express';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../seed.js';

export const demoRouter = Router();

/**
 * Public demo configuration for the web UI.
 * Only exposes the shared demo logins when DEMO_MODE=true (the hosted portfolio demo).
 */
demoRouter.get('/', (_req, res) => {
  const enabled = process.env.DEMO_MODE === 'true';
  res.json({
    enabled,
    accounts: enabled
      ? DEMO_ACCOUNTS.map((a) => ({ label: a.role === 'ORGANIZER' ? 'Organizer' : 'Customer', email: a.email, password: DEMO_PASSWORD, role: a.role }))
      : [],
    links: {
      github: process.env.PUBLIC_GITHUB_URL ?? 'https://github.com/saravana-kumar-sk/ticket-engine',
      swagger: '/docs',
    },
    rag: { configured: Boolean(process.env.GEMINI_API_KEY) },
  });
});
