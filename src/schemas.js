// Request validation (zod v4). Objects are strict: unknown keys are a 400,
// matching the observed Firecrawl v2 behavior.
import { z } from 'zod';
import { ApiError } from './errors.js';

const FORMATS = ['markdown', 'html', 'rawHtml', 'links', 'images', 'screenshot', 'summary', 'json', 'changeTracking'];
const UNSUPPORTED = ['branding', 'attributes', 'question', 'query'];

const httpUrl = z.preprocess(
  (value) => (typeof value === 'string' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim()) ? `https://${value.trim()}` : value),
  z.url({ protocol: /^https?$/, error: 'Invalid URL: must be an http(s) URL' }),
);

const formatEntry = z.union([
  z.string(),
  z.looseObject({
    type: z.string(),
    fullPage: z.boolean().optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    prompt: z.string().max(10_000).optional(),
    modes: z.array(z.enum(['git-diff', 'json'])).optional(),
    tag: z.string().max(200).optional(),
  }),
]);

const formats = z
  .array(formatEntry)
  .default(['markdown'])
  .superRefine((list, ctx) => {
    for (const [index, entry] of list.entries()) {
      const type = typeof entry === 'string' ? entry : entry.type;
      if (FORMATS.includes(type)) continue;
      ctx.addIssue({
        code: 'custom',
        path: [index],
        message: UNSUPPORTED.includes(type)
          ? `Format "${type}" is not supported by CustomCrawl`
          : `Invalid format "${type}". Supported: ${FORMATS.join(', ')}`,
      });
    }
  });

const regexList = z
  .array(z.string())
  .default([])
  .superRefine((list, ctx) => {
    for (const [index, pattern] of list.entries()) {
      try {
        new RegExp(pattern);
      } catch {
        ctx.addIssue({ code: 'custom', path: [index], message: `Invalid regular expression: ${pattern}` });
      }
    }
  });

const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('wait'), milliseconds: z.int().min(0).max(60_000).optional(), selector: z.string().optional() }),
  z.strictObject({ type: z.literal('click'), selector: z.string(), all: z.boolean().optional() }),
  z.strictObject({ type: z.literal('write'), text: z.string(), selector: z.string().optional() }),
  z.strictObject({ type: z.literal('press'), key: z.string() }),
  z.strictObject({ type: z.literal('scroll'), direction: z.enum(['up', 'down']).default('down'), amount: z.number().optional(), selector: z.string().optional() }),
  z.strictObject({ type: z.literal('screenshot'), fullPage: z.boolean().optional() }),
  z.strictObject({ type: z.literal('scrape') }),
  z.strictObject({ type: z.literal('executeJavascript'), script: z.string().max(100_000) }),
]);

const parser = z.union([z.enum(['pdf', 'docx']), z.strictObject({ type: z.enum(['pdf', 'docx']), maxPages: z.int().positive().optional() })]);

