// probe-live.mjs —— 联网检查：只有手动运行才会发请求，会消耗少量免费额度。
// 用法：
//   node scripts/probe-live.mjs          只做零成本校验：读 /usage、列模型、检查配置
//   node scripts/probe-live.mjs --calls  额外实调 search / extract / llm / embed，各用 1 份额度
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProviders, probeProvider, invoke, readUsage, monthKey, classify, resolveKey } from '../registry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CALLS = process.argv.includes('--calls');
let pass = 0; let fail = 0; let skip = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log('  ✓ ' + name + (detail ? '  ' + detail : '')); }
  else { fail += 1; console.log('  ✗ ' + name + (detail ? '  ' + detail : '')); }
};
const na = (name, detail = '') => { skip += 1; console.log('  - ' + name + '  ' + detail); };

console.log('[1] 插件发现');
const providers = await listProviders({ refresh: true });
const invalid = providers.filter((p) => p.invalid !== undefined);
ok('无无效插件', invalid.length === 0, invalid.map((p) => p.id + ':' + p.invalid).join(' '));
ok('有可调用的 provider', providers.length >= 8, '共 ' + providers.length + ' 家');

console.log('\n[2] 文档与密钥纪律');
const files = readdirSync(join(ROOT, 'providers')).filter((f) => f.endsWith('.mjs'));
const leak = files.filter((f) => /(tvly-[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{16,}|Bearer [A-Za-z0-9_-]{20,})/.test(readFileSync(join(ROOT, 'providers', f), 'utf8')));
ok('providers/ 无明文密钥', leak.length === 0, leak.join(' '));

console.log('\n[3] 错误分类');
ok('401 → AUTH', classify(401) === 'AUTH');
ok('429 含 quota → QUOTA', classify(429, '{"error":"quota exceeded"}') === 'QUOTA');
ok('429 普通限流 → RATE', classify(429, 'slow down') === 'RATE');
ok('503 → NET', classify(503) === 'NET');
ok('422 → BAD', classify(422) === 'BAD');

console.log('\n[4] 零成本探测：只探测已配 key 或免 key 的服务');
const configured = providers.filter((p) => p.invalid === undefined && (p.key?.required === false || resolveKey(p) !== ''));
if (configured.length === 0) na('没有任何已配置的 provider', '在 .env 里填一个 key 再跑');
for (const p of configured) {
  const out = await probeProvider(p.id);
  const detail = out.ok === false
    ? (out.status ?? 'ERR') + ' ' + (out.error ?? '')
    : [out.plan, out.remaining !== undefined && out.remaining !== null ? '余 ' + out.remaining : '', out.note ?? ''].filter(Boolean).join(' · ');
  ok('probe ' + p.id, out.ok === true, detail);
}

console.log('\n[5] 缺失 key 的报错可读');
const missingIds = providers.filter((p) => p.invalid === undefined && p.key?.required !== false && !p.keyPresent && p.capabilities.includes('llm')).map((p) => p.id);
if (missingIds.length === 0) {
  na('没有未配置 key 的 LLM 可测');
} else {
  const noKey = await invoke('llm', { prompt: 'ping' }, { only: missingIds });
  ok('未配 key 时给出变量名', noKey.ok === false && /缺 key|候选都不可用/.test(String(noKey.error)), String(noKey.error).slice(0, 80));
}

if (CALLS) {
  console.log('\n[6] 实调：每项消耗 1 份左右额度');
  const search = await invoke('search', { query: 'free tier api rate limit', max: 2 });
  ok('search', search.ok === true, search.ok ? search.provider + ' ' + (search.data.sources?.length ?? 0) + ' 条 ' + search.ms + 'ms' : String(search.error));
  const extract = await invoke('extract', { url: 'https://example.com' });
  ok('extract', extract.ok === true, extract.ok ? extract.provider + ' ' + (extract.data.pages?.[0]?.text?.length ?? 0) + ' 字' : String(extract.error));
  const llm = await invoke('llm', { prompt: '只回两个字：收到' });
  ok('llm', llm.ok === true, llm.ok ? llm.provider + ' ' + String(llm.data.text ?? '').slice(0, 12) : String(llm.error));
  const embed = await invoke('embed', { input: 'free-tier ping' });
  ok('embed', embed.ok === true, embed.ok ? embed.provider + ' ' + embed.data.dimensions + ' 维' : String(embed.error));
  const month = readUsage().months[monthKey()] ?? {};
  ok('记账写入本月', Object.keys(month).length > 0, Object.keys(month).join(','));
} else {
  console.log('\n[6] 已跳过实调，加 --calls 启用');
}

console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项，跳过 ' + skip + ' 项');
if (fail > 0) process.exitCode = 1;
