#!/usr/bin/env node
// providers/base.mjs —— provider 适配层的最小契约与发现机制。
//
// 借鉴 awslabs/cli-agent-orchestrator 的分层：
//   - provider adapter：只关心「某个 CLI 怎么跑、怎么读它的输出」，不碰会话/终端生命周期；
//   - 终端/进程调度：由 runCommand 这一层统一负责（这里用 spawn，不依赖 tmux）。
//
// 这样接一个新 CLI 只需新增一个 providers/<id>.mjs，workbench 主流程不用改。
//
// 契约（一个 provider 就是一个对象）：
//   id          唯一标识，小写连字符
//   label       人类可读名字
//   available() 可选，返回本机是否可用（默认 true）
//   run(task)   => { ok, summary, artifacts?, rawLog?, ms?, executedBy, error? }
//
// 另提供 runCommand()：把「起一个 CLI 进程、等它退出、收输出、超时杀」这段
// 各 provider 都要写的脏活抽出来，保证超时/stdio/退出码处理一致。

import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// 起一个子进程跑完，收集 stdout/stderr，带超时强杀。
// 没传 stdin 时 stdio.stdin 为 ignore：否则 claude -p 之类会等 3 秒探测输入；
// 传了 stdin 就走管道写入后关闭，避免把任务文本拼进 cmd.exe 命令行。
export function runCommand(cmd, args, { cwd, timeoutMs = 600000, env, shell, stdin } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    // Windows 上 .exe 直接 spawn（shell:false）——参数保持数组，带空格的 prompt 不被拆开；
    // .cmd/.bat 是批处理，必须经 cmd.exe，这里显式拼 `cmd.exe /c <cmd> <args>` 而不是
    // 设 shell:true（后者会把整个 args 用空格拼成一条字符串，空格一样会拆）。
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
    const spawnCmd = isWinBatch ? (process.env.COMSPEC || 'cmd.exe') : cmd;
    const spawnArgs = isWinBatch ? ['/c', cmd, ...args] : args;
    try {
      child = spawn(spawnCmd, spawnArgs, {
        cwd: cwd || undefined,
        shell: shell ?? false,
        windowsHide: true,
        stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
      });
    } catch (e) {
      resolve({ code: -1, out: '', err: String(e?.message || e), ms: Date.now() - started });
      return;
    }
    if (stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => { /* 子进程提前退出导致的 EPIPE 忽略 */ });
      child.stdin.end(stdin);
    }
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Windows 上 cmd.exe 被杀不会带走孙进程，用 taskkill /T 把整棵进程树一起结束
      if (process.platform === 'win32' && child.pid) {
        try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; } catch { /* 退回 kill */ }
      }
      try { child.kill('SIGKILL'); } catch { /* 忽略 */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: String(e?.message || e), ms: Date.now() - started, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out, err, ms: Date.now() - started, timedOut });
    });
  });
}

// 发现 providers/*.mjs（跳过下划线开头的模板/私有文件）。
let cache = null;
export async function listProviders({ refresh = false } = {}) {
  if (cache !== null && !refresh) return cache;
  const list = [];
  let files = [];
  try { files = readdirSync(HERE).filter((f) => f.endsWith('.mjs') && !f.startsWith('_')); } catch { return []; }
  for (const file of files.sort()) {
    try {
      const mod = await import('file://' + join(HERE, file).replace(/\\/g, '/'));
      const p = mod.provider;
      if (p?.id && typeof p.run === 'function') list.push(p);
    } catch { /* 单个 provider 加载失败不影响其他 */ }
  }
  cache = list;
  return list;
}

export async function findProvider(id) {
  const list = await listProviders();
  return list.find((p) => p.id === id) || null;
}

export function providerAvailable(p) {
  if (typeof p.available !== 'function') return true;
  try { return Boolean(p.available()); } catch { return false; }
}

export { existsSync };
