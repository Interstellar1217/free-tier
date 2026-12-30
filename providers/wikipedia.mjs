// Wikipedia —— 无 key 知识检索。REST 搜索端点给标题+摘录，适合做事实兜底。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'wikipedia',
  label: 'Wikipedia',
  vendor: 'Wikimedia',
  homepage: 'https://zh.wikipedia.org',
  docs: 'https://www.mediawiki.org/wiki/API:REST_API',
  capabilities: ['search'],
  free: { amount: null, unit: 'request', period: 'month', note: '完全免费；建议带 UA 并控制频率' },
  key: { env: '', required: false, signup: null },
  limits: { rpm: 60, timeoutMs: 15000 },
  cost: { search: 1 },
  priority: 30,
  region: 'global',
};

const HOSTS = ['https://zh.wikipedia.org', 'https://en.wikipedia.org'];
const UA = 'glean/0.1 (https://github.com/Interstellar1217/glean)';

export async function call(action, input, ctx) {
  if (action !== 'search') throw Object.assign(new Error('wikipedia 只支持 search'), { kind: 'BAD' });
  const query = String(input?.query ?? '').trim();
  if (query === '') throw Object.assign(new Error('wikipedia.search 需要 query'), { kind: 'BAD' });
  const limit = Math.max(1, Math.min(10, Number(input?.max ?? 5)));
  let lastError = null;
  for (const host of HOSTS) {
    const url = host + '/w/rest.php/v1/search/page?q=' + encodeURIComponent(query) + '&limit=' + limit;
    const resp = await ctx.request(url, { method: 'GET', headers: { accept: 'application/json', 'user-agent': UA } });
    if (resp.kind !== 'OK') { lastError = Object.assign(new Error('wikipedia ' + resp.status), { kind: resp.kind, status: resp.status }); continue; }
    const body = parseJson(resp);
    const pages = (body.pages ?? []).map((p) => ({
      url: host + '/wiki/' + encodeURIComponent(p.key ?? p.title ?? ''),
      title: p.title ?? '',
      snippet: String(p.excerpt ?? p.description ?? '').replace(/<[^>]+>/g, '').trim(),
    })).filter((p) => p.title !== '');
    if (pages.length > 0) return { cost: 1, sources: pages };
  }
  throw lastError ?? Object.assign(new Error('wikipedia 无结果'), { kind: 'BAD' });
}

export async function probe(_key, ctx) {
  const resp = await ctx.request('https://zh.wikipedia.org/w/rest.php/v1/search/page?q=test&limit=1', { method: 'GET', headers: { accept: 'application/json', 'user-agent': UA } });
  return resp.status === 200 ? { ok: true, status: 'OK' } : { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
}
