import { Router } from 'express';
import crypto from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { runSupportAgent, createGeminiAgentLlm, createPgAgentBackend } from '@ticket-engine/core/agent';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.js';
import { logger } from '../app.js';

export const agentRouter = Router();

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(1000),
  history: z
    .array(z.object({ role: z.enum(['user', 'model']), text: z.string().max(4000) }))
    .max(20)
    .optional()
    .default([]),
});

// Per-USER limit (key = verified user id from the JWT, not the IP): 20 messages / 15 min.
// In-memory store: fine for one instance; a multi-instance deployment would swap in a Redis store.
const perUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AGENT_RATE_LIMIT ?? 20),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `agent:${req.user.id}`,
  message: { error: 'Too many messages to the support agent. Please wait a few minutes.' },
});

// Global daily cap across all users: protects the Gemini quota on the public demo.
const DAILY_LIMIT = Number(process.env.AGENT_DAILY_LIMIT ?? process.env.RAG_DAILY_LIMIT ?? 0);
let usage = { day: '', count: 0 };
function underDailyLimit() {
  if (!DAILY_LIMIT) return true;
  const today = new Date().toISOString().slice(0, 10);
  if (usage.day !== today) usage = { day: today, count: 0 };
  if (usage.count >= DAILY_LIMIT) return false;
  usage.count++;
  return true;
}

let backend;
let llm;

agentRouter.post('/chat', requireAuth, perUserLimiter, validate({ body: chatSchema }), async (req, res) => {
  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({ error: 'The support agent is not configured (GEMINI_API_KEY missing).' });
  }
  if (!underDailyLimit()) {
    return res.status(429).json({ error: `The demo's daily agent limit (${DAILY_LIMIT}) is used up. Please try again tomorrow.` });
  }
  backend ??= createPgAgentBackend();
  llm ??= createGeminiAgentLlm();

  // userId comes ONLY from the verified JWT; requestId lets the server enforce
  // "a cancellation quote can only be confirmed by a later message".
  const ctx = { userId: req.user.id, requestId: crypto.randomUUID() };
  try {
    const result = await runSupportAgent({ ctx, message: req.body.message, history: req.body.history }, { llm, backend });
    logger.info(
      { userId: ctx.userId, requestId: ctx.requestId, tools: result.toolsExecuted.map((t) => `${t.name}:${t.status}`), ms: result.latencyMs },
      'agent chat'
    );
    res.json(result);
  } catch (err) {
    if (err?.name === 'LlmUnavailableError') {
      res.set('Retry-After', '30');
      return res.status(503).json({ error: err.message });
    }
    throw err;
  }
});
