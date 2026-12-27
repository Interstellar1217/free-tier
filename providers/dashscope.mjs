// 阿里云百炼（DashScope）—— 国内直连，OpenAI 兼容接口。qwen-flash 单价极低，新账号有免费额度。
export const meta = {
  id: 'dashscope',
  label: '百炼 Qwen',
  vendor: '阿里云',
  homepage: 'https://bailian.console.aliyun.com',
  docs: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
  capabilities: ['llm', 'vision'],
  free: { amount: null, unit: 'token', period: 'month', note: '新账号赠送免费额度；qwen-flash 日常单价约 0.00015 元/千 token' },
  key: { env: 'DASHSCOPE_API_KEY', required: true, signup: 'https://bailian.console.aliyun.com' },
  limits: { rpm: 60, timeoutMs: 45000 },
  cost: { llm: 1, vision: 1 },
  priority: 85,
  region: 'cn',
};

const BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

export async function call(action, input, ctx) {
  if (action !== 'llm' && action !== 'vision') throw Object.assign(new Error('dashscope 只支持 llm/vision'), { kind: 'BAD' });
  const content = [{ type: 'text', text: String(input?.prompt ?? '') }];
  if (typeof input?.image === 'string' && input.image !== '') content.push({ type: 'image_url', image_url: { url: input.image } });
  const messages = [];
  if (typeof input?.system === 'string' && input.system !== '') messages.push({ role: 'system', content: input.system });
  messages.push({ role: 'user', content: content.length === 1 ? content[0].text : content });
  const model = String(input?.model ?? (action === 'vision' ? 'qwen-vl-plus' : 'qwen-flash'));
  const resp = await ctx.request(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ctx.key },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: Math.max(1, Math.min(8192, Number(input?.maxTokens ?? 1024))),
      temperature: Number.isFinite(input?.temperature) ? Number(input.temperature) : 0.6,
    }),
  });
  if (resp.kind !== 'OK') throw Object.assign(new Error('dashscope ' + resp.status + ' ' + resp.text.slice(0, 200)), { kind: resp.kind, status: resp.status });
  const b = JSON.parse(resp.text);
  return { cost: 1, text: b.choices?.[0]?.message?.content ?? '', model: b.model ?? model, usage: b.usage ?? null };
}

// 零成本：列模型验证 key（不带 key 会 401）
export async function probe(key, ctx) {
  const resp = await ctx.request(BASE + '/models', { method: 'GET', headers: { authorization: 'Bearer ' + (key || ctx.key) } });
  if (resp.status === 401 || resp.status === 403) return { ok: false, status: 'AUTH', error: 'key 无效' };
  if (resp.kind !== 'OK') return { ok: false, status: resp.kind, error: 'HTTP ' + resp.status };
  const n = (JSON.parse(resp.text).data ?? []).length;
  return { ok: true, status: 'OK', note: '国内直连，可见模型 ' + n + ' 个' };
}
