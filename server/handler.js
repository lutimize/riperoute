// HTTP handlers shared by the Vercel functions (api/*.js) and the local dev server.
import { step, StepError, MAX_BODY_BYTES, modelFor } from './model.js';

// Best-effort per-instance limit so one visitor cannot drain the free hosted key.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_STEPS = 70;
const hits = new Map();
function allow(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_STEPS) { hits.set(ip, list); return false; }
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return true;
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY_BYTES) throw new StepError('too_large', 413, 'Request body too large.');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export async function handleStep(req, res) {
  if (req.method !== 'POST') return send(res, 405, { code: 'method_not_allowed', message: 'POST only.' }, { Allow: 'POST' });
  if (!String(req.headers['content-type'] || '').includes('application/json')) return send(res, 415, { code: 'bad_request', message: 'JSON only.' });
  const userKey = String(req.headers['x-gemini-key'] || '').trim();
  if (userKey && !/^[A-Za-z0-9_\-]{30,60}$/.test(userKey)) return send(res, 400, { code: 'bad_key', message: 'That does not look like a Gemini API key.' });
  const apiKey = userKey || process.env.GEMINI_API_KEY;
  if (!apiKey) return send(res, 503, { code: 'no_key', message: 'This deployment has no hosted model key. Paste your own Gemini key or watch the recorded run.' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
  if (!userKey && !allow(ip)) return send(res, 429, { code: 'rate_limited', message: 'Too many agent steps from this address. Try again in a few minutes, use your own key, or watch the recorded run.' }, { 'Retry-After': '120' });
  try {
    const body = await readJson(req);
    return send(res, 200, await step({ role: body.role, contents: body.contents, apiKey }));
  } catch (e) {
    if (e instanceof SyntaxError) return send(res, 400, { code: 'bad_request', message: 'Body is not valid JSON.' });
    if (e instanceof StepError) return send(res, e.status, { code: e.code, message: e.message, retry_after: e.retryAfter }, e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
    console.error('step failed', e?.name, e?.message);
    return send(res, 500, { code: 'internal', message: 'Unexpected server error.' });
  }
}

export function handleHealth(req, res) {
  return send(res, 200, { ok: true, hosted_key: Boolean(process.env.GEMINI_API_KEY), models: { intake: modelFor('intake'), dispatch: modelFor('dispatch'), messenger: modelFor('messenger') } });
}
