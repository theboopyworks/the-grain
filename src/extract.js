// /v2/extract: pull one structured JSON object from one or more URLs. Each URL
// is scraped to markdown through the normal pipeline (adapters, browser, retries
// all apply), the pages are concatenated with source markers, and a single LLM
// pass extracts against the caller's schema/prompt. Synchronous and in-process:
// bounded by EXTRACT_MAX_URLS so one request can't fan out without limit.
import { config } from './config.js';
import { ApiError } from './errors.js';
import { llmConfigured } from './config.js';
import { scrapeUrl } from './scrape/index.js';
import { extractJson } from './scrape/llm.js';

/** Scrape up to `concurrency` URLs at a time, preserving input order. */
async function scrapeAll(urls, concurrency) {
  const results = new Array(urls.length);
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const i = next++;
      try {
        const { markdown, document } = await scrapeUrl(urls[i], { formats: ['markdown'] });
        results[i] = { url: urls[i], markdown: markdown ?? '', statusCode: document?.metadata?.statusCode ?? null };
      } catch (err) {
        results[i] = { url: urls[i], markdown: '', error: err.message };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  return results;
}

export async function extract({ urls, prompt, schema }) {
  if (!llmConfigured()) {
    throw new ApiError(
      400,
      'LLM_NOT_CONFIGURED',
      'extract needs an LLM: set OPENAI_API_KEY (optionally OPENAI_BASE_URL / MODEL_NAME) or OLLAMA_BASE_URL.',
    );
  }
  if (urls.length > config.extractMaxUrls) {
    throw new ApiError(400, 'BAD_REQUEST', `extract accepts at most ${config.extractMaxUrls} URLs (got ${urls.length}). Use a crawl for larger sites.`);
  }
  const pages = await scrapeAll(urls, 4);
  const scraped = pages.filter((p) => p.markdown);
  if (!scraped.length) {
    throw new ApiError(422, 'EXTRACT_NO_CONTENT', 'None of the URLs yielded extractable content.', {
      sources: pages.map((p) => ({ url: p.url, error: p.error ?? 'empty', statusCode: p.statusCode })),
    });
  }

  // Share the LLM input budget across pages so no single page crowds out the rest.
  const perPage = Math.floor(config.llm.maxInputChars / scraped.length);
  const combined = scraped
    .map((p) => `# Source: ${p.url}\n\n${p.markdown.slice(0, perPage)}`)
    .join('\n\n---\n\n');

  const data = await extractJson(combined, { schema, prompt });
  return {
    data,
    sources: pages.map((p) => ({ url: p.url, status: p.markdown ? 'ok' : 'failed', statusCode: p.statusCode, error: p.error })),
  };
}
