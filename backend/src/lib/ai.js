const { HttpError } = require('../middleware');

const DEFAULT_MODEL = process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini';

async function askOpenRouter({ system, messages }) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new HttpError(503, 'AI is not configured. Add OPENROUTER_API_KEY on the server.');
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'http://localhost:5173',
      'X-Title': 'TailorFlow',
    },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      messages: [{ role: 'system', content: system }, ...messages].slice(-12),
      temperature: 0.3,
      max_tokens: 700,
    }),
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30000) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `AI request failed (${res.status}).`;
    if (res.status === 401 || res.status === 403) throw new HttpError(502, 'AI provider rejected the request. Check the OpenRouter API key.');
    if (res.status === 429) throw new HttpError(429, 'AI is busy right now. Please try again in a moment.');
    throw new HttpError(502, msg);
  }
  const text = data?.choices?.[0]?.message?.content;
  if (!text || typeof text !== 'string') throw new HttpError(502, 'AI returned an empty response.');
  return { text: text.trim(), model: data.model || DEFAULT_MODEL };
}

module.exports = { askOpenRouter };
