#!/usr/bin/env node
// bus.mjs —— 任务总线：任何 IDE / 工具都能投任务、领任务、写结果。
//
// 为什么是文件而不是 HTTP 服务：
//   1) 零依赖，不占端口，进程随开关走；
//   2) 任意 IDE 都能读写同一目录，不依赖谁先启动；
//   3) 误删任务目录也不会丢「已经交付」的结论，因为结果单独落盘。
//
// 目录结构（默认 <DATA_DIR>/workbench，随 registry 的 DATA_DIR 走）：
//   tasks/<id>.json      任务单（谁投的、要 IDE 做什么、状态、时限）
//   results/<id>.json    结果单（执行器写回的结论、耗时、摘要、产物路径）
//   logs/<id>.log        执行器原始输出（便于复盘）
//   manual/<id>.md       人工执行单
//
// 核心命令：投递、领取、回执、列表、清理。

import { readFileSync, writeFileSync, renameSync, readdirSync, mkdirSync, existsSync, rmSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../registry.mjs';

// 不再自己拼 FREE_TIER_HOME：复用 registry.mjs 的 DATA_DIR，全仓只有一个数据目录口径。
export const HOME = join(DATA_DIR, 'workbench');

const TASKS_DIR = join(HOME, 'tasks');
const RESULTS_DIR = join(HOME, 'results');
const LOGS_DIR = join(HOME, 'logs');
const MANUAL_DIR = join(HOME, 'manual');

export function ensureDirs() {
  for (const d of [TASKS_DIR, RESULTS_DIR, LOGS_DIR, MANUAL_DIR]) {
    try { mkdirSync(d, { recursive: true }); } catch { /* 见 registry.mjs 文件头第 3 条：记账失败不影响业务 */ }
  }
}

const now = () => new Date().toISOString();

// 路径规范化：Git Bash 会把反斜杠路径转成 C://a//b 这种双斜杠形态，
// 这里统一收成单反斜杠，避免下游 spawn cwd 报错。
function normalizeCwd(p) {
  if (typeof p !== 'string' || p === '') return process.cwd();
  return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^([A-Za-z]):\//, '$1:/');
}

// 任务 id：时间戳 + 短随机，便于人眼排序，又不怕同毫秒撞车。
function newId() {
  const t = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const r = Math.random().toString(36).slice(2, 6);
  return `${t}-${r}`;
}

function writeJson(dir, id, obj) {
  ensureDirs();
  const p = join(dir, id + '.json');
  const tmp = p + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  renameSync(tmp, p); // 原子替换，进程被杀不会留下半截任务单
  return p;
}
function readJson(dir, id) {
  const p = join(dir, id + '.json');
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

// ── 投递任务 ──
// input: { kind, prompt, cwd?, files?, ide?, timeoutMs?, priority?, tags? }
export function submitTask(input) {
  if (!input || typeof input.prompt !== 'string' || input.prompt.trim() === '') {
    throw new Error('submitTask 需要 input.prompt（任务文本）');
  }
  const id = input.id || newId();
  const task = {
    version: 1,
    id,
    kind: input.kind || 'generic',
    prompt: input.prompt,
    cwd: normalizeCwd(input.cwd || process.cwd()),
    files: Array.isArray(input.files) ? input.files : [],
    ide: input.ide || 'auto',          // 想让谁执行，auto 由执行器决定
    role: input.role || 'worker',      // worker | reviewer | orchestrator
    timeoutMs: Number.isFinite(input.timeoutMs) ? input.timeoutMs : 600000,
    priority: Number.isFinite(input.priority) ? input.priority : 100,
    tags: Array.isArray(input.tags) ? input.tags : [],
    submittedBy: input.submittedBy || 'workbench-bus',
    status: 'pending',                 // pending | running | done | failed | cancelled
    createdAt: now(),
    updatedAt: now(),
  };
  writeJson(TASKS_DIR, id, task);
  return task;
}

export function listTasks({ status, limit = 50 } = {}) {
  ensureDirs();
  const files = readdirSync(TASKS_DIR).filter((f) => f.endsWith('.json')).sort().reverse();
  const out = [];
  for (const f of files) {
    const t = readJson(TASKS_DIR, f.slice(0, -5));
    if (t && (!status || t.status === status)) out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

export function getTask(id) {
  return readJson(TASKS_DIR, id);
}

// 领取：把 pending 改成 running，并记下执行器身份。
// 互斥用任务目录里的 <id>.lock 文件（open 'wx' 原子创建）：两个 run 同时抢同一单时只有一个能拿到锁。
export function claimTask(id, by = 'unknown') {
  ensureDirs();
  const lock = join(TASKS_DIR, id + '.lock');
  let fd;
  try { fd = openSync(lock, 'wx'); } catch { throw new Error('任务正被其他进程领取: ' + id); }
  try {
    const t = getTask(id);
    if (!t) throw new Error('任务不存在: ' + id);
    if (t.status !== 'pending') throw new Error(`任务状态不是 pending（当前 ${t.status}）`);
    t.status = 'running';
    t.claimedBy = by;
    t.claimedAt = now();
    t.updatedAt = now();
    writeJson(TASKS_DIR, id, t);
    return t;
  } finally {
    try { closeSync(fd); } catch { /* 忽略 */ }
    try { unlinkSync(lock); } catch { /* 忽略 */ }
  }
}

// 下一单待执行：priority 大的先跑，同优先级按投递时间先后。
export function nextPending() {
  const list = listTasks({ status: 'pending', limit: 500 });
  list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
  return list[0] ?? null;
}

export function updateTask(id, patch = {}) {
  const t = getTask(id);
  if (!t) throw new Error('任务不存在: ' + id);
  Object.assign(t, patch, { updatedAt: now() });
  writeJson(TASKS_DIR, id, t);
  return t;
}

// 回执：写结果单并把任务置为 done / failed。
// result: { ok, summary, artifacts?, rawLog?, ms?, error? }
export function submitResult(taskId, result = {}) {
  const t = getTask(taskId);
  if (!t) throw new Error('任务不存在: ' + taskId);
  if (t.status === 'done' || t.status === 'failed') throw new Error(`任务已终结（${t.status}），不再接收回执: ` + taskId);
  const ok = result.ok !== false;
  const res = {
    version: 1,
    taskId,
    ok,
    summary: typeof result.summary === 'string' ? result.summary : '',
    artifacts: Array.isArray(result.artifacts) ? result.artifacts : [],
    error: result.error ? String(result.error) : null,
    ms: Number.isFinite(result.ms) ? result.ms : null,
    executedBy: result.executedBy || t.claimedBy || 'unknown',
    rawLog: result.rawLog || null,
    at: now(),
  };
  writeJson(RESULTS_DIR, taskId, res);
  t.status = ok ? 'done' : 'failed';
  t.updatedAt = now();
  writeJson(TASKS_DIR, taskId, t);
  return res;
}

export function getResult(taskId) {
  return readJson(RESULTS_DIR, taskId);
}

// 验收：主控读结果并判分。accepted 可选，不传就是看 ok 与摘要。
export function review(taskId) {
  const t = getTask(taskId);
  if (!t) throw new Error('任务不存在: ' + taskId);
  const r = getResult(taskId);
  if (!r) return { task: t, result: null, verdict: 'missing' };
  const verdict = r.ok ? 'done' : 'failed';
  return { task: t, result: r, verdict };
}

// 清理：把 done/failed 且超过 ttl 的任务文件挪走（只删任务单，保留结果单）。
export function purgeTasks({ status = ['done', 'failed', 'cancelled'], ttlMs = 7 * 24 * 3600 * 1000 } = {}) {
  ensureDirs();
  const removed = [];
  const cutoff = Date.now() - ttlMs;
  for (const f of readdirSync(TASKS_DIR).filter((x) => x.endsWith('.json'))) {
    const id = f.slice(0, -5);
    const t = readJson(TASKS_DIR, id);
    if (!t) continue;
    if (!status.includes(t.status)) continue;
    if (new Date(t.updatedAt || t.createdAt).getTime() > cutoff) continue;
    try { rmSyncQuiet(join(TASKS_DIR, f)); removed.push(id); } catch { /* 忽略 */ }
  }
  return removed;
}

function rmSyncQuiet(p) { try { rmSync(p, { force: true }); } catch { /* 忽略 */ } }

// 执行器原始输出落到 logs/<id>.log，便于事后复盘；空内容不写文件。
export function writeLog(id, text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  ensureDirs();
  const p = join(LOGS_DIR, id + '.log');
  try { writeFileSync(p, text, 'utf8'); return p; } catch { return null; }
}

export const PATHS = { HOME, TASKS_DIR, RESULTS_DIR, LOGS_DIR, MANUAL_DIR };
