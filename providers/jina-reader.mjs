// Jina Reader —— 把任意网页转成干净 Markdown。无 key 也能用（IP 限 20 RPM），配 key 提到 200 RPM。
export const meta = {
  id: 'jina-reader',
  label: 'Jina Reader',
  vendor: 'Jina AI',
  homepage: 'https://jina.ai/reader',
  docs: 'https://jina.ai/reader/#apiformat',
  capabilities: ['extract'],
  free: { amount: null, unit: 'request', period: 'month', note: '无 key 20 RPM；免费 key 200 RPM，额度不封顶但限速' },
  key: { env: 'JINA_API_KEY', required: false, signup: 'https://jina.ai/reader' },
  limits: { rpm: 20, timeoutMs: 25000 },
  cost: { extract: 1 },
  priority: 80,
  region: 'global',
};

export async function call(action, input, ctx) {
  if (action !== 'extract') throw Object.assign(new Error('jina-reader 只支持 extract'), { kind: 'BAD' });
  const target = String(input?.url ?? '').trim();
  if (!/^https?:\/\//i.test(target)) throw Object.assign(new Error('jina-reader 需要 http(s) url'), { kind: 'BAD' });
  const headers = { accept: 'text/plain', 'x-respond-with': 'markdown' };
  if (ctx.key !== '') headers.authorization = 'Bearer ' + ctx.key;
  const resp = await ctx.request('https://r.jina.ai/' + target, { method: 'GET', headers });
  if (resp.kind !== 'OK') throw Object.assign(new Error('jina ' + resp.status + ' ' + resp.text.slice(0, 160)), { kind: resp.kind, status: resp.status });
  const text = resp.text;
  const title = (/^Title:\s*(.+)$/m.exec(text)?.[1] ?? '').trim();
  const body = text.replace(/^(Title|URL Source|Published Time|Markdown Content):.*$/gm, '').trim();
  return {
    cost: 1,
    pages: [{ url: target, title, text: body.slice(0, 40000) }],
    truncated: body.length > 40000,
  };
}

// 零成本：GET 首页确认服务可达；有 key 时 401 会直接暴露
export async function probe(key, ctx) {
  const headers = key === '' ? {} : { authorization: 'Bearer ' + key };
  const resp = await ctx.request('https://r.jina.ai/https://example.com', { method: 'GET', headers });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: resp.text.slice(0, 120) };
  return { ok: true, status: 'OK', note: key === '' ? '匿名 20 RPM' : '已配 key，200 RPM' };
}
