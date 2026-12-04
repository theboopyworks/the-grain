# CustomCrawl

A self-hosted API and dashboard that turns websites into clean, LLM-ready markdown: scrape one
page, batch-scrape a list, crawl a whole site, or map its URLs. Built from scratch after observing
Firecrawl in a container (see [docs/OBSERVATIONS.md](docs/OBSERVATIONS.md)). It speaks Firecrawl's
**v2** wire format, so existing Firecrawl clients can point at it.

One Node process with an embedded SQLite store: no Redis, queue or Postgres. Headless Chromium
(Playwright) handles JS-rendered pages, infinite scroll, page actions and screenshots.

## Run

```bash
docker compose up -d --build          # dashboard + API at http://localhost:3010
curl localhost:3010/health
```

Without Docker (fetch engine only unless Chromium is installed with `npx playwright install chromium`):

```bash
npm install
npm start                             # http://localhost:3002
npm test
```

Open the root URL for the dashboard: start crawls, scrapes and maps, watch pages arrive live as a
site tree, read the extracted markdown, download exports, and manage login sessions.

## What it does beyond Firecrawl (self-hosted)

| | |
|---|---|
| **More pages per crawl** | Follows links, sitemaps (including well-known paths when robots.txt lists none), RSS/Atom feeds, `rel=next` pagination, iframes, and PDF/DOCX links. Skips duplicate content (exact and near-duplicate SimHash) and canonical aliases. |
| **More content per page** | Auto-scrolls infinite feeds and clicks "load more" buttons in the browser engine. |
| **Documents** | PDF and DOCX are parsed to markdown (`parsers: []` to disable). |
| **Resilience** | Retries 429/5xx and network errors with backoff and `Retry-After`; per-host concurrency limit that slows down when a site pushes back. |
| **Resumable crawls** | The frontier lives in SQLite; crawls continue after a restart. |
| **Live results** | `GET /v2/crawl/:id/stream` (Server-Sent Events) plus Firecrawl-shaped webhooks. |
| **Exports** | `llms.txt`, `llms-full.txt`, JSONL and a zip of markdown files per job. |
| **Pages behind a login** | Named sessions from imported cookies or a scripted login, usable by any scrape or crawl. |
| **Site adapters** | Reddit, Hacker News, Wikipedia, GitHub, Stack Exchange and YouTube are read through their official APIs — clean content with no bot wall (see below). |
| **LLM formats** | `json` (schema/prompt extraction) and `summary` via any OpenAI-compatible endpoint, including local Ollama. |
| **Change tracking & cache** | `changeTracking` format with a line diff; `maxAge` cache. |

## API

All routes are under `/v2`. When `API_KEY` is set, send `Authorization: Bearer <key>` (or
`?api_key=` for EventSource and download links).

| Method | Path | Purpose |
|---|---|---|
| POST | `/v2/scrape` | Scrape one URL; returns the document synchronously |
| POST | `/v2/batch/scrape` | Start an async scrape of `urls[]` |
| POST | `/v2/crawl` | Start an async crawl |
| GET / DELETE | `/v2/crawl/:id`, `/v2/batch/scrape/:id` | Status + documents (paged by `?skip=`) / cancel |
| GET | `…/:id/errors` | Failures and robots.txt-blocked URLs |
| GET | `…/:id/stream` | Live SSE: `document`, `status`, `done` events (replays from `?skip=`) |
| GET | `…/:id/export?format=` | `jsonl`, `llms.txt`, `llms-full.txt` or `zip` |
| GET | `/v2/jobs` | Recent crawl and batch jobs |
| POST | `/v2/map` | Discover a site's URLs (sitemaps + start page), optional `search` ranking |
| POST | `/v2/search` | Web search via SearXNG; optionally scrape each result (`scrapeOptions`) |
| POST | `/v2/extract` | One structured JSON object from one or more URLs (needs an LLM) |
| POST | `/v2/parse` | Fetch a URL (PDF/DOCX especially) and return it as markdown |
| GET / POST / DELETE | `/v2/sessions[/:name]` | Login sessions |

