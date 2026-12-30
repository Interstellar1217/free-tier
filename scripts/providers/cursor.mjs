#!/usr/bin/env node
// providers/cursor.mjs —— Cursor 人工执行器。
//
// Cursor 没有稳定的 agent CLI，落成「人工/IDE 内执行」：写一份待办单，
// 主控在 Cursor 里人工完成，再用 `workbench.mjs result <id> "<摘要>"` 回执。
// run 只负责出单，返回 awaiting:true 让 workbench 不要写结果单、任务保持 running。

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PATHS, ensureDirs } from '../bus.mjs';

export const provider = {
  id: 'cursor',
  label: 'Cursor（人工执行单）',
  available: () => true,

  async run(task) {
    ensureDirs();
    const file = join(PATHS.MANUAL_DIR, task.id + '.md');
    const body = `# 任务 ${task.id}

## 要求

${task.prompt}

## 目录

${task.cwd || ''}

完成后把结论放进结果：

node scripts/workbench.mjs result ${task.id} "<摘要>"

或：

node scripts/workbench.mjs result ${task.id} --summary "<摘要>"
`;
    try { writeFileSync(file, body, 'utf8'); } catch { /* 忽略 */ }
    return {
      ok: true,
      awaiting: true,
      summary: `已生成人工执行单：${file}`,
      artifacts: [file],
      rawLog: body,
      ms: 0,
      executedBy: 'cursor-manual',
      error: null,
    };
  },
};
