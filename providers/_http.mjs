// providers/_http.mjs —— provider 共用的小工具（下划线开头，不会被当成插件加载）。
// 网关/WAF 有时会返回 200 但正文是 HTML，直接 JSON.parse 会抛 SyntaxError，
// 上层只看到一个没有 kind 的未知错误、既不冷却也不降级。这里统一转成 NET。

export function parseJson(resp) {
  try { return JSON.parse(resp.text); } catch {
    const preview = String(resp.text ?? '').replace(/\s+/g, ' ').slice(0, 120);
    throw Object.assign(new Error('响应不是 JSON: ' + preview), { kind: 'NET', status: resp.status ?? 0 });
  }
}
