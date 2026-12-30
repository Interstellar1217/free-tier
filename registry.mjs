// registry.mjs —— 免费额度插件注册表：发现 → 选路 → 调用 → 记账。
//
// 三条硬边界（改代码前先读）：
//   1) 密钥只从进程环境或 .env 文件读取。本仓库不存任何明文密钥。
//   2) provider 只做「协议转换」：把统一入参翻成各家请求、把各家响应翻回统一结构。
//      重试、限流、降级、记账全部留在本文件——否则每接一家就要重写一遍调度。
//   3) 记账与状态写盘异常一律吞掉。日志盘满不该把业务调用带崩。
//
// 统一入口：invoke(capability, input, opts)
//   capability: search | extract | llm | vision | image | embed
// 统一返回：{ ok, provider, action, data, attempts[], ms }

import { readFileSync, writeFileSync, renameSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROVIDERS_DIR = join(HERE, 'providers');
const ROOT = HERE; // registry.mjs 就在仓库根，仓库根 .env 即同目录 .env（原先 dirname(HERE) 指到了仓库的父目录）
// 数据目录：GLEAN_HOME 优先，其次兼容旧的 FREE_TIER_HOME；默认目录保持 ~/.free-tier，避免已存数据与密钥失联。
export const DATA_DIR = String(process.env.GLEAN_HOME || process.env.FREE_TIER_HOME || '').trim() || join(homedir(), '.free-tier');
const USAGE_PATH = join(DATA_DIR, 'usage.json');
const STATE_PATH = join(DATA_DIR, 'state.json');
const QUOTA_CACHE = join(DATA_DIR, 'quota-cache.json');

export const CAPABILITIES = ['search', 'extract', 'llm', 'vision', 'image', 'embed'];

// 密钥解析顺序：进程环境变量 → <GLEAN_HOME>/.env → 仓库根 .env。
// 后面的文件覆盖前面的文件，所以仓库根 .env 优先级最高；进程环境变量永远最先。
export const ENV_PATHS = [join(DATA_DIR, '.env'), join(ROOT, '.env')];


function parseEnvFile(path) {
  const out = {};
  try {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (m === null) continue;
      out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
    }
  } catch { /* 文件不存在即跳过 */ }
  return out;
}

let envCache = null;
export function dotEnv() {
  if (envCache !== null) return envCache;
  const merged = {};
  for (const path of ENV_PATHS) Object.assign(merged, parseEnvFile(path));
  envCache = merged;
  return merged;
}
export function resolveKey(meta) {
  const envName = meta.key?.env;
  if (typeof envName !== 'string' || envName === '') return '';
  const fromProc = (process.env[envName] ?? '').trim();
  if (fromProc !== '') return fromProc;
  return (dotEnv()[envName] ?? '').trim();
}

// ── 发现：providers/*.mjs 即插件，文件名不重要，id 以 meta.id 为准 ──
let providerCache = null;
export async function listProviders({ refresh = false, dir = DEFAULT_PROVIDERS_DIR } = {}) {
  const custom = dir !== DEFAULT_PROVIDERS_DIR;
  if (!custom && providerCache !== null && !refresh) return providerCache;
  const list = [];
  const seen = new Map();
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.startsWith('_')); } catch { return []; }
  for (const file of files.sort()) {
    try {
      const mod = await import(pathToFileURL(join(dir, file)).href + (custom ? '?t=' + Date.now() : ''));
      const meta = mod.meta;
      if (typeof meta?.id !== 'string' || typeof mod.call !== 'function') {
        list.push({ id: basename(file, '.mjs'), file, invalid: '缺 meta.id 或 call()' });
        continue;
      }
      if (!Array.isArray(meta.capabilities) || meta.capabilities.length === 0) {
        list.push({ id: meta.id, file, invalid: 'meta.capabilities 为空' });
        continue;
      }
      if (seen.has(meta.id)) {
        list.push({ id: meta.id, file, invalid: '重复的 meta.id，已被 ' + seen.get(meta.id) + ' 占用' });
        continue;
      }
      seen.set(meta.id, file);
      list.push({ ...meta, file, call: mod.call, probe: mod.probe, remoteQuota: mod.quota, keyPresent: resolveKey(meta) !== '' });
    } catch (error) {
      list.push({ id: basename(file, '.mjs'), file, invalid: String(error?.message ?? error) });
    }
  }
  if (!custom) providerCache = list;
  return list;
}
export function invalidate() { providerCache = null; envCache = null; }