```bash
curl -X POST localhost:3010/v2/scrape -H 'content-type: application/json' \
  -d '{"url":"https://example.com","formats":["markdown","links"]}'

curl -X POST localhost:3010/v2/crawl -H 'content-type: application/json' \
  -d '{"url":"https://docs.example.com","limit":500,"includePaths":["^/guide"]}'
```

**Scrape options** (also `scrapeOptions` for crawl and batch):
- `formats`: `markdown`, `html`, `rawHtml`, `links`, `images`, `screenshot` (or `{type:"screenshot", fullPage:true}`), `summary`, `{type:"json", schema, prompt}` and `{type:"changeTracking", modes, tag}`.
- Content: `onlyMainContent` (true), `includeTags`, `excludeTags`, `removeBase64Images` (true).
- Fetching: `headers`, `timeout` (45000 ms), `waitFor`, `mobile`, `skipTlsVerification`, `blockAds` (true), `fastMode` (never escalate to the browser), `proxy` (`basic`, `auto` (default) or `stealth`), `maxRetries`.
- Browser: `actions` (`wait`, `click`, `write`, `press`, `scroll`, `screenshot`, `scrape`, `executeJavascript`) and `autoScroll` (true).
- Other: `parsers` (`["pdf","docx"]`), `session`, `maxAge` (ms; serve from cache when fresher).

**Crawl options:**
- Size and scope: `limit` (10000), `maxDiscoveryDepth`, `includePaths` / `excludePaths` (regex; on the full URL with `regexOnFullURL`), `crawlEntireDomain`, `allowSubdomains`, `allowExternalLinks`.
- Discovery: `sitemap` (`include` | `skip` | `only`), `ignoreRobotsTxt`.
- Deduplication: `deduplicateSimilarURLs` (true), `deduplicateContent` (true), `ignoreQueryParameters`.
- Pacing: `delay`, `maxConcurrency`.
- Notifications: `webhook` (a URL, or `{url, headers, metadata, events}`).

**Login sessions:**

```bash
# Import cookies exported from your browser (JSON array or cookies.txt) …
curl -X POST localhost:3010/v2/sessions -H 'content-type: application/json' \
  -d '{"name":"work","cookies":[{"name":"sid","value":"…","domain":".example.com"}]}'
# … or script a login in the browser engine.
curl -X POST localhost:3010/v2/sessions -H 'content-type: application/json' -d '{"name":"work",
  "login":{"url":"https://example.com/login","actions":[
    {"type":"write","selector":"#email","text":"me@example.com"},
    {"type":"write","selector":"#password","text":"…"},
    {"type":"click","selector":"button[type=submit]"},{"type":"wait","milliseconds":3000}]}}'
# Then scrape or crawl as that user.
curl -X POST localhost:3010/v2/crawl -H 'content-type: application/json' \
  -d '{"url":"https://example.com/account","scrapeOptions":{"session":"work"}}'
```

Session files hold authentication cookies. Keep the data volume private.

## Site adapters

Some sites block automated page requests but offer an official API. For these, CustomCrawl reads
the API and renders the result as clean markdown through the normal pipeline, so a scrape or crawl
of a normal URL "just works" with no bot wall. Adapters run before the fetch/browser ladder, and
are skipped when you pass a `session` (then it fetches the page as your logged-in user instead).

| Site | URLs | Needs | Notes |
|---|---|---|---|
| **Hacker News** | `news.ycombinator.com/`, `/item?id=` | — | Front pages (top/new/ask/show/jobs/best) and comment threads via the public Firebase API |
| **Wikipedia** | `*.wikipedia.org/wiki/…` and sister wikis | — | Clean article HTML via the REST API |
| **YouTube** | `youtube.com/watch`, `youtu.be/…`, shorts | — | Title + channel (oEmbed); transcript when a video exposes open captions |
| **GitHub** | `github.com/owner/repo`, `/issues/N`, `/pull/N` | `GITHUB_TOKEN` (optional) | Repo + README and issue/PR threads via the REST API; token lifts the 60/h limit to 5000/h |
| **Stack Exchange** | `stackoverflow.com` etc. `/questions/N` | `STACKEXCHANGE_KEY` (optional) | Question + answers via the API 2.3 |
| **Reddit** | `reddit.com/r/…`, comment threads | `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET` | Subreddits and threads via the official OAuth API |

