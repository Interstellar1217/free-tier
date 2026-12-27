// DuckDuckGo —— 无 key 网页搜索。解析 html 版结果，反爬触发时降级到 lite 版。
// 只做兜底：结果质量一般，能拿到 url/title/snippet 就够。
export const meta = {
  id: 'duckduckgo',
  label: 'DuckDuckGo',
  vendor: 'DuckDuckGo',
  homepage: 'https://duckduckgo.com',
  docs: 'https://html.duckduckgo.com/html/',
  capabilities: ['search'],
  free: { amount: null, unit: 'request', period: 'month', note: '无官方 API，HTML 端点免费；高频会触发 202 反爬' },
  key: { env: '', required: false, signup: null },
  limits: { rpm: 15, timeoutMs: 15000 },
  cost: { search: 1 },
  priority: 40,
  region: 'blocked-cn',
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const ENDPOINTS = ['https://html.duckduckgo.com/html/', 'https://lite.duckduckgo.com/lite/'];

const decode = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const clean = (html) => decode(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const unwrap = (href) => {
  const m = /[?&]uddg=([^&]+)/.exec(href);
  return m === null ? href : decodeURIComponent(m[1]);
};

function parseHtml(html) {
  const out = [];
  const seen = new Set();
  const re = /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="[^"]*\bresult__a\b|<\/body>|$)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const url = unwrap(decode(m[1] ?? ''));
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const snippet = /<a[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(m[3] ?? '');
    out.push({ url, title: clean(m[2]), snippet: snippet === null ? '' : clean(snippet[1]) });
  }
  if (out.length > 0) return out;
  const liteRe = /<a[^>]+class="[^"]*\bresult-link\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td[^>]*class="[^"]*\bresult-snippet\b[^"]*"[^>]*>([\s\S]*?)<\/td>/g;
  let l;
  while ((l = liteRe.exec(html)) !== null) {
    const url = unwrap(decode(l[1] ?? ''));
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: clean(l[2]), snippet: clean(l[3]) });
  }
  return out;
}

export async function call(action, input, ctx) {
  if (action !== 'search') throw Object.assign(new Error('duckduckgo 只支持 search'), { kind: 'BAD' });
  const query = String(input?.query ?? '').trim();
  if (query === '') throw Object.assign(new Error('duckduckgo.search 需要 query'), { kind: 'BAD' });
  const max = Math.max(1, Math.min(10, Number(input?.max ?? 6)));
  let lastError = null;
  for (const endpoint of ENDPOINTS) {
    const resp = await ctx.request(endpoint, {
      method: 'POST',
      headers: {
        'user-agent': UA,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      body: new URLSearchParams({ q: query, b: '', kl: 'wt-wt' }).toString(),
    });
    if (resp.status === 202 || /anomaly|challenge-platform|unusual\s+traffic/i.test(resp.text)) {
      lastError = Object.assign(new Error('DuckDuckGo 反爬限流'), { kind: 'RATE', status: 202 });
      continue;
    }
    if (resp.kind !== 'OK') { lastError = Object.assign(new Error('duckduckgo ' + resp.status), { kind: resp.kind, status: resp.status }); continue; }
    const sources = parseHtml(resp.text);
    if (sources.length > 0) return { cost: 1, sources: sources.slice(0, max) };
  }
  throw lastError ?? Object.assign(new Error('DuckDuckGo 无结果'), { kind: 'BAD' });
}

export async function probe(_key, ctx) {
  const resp = await ctx.request('https://duckduckgo.com/', { method: 'GET', headers: { 'user-agent': UA } });
  return resp.status === 200 ? { ok: true, status: 'OK', note: '首页可达（能否搜索以实调为准）' }
    : { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
}
