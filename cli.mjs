#!/usr/bin/env node
// cli.mjs —— 命令行入口。零依赖，直接 node 跑。
//
//   node cli.mjs                 总览：能力 / key / 额度 / 冷却
//   node cli.mjs probe [id]      零成本校验，id 省略则全量
//   node cli.mjs search "关键词"  按能力实调，自动选路与降级
//   node cli.mjs extract <url>
//   node cli.mjs llm "提示词"
//   node cli.mjs image "提示词"
//   node cli.mjs keys            列出还缺哪个 key、去哪申请
//   node cli.mjs usage           本月本地记账
//   node cli.mjs json            机器可读快照
//
// 中文宽度按双列计算，避免 Windows 终端下表格错位。

import { status, probeProvider, invoke, listProviders, readUsage, monthKey, CAPABILITIES, DATA_DIR, ENV_PATHS } from './registry.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'status';

const width = (s) => [...String(s)].reduce((n, ch) => n + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1), 0);
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));
const cut = (s, n) => (width(s) <= n ? String(s) : [...String(s)].slice(0, n - 1).join('') + '…');
const line = (ch = '─', n = 96) => ch.repeat(n);

function table(rows, headers) {
  const widths = headers.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i] ?? ''))));
  const out = [];
  out.push(headers.map((h, i) => pad(h, widths[i])).join('  '));
  out.push(widths.map((w) => '─'.repeat(w)).join('  '));
  for (const r of rows) out.push(r.map((c, i) => pad(c ?? '', widths[i])).join('  '));
  return out.join('\n');
}

function quotaCell(r) {
  if (r.amount === null || r.amount === undefined) return r.free?.note ? '按速率' : '—';
  const src = r.quotaSource === 'remote' ? '' : '~';
  return src + r.used + '/' + r.amount;
}

function keyCell(r) {
  if (r.keyRequired === false) return '免key';
  return r.keyPresent ? '已配' : '缺';
}

async function showStatus() {
  const remote = !argv.includes('--no-remote');
  const rows = await status({ remote });
  const t = rows.map((r) => [
    r.id,
    r.capabilities.join(','),
    keyCell(r),
    quotaCell(r),
    r.plan ?? '',
    r.cooling ? '冷却至 ' + r.cooling.slice(11, 16) : (r.authFailed ? 'key 失效' : 'ok'),
  ]);
  console.log(table(t, ['id', '能力', 'key', '已用/总量', '计划', '状态']));
  console.log('');
  console.log('额度带 ~ 表示本地估算（无远程 /usage），不带表示官方读数。单位与周期见 providers/<id>.mjs 的 meta.free。');
}

async function showProbe(only) {
  const rows = await status({ remote: false });
  const targets = only === undefined ? rows.filter((r) => r.id !== undefined) : rows.filter((r) => r.id === only || r.id.startsWith(only));
  if (targets.length === 0) { console.error('没有匹配的 provider：' + only); process.exitCode = 1; return; }
  let bad = 0;
  for (const r of targets) {
    const out = await probeProvider(r.id);
    if (out.ok === false) bad += 1;
    const tag = out.ok === false ? '✗' : '✓';
    const detail = out.ok === false
      ? (out.status ?? 'ERR') + ' ' + (out.error ?? '')
      : [out.plan, out.remaining !== undefined && out.remaining !== null ? '余 ' + out.remaining : '', out.note ?? ''].filter(Boolean).join(' · ');
    console.log(tag + ' ' + pad(r.id, 14) + pad(out.ms !== undefined ? out.ms + 'ms' : '', 8) + ' ' + detail);
  }
  if (bad > 0) { console.log('\n失败 ' + bad + ' 项。缺 key 的看 `cli.mjs keys`。'); process.exitCode = 1; }
}

async function showKeys() {
  const providers = await listProviders();
  const rows = providers.filter((p) => p.invalid === undefined && p.key?.required !== false && !p.keyPresent).map((p) => [
    p.id, p.key?.env ?? '', p.key?.signup ?? '', cut(p.free?.note ?? '', 38),
  ]);
  if (rows.length === 0) { console.log('所有需要 key 的 provider 都已配置。'); return; }
  console.log(table(rows, ['provider', '环境变量', '申请地址', '免费额度']));
  console.log('\n填法：把 NAME=值 写进 ' + ENV_PATHS.join(' 或 ') + '，或设为同名环境变量；数据目录 ' + DATA_DIR + '。');
}

