// 插件模板 —— 复制本文件改名即可接入新一家。
// 只要 meta.id 唯一、capabilities 非空、导出 call()，registry 会自动发现。
// 命名约定：文件名 = meta.id，全小写连字符。

export const meta = {
  id: 'template',
  label: '示例服务',
  vendor: 'Example',
  homepage: 'https://example.com',
  docs: 'https://example.com/docs',
  capabilities: ['search'],            // search | extract | llm | vision | image | embed
  free: { amount: 100, unit: 'request', period: 'month', note: '免费档说明' },
  key: { env: 'EXAMPLE_API_KEY', required: true, signup: 'https://example.com/signup' },
  limits: { rpm: 60, timeoutMs: 20000 },
  cost: { search: 1 },                 // 每次调用扣多少额度单位
  priority: 50,                        // 同能力下越大越先用
  region: 'global',                    // global | blocked-cn
};

export async function call(action, input, ctx) {
  // ctx = { key, request(url, init), fetch(url, init), timeoutMs, now }
  const resp = await ctx.request('https://example.com/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({ q: input?.query ?? '' }),
  });
  if (resp.kind !== 'OK') {
    // kind 由 registry 分类：AUTH / QUOTA / RATE / NET / BAD
    throw Object.assign(new Error('example ' + resp.status), { kind: resp.kind, status: resp.status });
  }
  return { cost: 1, sources: [] };
}

// 可选：零成本校验（列模型、读 /usage 之类）。不实现就只校验 key 存在。
export async function probe(key, ctx) {
  return { ok: true, status: 'OK' };
}

// 可选：远程真实额度。返回 { amount, used, remaining, plan } 后 status() 会优先用它。
// export async function quota(key, ctx) { ... }
