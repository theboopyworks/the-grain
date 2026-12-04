// robots.txt loading (one fetch per origin per job).
import robotsParser from 'robots-parser';
import { fetchText } from '../net/http.js';
import { config } from '../config.js';

const ALLOW_ALL = {
  isAllowed: () => true,
  crawlDelaySeconds: undefined,
  sitemaps: [],
};

/**
 * @returns {Promise<{isAllowed(url: string): boolean, crawlDelaySeconds?: number, sitemaps: string[]}>}
 */
export async function loadRobots(siteUrl, { agentToken = config.robotsAgent, signal } = {}) {
  const robotsUrl = new URL('/robots.txt', siteUrl).href;
  const res = await fetchText(robotsUrl, { signal, maxBytes: 1024 * 1024 });
  if (!res) return ALLOW_ALL;
  const robots = robotsParser(robotsUrl, res.text);
  return {
    isAllowed: (url) => robots.isAllowed(url, agentToken) !== false,
    crawlDelaySeconds: robots.getCrawlDelay(agentToken),
    sitemaps: robots.getSitemaps(),
  };
}
