// Pollinations —— 无 key 文生图。匿名有并发限制，出图约 2–8 秒；只当作生图兜底。
export const meta = {
  id: 'pollinations',
  label: 'Pollinations',
  vendor: 'Pollinations.AI',
  homepage: 'https://pollinations.ai',
  docs: 'https://github.com/pollinations/pollinations/blob/master/APIDOCS.md',
  capabilities: ['image'],
  free: { amount: null, unit: 'image', period: 'day', note: '匿名免费，约 1 次/5 秒；注册后额度更高' },
  key: { env: 'POLLINATIONS_TOKEN', required: false, signup: 'https://auth.pollinations.ai' },
  limits: { rpm: 6, timeoutMs: 60000 },
  cost: { image: 1 },
  priority: 40,
  region: 'global',
};

export async function call(action, input, ctx) {
  if (action !== 'image') throw Object.assign(new Error('pollinations 只支持 image'), { kind: 'BAD' });
  const prompt = String(input?.prompt ?? '').trim();
  if (prompt === '') throw Object.assign(new Error('pollinations.image 需要 prompt'), { kind: 'BAD' });
  const width = Math.max(256, Math.min(1536, Number(input?.width ?? 1024)));
  const height = Math.max(256, Math.min(1536, Number(input?.height ?? 1024)));
  const seed = Number.isFinite(input?.seed) ? Number(input.seed) : Math.floor(Math.random() * 1e6);
  const qs = new URLSearchParams({ width: String(width), height: String(height), seed: String(seed), nologo: 'true', model: String(input?.model ?? 'flux') });
  const headers = {};
  if (ctx.key !== '') headers.authorization = 'Bearer ' + ctx.key;
  const resp = await ctx.fetch('https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt) + '?' + qs.toString(), { method: 'GET', headers });
  if (resp.status !== 200) throw Object.assign(new Error('pollinations HTTP ' + resp.status), { kind: resp.status === 429 ? 'RATE' : resp.status >= 500 ? 'NET' : 'BAD', status: resp.status });
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length < 1024) throw Object.assign(new Error('pollinations 返回内容过小，疑似限流页'), { kind: 'RATE' });
  const mime = resp.headers.get('content-type') ?? 'image/jpeg';
  return { cost: 1, images: [{ mime, base64: buf.toString('base64'), bytes: buf.length, seed }] };
}

export async function probe(_key, ctx) {
  const resp = await ctx.fetch('https://image.pollinations.ai/prompt/ping?width=256&height=256&nologo=true&seed=1', { method: 'GET' });
  return resp.status === 200 ? { ok: true, status: 'OK', note: '出图链路可达' } : { ok: false, status: 'ERR', error: 'HTTP ' + resp.status };
}
