# Firecrawl observation record

How Firecrawl was observed, what was seen, and which CustomCrawl decisions came from it.
Raw responses are in `research/firecrawl-observations/`; `research/compare.mjs` re-runs the
side-by-side probe.

## Setup (2026-12-04)

- Upstream `firecrawl/firecrawl` (shallow clone), self-host `docker-compose.yaml` with an override
  that swaps local builds for the published images: `ghcr.io/firecrawl/firecrawl`,
  `playwright-service`, `nuq-postgres`, plus `redis:alpine` and `rabbitmq:3-management`.
  FoundationDB was disabled.
- Auth bypassed (`USE_DB_AUTHENTICATION=false`). No LLM key was configured.
- Firecrawl's source was public, so REA's routing rule applied: for a complete source tree, use
  normal repo tools instead of binary or runtime reverse engineering. Behaviour was established
  black-box over HTTP against the running container. Source was read only for route lists, request
  defaults and the high-level engine-waterfall design. No code was copied (Firecrawl is AGPL-3.0;
  CustomCrawl is an independent implementation).

## Observed (black-box, HTTP)

| Probe | Firecrawl result |
|---|---|
| `GET /` | `{"message":"Firecrawl API","documentation_url":...}` |
| `POST /v1/*` | 404 `{"success":false,"code":"NOT_FOUND","error":"POST /v1/scrape is not a Firecrawl API endpoint."}`. This build only serves v2. |
| `POST /v2/scrape` default | `{success,data:{markdown,metadata}}`. The default format is markdown only. |
| metadata keys | every `<meta>` name/property verbatim, plus `title, description, language, favicon, scrapeId, sourceURL, url, statusCode, contentType, proxyUsed, concurrencyLimited` |
| `onlyMainContent` (default true) | nav, header and footer are stripped. `html` is cleaned (no `<head>`/scripts); `rawHtml` is the original page. |
| `links` format | absolute, deduplicated, taken from the main-content area (22 links on books.toscrape.com) |
| unknown body key | 400 `BAD_REQUEST`, `"Unrecognized key in body -- ..."`, zod `details[]` |
| bad format | 400 `BAD_REQUEST`, `"Bad Request"`, union `details[]` |
| `summary` format, no LLM key | 500 `UNKNOWN_ERROR` with an error id (an OpenAI auth failure in the logs) |
| `screenshot` format | 500 `SCRAPE_ALL_ENGINES_FAILED`, "Engines tried: []" (the self-host setup has no engine for it) |
| private/invalid host | **200** `success:true`, `metadata.statusCode:403`, `metadata.error:"Blocked insecure target URL ... private/internal address"` |
| `POST /v2/crawl` | `{success,id,url}`; the url points at `/v2/crawl/:id` |
| `GET /v2/crawl/:id` | `{success,status,completed,total,creditsUsed,expiresAt,createdAt,completedAt,duration,data[]}`; jobs expire after 24h |
| unknown job | 404 `{"success":false,"error":"Job not found"}` |
| `maxDiscoveryDepth:1, limit:6` | the start page plus 5 category pages found on it (BFS by discovery depth) |
| `POST /v2/map` | `{success,id,links:[]}` plus a warning. Self-hosted map relies on a search index it doesn't have, so it found 0 links. |

Request defaults (from the v2 schema): `onlyMainContent=true`, `waitFor=0`, `blockAds=true`,
crawl `limit=10000`, `sitemap="include"`, `deduplicateSimilarURLs=true`,
`ignoreQueryParameters=false`, map `includeSubdomains=true`, map `limit=5000`, `delay` ≤ 60s.

Architecture (compose plus the scrapeURL README): the API process, queue workers on
RabbitMQ/Postgres ("NuQ"), Redis for rate limits and crawl state, and a separate Playwright
microservice. Scraping is an **engine fallback list**: each engine is tried in turn until one
returns usable content.

## CustomCrawl decisions

Kept for client compatibility: the v2 routes, request field names and defaults, strict-body 400s,
response envelopes, the status/pagination shape (`next` + `?skip=`), and the 403-in-metadata SSRF
response.

Chosen differently, on purpose:

- **One process, no queue infrastructure.** Jobs run in memory, which replaces Redis, RabbitMQ,
  Postgres and the separate Playwright service. Trade-off: jobs don't survive a restart and there is
  no horizontal scale-out.
- **Engines:** fetch first, escalating to in-process Chromium when the fetched page has scripts
  but under 300 characters of main-content text, or returns a 5xx. `screenshot` and `waitFor` go
  straight to the browser.
- **Map works without a search index:** sitemaps (from robots.txt and `/sitemap.xml`, including
  indexes and gzip), plus start-page links, ranked by `search` terms.
- **Markdown style:** ATX headings, `-` bullets and fenced code with a language. Firecrawl emits
  setext headings and `*` bullets.
- **LLM formats** (`summary`, `json`, ...) are rejected with a clear 400 instead of a 500.
- **Metadata** adds `engine`; titles are whitespace-collapsed.

## Parity run (same requests, both containers)

| Case | Firecrawl | CustomCrawl |
|---|---|---|
| scrape books.toscrape.com (md+links) | 200, 9222 chars, 22 links, 4.2s | 200, 8413 chars, 22 links, 2.5s |
| scrape example.com | 958 chars | 958 chars |
| JS-rendered quotes.toscrape.com/js | 1574 chars | 1566 chars (browser engine) |
| screenshot | 500 SCRAPE_ALL_ENGINES_FAILED | 200, PNG data URL |
| private IP | 200 / statusCode 403 | identical |
| map books.toscrape.com | 0 links | 30 links with titles |
| crawl depth 1, limit 6 | same 6 pages, 17.7s | same 6 pages, 3.0s |
| bad key / bad format / unknown job / v1 route | 400 / 400 / 404 / 404 | same codes |
