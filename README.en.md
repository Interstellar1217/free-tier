# free-tier

[![CI](https://github.com/Interstellar1217/free-tier/actions/workflows/ci.yml/badge.svg)](https://github.com/Interstellar1217/free-tier/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

[简体中文](README.md) | English

Treat the free tiers of multiple services as one schedulable quota pool: one plugin per provider, capability-based routing, automatic fallback on failure, and local accounting of quota usage and cooldowns. Zero third-party dependencies, requires Node.js 20 or newer.

## Capabilities

| Capability | Purpose | Providers |
|---|---|---|
| `search` | Web search | tavily, duckduckgo, wikipedia |
| `extract` | Web page extraction | tavily, jina-reader |
| `llm` | Text generation | dashscope, zhipu, gemini, groq, openrouter |
| `vision` | Image understanding | dashscope, zhipu, gemini |
| `image` | Text to image | pollinations |
| `embed` | Embeddings | dashscope, gemini, zhipu |

Free-tier limits, rate limits and key variables are declared in the `meta` object of each `providers/<id>.mjs`. See [docs/catalog.md](docs/catalog.md) for a Chinese snapshot of quotas.

`embed` takes `{ input: 'text' | ['text one', 'text two'], model?, dimensions? }`; `dimensions` applies to dashscope and gemini. It returns `{ vectors: number[][], dimensions, model, usage }` and costs one unit per call.

## Quick start

Requires Node.js 20 or newer. No dependencies to install.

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

### Configure keys

Keys live in environment variables or `.env` files. Resolution order: process environment, then `<FREE_TIER_HOME>/.env`, then the repository root `.env`. Later files override earlier ones. `FREE_TIER_HOME` defaults to `~/.free-tier` and also stores `usage.json`, `state.json` and `quota-cache.json`.

```bash
cp .env.example .env
```

Fill `TAVILY_API_KEY`, `DASHSCOPE_API_KEY` and other variables in `.env`. `node cli.mjs keys` prints the full list. No plaintext key is stored in the repository. The keyless providers duckduckgo, wikipedia and pollinations work without configuration.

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

`invoke(capability, input, opts)` returns `{ ok, provider, action, data, ms, attempts }`. Options:

| Option | Effect |
|---|---|
| `only` / `exclude` | Restrict or exclude provider ids |
| `timeoutMs` | Per-request timeout |
| `action` | Override the default action |
| `fetchImpl` | Inject a custom fetch, for tests |
| `providersDir` | Override the provider directory, for tests |

## Layout

| Path | Responsibility |
|---|---|
| `registry.mjs` | Scheduler: discovery, routing, rate limits, error classes, cooldowns, accounting, quota |
| `providers/` | One file per provider, protocol conversion only; `_template.mjs` is the template |
| `cli.mjs` | Command line entry |
| `docs/catalog.md` | Free-tier catalog and candidates, Chinese |
| `scripts/probe.mjs` | Offline regression probe |
| `scripts/probe-live.mjs` | Manual live check |
| `scripts/privacy-scan.mjs` | Privacy and secret scan before commit |

## Routing and failures

Routing has two stages. Filter first: the provider declares the capability, its key is configured or not required, it is not excluded by `only` or `exclude`, and it is not cooling down. Then sort by `priority`, historical success rate and remaining quota ratio, highest first. During the attempt loop, a provider whose local RPM window is full is skipped and recorded as a `RATE` attempt.

Each failure is recorded as an attempt and may put the provider into cooldown:

| Kind | Trigger | Action |
|---|---|---|
| `AUTH` | 401 or 403 | Cool down 24 hours, write to `state.auth` |
| `QUOTA` | 402 or 432, or 429 whose body mentions quota or credit | Cool down 1 hour |
| `RATE` | Any other 429 | Cool down 1 minute |
| `NET` | DNS failure, timeout, 5xx | Cool down 10 minutes |
| `BAD` | Other 4xx | No cooldown, try the next provider |

## Two quota readings

- Remote quota: the provider's own usage endpoint, such as Tavily `/usage` or OpenRouter `/key`. Accurate but may lag settlement and costs a request, so it is cached for 30 minutes.
- Local quota: `meta.cost` accumulated into `<FREE_TIER_HOME>/usage.json`. Immediate, counts only calls made on this machine.

In `status` output, values prefixed with `~` are local estimates; values without the prefix come from the provider. The two complement each other.

## Adding a provider

1. Copy `providers/_template.mjs` to `<meta.id>.mjs`, lower case with hyphens.
2. Fill `meta`: capabilities, free quota, key variable and signup link, rate limits, priority.
3. Implement `call(action, input, ctx)`. Use `ctx.request(url, init)` to get `{ status, headers, text, kind }`; throw an error carrying `kind` and `status` on non-200 responses.
4. Optionally implement `probe(key, ctx)` for a zero-cost check and `quota(key, ctx)` to read official usage.
5. Run `node cli.mjs probe <id>` and `npm test`.

`registry.mjs` does not change; providers are discovered by directory scan.

## Known limits

- Account registration is out of scope. Free tiers usually require an email, a captcha or a payment method, which cannot be automated.
- Some providers are unreachable in certain networks, for example DuckDuckGo, Gemini, Groq and OpenRouter. `meta.region` records this, but the scheduler does not filter by it; prepare the network yourself.
- Local quota accumulates per calendar month. For providers whose `free.period` is day or week, rely on the remote reading or rate limits.
- Local accounting does not sync across machines. A new machine starts from zero while remote quota is unaffected.
- Rate limit windows are kept in memory and reset on process restart.

## Tests

```bash
npm test             # offline regression, no network, no real keys
npm run scan         # privacy and secret scan
npm run test:live    # zero-cost live check, run manually
node scripts/probe-live.mjs --calls   # real search / extract / llm / embed calls, consumes a little quota
```

## License

MIT, see [LICENSE](LICENSE).