// ── 记账：按自然月分桶。企额按 provider 声明的周期算，这里只记调用次数与成本 ──
export function monthKey(date = new Date()) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}
function readJson(path, fallback) {
  let raw;
  try { raw = readFileSync(path, 'utf8'); } catch { return fallback; }
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value !== 'object') throw new Error('not an object');
    return value;
  } catch {
    // 损坏的文件留一份 .corrupt-<时间戳> 备份再退回默认值，避免下一次写盘把证据覆盖掉
    try { renameSync(path, path + '.corrupt-' + Date.now()); } catch { /* 忽略 */ }
    return fallback;
  }
}
function writeJson(path, value) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const tmp = path + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    renameSync(tmp, path); // 先写临时文件再原子替换，半截写入不会留下坏 JSON
  } catch { /* 见文件头第 3 条 */ }
}
export function readUsage() {
  const u = readJson(USAGE_PATH, null);
  return u !== null && typeof u.months === 'object' && u.months !== null ? u : { version: 1, months: {} };
}
export function readState() {
  const s = readJson(STATE_PATH, null) ?? {};
  s.version ??= 1;
  if (typeof s.cooldowns !== 'object' || s.cooldowns === null) s.cooldowns = {};
  if (typeof s.auth !== 'object' || s.auth === null) s.auth = {};
  if (typeof s.rate !== 'object' || s.rate === null) s.rate = {};
  return s;
}

export function usageOf(id, month = monthKey()) {
  const bucket = readUsage().months[month]?.[id];
  return bucket ?? { calls: 0, cost: 0, errors: 0, lastAt: null };
}
function record(id, { ok, cost = 0, ms = 0, error = null, action = null }) {
  const usage = readUsage();
  const month = monthKey();
  usage.version = 1;
  usage.months[month] ??= {};
  const row = usage.months[month][id] ??= { calls: 0, cost: 0, errors: 0, lastAt: null, byAction: {} };
  row.byAction ??= {};
  row.calls += 1;
  row.cost += Number.isFinite(cost) ? cost : 0;
  if (!ok) row.errors += 1;
  row.lastAt = new Date().toISOString();
  if (typeof action === 'string') row.byAction[action] = (row.byAction[action] ?? 0) + 1;
  writeJson(USAGE_PATH, usage);
  if (!ok) return;
  const state = readState();
  let dirty = false;
  if (state.cooldowns[id] !== undefined) { delete state.cooldowns[id]; dirty = true; }
  if (state.auth[id] !== undefined) { delete state.auth[id]; dirty = true; } // 恢复成功后不再显示 key 失效
  if (dirty) writeJson(STATE_PATH, state);
}

// ── 额度：本地记账只是估算，能读到官方 /usage 的就以远程为准（带 30 分钟缓存） ──

export async function remoteQuota(p, { maxAgeMs = 30 * 60 * 1000, force = false } = {}) {
  if (typeof p.remoteQuota !== 'function') return null;
  const cache = readJson(QUOTA_CACHE, {});
  const hit = cache[p.id];
  const fresh = hit !== undefined && Date.now() - Date.parse(hit.at) < maxAgeMs;
  if (fresh && !force) return { ...hit.value, cachedAt: hit.at };
  const key = resolveKey(p);
  if (p.key?.required !== false && key === '') return null;
  try {
    const value = await p.remoteQuota(key, makeCtx(p, key, {}));
    if (value === null || value === undefined) return hit?.value ?? null;
    cache[p.id] = { at: new Date().toISOString(), value };
    writeJson(QUOTA_CACHE, cache);
    return { ...value, cachedAt: cache[p.id].at };
  } catch {
    return hit?.value ?? null;   // 远端挂了就退回上次读数，不阻断
  }
}

export function quotaOf(meta, remote = null) {
  const free = meta.free ?? {};
  const unit = free.unit ?? 'call';
  const period = free.period ?? 'month';
  if (remote !== null && remote !== undefined && remote.amount !== null && remote.amount !== undefined) {
    const amount = Number(remote.amount);
    const used = Number(remote.used ?? 0);
    return { amount, used, remaining: Math.max(0, amount - used), ratio: amount > 0 ? Math.max(0, amount - used) / amount : null, unit, period, source: 'remote', plan: remote.plan ?? null };
  }
  const amount = Number.isFinite(free.amount) ? free.amount : null;
  const used = usageOf(meta.id).cost;
  if (amount === null) return { amount: null, used, remaining: null, ratio: null, unit, period, source: 'local' };
  const remaining = Math.max(0, amount - used);
  return { amount, used, remaining, ratio: remaining / amount, unit, period, source: 'local' };
}

