# free-tier

[![CI](https://github.com/Interstellar1217/free-tier/actions/workflows/ci.yml/badge.svg)](https://github.com/Interstellar1217/free-tier/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

简体中文 | [English](README.en.md)

把多家服务的免费额度当成一个可调度资源池：一家一个插件，按能力统一调用，失败自动换下一家，并记录额度消耗与冷却状态。零第三方依赖，只要求 Node.js 20 及以上。

## 能力

| 能力 | 说明 | 已接入 |
|---|---|---|
| `search` | 网页搜索 | tavily、duckduckgo、wikipedia |
| `extract` | 网页正文抽取 | tavily、jina-reader |
| `llm` | 文本生成 | dashscope、zhipu、gemini、groq、openrouter |
| `vision` | 图片理解 | dashscope、zhipu、gemini |
| `image` | 文生图 | pollinations |
| `embed` | 向量 | dashscope、gemini、zhipu |

provider 的免费档、限速与 key 变量以 `providers/<id>.mjs` 的 `meta` 为准，清单见 [docs/catalog.md](docs/catalog.md)。

`embed` 入参为 `{ input: '文本' | ['文本1', '文本2'], model?, dimensions? }`，`dimensions` 在 dashscope 与 gemini 生效。返回 `{ vectors: number[][], dimensions, model, usage }`，按调用次数计 1 份成本。

## 快速开始

要求 Node.js 20 及以上，无需安装依赖。

```bash
node cli.mjs status          # 总览：能力、key、额度、冷却
node cli.mjs keys            # 还缺哪些 key、去哪里申请
node cli.mjs probe           # 零成本校验已配置的服务
node cli.mjs search "关键词"
node cli.mjs extract https://example.com
node cli.mjs llm "用一句话解释幂等"
node cli.mjs embed "统一向量接口"
node cli.mjs usage           # 本月本地记账
node cli.mjs status --no-remote   # 只看本地状态，不发联网请求
```

### 配置密钥

密钥放在环境变量或 `.env` 文件里，解析顺序为：进程环境变量 → `<FREE_TIER_HOME>/.env` → 仓库根 `.env`，后面的文件覆盖前面的文件。`FREE_TIER_HOME` 默认 `~/.free-tier`，同时保存 `usage.json`、`state.json`、`quota-cache.json`。

```bash
cp .env.example .env
```

在 `.env` 中填写 `TAVILY_API_KEY`、`DASHSCOPE_API_KEY` 等变量，完整列表见 `node cli.mjs keys` 的输出。仓库不保存任何明文密钥。免 key 的 duckduckgo、wikipedia、pollinations 可以直接使用。

## 作为库使用

```js
import { invoke } from './registry.mjs';

const out = await invoke('search', { query: 'node.js fetch timeout', max: 5 });
if (out.ok) {
  console.log(out.provider, out.data.sources);
} else {
  console.error(out.error, out.attempts);
}
```

`invoke(capability, input, opts)` 返回 `{ ok, provider, action, data, ms, attempts }`。可选项：

| 选项 | 作用 |
|---|---|
| `only` / `exclude` | 限定或排除 provider id |
| `timeoutMs` | 单次请求超时 |
| `action` | 覆盖默认 action |
| `fetchImpl` | 注入自定义 fetch，用于测试 |
| `providersDir` | 覆盖插件目录，用于测试 |

## 目录结构

| 路径 | 职责 |
|---|---|
| `registry.mjs` | 调度层：发现插件、选路、限流、错误分类、冷却、记账、额度 |
| `providers/` | 一家一个文件，只做协议转换；`_template.mjs` 是接入模板 |
| `cli.mjs` | 命令行入口 |
| `docs/catalog.md` | 免费额度清单与接入候选 |
| `scripts/probe.mjs` | 离线回归探针 |
| `scripts/probe-live.mjs` | 手动联网检查 |
| `scripts/trae-checkin.mjs` | Trae CN 每日签到领积分 |
| `scripts/bus.mjs` | 工作台任务总线：投递 / 领取 / 回执 / 验收 |
| `scripts/runners.mjs` | 执行器注册表：发现 / 选择 provider |
| `scripts/providers/` | 执行器适配器：`cursor`（人工）/ `codex` / `claude`，`base.mjs` 契约，`_cli.mjs` 直通工厂 |
| `scripts/workbench.mjs` | 工作台命令行入口 |
| `scripts/privacy-scan.mjs` | 提交前的隐私与密钥扫描 |

## 选路与失败处理

选路分两步。先过滤：声明了该能力、key 已配置或不需要 key、未被 `only` 或 `exclude` 排除、不在冷却期。再排序：按 `priority`、历史成功率、剩余额度比例从高到低。逐个尝试时，本地 RPM 窗口已满的服务会被跳过，并记录一条 `RATE` 尝试。

失败时记录一次尝试，并按错误类型决定是否冷却：

| 类型 | 触发 | 处理 |
|---|---|---|
| `AUTH` | 401 / 403 | 冷却 24 小时，写入 `state.auth` |
| `QUOTA` | 402 / 432，或 429 且响应提到 quota、credit | 冷却 1 小时 |
| `RATE` | 429 其他情况 | 冷却 1 分钟 |
| `NET` | DNS 失败、超时、5xx | 冷却 10 分钟 |
| `BAD` | 其他 4xx | 不冷却，继续换下一家 |

## 额度的两个口径

- 远程额度：服务商提供的用量接口，例如 Tavily `/usage`、OpenRouter `/key`。数值准确，但有结算延迟，且要发一次请求，所以缓存 30 分钟。
- 本地额度：按 `meta.cost` 累计到 `<FREE_TIER_HOME>/usage.json`。即时可用，只统计本机发起的调用。

`status` 输出里带 `~` 的是本地估算，不带的是远程读数。两者互补，不要只看一个。

## 新增一个服务

1. 复制 `providers/_template.mjs`，文件名改为 `<meta.id>.mjs`，全小写连字符。
2. 填写 `meta`：能力、免费额度、key 变量名与申请地址、限速、优先级。
3. 实现 `call(action, input, ctx)`。统一用 `ctx.request(url, init)` 获取 `{ status, headers, text, kind }`，响应不是 200 时抛出带 `kind` 与 `status` 的错误。
4. 可选实现 `probe(key, ctx)` 做零成本校验，`quota(key, ctx)` 读官方用量。
5. 运行 `node cli.mjs probe <id>` 与 `npm test`。

`registry.mjs` 无需改动，插件由目录扫描发现。

## Trae 每日签到

Trae CN 每天签到可领积分。脚本自动读取本机 Trae 的登录态并解密，不复制 token：

```bash
node scripts/trae-checkin.mjs            # 查状态，未签到则领取
node scripts/trae-checkin.mjs --status   # 只查状态，不领取
node scripts/trae-checkin.mjs --force    # 忽略当日去重再查一次
node scripts/trae-checkin.mjs --json     # 输出原始 JSON
```

凭据来源优先级：环境变量 `TRAE_TOKEN`（明文兜底）→ `%APPDATA%\Trae CN\User\globalStorage\storage.json` 的 `iCubeAuthInfo://icube.cloudide`，由脚本用内置 byteCrypto（AES-128-CBC + SHA-512 派生密钥）解密。`x-device-id` 取自同目录 `aha\TinyStorage` 的 `aha.device.device_id`。解密结果均需校验 SHA-512 前缀，格式变了会明确报错而不是静默失败。

签到状态按北京时间业务日写入 `<FREE_TIER_HOME>/trae-checkin.json`，当日已签到则直接跳过。服务器返回的 `checked_in` 才是唯一依据，`claim` 返回 200 之后会再查一次 status 复核。

## 工作台（任 IDE 皆可主控）

把本机当工作台：任意 IDE/工具都能投任务、领任务、写结果。主控只认「任务单」和「结果单」，不绑定谁在执行。

```bash
node scripts/workbench.mjs submit "<任务>" [--ide cursor|codex|claude] [--cwd <仓库路径>]
node scripts/workbench.mjs list [--status pending]
node scripts/workbench.mjs run [<id>]            # 不传 id 领第一个 pending
node scripts/workbench.mjs result <id> "<摘要>"   # 人工执行器回执
node scripts/workbench.mjs show <id>
node scripts/workbench.mjs review <id>
node scripts/workbench.mjs providers            # 列出执行器与可用性
```

数据目录随 `DATA_DIR` 走（默认 `~/.free-tier/workbench/`）：`tasks/` 任务单、`results/` 结果单、`logs/`、`manual/` 人工执行单。不再单独维护路径，跟 `usage.json`、`state.json` 同一个口径。

### 执行器（provider 层）

分层借鉴 `awslabs/cli-agent-orchestrator`：`providers/*.mjs` 每个 CLI 一个适配器，只管「怎么启动、怎么读输出」；`workbench.mjs` 不关心具体是谁。**接一个新 CLI = 在 `providers/` 下加一个文件，主流程零改动。**

| id | 入口 | 说明 |
|---|---|---|
| `cursor` | 人工执行单 | 没有稳定 agent CLI，落成待办文件 `manual/<id>.md`，主控在 Cursor 里人工完成 |
| `codex` | `codex exec --skip-git-repo-check` | CLI 直通；本机网络受地域限制时 run 会失败并如实透出原因 |
| `claude` | `claude -p --output-format text` | CLI 直通；模型名不合法（本机代理配置）时会如实透出 `unrecognized_model` |

补充新 CLI 的写法见 `providers/_cli.mjs`：用 `makeCliProvider` 只写 `buildArgs(task)` 即可，启动/超时/输出提取统一由 `runCommand` 兜。CLI 错误不静默降级——`submit` 阶段校验执行器存在，未知 `--ide` 会明确报错。

> 注：`codex` / `claude` 需要各自的 CLI 可用且网络/模型配置就绪（本机 VPN 过期或模型名不对时会失败，但失败原因会写进结果单）。

## 已知边界

- 不能代注册账号。免费额度的前置条件通常是邮箱、人机验证或绑卡，无法自动化。
- 部分服务在特定网络环境不可达，例如 DuckDuckGo、Gemini、Groq、OpenRouter。`meta.region` 标注了这一点，但调度层不会据此过滤，需自行准备网络。
- 本地额度按自然月累计，`free.period` 为 day 或 week 的服务以远程读数或限速兜底为准。
- 本地记账不跨设备。换机器后 `usage.json` 从零开始，远程额度不受影响。
- 限流窗口保存在内存，进程重启后重置。

## 测试

```bash
npm test             # 离线回归，不联网、不读真实 key
npm run scan         # 隐私与密钥扫描
npm run test:live    # 零成本联网检查，需手动运行
node scripts/probe-live.mjs --calls   # 实调 search / extract / llm / embed，消耗少量额度
```

## 许可

MIT，见 [LICENSE](LICENSE)。
