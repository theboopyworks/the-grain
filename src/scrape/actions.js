// Browser page interactions: explicit `actions` (Firecrawl-compatible shapes)
// and automatic infinite-scroll / "load more" expansion.

const LOAD_MORE = /^\s*(load|show|view|see)\s+(more|all)\b|^\s*more\s+(results|items|posts|stories)\s*$|^\s*next\s*page\s*$/i;

/** Runs `actions` in order. Returns collected outputs. */
export async function runActions(page, actions = [], { deadline }) {
  const out = { screenshots: [], scrapes: [], javascriptReturns: [] };
  const remaining = () => Math.max(500, deadline - Date.now());
  for (const action of actions) {
    switch (action.type) {
      case 'wait':
        if (action.selector) await page.waitForSelector(action.selector, { timeout: remaining() });
        else await page.waitForTimeout(Math.min(action.milliseconds ?? 1000, remaining()));
        break;
      case 'click': {
        const locator = page.locator(action.selector);
        if (action.all) {
          for (const handle of await locator.all()) await handle.click({ timeout: remaining() }).catch(() => {});
        } else {
          await locator.first().click({ timeout: remaining() });
        }
        await page.waitForLoadState('domcontentloaded', { timeout: remaining() }).catch(() => {});
        break;
      }
      case 'write':
        if (action.selector) await page.locator(action.selector).first().fill(action.text, { timeout: remaining() });
        else await page.keyboard.type(action.text);
        break;
      case 'press':
        await page.keyboard.press(action.key);
        await page.waitForLoadState('domcontentloaded', { timeout: remaining() }).catch(() => {});
        break;
      case 'scroll': {
        const amount = (action.amount ?? 1) * 900 * (action.direction === 'up' ? -1 : 1);
        if (action.selector) await page.locator(action.selector).first().evaluate((el, dy) => el.scrollBy(0, dy), amount);
        else await page.mouse.wheel(0, amount);
        await page.waitForTimeout(400);
        break;
      }
      case 'screenshot': {
        const png = await page.screenshot({ fullPage: Boolean(action.fullPage), type: 'png' });
        out.screenshots.push(`data:image/png;base64,${png.toString('base64')}`);
        break;
      }
      case 'scrape':
        out.scrapes.push({ url: page.url(), html: await page.content() });
        break;
      case 'executeJavascript':
        out.javascriptReturns.push({ type: 'unknown', value: await page.evaluate(action.script) });
        break;
      default:
        throw new Error(`Unknown action type "${action.type}"`);
    }
  }
  return out;
}

/**
 * Scrolls until the page stops growing and clicks visible "load more"-style
 * buttons. Bounded by maxRounds and the deadline.
 * @returns {Promise<number>} rounds that produced new content
 */
export async function expandPage(page, { maxRounds = 12, deadline }) {
  let grew = 0;
  let lastHeight = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
  for (let round = 0; round < maxRounds && Date.now() < deadline - 1500; round++) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)).catch(() => {});
    await page.waitForTimeout(700);

    // Click the first visible "load more" control, if any.
    const buttons = page.locator('button, a[role="button"], [role="button"], a[href="#"], a:not([href])');
    const count = Math.min(await buttons.count().catch(() => 0), 200);
    for (let i = 0; i < count; i++) {
      const button = buttons.nth(i);
      const text = (await button.innerText({ timeout: 200 }).catch(() => '')).trim();
      if (text.length > 40 || !LOAD_MORE.test(text)) continue;
      if (!(await button.isVisible().catch(() => false))) continue;
      await button.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(800);
      break;
    }

    await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
    const height = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => lastHeight);
    if (height <= lastHeight) break;
    lastHeight = height;
    grew++;
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  return grew;
}