// ── 错误分类：决定「换一家」还是「这家坏了先别用」 ──
export function classify(status, body = '') {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 402 || status === 432) return 'QUOTA';
  if (status === 429) {
    // OpenRouter/Groq 的限流原文是 "Rate limit exceeded"，要先匹配限流措辞，否则会被当成额度耗尽冷却 1 小时
    if (/rate.?limit|too many|per.?min|rpm|retry/i.test(body)) return 'RATE';
    return /quota|credit|balance|exceed/i.test(body) ? 'QUOTA' : 'RATE';
  }
  if (status === 0) return 'NET';
  if (status >= 500) return 'NET';
  if (status >= 400) return 'BAD';
  return 'OK';
}
const ACTIONABLE = new Set(['AUTH', 'QUOTA', 'NET']);

// ── 上下文：provider 只看 ctx，不碰全局 ──
// fetch 抛错（DNS / 超时 / 被墙）没有状态码，这里统一转成 kind=NET，
// 否则调度层会把「站点不可达」当成未知错误反复重试，一次降级链要卡掉几十秒。
function netError(error) {
  const code = error?.cause?.code ?? error?.code ?? '';
  const msg = String(error?.cause?.message ?? error?.message ?? error);
  return Object.assign(new Error('网络不可达' + (code !== '' ? ' (' + code + ')' : '') + ': ' + msg.slice(0, 120)), { kind: 'NET', status: 0 });
}

function makeCtx(meta, key, opts) {
  const cap = meta.limits?.timeoutMs ?? 20000;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.min(opts.timeoutMs, cap) : cap;
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  return {
    key,
    now: new Date(),
    timeoutMs,
    async fetch(url, init = {}) {
      try { return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); } catch (error) { throw netError(error); }
    },
    // 各家 HTTP 形态不一，把「拿状态码 + 原文」收成一件事，provider 里不再写 try/catch 分支
    async request(url, init) {
      try {
        const resp = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        const text = await resp.text();
        return { status: resp.status, headers: resp.headers, text, kind: classify(resp.status, text) };
      } catch (error) { throw netError(error); }
    },
  };
}

// ── 限流：滑动窗口落盘在 state.json 的 rate 字段，跨进程/重启共享 ──
// 只保留最近 60 秒内的时间戳，文件不会随调用增长；写盘失败按文件头第 3 条吞掉。
function rateOk(meta) {
  const rpm = meta.limits?.rpm;
  if (!Number.isFinite(rpm) || rpm <= 0) return true;
  const now = Date.now();
  const state = readState();
  state.rate ??= {};
  const log = (state.rate[meta.id] ?? []).filter((t) => t <= now && now - t < 60000); // 未来时间戳来自时钟回拨，直接丢弃
  if (log.length >= rpm) {
    if (state.rate[meta.id]?.length !== log.length) { state.rate[meta.id] = log; writeJson(STATE_PATH, state); }
    return false;
  }
  log.push(now);
  state.rate[meta.id] = log;
  writeJson(STATE_PATH, state);
  return true;
}

// ── 选路：可用 → 未冷却 → priority 档位优先，同档内再比历史成功率与额度比例 ──
function candidates(capability, opts) {
  return (opts._providers ?? [])
    .filter((p) => p.invalid === undefined && p.capabilities.includes(capability))
    .filter((p) => (p.key?.required === false ? true : p.keyPresent))
    .filter((p) => (Array.isArray(opts.only) ? opts.only.includes(p.id) : true))
    .filter((p) => (Array.isArray(opts.exclude) ? !opts.exclude.includes(p.id) : true))
    .map((p) => {
      const state = readState();
      const cooling = Number(state.cooldowns?.[p.id] ?? 0) > Date.now();
      const usage = usageOf(p.id);
      const total = usage.calls;
      const success = total === 0 ? 1 : (total - usage.errors) / total;
      return { p, cooling, score: (p.priority ?? 50) * 1000 + success * 100 + (quotaOf(p).ratio ?? 1) * 10 };
    })
    .filter((x) => !x.cooling)
    .sort((a, b) => b.score - a.score);
}

/**
 * 按能力调用，失败自动降级到下一家。
 * @param {string} capability search|extract|llm|vision|image|embed
 * @param {object} input 见各 provider 的注释
 * @param {object} opts { only, exclude, timeoutMs, action, allowPaidLikeEmpty:false }
 */