These use each site's sanctioned API. CustomCrawl does **not** create throwaway accounts, bypass
signup or paywalls, or defeat bot protection to reach anything the API doesn't give.

## Bot protection: what it does and doesn't do

1. Plain HTTP fetch first (fast).
2. If the response is a bot challenge (Cloudflare, DataDome, PerimeterX, Akamai, Imperva, AWS WAF,
   Vercel, CAPTCHA pages), a 401/403/429/5xx, or a JS-only page, it retries in real Chromium and
   waits up to 20 s for interstitial checks to clear.
3. If still blocked and `PROXY_SERVER` is configured, it retries through that proxy.
4. Otherwise the document comes back with `metadata.blocked` set to the vendor and an error that
   says what to configure.

It does **not** disguise the browser, spoof fingerprints, or solve CAPTCHAs. Sites that block
automated clients outright (in testing: npm, Medium, Stack Overflow) need a proxy service you
subscribe to, a login session, or the site's API.

**robots.txt is ignored by default.** Set `RESPECT_ROBOTS_TXT=true`, or `ignoreRobotsTxt: false`
per crawl, to obey it. Crawling what a site disallows can break its terms of service; that choice
is yours.

## Configuration

| Env | Default | |
|---|---|---|
| `PORT` / `HOST` | 3002 / 0.0.0.0 | |
| `API_KEY` | unset (open) | Bearer token required on `/v2` when set |
| `DATA_DIR` | `./data` (`/app/data` in Docker) | SQLite store, cache and sessions; `:memory:` for none |
| `ALLOW_LOCAL_URLS` | false | Allow loopback/private targets (SSRF guard off) |
| `BROWSER_ENGINE` | on | `off` disables Chromium |
| `RESPECT_ROBOTS_TXT` | false | Obey robots.txt by default |
| `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD` | unset | Proxy used when a site blocks direct access |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | unset, OpenAI, gpt-4o-mini | LLM for `json` / `summary` |
| `OLLAMA_BASE_URL` | unset | Use a local Ollama instead (model `llama3.1` unless `OPENAI_MODEL`) |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT` | unset | Read reddit.com via the official API ([create a "script" app](https://www.reddit.com/prefs/apps)) |
| `GITHUB_TOKEN` | unset | Raises the GitHub adapter's rate limit (60 → 5000/h) |
| `STACKEXCHANGE_KEY` | unset | Raises the Stack Exchange adapter's daily quota |
| `SEARXNG_URL` | unset | Self-hosted SearXNG base URL; enables `POST /v2/search` |
| `EXTRACT_MAX_URLS` | 25 | Max URLs one `/v2/extract` request may pull before the LLM pass |
| `CRAWL_CONCURRENCY` | 8 | Default lanes per crawl/batch |
| `HOST_CONCURRENCY` | 4 | Simultaneous requests per host across all jobs |
| `MAX_RETRIES` / `RETRY_BASE_MS` | 3 / 1000 | Retry policy |
| `JOB_TTL_HOURS` | 168 | How long finished jobs are kept |
| `STATUS_PAGE_SIZE` | 100 | Documents per status page |
| `PUBLIC_URL` | request host | Base for job/`next` URLs |
| `USER_AGENT`, `MAX_BODY_BYTES` | | |

## Layout

- `src/net/`: SSRF-guarded fetch (redirect checks, size cap, charsets, proxy) and the per-host limiter.
- `src/scrape/`: engine ladder (`index.js`), fetch/browser engines, the Reddit adapter, challenge
  detection, actions and auto-scroll, cleaning, markdown, PDF/DOCX, LLM formats and change tracking.
- `src/crawl/`: crawler (SQLite frontier, scope rules, feeds, content dedupe), robots, sitemaps, SimHash.
- `src/store.js`, `src/jobs.js`, `src/events.js`, `src/export.js`, `src/sessions.js`: persistence,
  job lifecycle, SSE and webhooks, exports, login sessions.
- `src/public/`: the dashboard (no build step).

## Search, extract and parse

- **`/v2/search`** runs a query against a [SearXNG](https://github.com/searxng/searxng) instance you
  host (`SEARXNG_URL`) — open-source metasearch, no third-party key or per-query cost. Returns
  `{url, title, description}` per result; add `scrapeOptions` to scrape each result's content inline.
- **`/v2/extract`** scrapes one or more URLs to markdown, concatenates them, and makes a single LLM
  pass to return one structured object against your `schema` and/or `prompt`. Needs an LLM (same
  config as the `json` format). Bounded by `EXTRACT_MAX_URLS`; for a whole site, crawl then extract.
- **`/v2/parse`** fetches a URL — a PDF or DOCX especially — and returns it as markdown.

```bash
curl -X POST localhost:3010/v2/search -H 'content-type: application/json' \
  -d '{"query":"self-hosted web crawler","limit":5,"scrapeOptions":{"formats":["markdown"]}}'

