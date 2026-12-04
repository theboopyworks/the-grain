// Page metadata from <head>: every <meta> name/property, plus normalized
// title, description, language and favicon.
import { baseUrlOf } from './clean.js';

const CAMEL_ALIASES = {
  'og:title': 'ogTitle',
  'og:description': 'ogDescription',
  'og:url': 'ogUrl',
  'og:image': 'ogImage',
  'og:site_name': 'ogSiteName',
  'og:locale': 'ogLocale',
  'og:type': 'ogType',
};

function collapse(text) {
  return text?.replace(/\s+/g, ' ').trim() || undefined;
}

/** @param {import('cheerio').CheerioAPI} $ raw (uncleaned) document */
export function extractMetadata($, pageUrl) {
  const metadata = {};
  $('meta').each((_, el) => {
    const node = $(el);
    const key = node.attr('name') ?? node.attr('property') ?? node.attr('itemprop') ?? node.attr('http-equiv');
    const content = node.attr('content');
    if (!key || content === undefined) return;
    metadata[key] = metadata[key] === undefined ? content : [].concat(metadata[key], content);
  });
  for (const [raw, alias] of Object.entries(CAMEL_ALIASES)) {
    if (metadata[raw] !== undefined) metadata[alias] = metadata[raw];
  }

  const baseUrl = baseUrlOf($, pageUrl);
  const iconHref = $('link[rel~="icon" i]').first().attr('href') ?? $('link[rel="apple-touch-icon"]').first().attr('href');
  let favicon;
  try {
    favicon = new URL(iconHref ?? '/favicon.ico', baseUrl).href;
  } catch {
    favicon = undefined;
  }

  const title = collapse($('title').first().text()) ?? collapse(metadata['og:title']);
  const description = [metadata.description, metadata['og:description']].flat().find(Boolean);

  return {
    ...metadata,
    title,
    description: typeof description === 'string' ? collapse(description) : undefined,
    language: $('html').attr('lang') || metadata['og:locale'] || undefined,
    favicon,
  };
}
