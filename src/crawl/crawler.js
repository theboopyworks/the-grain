// Crawl and batch-scrape runner. The frontier lives in SQLite, so a job
// interrupted by a restart resumes where it stopped.
import * as cheerio from 'cheerio';
import { scrapeUrl, discoverLinks, contentHash } from '../scrape/index.js';
import { addDocument, finishJob, recordError, runLanes, saveProgress } from '../jobs.js';
import { config } from '../config.js';
import { frontierTable } from '../store.js';
import { fetchText } from '../net/http.js';
import { loadRobots } from './robots.js';
import { discoverSitemapUrls } from './sitemap.js';
import { NearDuplicateIndex, simhash } from './simhash.js';
import { compilePatterns, dedupeKey, isLikelyPage, isSameSite, parseHttpUrl, scopePrefix } from './url-utils.js';

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

const MIN_DEDUPE_CHARS = 200;

export class Crawl {
  constructor(job) {
    this.job = job;
    this.params = job.params;
    this.isBatch = job.kind === 'batch';
    if (!this.isBatch) {
      this.startUrl = parseHttpUrl(this.params.url).href;
      this.prefix = scopePrefix(this.startUrl);
      this.include = compilePatterns(this.params.includePaths);
      this.exclude = compilePatterns(this.params.excludePaths);
    }
    this.limit = this.isBatch ? Infinity : this.params.limit;
    this.scheduled = 0;
    this.active = 0;
    this.robots = null;
    this.exactHashes = new Map();
    this.nearDuplicates = new NearDuplicateIndex(3);
    this.feedsSeen = new Set();
    const parsers = this.params.scrapeOptions?.parsers ?? this.params.parsers ?? ['pdf', 'docx'];
    this.followDocuments = parsers.length > 0;
  }

  get signal() {
    return this.job.controller.signal;
  }

  get scrapeOptions() {
    if (!this.isBatch) return this.params.scrapeOptions;
    const { urls: _u, ignoreInvalidURLs: _i, maxConcurrency: _m, webhook: _w, ...options } = this.params;
    return options;
  }

  get respectRobots() {
    if (this.isBatch) return false;
    return this.params.ignoreRobotsTxt === undefined ? config.respectRobotsTxt : !this.params.ignoreRobotsTxt;
  }

  key(url) {
    return dedupeKey(url, {
      ignoreQueryParameters: this.params.ignoreQueryParameters,
      similar: this.params.deduplicateSimilarURLs ?? true,
    });
  }

  /** All scope rules except robots and dedupe. */
  inScope(url) {
    const u = new URL(url);
    if (!isLikelyPage(url, { documents: this.followDocuments })) return false;
    const sameSite = isSameSite(url, this.startUrl, { allowSubdomains: this.params.allowSubdomains });
    if (!sameSite && !this.params.allowExternalLinks) return false;
    if (sameSite && !this.params.crawlEntireDomain && this.prefix !== '/' && !u.pathname.startsWith(this.prefix)) {
      return false;
    }
    const target = this.params.regexOnFullURL ? url : u.pathname;
    if (this.include.length && !this.include.some((re) => re.test(target))) return false;
    if (this.exclude.some((re) => re.test(target))) return false;
    return true;
  }

  enqueue(rawUrl, depth, base) {
    const parsed = parseHttpUrl(rawUrl, base);
    if (!parsed) return;
    const url = parsed.href;
    if (this.params.maxDiscoveryDepth !== undefined && depth > this.params.maxDiscoveryDepth) return;
    if (!this.inScope(url)) return;
    const key = this.key(url);
    if (frontierTable.has(this.job.id, key)) return;
    if (this.robots && !this.robots.isAllowed(url)) {
      frontierTable.add(this.job.id, key, url, depth, 'blocked');
      recordError(this.job, url, 'Disallowed by robots.txt', 'robots');
      return;
    }
    frontierTable.add(this.job.id, key, url, depth);
  }

  updateTotal() {
    const c = frontierTable.counts(this.job.id);
    const discovered = c.queued + c.inflight + c.done + c.failed;
    this.job.total = Math.min(this.limit, discovered);
  }

