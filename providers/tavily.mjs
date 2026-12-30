// Tavily —— 搜索与正文抽取，免费档 1000 credits / 月。
// /usage 端点可零成本读取真实剩余额度，所以这家用远程额度，不靠本地记账。
import { parseJson } from './_http.mjs';
export const meta = {
  id: 'tavily',
  label: 'Tavily',
  vendor: 'Tavily',
  homepage: 'https://app.tavily.com/home',
  docs: 'https://docs.tavily.com/documentation/api-reference',
  capabilities: ['search', 'extract'],
  free: { amount: 1000, unit: 'credits', period: 'month', note: 'basic 搜索 1 credit/次，advanced 2；extract 1 credit/5 页' },
  key: { env: 'TAVILY_API_KEY', required: true, signup: 'https://app.tavily.com/home' },
  limits: { rpm: 100, timeoutMs: 20000 },
  cost: { search: 1, extract: 1 },
  priority: 90,
  region: 'global',
};

const BASE = 'https://api.tavily.com';

export async function call(action, input, ctx) {
  if (action === 'search') {
    const query = String(input?.query ?? '').trim();
    if (query === '') throw Object.assign(new Error('tavily.search 需要 query'), { kind: 'BAD' });
    const depth = input?.depth === 'advanced' ? 'advanced' : 'basic';
    const resp = await ctx.request(BASE + '/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
      body: JSON.stringify({
        query,
        max_results: Math.max(1, Math.min(20, Number(input?.max ?? 6))),
        search_depth: depth,
        include_answer: input?.answer === true,
        include_raw_content: false,
      }),
    });
    if (resp.kind !== 'OK') throw Object.assign(new Error('tavily ' + resp.status + ' ' + resp.text.slice(0, 160)), { kind: resp.kind, status: resp.status });
    const body = parseJson(resp);
    return {
      cost: depth === 'advanced' ? 2 : 1,
      sources: (body.results ?? []).map((r) => ({ url: r.url, title: r.title, snippet: String(r.content ?? '').slice(0, 500), score: r.score })),
      answer: body.answer ?? null,
    };
  }
  if (action === 'extract') {
    const urls = Array.isArray(input?.urls) ? input.urls : [input?.url].filter(Boolean);
    if (urls.length === 0) throw Object.assign(new Error('tavily.extract 需要 url 或 urls'), { kind: 'BAD' });
    const resp = await ctx.request(BASE + '/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
      body: JSON.stringify({ urls: urls.slice(0, 5), format: 'markdown' }),
    });
    if (resp.kind !== 'OK') throw Object.assign(new Error('tavily ' + resp.status + ' ' + resp.text.slice(0, 160)), { kind: resp.kind, status: resp.status });
    const body = parseJson(resp);
    const pages = (body.results ?? []).map((r) => ({ url: r.url, title: r.title ?? '', text: r.raw_content ?? '' }));
    return { cost: Math.ceil(pages.length / 5) || 1, pages, failed: body.failed_results ?? [] };
  }
  throw Object.assign(new Error('tavily 不支持 action=' + action), { kind: 'BAD' });
}

// 零成本：/usage 返回计划名、总量与已用量。401 即 key 失效。
export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/usage', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效或已撤销' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: resp.text.slice(0, 160) };
  const b = parseJson(resp);
  const plan = b.account ?? {};
  return {
    ok: true,
    status: 'OK',
    plan: plan.current_plan ?? '?',
    used: plan.plan_usage ?? 0,
    limit: plan.plan_limit ?? null,
    remaining: plan.plan_limit == null ? null : Math.max(0, plan.plan_limit - (plan.plan_usage ?? 0)),
    note: '真实额度来自 /usage，零成本',
  };
}

export async function quota(key, ctx) {
  const out = await probe(key, ctx);
  if (!out.ok) return null;
  return { amount: out.limit, used: out.used, remaining: out.remaining, plan: out.plan, source: 'remote' };
}
