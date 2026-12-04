// Engine 2: headless Chromium via Playwright (optional dependency).
// Renders JavaScript, waits out non-interactive bot challenges, runs page
// actions, expands infinite scroll, takes screenshots and uses login sessions.
import { config } from '../../config.js';
import { assertPublicUrl } from '../../net/http.js';
import { detectChallenge } from '../challenge.js';
import { expandPage, runActions } from '../actions.js';

export const name = 'browser';

const AD_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adservice.google.com',
  'amazon-adsystem.com',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'scorecardresearch.com',
  'hotjar.com',
];

let playwrightPromise;
let browserPromise;

function loadPlaywright() {
  playwrightPromise ??= import('playwright').catch(() => null);
  return playwrightPromise;
}

export async function isAvailable() {
  if (!config.browserEnabled) return false;
  return (await loadPlaywright()) !== null;
}

async function getBrowser() {
  browserPromise ??= (async () => {
    const pw = await loadPlaywright();
    if (!pw) throw new Error('Playwright is not installed; the browser engine is unavailable');
    const browser = await pw.chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
      // A launch-level proxy placeholder lets contexts opt into the proxy individually.
      proxy: config.proxy ? { server: 'http://per-context' } : undefined,
    });
    browser.on('disconnected', () => {
      browserPromise = undefined;
    });
    return browser;
  })().catch((err) => {
    browserPromise = undefined;
    throw err;
  });
  return browserPromise;
}

export async function close() {
  if (!browserPromise) return;
  const browser = await browserPromise.catch(() => null);
  browserPromise = undefined;
  await browser?.close();
}

async function newContext(options) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    ignoreHTTPSErrors: Boolean(options.skipTlsVerification),
    viewport: options.mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    isMobile: Boolean(options.mobile),
    hasTouch: Boolean(options.mobile),
    locale: 'en-US',
    extraHTTPHeaders: options.headers,
    storageState: options.sessionState,
    proxy: options.useProxy && config.proxy ? config.proxy : config.proxy ? { server: 'direct://' } : undefined,
  });
  const allowMedia = options.screenshot || options.actions?.some((a) => a.type === 'screenshot');
  await context.route('**/*', async (route) => {
    const request = route.request();
    let host = '';
    try {
      host = new URL(request.url()).hostname;
    } catch {
      return route.continue();
    }
    if (options.blockAds && AD_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return route.abort();
    if (!allowMedia && ['media', 'font'].includes(request.resourceType())) return route.abort();
    if (request.isNavigationRequest() && request.frame().parentFrame() === null) {
      try {
        await assertPublicUrl(request.url());
      } catch {
        return route.abort('blockedbyclient');
      }
    }
    return route.continue();
  });
  return context;
}

/** Waits for a JS challenge (e.g. "Just a moment...") to resolve on its own. */
async function waitOutChallenge(page, status, deadline) {
  let html = await page.content();
  let vendor = detectChallenge(status, html);
  const challenged = Boolean(vendor);
  const until = Math.min(deadline - 2000, Date.now() + 20_000);
  while (vendor && Date.now() < until) {
    await page.waitForTimeout(1000);
    await page.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => {});
    html = await page.content().catch(() => html);
    vendor = detectChallenge(200, html);
  }
  return { vendor, challenged };
}

export async function run(url, options) {
  await assertPublicUrl(url);
  const context = await newContext(options);
  try {
    const page = await context.newPage();
    const remaining = () => Math.max(1000, options.deadline - Date.now());
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
    await page.waitForLoadState('load', { timeout: Math.min(10_000, remaining()) }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: Math.min(3000, remaining()) }).catch(() => {});
    let statusCode = response?.status() ?? 200;

    const { vendor: blocked, challenged } = await waitOutChallenge(page, statusCode, options.deadline);
    if (challenged && !blocked) {
      // The challenge cleared and the page navigated on; the first status (403/503) is stale.
      const settled = await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus).catch(() => 0);
      statusCode = settled || 200;
    }

    if (options.waitFor) await page.waitForTimeout(Math.min(options.waitFor, remaining()));
    const actionOutput = options.actions?.length ? await runActions(page, options.actions, options) : null;
    if (options.autoScroll && !blocked) {
      await expandPage(page, { maxRounds: options.autoScroll === true ? 12 : options.autoScroll, deadline: options.deadline });
    }

    const result = {
      engine: name,
      url: page.url(),
      statusCode,
      contentType: (response?.headers()['content-type'] ?? 'text/html').split(';')[0].trim().toLowerCase(),
      body: await page.content(),
      blocked,
    };
    if (actionOutput) result.actions = actionOutput;
    if (options.screenshot) {
      const png = await page.screenshot({ fullPage: Boolean(options.screenshot.fullPage), type: 'png' });
      result.screenshot = `data:image/png;base64,${png.toString('base64')}`;
    }
    return result;
  } finally {
    await context.close().catch(() => {});
  }
}

/** Runs a scripted login and returns the resulting storage state (cookies + localStorage). */
export async function captureSession(url, actions, options = {}) {
  if (!(await isAvailable())) throw new Error('The browser engine is required to record a login session');
  await assertPublicUrl(url);
  const deadline = Date.now() + (options.timeout ?? 60_000);
  const context = await newContext({ ...options, deadline });
  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: deadline - Date.now() });
    await waitOutChallenge(page, 200, deadline);
    await runActions(page, actions, { deadline });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    return { state: await context.storageState(), finalUrl: page.url(), title: await page.title() };
  } finally {
    await context.close().catch(() => {});
  }
}
