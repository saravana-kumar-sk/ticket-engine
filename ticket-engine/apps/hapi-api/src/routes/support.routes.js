import Joi from '@hapi/joi';
import { askSupportAssistant } from '@ticket-engine/core/rag';

/** @type {import('@hapi/hapi').ServerRoute[]} */
export const supportRoutes = [
  {
    method: 'POST',
    path: '/api/v1/support/ask',
    options: {
      auth: false,
      validate: {
        payload: Joi.object({
          question: Joi.string().trim().min(1).max(1000).required(),
          ticketTier: Joi.string().valid('STANDARD', 'VIP', 'ALL').optional(),
        }),
        failAction: 'error',
      },
      description: 'Ask the RAG support assistant a policy question',
      tags: ['api', 'support'],
    },
    async handler(request, h) {
      if (!process.env.GEMINI_API_KEY) {
        return h
          .response({ error: 'Support assistant is not configured: set GEMINI_API_KEY in .env and run the pgvector migration + "npm run rag:ingest".' })
          .code(503);
      }
      const { question, ticketTier } = /** @type {{ question: string; ticketTier?: 'STANDARD' | 'VIP' | 'ALL' }} */ (
        request.payload
      );
      try {
        return await askSupportAssistant(question, ticketTier);
      } catch (err) {
        // Gemini overloaded / rate-limited even after retries + fallback model → tell the client to retry.
        if (err?.name === 'LlmUnavailableError') {
          return h.response({ error: err.message }).code(503).header('Retry-After', '30');
        }
        throw err;
      }
    },
  },
];