export async function invoke(capability, input, opts = {}) {
  const providers = await listProviders({ dir: opts.providersDir ?? DEFAULT_PROVIDERS_DIR });
  const pool = candidates(capability, { ...opts, _providers: providers });
  if (pool.length === 0) {
    const known = providers.filter((p) => p.invalid === undefined && p.capabilities.includes(capability));
    const needKey = known.filter((p) => p.keyPresent === false).map((p) => p.key?.env ?? p.id);
    return {
      ok: false,
      capability,
      error: known.length === 0
        ? '没有 provider 声明能力 ' + capability
        : '候选都不可用（缺 key: ' + (needKey.join(', ') || '无') + '；或被 only/exclude 排除或被冷却）',
      attempts: [],
    };
  }
  const attempts = [];
  for (const { p } of pool) {
    if (!rateOk(p)) { attempts.push({ provider: p.id, error: '本地限流等待中', kind: 'RATE' }); continue; }
    const key = resolveKey(p);
    const ctx = makeCtx(p, key, opts);
    const started = Date.now();
    let data;
    try {
      data = await p.call(opts.action ?? capability, input, ctx);
    } catch (error) {
      const kind = error?.kind ?? 'UNKNOWN';
      const status = error?.status ?? 0;
      try { record(p.id, { ok: false, ms: Date.now() - started, error: String(error?.message ?? error), action: opts.action ?? capability }); } catch { /* 记账失败不影响降级 */ }
      if (ACTIONABLE.has(kind) || kind === 'RATE') {
        const state = readState();
        state.cooldowns ??= {};
        const COOLDOWN_MS = { QUOTA: 3600000, AUTH: 86400000, NET: 600000, RATE: 60000 };
        state.cooldowns[p.id] = Date.now() + (COOLDOWN_MS[kind] ?? 60000);
        if (kind === 'AUTH') { state.auth ??= {}; state.auth[p.id] = { at: new Date().toISOString(), status }; }
        writeJson(STATE_PATH, state);
      }
      attempts.push({ provider: p.id, status, kind, error: String(error?.message ?? error) });
      continue;
    }
    // 记账放在 try 之外：账本写坏了不能把成功调用当成失败再降级一次
    try { record(p.id, { ok: true, cost: Number(data?.cost ?? p.cost?.[opts.action ?? capability] ?? 1), ms: Date.now() - started, action: opts.action ?? capability }); } catch { /* 同上 */ }
    return { ok: true, capability, provider: p.id, action: opts.action ?? capability, data, ms: Date.now() - started, attempts };
  }
  return { ok: false, capability, error: '全部候选失败', attempts };
}

// ── 探测：优先用 provider 自带的零成本校验；没有就发一次最小真实调用 ──
export async function probeProvider(id, opts = {}) {
  const providers = await listProviders({ refresh: true, dir: opts.providersDir ?? DEFAULT_PROVIDERS_DIR });
  const p = providers.find((x) => x.id === id) ?? providers.find((x) => x.file.startsWith(id));
  if (p === undefined) return { id, ok: false, error: '未找到该 provider' };
  if (p.invalid !== undefined) return { id: p.id, ok: false, error: '插件无效：' + p.invalid };
  const key = resolveKey(p);
  if (p.key?.required !== false && key === '') return { id: p.id, ok: false, status: 'NO_KEY', error: '缺 ' + (p.key?.env ?? 'key'), signup: p.key?.signup };
  const ctx = makeCtx(p, key, opts);
  const started = Date.now();
  try {
    const out = typeof p.probe === 'function' ? await p.probe(key, ctx) : { ok: true, note: '无 probe 实现，仅校验 key 存在' };
    return { id: p.id, ...out, ms: Date.now() - started };
  } catch (error) {
    return { id: p.id, ok: false, status: error?.kind ?? 'ERR', error: String(error?.message ?? error), ms: Date.now() - started };
  }
}

// ── 总览：给 CLI 与文档表格用。remote=true 时并发读各家真实额度（有缓存） ──
export async function status({ remote = true, force = false } = {}) {
  const providers = await listProviders({ refresh: true });
  const state = readState();
  return Promise.all(providers.map(async (p) => {
    if (p.invalid !== undefined) return { id: p.id, label: p.id, ok: false, error: p.invalid };
    const rq = remote ? await remoteQuota(p, { force }) : null;
    const q = quotaOf(p, rq);
    const usage = usageOf(p.id);
    const coolingUntil = Number(state.cooldowns?.[p.id] ?? 0);
    return {
      id: p.id,
      label: p.label ?? p.id,
      capabilities: p.capabilities,
      keyRequired: p.key?.required !== false,
      keyPresent: p.keyPresent,
      free: p.free ?? null,
      plan: q.plan,
      amount: q.amount,
      used: q.used,
      remaining: q.remaining,
      ratio: q.ratio === null ? null : Math.round(q.ratio * 1000) / 1000,
      quotaSource: q.source,
      cooling: coolingUntil > Date.now() ? new Date(coolingUntil).toISOString() : null,
      authFailed: state.auth?.[p.id]?.at ?? null,
      localCalls: usage.calls,
      localErrors: usage.errors,
      signup: p.key?.signup ?? null,
      docs: p.docs ?? p.homepage ?? null,
      region: p.region ?? 'global',
    };
  }));
}
