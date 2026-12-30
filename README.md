# 拾穗 · glean

[![CI](https://github.com/Interstellar1217/glean/actions/workflows/ci.yml/badge.svg)](https://github.com/Interstellar1217/glean/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

简体中文 | [English](README.en.md)

把多家服务的免费额度当成一个可调度资源池：一家一个插件，按能力统一调用，失败自动换下一家，并记录额度消耗与冷却状态。零第三方依赖，只要求 Node.js 20 及以上。

## 能力

| 能力 | 说明 | 已接入 |
|---|---|---|
| `search` | 网页搜索 | tavily、duckduckgo、wikipedia |
| `extract` | 网页正文抽取 | tavily、jina-reader |
| `llm` | 文本生成 | dashscope、tokenhub、zhipu、ark、gemini、groq、openrouter |
| `vision` | 图片理解 | dashscope、tokenhub、zhipu、ark、gemini |
| `image` | 文生图 | pollinations |
| `embed` | 向量 | dashscope、tokenhub、gemini、zhipu |

免费档、限速与 key 变量以 `providers/<id>.mjs` 的 `meta` 为准，对照表见 [docs/catalog.md](docs/catalog.md)。

`embed` 入参为 `{ input: '文本' | ['文本1', '文本2'], model?, dimensions? }`，`dimensions` 在 dashscope 与 gemini 生效；返回 `{ vectors, dimensions, model, usage }`，每次调用计 1 份成本。

## 快速开始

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

## 配置密钥

密钥可放在进程环境变量或 `.env` 文件，解析顺序为进程环境变量、数据目录下的 `.env`、仓库根的 `.env`，后者覆盖前者。数据目录由 `GLEAN_HOME` 指定，默认 `~/.free-tier`，旧变量 `FREE_TIER_HOME` 仍然兼容；`usage.json`、`state.json`、`quota-cache.json` 与工作台文件都放在这里。仓库不保存任何明文密钥。

```bash
cp .env.example .env   # 把 replace-me 换成真实值
```

| 服务 | 变量 | 申请入口 |
|---|---|---|
| Tavily | `TAVILY_API_KEY` | https://app.tavily.com |
| Jina Reader | `JINA_API_KEY` | https://jina.ai/reader/ |
| 阿里云百炼 | `DASHSCOPE_API_KEY` | https://bailian.console.aliyun.com/ |
| 智谱 | `ZHIPU_API_KEY` | https://bigmodel.cn/ |
| 火山方舟 | `ARK_API_KEY` | https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey |
| 腾讯云 TokenHub | `TOKENHUB_API_KEY` | https://console.cloud.tencent.com/tokenhub/api-key |
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys |
| OpenRouter | `OPENROUTER_API_KEY` | https://openrouter.ai/keys |
| Pollinations | `POLLINATIONS_TOKEN` | https://auth.pollinations.ai |

免 key 的 duckduckgo、wikipedia、pollinations 可以直接使用，`JINA_API_KEY` 与 `POLLINATIONS_TOKEN` 为可选增强。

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
| `timeoutMs` | 单次请求超时，只会收紧 provider 声明的超时，不会放大 |
| `action` | 覆盖默认 action |
| `fetchImpl` | 注入自定义 fetch，用于测试 |
| `providersDir` | 覆盖插件目录，用于测试 |

## 选路与失败处理

选路先过滤再排序。过滤条件：声明了该能力、key 已配置或不需要 key、未被 `only` 或 `exclude` 排除、不在冷却期。排序时 `priority` 决定档位，同档内比较历史成功率与剩余额度比例。逐个尝试时，本地 RPM 窗口已满的服务会被跳过并记一条 `RATE` 尝试；限流窗口保存在 `state.json` 的 `rate` 字段，只保留最近 60 秒的时间戳，多进程与重启后共用同一份。

失败按错误类型决定是否冷却：

| 类型 | 触发 | 处理 |
|---|---|---|
| `AUTH` | 401、403 | 冷却 24 小时，写入 `state.auth` |
| `QUOTA` | 402、432，或 429 且响应提到 quota、credit、balance | 冷却 1 小时 |
| `RATE` | 429 且响应提到 rate limit、too many、per-min | 冷却 1 分钟 |
| `NET` | DNS 失败、超时、5xx、200 但响应不是 JSON | 冷却 10 分钟 |
| `BAD` | 其他 4xx | 不冷却，继续换下一家 |

冷却与 `state.auth` 在调用成功后自动清除。状态文件采用临时文件加原子替换写入，解析失败时改名为 `.corrupt-<时间戳>` 备份后回退默认值。

## 额度的两个口径

- 远程额度：服务商提供的用量接口，例如 Tavily `/usage`、OpenRouter `/key`。数值准确，有结算延迟，且需要发一次请求，因此缓存 30 分钟。
- 本地额度：按 `meta.cost` 累计到 `<GLEAN_HOME>/usage.json`。即时可用，只统计本机调用。

`status` 输出里带 `~` 的是本地估算，不带的是远程读数，两者互补。

## 新增一个服务

1. 复制 `providers/_template.mjs`，文件名改为 `<meta.id>.mjs`，全小写连字符，`meta.id` 不允许重复。
2. 填写 `meta`：能力、免费额度、key 变量名与申请地址、限速、优先级。
3. 实现 `call(action, input, ctx)`。统一用 `ctx.request(url, init)` 获取 `{ status, headers, text, kind }`，响应不是 200 时抛出带 `kind` 与 `status` 的错误；解析 JSON 用 `providers/_http.mjs` 的 `parseJson`，非 JSON 响应会归为 `NET`。
4. 可选实现 `probe(key, ctx)` 做零成本校验，`quota(key, ctx)` 读官方用量。
5. 运行 `node cli.mjs probe <id>` 与 `npm test`。

`registry.mjs` 无需改动，插件由目录扫描发现。

## 工作台

把本机当工作台：任意 IDE 或脚本都能投任务、领任务、写结果。主控只认任务单与结果单，不绑定执行者。

```bash
node scripts/workbench.mjs submit "<任务>" [--ide cursor|codex|claude|llm] [--cwd <仓库路径>]
node scripts/workbench.mjs list [--status pending]
node scripts/workbench.mjs run [<id>]            # 不传 id 时按 priority 领下一单
node scripts/workbench.mjs result <id> "<摘要>"   # 人工执行器回执
node scripts/workbench.mjs show <id>
node scripts/workbench.mjs review <id>
node scripts/workbench.mjs purge [--ttl-days 7]
node scripts/workbench.mjs providers            # 列出执行器与可用性
```

数据目录为 `<GLEAN_HOME>/workbench/`，包含 `tasks/` 任务单、`results/` 结果单、`logs/` 执行器原始输出、`manual/` 人工执行单。领取任务通过 `<id>.lock` 文件互斥，同一任务只会被一个进程执行；任务进入 `done` 或 `failed` 后不再接收回执。

| 执行器 | 入口 | 说明 |
|---|---|---|
| `cursor` | 人工执行单 | 没有稳定的 agent CLI，只生成 `manual/<id>.md`，任务保持 `running`，等待 `result` 回执 |
| `codex` | `codex exec --skip-git-repo-check` | CLI 直通，网络或模型配置不可用时失败原因写入结果单 |
| `claude` | `claude -p --output-format text` | CLI 直通，任务文本经 stdin 传入，不经过 cmd.exe 拼参 |
| `llm` | 免费额度池 `invoke('llm')` | 任务文本交给 `providers/` 中的 LLM 服务，选路、降级、冷却、记账全走额度池，`executedBy` 记为 `llm:<实际 provider>` |

新增 CLI 适配器时实现 `buildArgs(task)` 即可，需要从 stdin 传输入时再实现 `stdin(task)`；启动、超时与输出提取由 `providers/_cli.mjs` 统一处理，超时会结束整棵进程树。

## Trae 每日签到

Trae CN 每天签到可领积分。脚本自动读取本机登录态并解密，不复制 token：

```bash
node scripts/trae-checkin.mjs            # 查状态，未签到则领取
node scripts/trae-checkin.mjs --status   # 只查状态，不领取
node scripts/trae-checkin.mjs --force    # 忽略当日去重再查一次
node scripts/trae-checkin.mjs --json     # 输出原始 JSON
```

凭据来源优先级为环境变量 `TRAE_TOKEN`、`%APPDATA%\Trae CN\User\globalStorage\storage.json` 中的 `iCubeAuthInfo://icube.cloudide`，解密算法为内置 byteCrypto 的 AES-128-CBC 加 SHA-512 派生密钥；`x-device-id` 取自同目录 `aha\TinyStorage` 的 `aha.device.device_id`。解密结果需通过 SHA-512 前缀校验，格式变化会明确报错。签到状态按北京时间业务日写入 `<GLEAN_HOME>/trae-checkin.json`，当日已签到则跳过；服务器返回的 `checked_in` 是唯一依据，领取后再查一次状态复核。

## 测试

```bash
npm test             # 离线回归，不联网、不读真实 key、不写真实数据目录
npm run scan         # 隐私与密钥扫描，优先按 git 清单扫描
npm run test:live    # 零成本联网检查
node scripts/probe-live.mjs --calls   # 实调 search、extract、llm、embed，消耗少量额度
```

## 已知边界

- 不代理账号注册。免费额度的前置条件通常是邮箱、人机验证或绑卡，无法自动化。
- 部分服务在特定网络环境不可达，例如 DuckDuckGo、Gemini、Groq、OpenRouter；`meta.region` 只作标注，调度层不据此过滤，需要自行准备网络。
- 本地额度按自然月累计，`free.period` 为 day 或 week 的服务以远程读数或限速兜底为准；本地记账不跨设备。
- 任务单在 `running` 状态被强杀后不会自动回收，需要人工用 `result` 回执或手工改状态。

## 许可

MIT，见 [LICENSE](LICENSE)。