const webhook = z.union([
  httpUrl,
  z.strictObject({
    url: httpUrl,
    headers: z.record(z.string(), z.string()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    events: z.array(z.enum(['started', 'page', 'completed', 'failed'])).optional(),
  }),
]);

const sessionName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Session names: letters, digits, "_" and "-"');

// Fields Firecrawl clients commonly send that have no effect here; accepted for compatibility.
const compatIgnored = {
  origin: z.string().optional(),
  integration: z.string().nullish(),
  zeroDataRetention: z.boolean().optional(),
  storeInCache: z.boolean().optional(),
  location: z.looseObject({}).optional(),
};

const scrapeOptionFields = {
  formats,
  headers: z.record(z.string(), z.string()).optional(),
  includeTags: z.array(z.string()).default([]),
  excludeTags: z.array(z.string()).default([]),
  onlyMainContent: z.boolean().default(true),
  timeout: z.int().min(1000).max(300_000).default(45_000),
  waitFor: z.int().min(0).max(60_000).default(0),
  mobile: z.boolean().default(false),
  skipTlsVerification: z.boolean().default(false),
  removeBase64Images: z.boolean().default(true),
  blockAds: z.boolean().default(true),
  fastMode: z.boolean().default(false),
  /** basic: never proxy. auto: proxy only after a block. stealth: always proxy. Needs PROXY_SERVER. */
  proxy: z.enum(['basic', 'auto', 'stealth']).default('auto'),
  maxAge: z.int().min(0).default(0),
  actions: z.array(action).max(50).optional(),
  /** Scroll and click "load more" until the page stops growing (browser engine only). */
  autoScroll: z.union([z.boolean(), z.int().min(1).max(50)]).default(true),
  parsers: z.array(parser).default(['pdf', 'docx']),
  session: sessionName.optional(),
  maxRetries: z.int().min(0).max(10).optional(),
  ...compatIgnored,
};

export const scrapeOptionsSchema = z.strictObject(scrapeOptionFields);

export const scrapeRequestSchema = z.strictObject({ url: httpUrl, ...scrapeOptionFields });

export const batchScrapeRequestSchema = z.strictObject({
  urls: z.array(z.string()).min(1).max(100_000),
  ...scrapeOptionFields,
  ignoreInvalidURLs: z.boolean().default(true),
  maxConcurrency: z.int().positive().max(100).optional(),
  webhook: webhook.optional(),
});

export const crawlRequestSchema = z.strictObject({
  url: httpUrl,
  includePaths: regexList,
  excludePaths: regexList,
  maxDiscoveryDepth: z.int().min(0).optional(),
  limit: z.int().positive().max(1_000_000).default(10_000),
  crawlEntireDomain: z.boolean().default(false),
  allowExternalLinks: z.boolean().default(false),
  allowSubdomains: z.boolean().default(false),
  /** Unset = server default (robots.txt ignored unless RESPECT_ROBOTS_TXT=true). */
  ignoreRobotsTxt: z.boolean().optional(),
  sitemap: z.enum(['skip', 'include', 'only']).default('include'),
  deduplicateSimilarURLs: z.boolean().default(true),
  /** Skip pages whose content is an exact or near duplicate of one already crawled. */
  deduplicateContent: z.boolean().default(true),
  ignoreQueryParameters: z.boolean().default(false),
  regexOnFullURL: z.boolean().default(false),
  delay: z.number().min(0).max(60).optional(),
  maxConcurrency: z.int().positive().max(100).optional(),
  scrapeOptions: scrapeOptionsSchema.default({}),
  webhook: webhook.optional(),
  /** local = in-process engine; distributed = Rust workers via Redis (needs REDIS_URL). */
  engine: z.enum(['local', 'distributed']).default('local'),
  ...compatIgnored,
});

export const mapRequestSchema = z.strictObject({
  url: httpUrl,
  search: z.string().max(1000).optional(),
  sitemap: z.enum(['skip', 'include', 'only']).default('include'),
  includeSubdomains: z.boolean().default(true),
  ignoreQueryParameters: z.boolean().default(true),
  limit: z.int().min(1).max(100_000).default(5000),
  timeout: z.int().positive().optional(),
  ...compatIgnored,
});

export const sessionRequestSchema = z
  .strictObject({
    name: sessionName,
    /** Cookie export: JSON array (browser extension / Playwright) or Netscape cookies.txt text. */
    cookies: z.union([z.array(z.looseObject({})), z.string()]).optional(),
    /** Or: scripted login — open `url`, run `actions` (fill/click), save the resulting cookies. */
    login: z.strictObject({ url: httpUrl, actions: z.array(action).min(1).max(50), timeout: z.int().min(5000).max(300_000).optional() }).optional(),
  })
  .refine((v) => Boolean(v.cookies) !== Boolean(v.login), { message: 'Provide exactly one of "cookies" or "login"' });

export const searchRequestSchema = z.strictObject({
  query: z.string().min(1).max(1000),
  limit: z.int().min(1).max(20).default(5),
  lang: z.string().max(10).optional(),
  /** When present, each result is scraped and its document attached. Omit for links only. */
  scrapeOptions: scrapeOptionsSchema.optional(),
  ...compatIgnored,
});

export const extractRequestSchema = z
  .strictObject({
    urls: z.array(httpUrl).min(1),
    prompt: z.string().max(10_000).optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    ...compatIgnored,
  })
  .refine((v) => Boolean(v.prompt) || Boolean(v.schema), { message: 'Provide a "prompt", a "schema", or both' });

export const parseRequestSchema = z.strictObject({
  url: httpUrl,
  /** Cap pages read from a PDF. */
  maxPages: z.int().positive().optional(),
  ...compatIgnored,
});

/** Parses a body or throws a 400 ApiError in Firecrawl's error shape. */
export function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const unrecognized = result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
  throw new ApiError(
    400,
    'BAD_REQUEST',
    unrecognized ? 'Unrecognized key in body -- please review the API documentation' : 'Bad Request',
    { details: result.error.issues },
  );
}
