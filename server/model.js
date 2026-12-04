// One model turn against the Gemini API. Stateless: the caller owns the conversation.
import { ROLES, MODEL, ROLE_MODELS, KICKOFF_PREFIX } from '../public/spec.js';

export function modelFor(role) {
  return process.env[`GEMINI_MODEL_${String(role).toUpperCase()}`] || process.env.GEMINI_MODEL || ROLE_MODELS[role] || MODEL;
}

export const MAX_BODY_BYTES = 600_000;
export class StepError extends Error {
  constructor(code, status, message, retryAfter, detail) { super(message); this.code = code; this.status = status; this.retryAfter = retryAfter; this.detail = detail; }
}

export function validate(role, contents) {
  if (!Object.hasOwn(ROLES, role)) throw new StepError('bad_role', 400, 'Unknown agent role.');
  if (!Array.isArray(contents) || contents.length < 1 || contents.length > 80) throw new StepError('bad_request', 400, 'contents must be a non-empty array.');
  const first = contents[0];
  const t = first?.parts?.[0]?.text;
  if (first?.role !== 'user' || typeof t !== 'string' || !t.startsWith(`${KICKOFF_PREFIX}${role}/v1`)) throw new StepError('bad_request', 400, 'Only RipeRoute conversations are accepted.');
  contents.forEach((c, i) => {
    if (c.role !== (i % 2 === 0 ? 'user' : 'model')) throw new StepError('bad_request', 400, 'Turns must alternate user/model.');
    if (!Array.isArray(c.parts) || !c.parts.length) throw new StepError('bad_request', 400, 'Empty turn.');
    if (i > 0 && c.role === 'user' && !c.parts.every((p) => p.functionResponse || (typeof p.text === 'string' && p.text.length < 200))) {
      throw new StepError('bad_request', 400, 'Later user turns may only carry tool results.');
    }
  });
  if (contents.at(-1).role !== 'user') throw new StepError('bad_request', 400, 'The last turn must be the user turn.');
}

export async function step({ role, contents, apiKey }) {
  validate(role, contents);
  const model = modelFor(role);
  const spec = ROLES[role];
  const body = {
    systemInstruction: { parts: [{ text: spec.system }] },
    contents,
    tools: [{ functionDeclarations: spec.tools }],
    toolConfig: { functionCallingConfig: { mode: 'ANY' } },
  };
  let r;
  try {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(110_000),
    });
  } catch (e) {
    throw new StepError('upstream_unreachable', 503, 'The model API could not be reached.', 10);
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 429) {
    const qid = (j?.error?.details || []).find((d) => d.violations)?.violations?.[0]?.quotaId || '';
    if (/PerDay/i.test(qid)) throw new StepError('model_daily_quota', 429, `The free daily quota for ${model} is used up. Watch the recorded run, or paste your own Gemini key.`, undefined, qid);
    const info = (j?.error?.details || []).find((d) => d.retryDelay)?.retryDelay;
    const wait = Math.min(60, Math.max(5, Math.ceil(parseFloat(info) || 30)));
    throw new StepError('model_rate_limited', 429, 'The free model quota is busy. Retrying shortly, or watch the recorded run.', wait, String(j?.error?.message || '').slice(0, 300) + ' ' + JSON.stringify((j?.error?.details || []).find((d) => d.violations)?.violations?.[0]?.quotaId || ''));
  }
  if (r.status >= 500) throw new StepError('model_unavailable', 503, 'The model API is temporarily unavailable.', 10);
  if (!r.ok) throw new StepError('model_error', 502, `Model API error ${r.status}: ${String(j?.error?.message || '').slice(0, 200)}`);
  const cand = j.candidates?.[0];
  if (!cand?.content?.parts?.length) throw new StepError('empty_reply', 502, `The model returned no content (${cand?.finishReason || j.promptFeedback?.blockReason || 'unknown'}).`, 5);
  return { content: { role: 'model', parts: cand.content.parts }, finishReason: cand.finishReason, usage: j.usageMetadata || null, model };
}
