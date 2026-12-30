// probe.mjs —— 离线回归探针：不联网、不读真实 key、不写真实数据目录。
// 用法：node scripts/probe.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = mkdtempSync(join(tmpdir(), 'glean-probe-'));
process.env.GLEAN_HOME = TMP;
delete process.env.FREE_TIER_HOME;
for (const k of ['PROBE_TEST_KEY', 'FAKE_A_KEY', 'FAKE_B_KEY', 'FAKE_C_KEY', 'FAKE_P_KEY', 'RATE_A_KEY', 'RATE_B_KEY']) delete process.env[k];

const reg = await import('../registry.mjs');
const {
  listProviders, invoke, classify, quotaOf, usageOf, readState, readUsage, monthKey,
  resolveKey, dotEnv, invalidate, probeProvider, status, ENV_PATHS, DATA_DIR, CAPABILITIES,
} = reg;

let pass = 0; let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log('  ✓ ' + name + (detail === '' ? '' : '  ' + detail)); }
  else { fail += 1; console.log('  ✗ ' + name + (detail === '' ? '' : '  ' + detail)); }
};
const section = (title) => console.log('\n' + title);

section('[1] 路径与数据目录');
ok('数据目录跟随 GLEAN_HOME', DATA_DIR === TMP, DATA_DIR);
ok('.env 搜索列表含两条', Array.isArray(ENV_PATHS) && ENV_PATHS.length === 2 && ENV_PATHS[0].startsWith(TMP), ENV_PATHS.join(' | '));
ok('仓库根 .env 指向仓库目录而非父目录', ENV_PATHS[1] === join(ROOT, '.env'), ENV_PATHS[1]);

section('[2] 插件发现');
const providers = await listProviders({ refresh: true });
const invalid = providers.filter((p) => p.invalid !== undefined);
ok('插件数 ≥ 8', providers.length >= 8, '实际 ' + providers.length);
ok('无无效插件', invalid.length === 0, invalid.map((p) => p.id + ':' + p.invalid).join(' '));
const ids = providers.map((p) => p.id);
ok('id 唯一', new Set(ids).size === ids.length);
ok('能力集合合法', providers.every((p) => p.invalid !== undefined || p.capabilities.every((c) => CAPABILITIES.includes(c))));

section('[3] meta 完整性');
const missing = providers.filter((p) => p.invalid === undefined && (
  typeof p.label !== 'string' || !Array.isArray(p.capabilities) || p.free === undefined || p.key === undefined || p.limits === undefined));
ok('meta 字段齐全', missing.length === 0, missing.map((p) => p.id).join(' '));
ok('key.required 显式声明', providers.every((p) => p.invalid !== undefined || typeof p.key?.required === 'boolean'));
ok('有 key 的服务给出 env 与申请地址',
  providers.every((p) => p.invalid !== undefined || p.key?.required === false || (typeof p.key?.env === 'string' && p.key.env !== '' && typeof p.key?.signup === 'string')));

section('[4] 能力覆盖');
for (const cap of CAPABILITIES) {
  const n = providers.filter((p) => p.invalid === undefined && p.capabilities.includes(cap)).length;
  ok('能力 ' + cap + ' 有 provider', n > 0, n + ' 家');
}