curl -X POST localhost:3010/v2/extract -H 'content-type: application/json' \
  -d '{"urls":["https://example.com/pricing"],"schema":{"type":"object","properties":{"plans":{"type":"array"}}}}'

curl -X POST localhost:3010/v2/parse -H 'content-type: application/json' \
  -d '{"url":"https://arxiv.org/pdf/1706.03762"}'
```

## Scaling: the distributed crawl engine

For large crawls, CustomCrawl can hand the work to a pool of **Rust workers** (`rust-worker/`) that
share a **Redis** frontier. They're competing consumers: add containers to add throughput. The Node
process stays the API + browser engine; the workers do fetch → extract → markdown → dedupe → link
discovery entirely in Rust (tokio), at a fraction of the memory per in-flight request.

```bash
# Start Redis + workers alongside the API, then scale the workers out.
REDIS_URL=redis://redis:6379 docker compose --profile distributed up -d --build --scale crawl-worker=8

# Route a crawl to the distributed engine (same API, one extra field):
curl -X POST localhost:3010/v2/crawl -H 'content-type: application/json' \
  -d '{"url":"https://docs.example.com","limit":5000,"engine":"distributed"}'
# Poll the same way; GET /v2/crawl/:id reads status + documents from Redis.
```

Workers honor the same scope rules (host/subdomain, include/exclude regex, depth, limit), the same
SSRF guard (private targets blocked unless `ALLOW_LOCAL_URLS=true`), and the same dedupe (exact
content hash + near-duplicate SimHash) as the in-process engine. The Redis key contract lives in
`rust-worker/src/store.rs` and `src/distributed.js`.

Benchmark it with the isolated bench stack (a 500-page synthetic site, no real traffic):

```bash
docker compose -f docker-compose.bench.yml up -d --build --scale crawl-worker=1
node research/bench-distributed.mjs 500      # one worker
docker compose -f docker-compose.bench.yml up -d --scale crawl-worker=8
node research/bench-distributed.mjs 500      # eight workers — compare pages/sec
```

| Env (workers) | Default | |
|---|---|---|
| `REDIS_URL` | unset | Enables the distributed engine; point the API and workers at the same Redis |
| `WORKER_CONCURRENCY` | 32 | In-flight fetches per worker container |
| `ALLOW_LOCAL_URLS` | false | Let workers reach private/loopback targets (off = SSRF-guarded) |

## Not implemented

The agent endpoints. (Distributed workers now exist — see Scaling above.)
