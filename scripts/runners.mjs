#!/usr/bin/env node
// runners.mjs —— 把任务总线接到 provider 注册表。
//
// 分层（借鉴 awslabs/cli-agent-orchestrator）：
//   - providers/*.mjs：每个 CLI 一个适配器，只管「怎么启动它、怎么读它的输出」；
//   - 本文件：从注册表发现、选择、调用 provider，不关心具体是哪个 CLI。
//
// 接一个新 CLI = 在 providers/ 下加一个文件，workbench 主流程零改动。

import { listProviders, findProvider, providerAvailable } from './providers/base.mjs';

// 供 CLI 查询当前有哪些执行器、各自是否可用。
export async function listAvailable({ refresh = false } = {}) {
  const all = await listProviders({ refresh });
  return all.map((p) => ({ id: p.id, label: p.label, available: providerAvailable(p) }));
}

// 选 provider：任务 ide 指定了就找它，没指定默认 cursor；找不到就明确报错，不静默降级。
export async function pickProvider(task) {
  const want = (task.ide || 'cursor').toLowerCase();
  const p = await findProvider(want);
  if (!p) {
    const ids = (await listProviders()).map((x) => x.id).join(', ');
    throw new Error(`未知执行器: ${want}（当前可用：${ids}）`);
  }
  return p;
}
