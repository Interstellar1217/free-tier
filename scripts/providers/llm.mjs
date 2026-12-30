#!/usr/bin/env node
// providers/llm.mjs —— 工作台执行器：把任务文本交给免费额度池（registry.invoke('llm')）。
//
// 这一层只做「任务单 → 统一 LLM 入参」的翻译，选路/降级/冷却/记账都留在 registry.mjs。
// 任务单的 prompt 就是用户消息；模型由额度池按优先级挑，失败自动换下一家。
// executedBy 记为 `llm:<实际 provider>`，结果单里能看出这次是谁接的。

import { invoke } from '../../registry.mjs';

export const provider = {
  id: 'llm',
  label: '免费额度池 · LLM（dashscope / zhipu / … 自动降级）',

  // 是否有可用 key 要到 invoke 时才知道（要读 .env），这里不预判；没 key 的失败会写进结果单。
  available() {
    return true;
  },

  async run(task) {
    const started = Date.now();
    const input = { prompt: String(task?.prompt ?? '') };
    const out = await invoke('llm', input, { timeoutMs: task?.timeoutMs });
    const ms = Date.now() - started;

    if (out.ok) {
      const text = String(out.data?.text ?? '').trim();
      return {
        ok: true,
        summary: text.slice(0, 800) || '（模型返回空文本）',
        rawLog: text.slice(0, 20000),
        artifacts: [],
        ms,
        executedBy: 'llm:' + out.provider,
        error: null,
      };
    }

    // 全部候选失败：把每家失败原因压成一行，原文放 rawLog 便于复盘。
    const brief = (out.attempts ?? []).map((a) => `${a.provider}:${a.kind ?? a.status ?? 'ERR'}`).join(', ');
    const error = String(out.error ?? '额度池调用失败') + (brief === '' ? '' : '（' + brief + '）');
    return {
      ok: false,
      summary: error,
      rawLog: JSON.stringify(out, null, 2).slice(0, 20000),
      artifacts: [],
      ms,
      executedBy: 'llm',
      error,
    };
  },
};
