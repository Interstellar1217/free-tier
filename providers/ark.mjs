// 火山方舟（Ark）—— 国内直连，OpenAI 兼容接口。新用户每个模型 50 万 token 免费额度（以控制台为准）。
// 默认模型 doubao-seed-2-0-lite：同时支持文本与图片输入，一个模型覆盖 llm/vision。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'ark',
  label: '火山方舟',
  vendor: '火山引擎',
  homepage: 'https://console.volcengine.com/ark',
  docs: 'https://docs.volcengine.com/docs/82379',
  capabilities: ['llm', 'vision'],
  free: { amount: null, unit: 'token', period: 'month', note: '新用户每模型 50 万 tokens（控制台开通管理为准）；安心体验模式用完即停' },
  key: { env: 'ARK_API_KEY', required: true, signup: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey' },
  limits: { rpm: 60, timeoutMs: 45000 },
  cost: { llm: 1, vision: 1 },
  priority: 78,
  region: 'cn',
};

const BASE = 'https://ark.cn-beijing.volces.com/api/v3';

export async function call(action, input, ctx) {
  if (action !== 'llm' && action !== 'vision') throw Object.assign(new Error('ark 只支持 llm/vision'), { kind: 'BAD' });
  const content = typeof input?.image === 'string' && input.image !== ''
    ? [{ type: 'text', text: String(input?.prompt ?? '') }, { type: 'image_url', image_url: { url: input.image } }]
    : String(input?.prompt ?? '');
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content });
  const model = String(input?.model ?? 'doubao-seed-2-0-lite-260428');
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({ model, messages, max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))) }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('ark ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  return { cost: 1, text: b.choices?.[0]?.message?.content ?? '', model: b.model ?? model, usage: b.usage ?? null };
}

export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  let count = 0;
  try { count = parseJson(resp).data?.length ?? 0; } catch { /* 只看状态码 */ }
  return { ok: true, status: 'OK', note: '国内直连，可见模型 ' + count + ' 个' };
}
