# Glean · 拾穗

[![CI](https://github.com/Interstellar1217/glean/actions/workflows/ci.yml/badge.svg)](https://github.com/Interstellar1217/glean/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

[简体中文](README.md) | English

Treat the free tiers of multiple services as one schedulable quota pool: one plugin per provider, capability-based routing, automatic fallback on failure, and local accounting of quota usage and cooldowns. Zero third-party dependencies, Node.js 20 or newer.

## Capabilities

| Capability | Purpose | Providers |
|---|---|---|
| `search` | Web search | tavily, duckduckgo, wikipedia |
| `extract` | Web page extraction | tavily, jina-reader |
| `llm` | Text generation | dashscope, tokenhub, zhipu, ark, gemini, groq, openrouter |
| `vision` | Image understanding | dashscope, tokenhub, zhipu, ark, gemini |
| `image` | Text to image | pollinations |
| `embed` | Embeddings | dashscope, tokenhub, gemini, zhipu |

Free-tier limits, rate limits and key variables are declared in the `meta` object of each `providers/<id>.mjs`; see [docs/catalog.md](docs/catalog.md) for the quota snapshot.

`embed` takes `{ input: 'text' | ['text one', 'text two'], model?, dimensions? }`; `dimensions` applies to dashscope and gemini. It returns `{ vectors, dimensions, model, usage }` and costs one unit per call.

## Quick start

```bash
node cli.mjs status          # overview: capabilities, keys, quota, cooldowns
node cli.mjs keys            # missing keys and signup links
node cli.mjs probe           # zero-cost check of configured providers
node cli.mjs search "keyword"
node cli.mjs extract https://example.com
node cli.mjs llm "Explain idempotency in one sentence"
node cli.mjs embed "one vector interface"
node cli.mjs usage           # local accounting for this month
node cli.mjs status --no-remote   # local state only, no network requests
```

## Keys

Keys live in process environment variables or `.env` files. Resolution order is process environment, `.env` under the data directory, `.env` at the repository root, each overriding the previous one. The data directory is set by `GLEAN_HOME`, defaults to `~/.free-tier`, and the legacy `FREE_TIER_HOME` is still accepted. `usage.json`, `state.json`, `quota-cache.json` and workbench files all live there. No plaintext keys are stored in the repository.

```bash
cp .env.example .env   # replace replace-me with real values
```

| Service | Variable | Signup |
|---|---|---|
| Tavily | `TAVILY_API_KEY` | https://app.tavily.com |
| Jina Reader | `JINA_API_KEY` | https://jina.ai/reader/ |
| Alibaba Bailian | `DASHSCOPE_API_KEY` | https://bailian.console.aliyun.com/ |
| Zhipu | `ZHIPU_API_KEY` | https://bigmodel.cn/ |
| Volcengine Ark | `ARK_API_KEY` | https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey |
| Tencent TokenHub | `TOKENHUB_API_KEY` | https://console.cloud.tencent.com/tokenhub/api-key |
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys |
| OpenRouter | `OPENROUTER_API_KEY` | https://openrouter.ai/keys |
| Pollinations | `POLLINATIONS_TOKEN` | https://auth.pollinations.ai |

duckduckgo, wikipedia and pollinations need no key; `JINA_API_KEY` and `POLLINATIONS_TOKEN` are optional upgrades.

## Library usage

```js
import { invoke } from './registry.mjs';

const out = await invoke('search', { query: 'node.js fetch timeout', max: 5 });
if (out.ok) {
  console.log(out.provider, out.data.sources);
} else {
  console.error(out.error, out.attempts);
}
```

`invoke(capability, input, opts)` returns `{ ok, provider, action, data, ms, attempts }`.

| Option | Effect |
|---|---|
| `only` / `exclude` | Restrict or exclude provider ids |
| `timeoutMs` | Per-request timeout; can only tighten the timeout declared by the provider |
| `action` | Override the default action |
| `fetchImpl` | Inject a custom fetch, for tests |
| `providersDir` | Override the plugin directory, for tests |

## Routing and failure handling

Candidates are filtered first: declares the capability, key present or not required, not excluded by `only` or `exclude`, not cooling down. Sorting uses `priority` to pick a tier, then historical success rate and remaining quota ratio inside the tier. At attempt time a provider whose local RPM window is full is skipped with a `RATE` attempt; the window lives in the `rate` field of `state.json`, keeps only timestamps from the last 60 seconds, and is shared across processes and restarts.

Failures are classified before choosing a cooldown:

| Kind | Trigger | Handling |
|---|---|---|
| `AUTH` | 401, 403 | 24-hour cooldown, recorded in `state.auth` |
| `QUOTA` | 402, 432, or 429 mentioning quota, credit, balance | 1-hour cooldown |
| `RATE` | 429 mentioning rate limit, too many, per-min | 1-minute cooldown |
| `NET` | DNS failure, timeout, 5xx, 200 with non-JSON body | 10-minute cooldown |
| `BAD` | Other 4xx | No cooldown, move to the next provider |

Cooldowns and `state.auth` are cleared after a successful call. State files are written to a temp file and atomically replaced; an unreadable file is renamed to `.corrupt-<timestamp>` as a backup before falling back to defaults.

## Two quota views

- Remote quota: usage endpoints such as Tavily `/usage` or OpenRouter `/key`. Accurate but settled with a delay and costs one request, so cached for 30 minutes.
- Local quota: accumulated from `meta.cost` into `<GLEAN_HOME>/usage.json`. Immediate, counting only local calls.

In `status`, values starting with `~` are local estimates and others are remote readings.

## Adding a provider

1. Copy `providers/_template.mjs` to `<meta.id>.mjs` in lowercase hyphen form; `meta.id` must be unique.
2. Fill `meta`: capabilities, free quota, key variable and signup link, rate limits, priority.
3. Implement `call(action, input, ctx)`. Use `ctx.request(url, init)` to get `{ status, headers, text, kind }` and throw an error carrying `kind` and `status` on non-200; parse JSON with `parseJson` from `providers/_http.mjs` so non-JSON bodies become `NET`.
4. Optionally implement `probe(key, ctx)` for a zero-cost check and `quota(key, ctx)` to read official usage.
5. Run `node cli.mjs probe <id>` and `npm test`.

`registry.mjs` stays untouched; plugins are discovered by scanning the directory.

## Workbench

Any IDE or script can submit tasks, claim tasks and write results. The controller only cares about task and result records, not who executes them.

```bash
node scripts/workbench.mjs submit "<task>" [--ide cursor|codex|claude|llm] [--cwd <repo>]
node scripts/workbench.mjs list [--status pending]
node scripts/workbench.mjs run [<id>]            # without an id, claim the next task by priority
node scripts/workbench.mjs result <id> "<summary>"   # manual executor receipt
node scripts/workbench.mjs show <id>
node scripts/workbench.mjs review <id>
node scripts/workbench.mjs purge [--ttl-days 7]
node scripts/workbench.mjs providers            # list executors and availability
```

Data lives in `<GLEAN_HOME>/workbench/`: `tasks/`, `results/`, `logs/` for raw executor output, `manual/` for manual worksheets. Claiming uses an `<id>.lock` file, so a task runs in one process only; tasks in `done` or `failed` accept no further receipts.

| Executor | Entry | Notes |
|---|---|---|
| `cursor` | Manual worksheet | No stable agent CLI; writes `manual/<id>.md`, keeps the task `running` and waits for a `result` receipt |
| `codex` | `codex exec --skip-git-repo-check` | CLI passthrough; unavailable network or model config is reported in the result |
| `claude` | `claude -p --output-format text` | CLI passthrough; task text goes through stdin, never through cmd.exe argument concatenation |
| `llm` | Quota pool `invoke('llm')` | Task text goes to the LLM providers with routing, fallback, cooldown and accounting; `executedBy` records `llm:<provider>` |

A new CLI adapter only needs `buildArgs(task)`, plus `stdin(task)` when the prompt should go through stdin; process start, timeout and output extraction are handled by `providers/_cli.mjs`, and a timeout kills the whole process tree.

## Trae daily check-in

Trae CN grants credits for a daily check-in. The script reads and decrypts the local login state instead of copying tokens:

```bash
node scripts/trae-checkin.mjs            # check, claim when not yet claimed
node scripts/trae-checkin.mjs --status   # check only
node scripts/trae-checkin.mjs --force    # ignore the same-day dedupe and check again
node scripts/trae-checkin.mjs --json     # raw JSON output
```

Credential sources in order: `TRAE_TOKEN`, then `iCubeAuthInfo://icube.cloudide` in `%APPDATA%\Trae CN\User\globalStorage\storage.json`, decrypted with built-in byteCrypto using AES-128-CBC and a SHA-512 derived key; `x-device-id` comes from `aha.device.device_id` in `aha\TinyStorage` beside it. Decrypted values must pass a SHA-512 prefix check, and a format change raises a clear error. Check-in state is written per Beijing business day to `<GLEAN_HOME>/trae-checkin.json` and skipped when already claimed; the server's `checked_in` field is authoritative and a claim is verified by a second status query.

## Tests

```bash
npm test             # offline regression, no network, no real keys, no real data directory
npm run scan         # privacy and key scan, preferring the git file list
npm run test:live    # zero-cost network checks
node scripts/probe-live.mjs --calls   # real calls to search, extract, llm, embed; consumes a little quota
```

## Limits

- No account registration automation; free tiers usually require an email, a captcha or a payment method.
- Some services are unreachable from certain networks, for example DuckDuckGo, Gemini, Groq, OpenRouter; `meta.region` is informational and the router does not filter on it.
- Local quota accumulates per calendar month; providers whose `free.period` is day or week rely on remote readings or rate limits, and local accounting does not sync across machines.
- A task killed while `running` is not reclaimed automatically; settle it with `result` or edit its state by hand.

## License

MIT, see [LICENSE](LICENSE).
