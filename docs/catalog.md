# 免费额度清单

> 数字只用于估算与排序，免费档几乎每季度都在调整，以各家官方页面为准。
> 已接入的行以对应 `providers/<id>.mjs` 的 `meta` 为准；`region` 列取自 `meta.region`，`blocked-cn` 表示国内网络通常不可达。

## 一、已接入

| id | 能力 | 免费档 | key | region |
|---|---|---|---|---|
| `tavily` | 搜索、正文抽取 | 1000 credits/月，`/usage` 可读真值 | `TAVILY_API_KEY` | global |
| `dashscope` | LLM、看图、向量 | 新账号赠额度；qwen-flash 约 0.00015 元/千 token | `DASHSCOPE_API_KEY` | cn |
| `zhipu` | LLM、看图、向量 | GLM-4-Flash 免费，有限速 | `ZHIPU_API_KEY` | cn |
| `tokenhub` | LLM、看图、向量 | 新人每模型 100 万 tokens，有效期 1 年；超额默认停服 | `TOKENHUB_API_KEY` | cn |
| `ark` | LLM、看图 | 新用户每模型 50 万 tokens（控制台为准）；安心体验模式用完即停 | `ARK_API_KEY` | cn |
| `pollinations` | 生图 | 匿名免费，约 1 次/5 秒 | 可选 `POLLINATIONS_TOKEN` | global |
| `jina-reader` | 正文抽取 | 无 key 20 RPM，免费 key 200 RPM | 可选 `JINA_API_KEY` | global |
| `duckduckgo` | 搜索 | 无官方 API，HTML 端点免费 | 无需 | blocked-cn |
| `wikipedia` | 搜索 | 完全免费 | 无需 | global |
| `gemini` | LLM、看图、向量 | Flash 类约 10–15 RPM、250–1500 RPD | `GEMINI_API_KEY` | blocked-cn |
| `groq` | LLM | 按模型限 RPM/RPD，无月度 credit | `GROQ_API_KEY` | global |
| `openrouter` | LLM | `:free` 模型约 20 RPM、50 次/天 | `OPENROUTER_API_KEY` | blocked-cn |

## 二、值得接入的下一批

| 服务 | 能力 | 免费档 | 接入理由 |
|---|---|---|---|
| SiliconFlow | LLM、生图、向量、语音 | 注册赠 14 元，约 2000 万 token | 国内直连，一个 key 覆盖多种能力 |
| Cloudflare Workers AI | LLM、向量、生图 | 10000 neurons/天 | 免费额度按天重置，适合低频兜底 |
| GitHub Models | LLM | 有速率限制，免费 | 有 GitHub 账号即可接入 |
| Brave Search API | 搜索 | 约 2000 次/月 | 结果质量通常高于 DuckDuckGo |
| Firecrawl | 抓取、爬站 | 约 500 credits 一次性 | 支持 SPA 与整站抓取，补正文抽取短板 |
| Cloudflare AI Gateway | 路由、缓存 | 免费额度有限 | 可作为上游代理层 |
| Alpha Vantage | 金融行情 | 25 次/天 | 公开行情接口，适合做定时核对 |

## 三、怎么核最新额度

1. 官方定价页：搜索「服务名 pricing free tier」，看 Rate limits 小节。
2. 控制台用量页：多数服务能直接看到已用与上限，`node cli.mjs probe` 读取的就是这类接口。
3. 模型列表接口：`GET /models` 返回 200 说明 key 有效，额度另看。

## 四、判断能不能接的三条

1. 有稳定的 HTTP 契约，REST 或 OpenAI 兼容接口，不依赖网页登录态。
2. 额度可观测：能读用量接口最好；不能读时，错误码至少能区分超额与失效。
3. 失败可切换：同一能力至少两家，否则那家一挂就等于没有。
