#!/usr/bin/env node
// providers/claude.mjs —— Anthropic Claude Code CLI（claude -p 非交互）。
//
// 启动参数取自本机实测：
//   - `-p` 走 --print 非交互；
//   - `--output-format text` 只要纯文本结果；
//   - 模型名可用 CLAUDE_MODEL 覆盖（本机默认配置走的是 DashScope 兼容接口，
//     模型名不合法时会报 unrecognized_model——原因如实透出，不静默降级）。

import { join } from 'node:path';
import { homedir } from 'node:os';
import { makeCliProvider } from './_cli.mjs';

const ROAMING = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
const BIN = process.env.CLAUDE_BIN || join(ROAMING, 'npm', 'claude.cmd');

export const provider = makeCliProvider({
  id: 'claude',
  label: 'Anthropic Claude Code CLI',
  bin: BIN,
  buildArgs(task) {
    const args = ['-p', task.prompt, '--output-format', 'text'];
    if (process.env.CLAUDE_MODEL) args.push('--model', process.env.CLAUDE_MODEL);
    return args;
  },
});