section('[5] 密钥纪律');
const providerFiles = readdirSync(join(ROOT, 'providers')).filter((f) => f.endsWith('.mjs'));
const secretRe = /(tvly-[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer [A-Za-z0-9_-]{20,})/;
const leaked = providerFiles.filter((f) => secretRe.test(readFileSync(join(ROOT, 'providers', f), 'utf8')));
ok('providers/ 无明文密钥', leaked.length === 0, leaked.join(' '));
const coreLeak = ['registry.mjs', 'cli.mjs'].filter((f) => secretRe.test(readFileSync(join(ROOT, f), 'utf8')));
ok('主模块无明文密钥', coreLeak.length === 0, coreLeak.join(' '));

section('[6] 密钥解析顺序');
writeFileSync(join(TMP, '.env'), 'PROBE_TEST_KEY=from-home\n', 'utf8');
invalidate();
ok('.env 文件可读出 key', resolveKey({ key: { env: 'PROBE_TEST_KEY' } }) === 'from-home', resolveKey({ key: { env: 'PROBE_TEST_KEY' } }));
process.env.PROBE_TEST_KEY = 'from-proc';
ok('进程环境变量优先于 .env', resolveKey({ key: { env: 'PROBE_TEST_KEY' } }) === 'from-proc');
delete process.env.PROBE_TEST_KEY;
invalidate();
ok('dotEnv 是纯对象', typeof dotEnv() === 'object' && dotEnv().PROBE_TEST_KEY === 'from-home');
ok('未声明的 key 返回空串', resolveKey({ key: { env: '' } }) === '' && resolveKey({}) === '');

section('[7] 错误分类');
ok('401 → AUTH', classify(401) === 'AUTH');
ok('403 → AUTH', classify(403) === 'AUTH');
ok('402 → QUOTA', classify(402) === 'QUOTA');
ok('432 → QUOTA', classify(432) === 'QUOTA');
ok('429 含 quota → QUOTA', classify(429, '{"error":"quota exceeded"}') === 'QUOTA');
ok('429 普通限流 → RATE', classify(429, 'slow down') === 'RATE');
ok('429 Rate limit exceeded → RATE 而非 QUOTA', classify(429, '{"error":"Rate limit exceeded: free-models-per-min"}') === 'RATE');
ok('0 网络错误 → NET', classify(0) === 'NET');
ok('503 → NET', classify(503) === 'NET');
ok('422 → BAD', classify(422) === 'BAD');
ok('200 → OK', classify(200) === 'OK');

section('[8] 额度口径');
{
  const local = quotaOf({ id: 'probe-quota', free: { amount: 100, unit: 'call', period: 'month' } });
  ok('本地额度从 0 起算', local.source === 'local' && local.amount === 100 && local.used === 0 && local.remaining === 100, JSON.stringify(local));
  const remote = quotaOf({ id: 'probe-quota', free: { amount: 100 } }, { amount: 100, used: 40, plan: 'free' });
  ok('远程额度覆盖本地', remote.source === 'remote' && remote.remaining === 60 && remote.ratio === 0.6 && remote.plan === 'free');
  const rateOnly = quotaOf({ id: 'probe-quota-2', free: { amount: null, unit: 'request', period: 'day' } });
  ok('按速率计费的服务额度为 null', rateOnly.amount === null && rateOnly.remaining === null);
}

// ── 伪造 provider 目录，验证选路、降级、冷却、记账 ──
function writeProvider(dir, name, body) {
  writeFileSync(join(dir, name + '.mjs'), body, 'utf8');
}
function fakeResponse(status, body = '{}') {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': 'application/json' }),
    async text() { return body; },
    async json() { return JSON.parse(body); },
    async arrayBuffer() { return new ArrayBuffer(0); },
  };
}

const AUTH_DIR = join(TMP, 'providers-auth');
mkdirSync(AUTH_DIR);
writeProvider(AUTH_DIR, 'fake-a', `
export const meta = {
  id: 'fake-a', label: 'A', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_A_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 100,
};
export async function call(action, input, ctx) {
  const r = await ctx.request('https://a.example/api', { method: 'POST' });
  if (r.kind !== 'OK') throw Object.assign(new Error('fake-a ' + r.status), { kind: r.kind, status: r.status });
  return { cost: 1, text: 'a' };
}
`);
writeProvider(AUTH_DIR, 'fake-b', `
export const meta = {
  id: 'fake-b', label: 'B', capabilities: ['llm'], free: { amount: null, unit: 'request', period: 'day' },
  key: { env: 'FAKE_B_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 90,
};
export async function call(action, input, ctx) {
  const r = await ctx.request('https://b.example/api', { method: 'POST' });
  if (r.kind !== 'OK') throw Object.assign(new Error('fake-b ' + r.status), { kind: r.kind, status: r.status });
  return { cost: 2, text: 'from-b:' + ctx.key };
}
`);
writeProvider(AUTH_DIR, 'fake-c', `
export const meta = {
  id: 'fake-c', label: 'C', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_C_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 110,
};
export async function call() { return { cost: 1, text: 'c' }; }
`);