  async seed() {
    const { job, params } = this;
    if (this.isBatch) {
      params.urls.forEach((url) => frontierTable.add(job.id, dedupeKey(url, { similar: false }), url, 0));
      return;
    }
    // The start URL is always scraped (it bypasses include/exclude patterns).
    const startKey = this.key(this.startUrl);
    if (this.robots && !this.robots.isAllowed(this.startUrl)) {
      frontierTable.add(job.id, startKey, this.startUrl, 0, 'blocked');
      recordError(job, this.startUrl, 'Disallowed by robots.txt', 'robots');
    } else {
      frontierTable.add(job.id, startKey, this.startUrl, 0);
    }
    if (params.sitemap !== 'skip') {
      const sitemapUrls = await discoverSitemapUrls(this.startUrl, {
        robotsSitemaps: this.robots?.sitemaps ?? [],
        signal: this.signal,
      });
      for (const url of sitemapUrls) this.enqueue(url, 1);
    }
  }

  async run({ resume = false } = {}) {
    const { params, job } = this;
    try {
      if (!this.isBatch) {
        const robots = await loadRobots(this.startUrl, { signal: this.signal });
        this.robots = this.respectRobots ? robots : null;
        this.crawlDelayMs = (params.delay ?? (this.respectRobots ? robots.crawlDelaySeconds : 0) ?? 0) * 1000;
      }
      if (resume) {
        frontierTable.requeueInflight(job.id);
        const c = frontierTable.counts(job.id);
        this.scheduled = c.done + c.failed + c.skipped;
      } else {
        await this.seed();
      }
      this.updateTotal();
      saveProgress(job);

      const delayMs = this.crawlDelayMs ?? 0;
      const concurrency = delayMs > 0 ? 1 : (params.maxConcurrency ?? config.defaultCrawlConcurrency);
      await runLanes(concurrency, () => this.step(delayMs));
      if (!this.signal.aborted) finishJob(job, 'completed');
    } catch (err) {
      recordError(job, this.startUrl ?? '', err);
      finishJob(job, 'failed', err.message);
    }
  }

  isDuplicate(markdown, url) {
    if (this.params.deduplicateContent === false || markdown.length < MIN_DEDUPE_CHARS) return null;
    const exact = contentHash(markdown);
    if (this.exactHashes.has(exact)) return this.exactHashes.get(exact);
    this.exactHashes.set(exact, url);
    return this.nearDuplicates.checkAndAdd(simhash(markdown), url);
  }

  async followFeed(feedUrl, depth) {
    if (this.feedsSeen.has(feedUrl) || this.feedsSeen.size > 20) return;
    this.feedsSeen.add(feedUrl);
    const res = await fetchText(feedUrl, { signal: this.signal });
    if (!res) return;
    const $ = cheerio.load(res.text, { xml: true });
    $('item > link').each((_, el) => this.enqueue($(el).text().trim(), depth, res.url));
    $('entry > link[href]').each((_, el) => {
      const rel = $(el).attr('rel');
      if (!rel || rel === 'alternate') this.enqueue($(el).attr('href'), depth, res.url);
    });
  }

  /** One unit of work for a lane; returns false when the lane should stop. */
  async step(delayMs) {
    if (this.signal.aborted || this.scheduled >= this.limit) return false;
    const item = frontierTable.claim(this.job.id);
    if (!item) {
      if (this.active === 0) return false;
      await sleep(25); // another lane may still discover links
      return true;
    }
    this.scheduled++;
    this.active++;
    let state = 'done';
    try {
      const { document, rawHtml, finalUrl, markdown } = await scrapeUrl(item.url, this.scrapeOptions);
      if (this.signal.aborted) return false;

      const duplicateOf = this.isBatch ? null : this.isDuplicate(markdown, item.url);
      if (duplicateOf) {
        state = 'skipped';
        this.job.duplicates++;
      } else {
        addDocument(this.job, document);
      }

      if (!this.isBatch && rawHtml && this.params.sitemap !== 'only') {
        const { links, feeds, canonical } = discoverLinks(rawHtml, finalUrl);
        // Mark the canonical URL as seen so its alias isn't scraped again.
        if (canonical && canonical !== item.url && isSameSite(canonical, this.startUrl, { allowSubdomains: true })) {
          frontierTable.add(this.job.id, this.key(canonical), canonical, item.depth, 'skipped');
        }
        for (const link of links) this.enqueue(link, item.depth + 1);
        for (const feed of feeds) await this.followFeed(feed, item.depth + 1);
      }
    } catch (err) {
      state = 'failed';
      recordError(this.job, item.url, err);
    } finally {
      frontierTable.finish(item.seq, state);
      this.active--;
      this.updateTotal();
      saveProgress(this.job);
    }
    if (delayMs) await sleep(delayMs, this.signal);
    return true;
  }
}

export function startJob(job, options) {
  const crawl = new Crawl(job);
  crawl.run(options);
  return crawl;
}
