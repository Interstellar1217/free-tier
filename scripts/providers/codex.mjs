#!/usr/bin/env node
// providers/codex.mjs —— OpenAI Codex CLI（codex exec 非交互）。
//
// 启动参数取自本机实测：
//   - `exec` 走非交互模式；
//   - `--skip-git-repo-check` 否则非 git 目录直接拒跑；
//   - 工作目录用 `-C` 指定；
//   - stdin 由 runCommand 统一 ignore（否则会等 3 秒）。
// 注意：本机网络对 OpenAI 是地域受限的，available() 恒为 true 但 run 会失败——
// 失败原因如实透出，不静默降级。

import { join } from 'node:path';
import { homedir } from 'node:os';
import { makeCliProvider } from './_cli.mjs';

const LOCAL = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const BIN = process.env.CODEX_BIN || join(LOCAL, 'OpenAI', 'Codex', 'bin', 'codex.exe');

export const provider = makeCliProvider({
  id: 'codex',
  label: 'OpenAI Codex CLI',
  bin: BIN,
  buildArgs(task) {
    const args = ['exec', '--skip-git-repo-check'];
    if (task.cwd) args.push('-C', task.cwd);
    args.push(task.prompt);
    return args;
  },
});