section('[9] 降级、冷却与记账');
process.env.FAKE_A_KEY = 'ka';
process.env.FAKE_B_KEY = 'kb';
{
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.startsWith('https://a.example')) return fakeResponse(401, '{"error":"invalid key"}');
    return fakeResponse(200, '{"ok":true}');
  };
  const first = await invoke('llm', { prompt: 'hi' }, { providersDir: AUTH_DIR, fetchImpl });
  ok('缺 key 的高优先级插件被跳过', seen.every((u) => !u.includes('c.example')) && first.ok === true);
  ok('首选失败后自动换下一家', first.ok === true && first.provider === 'fake-b', 'provider=' + first.provider + ' attempts=' + first.attempts.length);
  ok('失败尝试记录在 attempts', first.attempts.length === 1 && first.attempts[0].provider === 'fake-a' && first.attempts[0].kind === 'AUTH' && first.attempts[0].status === 401, JSON.stringify(first.attempts));
  ok('成功返回成本与数据', first.data.text === 'from-b:kb' && first.data.cost === 2);
  const state = readState();
  ok('AUTH 写入 24 小时冷却', Number.isFinite(state.cooldowns?.['fake-a']) && state.cooldowns['fake-a'] > Date.now() + 23 * 3600e3);
  ok('AUTH 记入 state.auth', state.auth?.['fake-a']?.status === 401);
  const month = readUsage().months[monthKey()];
  ok('失败也记账', month?.['fake-a']?.calls === 1 && month['fake-a'].errors === 1);
  ok('成功记账含成本与动作', month?.['fake-b']?.calls === 1 && month['fake-b'].cost === 2 && month['fake-b'].byAction?.llm === 1);
  ok('usageOf 可读单家', usageOf('fake-b').cost === 2);

  const second = await invoke('llm', { prompt: 'hi' }, { providersDir: AUTH_DIR, fetchImpl });
  ok('冷却中的插件不再尝试', second.ok === true && second.provider === 'fake-b' && second.attempts.length === 0, 'attempts=' + second.attempts.length);
  ok('第二次调用累计计数', usageOf('fake-b').calls === 2);

  const onlyMissing = await invoke('llm', { prompt: 'hi' }, { providersDir: AUTH_DIR, fetchImpl, only: ['fake-c'] });
  ok('only 指定缺 key 插件时失败', onlyMissing.ok === false);
  ok('错误里点明缺哪个变量', /FAKE_C_KEY/.test(String(onlyMissing.error)), String(onlyMissing.error).slice(0, 100));

  const excludeB = await invoke('llm', { prompt: 'hi' }, { providersDir: AUTH_DIR, fetchImpl, exclude: ['fake-b'], only: ['fake-a', 'fake-b'] });
  ok('exclude 生效', excludeB.ok === false && /候选都不可用/.test(String(excludeB.error)));
}

section('[10] BAD 与 NET 的差别');
const BAD_DIR = join(TMP, 'providers-bad');
mkdirSync(BAD_DIR);
writeProvider(BAD_DIR, 'fake-d', `
export const meta = {
  id: 'fake-d', label: 'D', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_A_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 95,
};
export async function call(action, input, ctx) {
  const r = await ctx.request('https://d.example/api', { method: 'POST' });
  throw Object.assign(new Error('fake-d ' + r.status), { kind: r.kind, status: r.status });
}
`);
writeProvider(BAD_DIR, 'fake-d-ok', `
export const meta = {
  id: 'fake-d-ok', label: 'D-ok', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_B_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 50,
};
export async function call() { return { cost: 1, text: 'ok' }; }
`);
{
  const fetchImpl = async (url) => {
    if (url.startsWith('https://d.example')) return fakeResponse(422, '{"error":"bad request"}');
    return fakeResponse(200, '{}');
  };
  const out = await invoke('llm', { prompt: 'x' }, { providersDir: BAD_DIR, fetchImpl });
  ok('422 归为 BAD 并换下一家', out.ok === true && out.provider === 'fake-d-ok' && out.attempts[0].kind === 'BAD');
  ok('BAD 不写入冷却', readState().cooldowns?.['fake-d'] === undefined);
}

const NET_DIR = join(TMP, 'providers-net');
mkdirSync(NET_DIR);
writeProvider(NET_DIR, 'fake-e', `
export const meta = {
  id: 'fake-e', label: 'E', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_A_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 95,
};
export async function call(action, input, ctx) {
  await ctx.request('https://e.example/api', { method: 'POST' });
  return { cost: 1, text: 'e' };
}
`);
writeProvider(NET_DIR, 'fake-e-ok', `
export const meta = {
  id: 'fake-e-ok', label: 'E-ok', capabilities: ['llm'], free: { amount: 10, unit: 'call', period: 'month' },
  key: { env: 'FAKE_B_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 50,
};
export async function call() { return { cost: 1, text: 'ok' }; }
`);
{
  const fetchImpl = async (url) => {
    if (url.startsWith('https://e.example')) {
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ENOTFOUND' };
      throw err;
    }
    return fakeResponse(200, '{}');
  };
  const out = await invoke('llm', { prompt: 'x' }, { providersDir: NET_DIR, fetchImpl });
  ok('网络异常转成 NET 并换下一家', out.ok === true && out.provider === 'fake-e-ok' && out.attempts[0].kind === 'NET' && out.attempts[0].status === 0, JSON.stringify(out.attempts));
  const until = Number(readState().cooldowns?.['fake-e'] ?? 0);
  ok('NET 冷却约 10 分钟', until > Date.now() + 9 * 60e3 && until < Date.now() + 11 * 60e3);
}

