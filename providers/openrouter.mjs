// OpenRouter —— 聚合网关，`:free` 后缀模型不收钱。有 /key 端点，额度可远程读。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'openrouter',
  label: 'OpenRouter',
  vendor: 'OpenRouter',
  homepage: 'https://openrouter.ai/keys',
  docs: 'https://openrouter.ai/docs/api-reference/overview',
  capabilities: ['llm'],
  free: { amount: null, unit: 'request', period: 'day', note: '免费模型（id 带 :free）约 20 RPM、50 次/天（累计充值满 $10 后升到 1000/天）' },
  key: { env: 'OPENROUTER_API_KEY', required: true, signup: 'https://openrouter.ai/keys' },
  limits: { rpm: 20, timeoutMs: 60000 },
  cost: { llm: 1 },
  priority: 60,
  region: 'blocked-cn',
};

const BASE = 'https://openrouter.ai/api/v1';

export async function call(action, input, ctx) {
  if (action !== 'llm') throw Object.assign(new Error('openrouter 只支持 llm'), { kind: 'BAD' });
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content: String(input?.prompt ?? '') });
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + ctx.key,
      'HTTP-Referer': 'https://localhost',
      'X-Title': 'glean',
    },
    body: JSON.stringify({
      model: String(input?.model ?? 'deepseek/deepseek-chat-v3-0324:free'),
      messages,
      max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))),
    }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('openrouter ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  return { cost: 1, text: b.choices?.[0]?.message?.content ?? '', model: b.model ?? null, usage: b.usage ?? null };
}

// 零成本：/key 直接给用量、上限与是否免费档
export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/key', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  const d = parseJson(resp).data ?? {};
  return {
    ok: true,
    status: 'OK',
    plan: d.is_free_tier === true ? 'free-tier' : 'paid-tier',
    used: d.usage ?? 0,
    limit: d.limit ?? null,
    remaining: d.limit == null ? null : Math.max(0, d.limit - (d.usage ?? 0)),
    note: '额度来自 /key',
  };
}

export async function quota(key, ctx) {
  const out = await probe(key, ctx);
  if (!out.ok) return null;
  return { amount: out.limit, used: out.used, remaining: out.remaining, plan: out.plan, source: 'remote' };
}
