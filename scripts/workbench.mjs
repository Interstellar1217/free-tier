#!/usr/bin/env node
// workbench.mjs —— 本机工作台的总入口：任何 IDE 都能当主控。
//
// 设计目标：不绑定具体 IDE。谁（Codex / Claude Code / Cursor / 命令行 / 脚本）
// 都能投任务、领任务、写结果。主控只认「任务单」和「结果单」，不关心执行者是谁。
//
// 用法：
//   node scripts/workbench.mjs submit "<任务>" [--ide cursor] [--cwd 路径]
//   node scripts/workbench.mjs list [--status pending|running|done|failed]
//   node scripts/workbench.mjs run [<id>]        # 不传 id 就领第一个 pending 并执行
//   node scripts/workbench.mjs result <id> "..."  # 人工执行器回执
//   node scripts/workbench.mjs show <id>          # 看任务 + 结果
//   node scripts/workbench.mjs review <id>        # 验收
//   node scripts/workbench.mjs json               # 机器可读快照
//
// 退出码：0 成功 / 1 失败。

import { submitTask, listTasks, getTask, nextPending, claimTask, submitResult, getResult, review, writeLog, purgeTasks, PATHS } from './bus.mjs';
import { pickProvider, listAvailable } from './runners.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'help';

function flagValue(name, fallback = null) {
  const i = argv.indexOf(name);
  if (i === -1 || i + 1 >= argv.length) return fallback;
  return argv[i + 1];
}
function positional(offset) {
  // 跳过 --key value 成对选项，只收真正的位置参数。
  const out = [];
  for (let i = offset; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) { i += 1; continue; } // 吃掉选项值
    out.push(a);
  }
  return out;
}

const pad = (s, n) => String(s || '') + ' '.repeat(Math.max(0, n - String(s || '').length));
const line = (n = 96) => '─'.repeat(n);

function fmtTask(t) {
  return `${t.id.slice(0, 19)}  ${pad(t.status, 8)} ${pad(t.ide, 8)} ${t.prompt.replace(/\s+/g, ' ').slice(0, 60)}`;
}

async function main() {
  switch (cmd) {
    case 'submit': {
      const prompt = positional(1).join(' ').trim();
      if (!prompt) throw new Error('用法: submit "<任务>" [--ide cursor|codex|claude|llm] [--cwd ...] [--kind ...]');
      const ide = flagValue('--ide', 'cursor').toLowerCase();
      // 投递阶段就校验执行器存在，不等到 run 才失败。
      const providers = await listAvailable();
      if (!providers.some((p) => p.id === ide)) {
        throw new Error(`未知执行器: ${ide}（当前可用：${providers.map((p) => p.id).join(', ')}）`);
      }
      const t = submitTask({
        prompt,
        ide,
        cwd: flagValue('--cwd', process.cwd()),
        kind: flagValue('--kind', 'generic'),
        timeoutMs: Number(flagValue('--timeout', 600000)),
        priority: Number(flagValue('--priority', 100)),
      });
      console.log(`已投递 ${t.id}  →  ${t.ide}  ${t.prompt.slice(0, 60)}`);
      return 0;
    }
    case 'list': {
      const status = flagValue('--status');
      const tasks = listTasks({ status, limit: Number(flagValue('--limit', 20)) });
      if (tasks.length === 0) { console.log('（无任务）'); return 0; }
      console.log(pad('ID', 20) + pad('STATUS', 9) + pad('IDE', 9) + 'TASK');
      console.log(line());
      for (const t of tasks) console.log(fmtTask(t));
      return 0;
    }
    case 'run': {
      const id = positional(1)[0];
      const target = id ? getTask(id) : nextPending();
      if (!target) { console.log('（没有 pending 任务）'); return 0; }
      let t;
      try { t = claimTask(target.id, process.env.WORKBENCH_ACTOR || 'workbench-run'); }
      catch (e) { console.error('[FAIL] ' + (e?.message ?? e)); return 1; }
      console.log(`执行 ${t.id}  →  ${t.ide}`);
      let res;
      try {
        // pickProvider 也放进 try：未知执行器或执行器抛错都要落失败回执，不能让任务停在 running
        const provider = await pickProvider(t);
        res = await provider.run(t);
      } catch (e) {
        res = { ok: false, summary: '执行器异常：' + String(e?.message || e), executedBy: t.ide, error: String(e?.message || e) };
      }
      if (res?.awaiting === true) {
        // 人工执行器：执行单已生成，任务保持 running，等 `result <id>` 回执再终结
        console.log(`[WAIT] ${t.id}  等待人工执行：${res.summary}`);
        return 0;
      }
      writeLog(t.id, res?.rawLog);
      const saved = submitResult(t.id, res);
      console.log(saved.ok ? `[OK] ${saved.executedBy} · ${saved.ms ?? '-'}ms\n${saved.summary}` : `[FAIL] ${saved.error}`);
      return saved.ok ? 0 : 1;
    }
    case 'purge': {
      const removed = purgeTasks({ ttlMs: Number(flagValue('--ttl-days', 7)) * 24 * 3600 * 1000 });
      console.log(removed.length === 0 ? '（没有可清理的任务）' : `已清理 ${removed.length} 个任务单：${removed.join(', ')}`);
      return 0;
    }
    case 'result': {
      const id = positional(1)[0] ?? flagValue('--task');
      // 支持两种写法：result <id> "<摘要>"  或  result <id> --summary "<摘要>"
      const summary = flagValue('--summary', positional(1).slice(1).join(' ').trim());
      if (!id) throw new Error('用法: result <id> "<摘要>"');
      const res = submitResult(id, { ok: true, summary, executedBy: process.env.WORKBENCH_ACTOR || 'manual' });
      console.log(`已登记结果 ${res.taskId}: ${res.summary.slice(0, 80)}`);
      return 0;
    }
    case 'show': {
      const id = positional(1)[0];
      if (!id) throw new Error('用法: show <id>');
      const t = getTask(id);
      if (!t) throw new Error('任务不存在: ' + id);
      console.log(JSON.stringify({ task: t, result: getResult(id) }, null, 2));
      return 0;
    }
    case 'review': {
      const id = positional(1)[0];
      if (!id) throw new Error('用法: review <id>');
      const r = review(id);
      console.log(JSON.stringify(r, null, 2));
      return r.verdict === 'done' ? 0 : 1;
    }
    case 'providers': {
      const list = await listAvailable({ refresh: true });
      console.log(pad('ID', 10) + pad('AVAILABLE', 11) + 'LABEL');
      console.log(line(48));
      for (const p of list) console.log(pad(p.id, 10) + pad(p.available ? 'yes' : 'no', 11) + (p.label || ''));
      return 0;
    }
    case 'json': {
      console.log(JSON.stringify({ home: PATHS.HOME, tasks: listTasks({ limit: 50 }) }, null, 2));
      return 0;
    }
    case 'help':
    default: {
      console.log(`workbench —— 本机工作台任务总线（任何 IDE 都能当主控）

  submit "<任务>" [--ide cursor|codex|claude|llm] [--cwd 路径]
  list [--status pending|running|done|failed]
  run [<id>]
  result <id> "<摘要>"
  show <id>
  review <id>
  purge [--ttl-days 7]
  providers
  json

数据目录：${PATHS.HOME}`);
      return 0;
    }
  }
}

try {
  const code = await main();
  process.exit(code ?? 0);
} catch (e) {
  console.error('[FAIL] ' + (e?.message ?? e));
  process.exit(1);
}