async function showUsage() {
  const u = readUsage();
  const month = monthKey();
  const bucket = u.months[month] ?? {};
  const rows = Object.entries(bucket).map(([id, r]) => [
    id, String(r.calls), String(r.cost), String(r.errors), r.lastAt ? r.lastAt.slice(5, 16).replace('T', ' ') : '',
  ]);
  if (rows.length === 0) { console.log('本月（' + month + '）还没有调用记录。'); return; }
  console.log(table(rows, ['provider', '调用', '额度消耗', '失败', '最后调用']));
  console.log('\n这是本地记账，用于估算；能读官方 /usage 的 provider 以远程为准（见 status）。');
}

async function callCapability(capability, args) {
  if (!CAPABILITIES.includes(capability)) { console.error('未知能力：' + capability); process.exitCode = 1; return; }
  let input;
  if (capability === 'extract') input = { url: args[0] };
  else if (capability === 'search') input = { query: args.join(' '), max: 5 };
  else if (capability === 'image') input = { prompt: args.join(' ') };
  else if (capability === 'embed') input = { input: args.join(' ') };
  else input = { prompt: args.join(' ') };
  if (args.length === 0) { console.error('缺少入参'); process.exitCode = 1; return; }
  const out = await invoke(capability, input);
  if (!out.ok) {
    console.error('调用失败：' + out.error);
    for (const a of out.attempts) console.error('  · ' + a.provider + ' ' + (a.status ?? '') + ' ' + (a.kind ?? '') + ' ' + a.error);
    process.exitCode = 1;
    return;
  }
  console.log('provider: ' + out.provider + '  耗时 ' + out.ms + 'ms' + (out.attempts.length > 0 ? '  （降级前失败 ' + out.attempts.length + ' 次）' : ''));
  console.log(line());
  if (Array.isArray(out.data.sources)) {
    out.data.sources.forEach((s, i) => console.log((i + 1) + '. ' + s.title + '\n   ' + s.url + '\n   ' + cut(s.snippet ?? '', 200)));
  } else if (Array.isArray(out.data.pages)) {
    out.data.pages.forEach((p) => console.log(p.title + '  ' + p.url + '\n' + cut(p.text, 500) + '\n'));
  } else if (Array.isArray(out.data.images)) {
    out.data.images.forEach((img, i) => console.log('图 ' + (i + 1) + '  ' + img.mime + '  ' + img.bytes + 'B  base64 ' + img.base64.length + ' 字符'));
  } else if (Array.isArray(out.data.vectors)) {
    const dims = out.data.dimensions ?? out.data.vectors[0]?.length ?? 0;
    console.log('向量 ' + out.data.vectors.length + ' 条，维度 ' + dims + '，模型 ' + (out.data.model ?? ''));
    out.data.vectors.forEach((v, i) => console.log((i + 1) + '. [' + v.slice(0, 6).map((n) => Number(n).toFixed(4)).join(', ') + (v.length > 6 ? ', …]' : ']')));
  } else if (typeof out.data.text === 'string') {
    console.log(out.data.text);
  } else {
    console.log(JSON.stringify(out.data, null, 2).slice(0, 2000));
  }
}

const main = async () => {
  switch (cmd) {
    case 'status': case 'list': await showStatus(); break;
    case 'probe': await showProbe(argv[1]); break;
    case 'keys': await showKeys(); break;
    case 'usage': await showUsage(); break;
    case 'json': console.log(JSON.stringify(await status({ remote: !argv.includes('--no-remote') }), null, 2)); break;
    case 'search': case 'extract': case 'llm': case 'vision': case 'image': case 'embed':
      await callCapability(cmd, argv.slice(1)); break;
    case 'help': case '-h': case '--help':
      console.log('用法：status | probe [id] | keys | usage | json | search <词> | extract <url> | llm <提示> | vision <提示> | image <提示> | embed <文本>');
      break;
    default: console.error('未知命令：' + cmd + '（用 help 看用法）'); process.exitCode = 1;
  }
};
await main();
