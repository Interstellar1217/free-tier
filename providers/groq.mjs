// Groq —— 免费档 LLM，推理极快（LPU）。免费额度靠速率限制而非月度 credit。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'groq',
  label: 'Groq',
  vendor: 'Groq',
  homepage: 'https://console.groq.com',
  docs: 'https://console.groq.com/docs/api-reference',
  capabilities: ['llm'],
  free: { amount: null, unit: 'request', period: 'day', note: '免费档按模型限 RPM/RPD，无月度 credit；llama-3.3-70b 约 30 RPM' },
  key: { env: 'GROQ_API_KEY', required: true, signup: 'https://console.groq.com/keys' },
  limits: { rpm: 30, timeoutMs: 45000 },
  cost: { llm: 1 },
  priority: 70,
  region: 'global',
};

const BASE = 'https://api.groq.com/openai/v1';

export async function call(action, input, ctx) {
  if (action !== 'llm') throw Object.assign(new Error('groq 只支持 llm'), { kind: 'BAD' });
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content: String(input?.prompt ?? '') });
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({
      model: String(input?.model ?? 'llama-3.3-70b-versatile'),
      messages,
      max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))),
      temperature: Number.isFinite(input?.temperature) ? Number(input.temperature) : 0.6,
    }),
  });
  if (resp.kind !== 'OK') {
    const err = Object.assign(new Error('groq ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
    throw err;
  }
  const body = parseJson(resp);
  return {
    cost: 1,
    text: body.choices?.[0]?.message?.content ?? '',
    model: body.model ?? null,
    usage: body.usage ?? null,
  };
}

// 零成本：列模型即证明 key 有效
export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  const n = (parseJson(resp).data ?? []).length;
  return { ok: true, status: 'OK', note: '可用模型 ' + n + ' 个' };
}
