// 腾讯云 TokenHub（混元）—— 国内直连，OpenAI 兼容接口。新人每个模型 100 万 token，有效期 1 年。
// 默认模型 hy4-flash 支持文本与图片输入；向量默认用 kinfra-text-embedding-0.6b。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'tokenhub',
  label: '腾讯云 TokenHub',
  vendor: '腾讯云',
  homepage: 'https://console.cloud.tencent.com/tokenhub/models',
  docs: 'https://cloud.tencent.com/document/product/555/97731',
  capabilities: ['llm', 'vision', 'embed'],
  free: { amount: null, unit: 'token', period: 'month', note: '新人每模型 100 万 tokens（有效期 1 年，活动领取截止 2026-12-31）；超额默认停服' },
  key: { env: 'TOKENHUB_API_KEY', required: true, signup: 'https://console.cloud.tencent.com/tokenhub/api-key' },
  limits: { rpm: 60, timeoutMs: 45000 },
  cost: { llm: 1, vision: 1, embed: 1 },
  priority: 84,
  region: 'cn',
};

const BASE = 'https://tokenhub.tencentmaas.com/v1';

function textsOf(value) {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value];
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).filter((v) => v.trim() !== '');
  return [];
}

export async function call(action, input, ctx) {
  if (action === 'embed') return embed(input, ctx);
  if (action !== 'llm' && action !== 'vision') throw Object.assign(new Error('tokenhub 只支持 llm/vision/embed'), { kind: 'BAD' });
  const content = typeof input?.image === 'string' && input.image !== ''
    ? [{ type: 'text', text: String(input?.prompt ?? '') }, { type: 'image_url', image_url: { url: input.image } }]
    : String(input?.prompt ?? '');
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content });
  const model = String(input?.model ?? 'hy4-flash');
  const body = { model, messages, max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))) };
  // 思考档位按需传（low/high/max）。不传时各家默认；注意部分模型（如 glm-5.3-flash）不支持 disabled。
  if (typeof input?.thinking === 'string' && input.thinking !== '') body.thinking = { type: input.thinking };
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify(body),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('tokenhub ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  return { cost: 1, text: b.choices?.[0]?.message?.content ?? '', model: b.model ?? model, usage: b.usage ?? null };
}

async function embed(input, ctx) {
  const texts = textsOf(input?.input);
  if (texts.length === 0) throw Object.assign(new Error('tokenhub embed 需要 input 文本'), { kind: 'BAD' });
  const model = String(input?.model ?? 'kinfra-text-embedding-0.6b');
  const resp = await ctx.request(BASE + '/embeddings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({ model, input: texts }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('tokenhub ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  const rows = [...(b.data ?? [])].sort((a, c) => (a.index ?? 0) - (c.index ?? 0));
  const vectors = rows.map((r) => r.embedding ?? []);
  return { cost: 1, vectors, dimensions: vectors[0]?.length ?? 0, model: b.model ?? model, usage: b.usage ?? null };
}

export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  let count = 0;
  try { count = parseJson(resp).data?.length ?? 0; } catch { /* 只看状态码 */ }
  return { ok: true, status: 'OK', note: '国内直连，可见模型 ' + count + ' 个' };
}
