// Site adapters: read a site through its official/sanctioned API and return an
// engine result shaped like the fetch engine's (HTML body, so the normal
// markdown, link-discovery and crawl pipeline applies). An adapter is tried
// before the fetch/browser ladder, but only when it is configured/available
// and no login session was supplied (a session means "act as this real user",
// which goes through the browser instead).
//
// Each adapter module exports:
//   name: string                      engine label in metadata
//   available(): boolean              is it configured / usable
//   matches(url): boolean             does it handle this URL
//   run(url, { signal }): engineResult
//   status?(): { id, label, on }      optional health badge
import * as reddit from './reddit.js';
import * as hackernews from './hackernews.js';
import * as wikipedia from './wikipedia.js';
import * as github from './github.js';
import * as stackexchange from './stackexchange.js';
import * as youtube from './youtube.js';

export const ADAPTERS = [reddit, hackernews, wikipedia, github, stackexchange, youtube];

/** The first available adapter that handles this URL, or null. */
export function adapterFor(url) {
  return ADAPTERS.find((a) => a.available() && a.matches(url)) ?? null;
}

/** Health badges for every adapter that reports one. */
export function adapterStatuses() {
  return ADAPTERS.filter((a) => a.status).map((a) => a.status());
}
