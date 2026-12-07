import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { askSupportAssistant } from '@ticket-engine/core/rag';
import { validate } from '../middleware/validate.js';

export const supportRouter = Router();

// Global daily cap across all visitors: protects the Gemini free-tier quota on a public demo.
const DAILY_LIMIT = Number(process.env.RAG_DAILY_LIMIT ?? 0); // 0 = unlimited
let usage = { day: '', count: 0 };
function underDailyLimit() {
  if (!DAILY_LIMIT) return true;
  const today = new Date().toISOString().slice(0, 10);
  if (usage.day !== today) usage = { day: today, count: 0 };
  if (usage.count >= DAILY_LIMIT) return false;
  usage.count++;
  return true;
}

const askSupportSchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(1000),
  ticketTier: z.enum(['STANDARD', 'VIP', 'ALL']).optional(),
});

const supportRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many support requests, please try again later.' },
});

supportRouter.post(
  '/ask',
  supportRateLimiter,
  validate({ body: askSupportSchema }),
  async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'Support assistant is not configured: set GEMINI_API_KEY in .env and run the pgvector migration + "npm run rag:ingest".',
      });
    }
    if (!underDailyLimit()) {
      return res.status(429).json({ error: `The demo's daily question limit (${DAILY_LIMIT}) is used up. Please try again tomorrow.` });
    }
    const { question, ticketTier } = req.body;
    try {
      const result = await askSupportAssistant(question, ticketTier);
      res.status(200).json(result);
    } catch (err) {
      // Gemini overloaded / rate-limited even after retries + fallback model → tell the client to retry.
      if (err?.name === 'LlmUnavailableError') {
        res.set('Retry-After', '30');
        return res.status(503).json({ error: err.message });
      }
      throw err;
    }
  }
);
