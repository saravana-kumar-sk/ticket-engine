import { GoogleGenAI, type Content, type Part } from '@google/genai';
import {
  errorStatus,
  LlmUnavailableError,
  RETRYABLE_STATUS,
  TIMEOUT_STATUS,
  withRetry,
  withTimeout,
} from '../rag/queryService.js';
import { executeTool, functionDeclarations } from './tools.js';
import type { AgentBackend, AgentContext, AgentLlm, AgentResult, AgentTurn, ToolExecution } from './types.js';

export const AGENT_MODEL = process.env.GEMINI_AGENT_MODEL ?? 'gemini-3.5-flash-lite';
export const AGENT_FALLBACK_MODEL = process.env.GEMINI_AGENT_FALLBACK_MODEL ?? 'gemini-3.5-flash';
export const AGENT_TIMEOUT_MS = Number(process.env.GEMINI_AGENT_TIMEOUT_MS ?? 15000);
/** Upper bound on model ↔ tool round-trips per user message (prevents runaway loops). */
export const MAX_ITERATIONS = 5;
export const MAX_HISTORY_TURNS = 10;

export const AGENT_SYSTEM_INSTRUCTION = [
  'You are the ticket-engine customer support agent for the signed-in user.',
  'Rules:',
  '1. Before stating any policy, refund rule or eligibility, call search_policies and base the answer only on the passages it returns. Never invent policy rules.',
  '2. Before discussing or cancelling a booking, call get_booking_status (or list_my_bookings if the user did not give an id). Never invent booking ids, amounts or dates.',
  '3. Cancellation is two-step: call cancel_booking once to get a refund quote, show the refund amount and rule, and ask the user to reply "yes" to confirm. Only call cancel_booking again after the user confirms in a new message.',
  '4. Refund amounts come only from cancel_booking; never calculate them yourself.',
  '5. If a tool says a booking is not found, say you cannot find that booking on their account. Never reveal or guess other users\' data.',
  '6. Keep replies short and friendly, in plain text. Mention the policy document name when you cite a rule.',
].join('\n');

/** Production LLM: Gemini with function calling, retries on 429/5xx, per-call timeout, fallback model. */
export function createGeminiAgentLlm(apiKey = process.env.GEMINI_API_KEY): AgentLlm {
  if (!apiKey) throw new Error('GEMINI_API_KEY environment variable is required');
  const ai = new GoogleGenAI({ apiKey });
  let lastModel = AGENT_MODEL;

  const call = (model: string, contents: Content[]) =>
    withRetry(() =>
      withTimeout(
        (signal) =>
          ai.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction: AGENT_SYSTEM_INSTRUCTION,
              tools: [{ functionDeclarations }],
              temperature: 0,
              abortSignal: signal,
            },
          }),
        AGENT_TIMEOUT_MS
      )
    );

  return {
    get modelName() {
      return lastModel;
    },
    async generate(contents: Content[]): Promise<Content> {
      let response;
      try {
        response = await call(AGENT_MODEL, contents);
        lastModel = AGENT_MODEL;
      } catch (err) {
        const status = errorStatus(err) ?? 0;
        if (!RETRYABLE_STATUS.has(status) && status !== TIMEOUT_STATUS) throw err;
        try {
          response = await call(AGENT_FALLBACK_MODEL, contents);
          lastModel = AGENT_FALLBACK_MODEL;
        } catch (fallbackErr) {
          throw new LlmUnavailableError(fallbackErr);
        }
      }
      // Return the model's own Content unchanged: Gemini attaches thought signatures to
      // function-call parts that must be sent back verbatim on the next round.
      const content = response.candidates?.[0]?.content;
      return content && content.parts?.length ? { role: 'model', ...content } : { role: 'model', parts: [{ text: '' }] };
    },
  };
}

function historyToContents(history: AgentTurn[]): Content[] {
  return history
    .slice(-MAX_HISTORY_TURNS)
    .filter((t) => t.text.trim())
    .map((t) => ({ role: t.role, parts: [{ text: t.text.slice(0, 4000) }] }));
}

function finalText(content: Content): string {
  return (content.parts ?? [])
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

/**
 * Bounded ReAct-style tool loop.
 * `ctx.userId` is taken from the verified JWT by the caller and injected into every tool;
 * the model has no way to choose whose data a tool reads or changes.
 */
export async function runSupportAgent(
  input: { ctx: AgentContext; message: string; history?: AgentTurn[] },
  deps: { llm: AgentLlm; backend: AgentBackend }
): Promise<AgentResult> {
  const startedAt = Date.now();
  const { ctx, message } = input;
  const contents: Content[] = [
    ...historyToContents(input.history ?? []),
    { role: 'user', parts: [{ text: message }] },
  ];
  const toolsExecuted: ToolExecution[] = [];

  for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
    const modelContent = await deps.llm.generate(contents);
    contents.push(modelContent);

    const calls = (modelContent.parts ?? []).filter((p): p is Part & { functionCall: NonNullable<Part['functionCall']> } =>
      Boolean(p.functionCall)
    );
    if (calls.length === 0) {
      return {
        reply: finalText(modelContent) || "Sorry, I couldn't produce an answer. Please try rephrasing.",
        toolsExecuted,
        iterations: iteration,
        latencyMs: Date.now() - startedAt,
        model: deps.llm.modelName,
        stoppedReason: 'final_answer',
      };
    }

    const responseParts: Part[] = [];
    for (const { functionCall } of calls) {
      const name = functionCall.name ?? '';
      const t0 = Date.now();
      const { response, audit } = await executeTool(name, functionCall.args, ctx, deps.backend);
      toolsExecuted.push({ name, args: audit.args, status: audit.executionStatus, ms: Date.now() - t0 });
      // Audit failures must never break the user's request.
      await deps.backend.audit(ctx, audit).catch(() => undefined);
      responseParts.push({ functionResponse: { ...(functionCall.id ? { id: functionCall.id } : {}), name, response } });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  return {
    reply: "Sorry, I couldn't finish this request in a reasonable number of steps. Please try a simpler question.",
    toolsExecuted,
    iterations: MAX_ITERATIONS,
    latencyMs: Date.now() - startedAt,
    model: deps.llm.modelName,
    stoppedReason: 'max_iterations',
  };
}
