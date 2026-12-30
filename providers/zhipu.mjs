// 智谱 GLM —— GLM-4-Flash 长期免费，国内直连。适合做「成本为零」的默认 LLM。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'zhipu',
  label: '智谱 GLM',
  vendor: '智谱 AI',
  homepage: 'https://open.bigmodel.cn',
  docs: 'https://open.bigmodel.cn/dev/api',
  capabilities: ['llm', 'vision', 'embed'],
  free: { amount: null, unit: 'token', period: 'month', note: 'GLM-4-Flash / 4.5-Flash 免费调用（有限速）；其余模型新账号送额度' },
  key: { env: 'ZHIPU_API_KEY', required: true, signup: 'https://open.bigmodel.cn/usercenter/apikeys' },
  limits: { rpm: 30, timeoutMs: 45000 },
  cost: { llm: 1, vision: 1, embed: 1 },
  priority: 80,
  region: 'cn',
};

const BASE = 'https://open.bigmodel.cn/api/paas/v4';

function textsOf(value) {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value];
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).filter((v) => v.trim() !== '');
  return [];
}

export async function call(action, input, ctx) {
  if (action === 'embed') return embed(input, ctx);
  if (action !== 'llm' && action !== 'vision') throw Object.assign(new Error('zhipu 只支持 llm/vision/embed'), { kind: 'BAD' });
  const content = typeof input?.image === 'string' && input.image !== ''
    ? [{ type: 'text', text: String(input?.prompt ?? '') }, { type: 'image_url', image_url: { url: input.image } }]
    : String(input?.prompt ?? '');
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content });
  const model = String(input?.model ?? (action === 'vision' ? 'glm-4v-flash' : 'glm-4-flash'));
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({ model, messages, max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))) }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('zhipu ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  return { cost: 1, text: b.choices?.[0]?.message?.content ?? '', model: b.model ?? model, usage: b.usage ?? null };
}

async function embed(input, ctx) {
  const texts = textsOf(input?.input);
  if (texts.length === 0) throw Object.assign(new Error('zhipu embed 需要 input 文本'), { kind: 'BAD' });
  const model = String(input?.model ?? 'embedding-3');
  const resp = await ctx.request(BASE + '/embeddings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({ model, input: texts }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('zhipu ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  const rows = [...(b.data ?? [])].sort((a, c) => (a.index ?? 0) - (c.index ?? 0));
  const vectors = rows.map((r) => r.embedding ?? []);
  return { cost: 1, vectors, dimensions: vectors[0]?.length ?? 0, model: b.model ?? model, usage: b.usage ?? null };
}

export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  return { ok: true, status: 'OK', note: '国内直连' };
}