section('[11] 本地限流');
const RATE_DIR = join(TMP, 'providers-rate');
mkdirSync(RATE_DIR);
writeProvider(RATE_DIR, 'rate-a', `
export const meta = {
  id: 'rate-a', label: 'RA', capabilities: ['llm'], free: { amount: null, unit: 'request', period: 'day' },
  key: { env: 'RATE_A_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 1, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 90,
};
export async function call() { return { cost: 1, text: 'ra' }; }
`);
writeProvider(RATE_DIR, 'rate-b', `
export const meta = {
  id: 'rate-b', label: 'RB', capabilities: ['llm'], free: { amount: null, unit: 'request', period: 'day' },
  key: { env: 'RATE_B_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { llm: 1 }, priority: 80,
};
export async function call() { return { cost: 1, text: 'rb' }; }
`);
process.env.RATE_A_KEY = 'ra';
process.env.RATE_B_KEY = 'rb';
{
  const opts = { providersDir: RATE_DIR, fetchImpl: async () => fakeResponse(200, '{}') };
  const one = await invoke('llm', { prompt: 'x' }, opts);
  const two = await invoke('llm', { prompt: 'x' }, opts);
  ok('首次走最高优先级', one.ok === true && one.provider === 'rate-a');
  ok('分钟内第二次被本地限流拦下', two.ok === true && two.provider === 'rate-b' && two.attempts[0]?.provider === 'rate-a' && two.attempts[0]?.kind === 'RATE');
  const rateState = JSON.parse(readFileSync(join(TMP, 'state.json'), 'utf8'));
  ok('限流窗口落盘到 state.json', Array.isArray(rateState.rate?.['rate-a']) && rateState.rate['rate-a'].length === 1, JSON.stringify(rateState.rate ?? null));
}

section('[12] 无效插件与探测');
const MIX_DIR = join(TMP, 'providers-mix');
mkdirSync(MIX_DIR);
writeProvider(MIX_DIR, 'broken', 'export const meta = { id: "broken" };\n');
writeProvider(MIX_DIR, 'fake-p', `
export const meta = {
  id: 'fake-p', label: 'P', capabilities: ['search'], free: { amount: 5, unit: 'call', period: 'month' },
  key: { env: 'FAKE_P_KEY', required: true, signup: 'https://example.com' }, limits: { rpm: 100, timeoutMs: 1000 },
  cost: { search: 1 }, priority: 50,
};
export async function call() { return { cost: 1, sources: [] }; }
export async function probe(key, ctx) {
  const r = await ctx.request('https://p.example/usage');
  return r.status === 200 ? { ok: true, status: 'OK', note: 'probe ok' } : { ok: false, status: r.kind, error: 'HTTP ' + r.status };
}
`);
{
  const list = await listProviders({ dir: MIX_DIR });
  ok('缺 call 的插件被标记 invalid', list.some((p) => p.id === 'broken' && typeof p.invalid === 'string'));
  ok('合法插件仍被加载', list.some((p) => p.id === 'fake-p' && p.invalid === undefined));
  process.env.FAKE_P_KEY = 'kp';
  const p = await probeProvider('fake-p', { providersDir: MIX_DIR, fetchImpl: async () => fakeResponse(200, '{}') });
  ok('probe 通过并返回耗时', p.ok === true && p.status === 'OK' && Number.isFinite(p.ms), JSON.stringify(p));
  delete process.env.FAKE_P_KEY;
  const d = await listProviders({ dir: MIX_DIR });
  const fp = d.find((x) => x.id === 'fake-p');
  ok('未配 key 时标记 keyPresent=false', fp.keyPresent === false);
  const noKey = await probeProvider('fake-p', { providersDir: MIX_DIR, fetchImpl: async () => fakeResponse(200, '{}') });
  ok('缺 key 探测返回 NO_KEY', noKey.ok === false && noKey.status === 'NO_KEY');
}

section('[13] 总览快照');
{
  const rows = await status({ remote: false });
  ok('status 覆盖全部默认插件', rows.length === providers.length && rows.every((r) => typeof r.id === 'string'));
  const sample = rows.find((r) => r.id === 'tavily');
  ok('tavily 行包含额度与 key 状态', sample !== undefined && sample.capabilities.includes('search') && typeof sample.keyPresent === 'boolean' && sample.amount === 1000 && sample.quotaSource === 'local');
  ok('冷却字段为 null 或 ISO 时间', rows.every((r) => r.cooling === null || !Number.isNaN(Date.parse(r.cooling))));
}

console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
try { rmSync(TMP, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
if (fail > 0) process.exitCode = 1;
