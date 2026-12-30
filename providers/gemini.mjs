// Google AI Studio（Gemini）—— 免费档额度最大的一家，文本与看图都支持。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'gemini',
  label: 'Gemini (AI Studio)',
  vendor: 'Google',
  homepage: 'https://aistudio.google.com/apikey',
  docs: 'https://ai.google.dev/gemini-api/docs/rate-limits',
  capabilities: ['llm', 'vision', 'embed'],
  free: { amount: null, unit: 'request', period: 'day', note: 'Flash 类免费档约 10–15 RPM、250–1500 RPD，按模型浮动' },
  key: { env: 'GEMINI_API_KEY', required: true, signup: 'https://aistudio.google.com/apikey' },
  limits: { rpm: 10, timeoutMs: 45000 },
  cost: { llm: 1, vision: 1, embed: 1 },
  priority: 75,
  region: 'blocked-cn',
};

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

function parts(input) {
  const out = [{ text: String(input?.prompt ?? '') }];
  if (typeof input?.image === 'string' && input.image !== '') {
    const m = /^data:([^;]+);base64,(.*)$/.exec(input.image);
    if (m !== null) out.push({ inline_data: { mime_type: m[1], data: m[2] } });
    else if (/^https?:\/\//.test(input.image)) out.push({ file_data: { file_uri: input.image } });
  }
  return out;
}

function textsOf(value) {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value];
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).filter((v) => v.trim() !== '');
  return [];
}

export async function call(action, input, ctx) {
  if (action === 'embed') return embed(input, ctx);
  if (action !== 'llm' && action !== 'vision') throw Object.assign(new Error('gemini 只支持 llm/vision/embed'), { kind: 'BAD' });
  const model = String(input?.model ?? 'gemini-2.0-flash');
  const body = {
    contents: [{ role: 'user', parts: parts(input) }],
    generationConfig: { maxOutputTokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))) },
  };
  if (typeof input?.system === 'string' && input.system !== '') body.systemInstruction = { parts: [{ text: input.system }] };
  const resp = await ctx.request(BASE + '/models/' + model + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': ctx.key },
    body: JSON.stringify(body),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('gemini ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  const text = (b.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  return { cost: 1, text, model, usage: b.usageMetadata ?? null };
}

async function embed(input, ctx) {
  const texts = textsOf(input?.input);
  if (texts.length === 0) throw Object.assign(new Error('gemini embed 需要 input 文本'), { kind: 'BAD' });
  const model = String(input?.model ?? 'gemini-embedding-001');
  const requests = texts.map((text) => {
    const req = { model: 'models/' + model, content: { parts: [{ text }] } };
    if (Number.isFinite(input?.dimensions)) req.outputDimensionality = Number(input.dimensions);
    return req;
  });
  const resp = await ctx.request(BASE + '/models/' + model + ':batchEmbedContents', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': ctx.key },
    body: JSON.stringify({ requests }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('gemini ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = parseJson(resp);
  const vectors = (b.embeddings ?? []).map((e) => e.values ?? []);
  return { cost: 1, vectors, dimensions: vectors[0]?.length ?? 0, model, usage: null };
}

// 零成本：列模型验证 key
export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { 'x-goog-api-key': key || ctx.key } });
  if (resp.status === 400 || resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效或未启用' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  const n = (parseJson(resp).models ?? []).length;
  return { ok: true, status: 'OK', note: '可见模型 ' + n + ' 个' };
}
