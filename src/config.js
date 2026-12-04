// Runtime configuration, read once from the environment.
// Tests mutate this object directly (e.g. config.allowLocalUrls = true).
import path from 'node:path';

const env = process.env;
const bool = (value, fallback) => (value === undefined || value === '' ? fallback : value === 'true');

export const config = {
  port: Number(env.PORT ?? 3002),
  host: env.HOST ?? '0.0.0.0',
  /** When set, every /v2 request must send `Authorization: Bearer <API_KEY>`. */
  apiKey: env.API_KEY || null,
  /** Public base URL used to build status links; defaults to the request's own host. */
  publicUrl: env.PUBLIC_URL || null,
  /** Where the SQLite database and saved login sessions live. ":memory:" disables persistence. */
  dataDir: env.DATA_DIR ?? path.resolve('data'),
  /** Allow scraping loopback/private addresses. Off by default (SSRF protection). */
  allowLocalUrls: bool(env.ALLOW_LOCAL_URLS, false),
  /** Set BROWSER_ENGINE=off to never launch Chromium even if Playwright is installed. */
  browserEnabled: env.BROWSER_ENGINE !== 'off',
  /** robots.txt is ignored unless RESPECT_ROBOTS_TXT=true (per-crawl `ignoreRobotsTxt` still wins). */
  respectRobotsTxt: bool(env.RESPECT_ROBOTS_TXT, false),
  /** Agent name matched against robots.txt groups when robots are respected. */
  robotsAgent: env.ROBOTS_AGENT ?? 'CustomCrawl',
  userAgent:
    env.USER_AGENT ??
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  maxBodyBytes: Number(env.MAX_BODY_BYTES ?? 50 * 1024 * 1024),
  /** How long finished crawl/batch jobs are kept. */
  jobTtlMs: Number(env.JOB_TTL_HOURS ?? 24 * 7) * 3600 * 1000,
  /** Documents per page in crawl/batch status responses (the rest via `next`). */
  statusPageSize: Number(env.STATUS_PAGE_SIZE ?? 100),
  defaultCrawlConcurrency: Number(env.CRAWL_CONCURRENCY ?? 8),
  /** Simultaneous requests to one host across all jobs (politeness + fewer bans). */
  hostConcurrency: Number(env.HOST_CONCURRENCY ?? 4),
  /** Retries for 429/5xx/network errors, with exponential backoff and Retry-After. */
  maxRetries: Number(env.MAX_RETRIES ?? 3),
  retryBaseMs: Number(env.RETRY_BASE_MS ?? 1000),
  /** Optional outbound proxy (e.g. a residential/unblocker provider you subscribe to). */
  proxy: env.PROXY_SERVER
    ? { server: env.PROXY_SERVER, username: env.PROXY_USERNAME || undefined, password: env.PROXY_PASSWORD || undefined }
    : null,
  /** Reddit's official API (app-only OAuth), used instead of scraping reddit.com pages. */
  reddit: {
    clientId: env.REDDIT_CLIENT_ID || null,
    clientSecret: env.REDDIT_CLIENT_SECRET || null,
    userAgent: env.REDDIT_USER_AGENT || 'CustomCrawl/0.2 (self-hosted crawler)',
    authUrl: env.REDDIT_AUTH_URL || 'https://www.reddit.com/api/v1/access_token',
    apiBase: env.REDDIT_API_BASE || 'https://oauth.reddit.com',
  },
  /** Hacker News Firebase API base (public; overridable for mirrors/tests). */
  hackerNewsApi: env.HACKERNEWS_API_BASE || 'https://hacker-news.firebaseio.com/v0',
  /** Optional GitHub token (raises the REST API rate limit from 60 to 5000/h). */
  github: { token: env.GITHUB_TOKEN || null },
  /** Optional Stack Exchange API key (raises the per-day quota). */
  stackExchangeKey: env.STACKEXCHANGE_KEY || null,
  /** Web search backend for /v2/search: a self-hosted SearXNG instance's base URL. */
  search: { searxngUrl: env.SEARXNG_URL || null },
  /** Redis URL for the distributed (Rust-worker) crawl engine. Null = local engine only. */
  redisUrl: env.REDIS_URL || null,
  /** Max URLs a single /v2/extract request may pull before the LLM pass. */
  extractMaxUrls: Number(env.EXTRACT_MAX_URLS ?? 25),
  /** OpenAI-compatible endpoint for the `json` and `summary` formats (OpenAI, Ollama, vLLM, ...). */
  llm: {
    baseUrl: (env.OPENAI_BASE_URL || (env.OLLAMA_BASE_URL ? `${env.OLLAMA_BASE_URL.replace(/\/+$/, '')}/v1` : 'https://api.openai.com/v1')).replace(/\/+$/, ''),
    apiKey: env.OPENAI_API_KEY || (env.OLLAMA_BASE_URL ? 'ollama' : null),
    model: env.OPENAI_MODEL || env.MODEL_NAME || (env.OLLAMA_BASE_URL ? 'llama3.1' : 'gpt-4o-mini'),
    maxInputChars: Number(env.LLM_MAX_INPUT_CHARS ?? 120_000),
  },
};

export function llmConfigured() {
  return Boolean(config.llm.apiKey);
}
