// YouTube adapter: turns a video URL into markdown with the video's title and
// channel, plus a transcript when one is openly available. Metadata comes from
// the official oEmbed endpoint (reliable). The transcript is best-effort via
// the InnerTube player API: YouTube increasingly gates caption tracks behind
// attestation tokens, which we do not try to defeat, so many videos return
// metadata only. No API key required.
import { guardedFetch } from '../../net/http.js';
import { esc, htmlDoc, htmlResult, getJson, getText } from './util.js';

// YouTube's public web client key and the Android player client. The Android
// client's player response includes caption tracks without the consent/bot
// wall that blocks watch-page fetches from datacenter IPs.
const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const ANDROID_CONTEXT = { client: { clientName: 'ANDROID', clientVersion: '19.09.37', androidSdkVersion: 30, hl: 'en' } };

export const name = 'youtube-api';
export function available() {
  return true;
}

function videoId(u) {
  if (/(^|\.)youtu\.be$/i.test(u.hostname)) return u.pathname.split('/').filter(Boolean)[0];
  if (/(^|\.)youtube\.com$/i.test(u.hostname)) {
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = /^\/(embed|shorts|v)\/([\w-]+)/.exec(u.pathname);
    if (m) return m[2];
  }
  return null;
}

export function matches(url) {
  try {
    return Boolean(videoId(new URL(url)));
  } catch {
    return false;
  }
}

/** Decodes the timedtext XML transcript into plain lines. */
function transcriptFromXml(xml) {
  const texts = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) =>
    m[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  return texts.filter(Boolean).join(' ');
}

/** Caption track list via the InnerTube player API (works from server IPs). */
async function captionTracks(id, signal) {
  const res = await guardedFetch(`https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_KEY}`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'user-agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11)' },
    body: JSON.stringify({ videoId: id, context: ANDROID_CONTEXT }),
  });
  if (res.status !== 200) return [];
  let json;
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    return [];
  }
  return json?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
}

async function fetchTranscript(id, signal) {
  const list = await captionTracks(id, signal);
  if (!list.length) return null;
  const track = list.find((t) => /^en/.test(t.languageCode)) ?? list[0];
  if (!track?.baseUrl) return null;
  const cap = await getText(track.baseUrl, { signal });
  return cap.status === 200 ? transcriptFromXml(cap.text) : null;
}

export async function run(url, { signal } = {}) {
  const id = videoId(new URL(url));
  const canonical = `https://www.youtube.com/watch?v=${id}`;
  const { json: meta, status } = await getJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`, { signal });
  if (status !== 200 || !meta) {
    return htmlResult(name, url, status === 200 ? 404 : status, htmlDoc({ title: 'YouTube', body: `<p>YouTube oEmbed returned HTTP ${status}.</p>` }));
  }
  const transcript = await fetchTranscript(id, signal).catch(() => null);
  const body = `<article>
    <h1>${esc(meta.title)}</h1>
    <p>By <a href="${esc(meta.author_url)}">${esc(meta.author_name)}</a> on YouTube — <a href="${esc(canonical)}">watch</a></p>
    ${meta.thumbnail_url ? `<p><img src="${esc(meta.thumbnail_url)}" alt="${esc(meta.title)}"></p>` : ''}
    ${transcript ? `<h2>Transcript</h2><p>${esc(transcript)}</p>` : '<p>No public transcript is available for this video.</p>'}
  </article>`;
  return htmlResult(name, url, 200, htmlDoc({ title: meta.title, canonical, body }));
}
