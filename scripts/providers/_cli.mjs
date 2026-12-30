#!/usr/bin/env node
// providers/_cli.mjs —— 「原生 CLI 直通」通用 provider 工厂。
//
// 对应 CAO 的核心原则：每个 agent 仍是完整 CLI 进程，保留原生认证与能力，
// 只在这层做「启动参数拼装 + 输出提取」，不把 CLI 压成统一抽象。
//
// 用法：见 codex.mjs / claude.mjs，各写一个 launch(task) 即可。

import { existsSync } from 'node:fs';
import { runCommand } from './base.mjs';

// spec: { id, label, bin, available?, buildArgs(task), extract(out, err, code, result) }
export function makeCliProvider(spec) {
  return {
    id: spec.id,
    label: spec.label,

    // CLI 可执行文件在不在，决定这个 provider 是否可用。
    available() {
      if (typeof spec.available === 'function') return spec.available();
      return existsSync(spec.bin);
    },

    async run(task) {
      const started = Date.now();
      const args = spec.buildArgs(task);
      // 经 cmd.exe 启动的 .cmd 适配器不能把任务文本当参数传：双引号会闭合 cmd 的引号域，
      // & | > 会被当成命令分隔符执行。支持 stdin 的一律走 stdin 传 prompt。
      const stdin = typeof spec.stdin === 'function' ? spec.stdin(task) : undefined;
      const r = await runCommand(spec.bin, args, {
        cwd: task.cwd,
        timeoutMs: task.timeoutMs,
        env: spec.env,
        stdin,
      });
      const text = (r.out || '').trim();
      const ok = r.code === 0 && !r.timedOut;

      if (typeof spec.extract === 'function') {
        const got = spec.extract(text, r.err, r.code, r);
        if (got) return { ...got, ms: Date.now() - started, executedBy: spec.id };
      }

      // 默认提取：取最后几段非空行当摘要。
      const summary = ok
        ? text.split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 800)
        : (text || r.err || `${spec.id} 退出码 ${r.code}`).slice(0, 800);

      return {
        ok,
        summary,
        rawLog: (text + '\n' + (r.err || '')).trim().slice(0, 20000),
        ms: Date.now() - started,
        executedBy: spec.id,
        error: ok ? null : (r.timedOut ? `${spec.id} 超时` : (r.err || `${spec.id} exit ${r.code}`)),
      };
    },
  };
}
