// CustomCrawl dashboard: drives the /v2 API, streams crawls over SSE and
// draws discovered pages as a site tree. No framework, no build step.

const $ = (selector, root = document) => root.querySelector(selector);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

// ---------- API ----------
const apiKeyInput = $('#apiKey');
apiKeyInput.value = localStorage.getItem('cc-api-key') ?? '';
apiKeyInput.addEventListener('change', () => {
  localStorage.setItem('cc-api-key', apiKeyInput.value.trim());
  refreshAll();
});
const apiKey = () => apiKeyInput.value.trim();
const withKey = (path) => (apiKey() ? `${path}${path.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(apiKey())}` : path);

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(apiKey() ? { authorization: `Bearer ${apiKey()}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const detail = json.details?.[0]?.message ? `: ${json.details[0].message}` : '';
    throw new Error(`${json.error ?? `HTTP ${res.status}`}${detail}`);
  }
  return json;
}

// ---------- markdown rendering (escape first, then a small safe subset) ----------
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^(https?:|mailto:|\/|#)/i.test(u) ? u : '#');

function inline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt, src) => `<img alt="${alt}" src="${safeUrl(src)}" loading="lazy">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, label, href) => `<a href="${safeUrl(href)}" target="_blank" rel="noopener">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
}

function renderMarkdown(md) {
  const lines = md.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^(```|~~~)(\S*)/.exec(line);
    if (fence) {
      const body = [];
      for (i++; i < lines.length && !lines[i].startsWith(fence[1]); i++) body.push(lines[i]);
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^\|.*\|\s*$/.test(line)) {
      const rows = [];
      for (; i < lines.length && /^\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
      const cells = (row) => row.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => inline(c.trim()));
      const body = rows.filter((r) => !/^\|\s*-{3}/.test(r));
      const [head, ...rest] = body;
      out.push(`<table><thead><tr>${cells(head).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rest.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      for (; i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''))}</li>`);
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) quote.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|~~~|\||>|\s*([-*+]|\d+\.)\s)/.test(lines[i]); i++) para.push(lines[i]);
    if (para.length === 0) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

// ---------- site tree ----------
const state = { mode: 'crawl', docs: [], selected: null, source: null, jobId: null, kind: null };
const treeRoot = $('#tree');
let tree = new Map();

function resetTree() {
  tree = new Map();
  treeRoot.replaceChildren();
  state.docs = [];
  state.selected = null;
  $('#preview').replaceChildren(el('div', { class: 'preview-empty' }, el('p', {}, 'Pick a page in the tree to read what was extracted.')));
}

/** Ensures the folder chain for a URL exists and returns the <ul> to attach to. */
function branchFor(url) {
  const u = new URL(url);
  let key = u.host;
  let parentList = treeRoot;
  if (!tree.has(key)) {
    const list = el('ul');
    const li = el('li', {}, el('div', { class: 'node folder' }, el('span', { class: 'seg' }, u.host)), list);
    treeRoot.append(li);
    tree.set(key, { list, li });
  }
  parentList = tree.get(key).list;
  const segments = u.pathname.split('/').filter(Boolean);
  for (const segment of segments.slice(0, -1)) {
    key += `/${segment}`;
    if (!tree.has(key)) {
      const list = el('ul');
      const li = el('li', {}, el('div', { class: 'node folder' }, el('span', { class: 'seg' }, `${segment}/`)), list);
      parentList.append(li);
      tree.set(key, { list, li });
    }
    parentList = tree.get(key).list;
  }
  return { parentList, leaf: segments.at(-1) ?? '/', key: `${key}/${segments.at(-1) ?? ''}${u.search}` };
}

function addPage(entry, { fresh = true } = {}) {
  const url = entry.url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  const { parentList, leaf, key } = branchFor(parsed.href);
  if (tree.has(`page:${key}`)) return;
  const index = state.docs.push(entry) - 1;
  const title = entry.title ? String(entry.title).trim() : '';
  const node = el(
    'button',
    { class: `node${fresh ? ' fresh' : ''}`, type: 'button', onclick: () => select(index, node), title: url },
    el('span', { class: 'seg' }, `${leaf}${parsed.search}`),
    title ? el('span', { class: 'title' }, title) : null,
    entry.flag ? el('span', { class: 'flag' }, entry.flag) : null,
  );
  // Keep the shallowest pages above nested folders for readability.
  const li = el('li', {}, node);
  const firstFolder = [...parentList.children].find((c) => c.querySelector(':scope > .folder'));
  parentList.insertBefore(li, firstFolder ?? null);
  tree.set(`page:${key}`, li);
  if (state.docs.length === 1) select(0, node);
}

function docEntry(doc) {
  const m = doc.metadata ?? {};
  const flag = m.blocked ? 'blocked' : m.statusCode >= 400 ? String(m.statusCode) : null;
  return { url: m.url ?? m.sourceURL, title: Array.isArray(m.title) ? m.title[0] : m.title, flag, doc };
}

function select(index, node) {
  treeRoot.querySelectorAll('[aria-current="true"]').forEach((n) => n.removeAttribute('aria-current'));
  node.setAttribute('aria-current', 'true');
  state.selected = index;
  showPreview(state.docs[index]);
}

function showPreview(entry) {
  const preview = $('#preview');
  if (!entry.doc) {
    preview.replaceChildren(
      el('div', { class: 'preview-bar' }, el('a', { href: entry.url, target: '_blank', rel: 'noopener' }, entry.url)),
      el('p', { class: 'muted' }, 'Found by Map. Scrape it to read the content.'),
      el('button', { type: 'button', onclick: () => scrapeInto(entry.url) }, 'Scrape this page'),
    );
    return;
  }
  const { doc } = entry;
  const m = doc.metadata ?? {};
  const markdown = doc.markdown ?? '';
  let raw = false;
  const body = el('div', { class: 'rendered' });
  const draw = () => {
    if (raw) body.replaceChildren(el('pre', { class: 'raw' }, markdown));
    else body.innerHTML = renderMarkdown(markdown) || '<p class="muted">No text content was extracted.</p>';
  };
  draw();
  const words = markdown.split(/\s+/).filter(Boolean).length;
  const facts = [`${m.statusCode ?? '?'}`, m.engine === 'browser' ? 'rendered in browser' : 'fetched', `${words.toLocaleString()} words`];
  if (m.numPages) facts.push(`${m.numPages} PDF pages`);
  if (m.cacheState === 'hit') facts.push('from cache');
  const toggle = el('button', { type: 'button', onclick: () => { raw = !raw; toggle.textContent = raw ? 'Formatted' : 'Markdown'; draw(); } }, 'Markdown');
  const copy = el('button', { type: 'button', onclick: async () => { await navigator.clipboard.writeText(markdown); copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy'), 1200); } }, 'Copy');
  preview.replaceChildren(
    el(
      'div',
      { class: 'preview-bar' },
      el('div', {}, el('a', { href: m.url, target: '_blank', rel: 'noopener' }, m.url), el('div', { class: 'facts' }, facts.join(', '))),
      el('div', { class: 'tools' }, toggle, copy),
    ),
    m.error ? el('p', { class: 'warning' }, m.error) : null,
    doc.screenshot ? el('img', { class: 'shot', src: doc.screenshot, alt: `Screenshot of ${m.url}` }) : null,
    doc.summary ? el('p', {}, el('strong', {}, 'Summary: '), doc.summary) : null,
    body,
  );
  preview.scrollTop = 0;
}

// ---------- survey header ----------
function showSurvey(title) {
  $('#intro').hidden = true;
  $('#survey').hidden = false;
  $('#surveyTitle').textContent = title;
  $('#exports').hidden = true;
  $('#cancel').hidden = true;
  setMeter(0);
}

function setStatus(text, bad = false) {
  const status = $('#status');
  status.replaceChildren(bad ? el('span', { class: 'bad' }, text) : text);
}

function setMeter(fraction) {
  $('#meterFill').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

function showExports(kind, id) {
  const base = kind === 'batch' ? `/v2/batch/scrape/${id}` : `/v2/crawl/${id}`;
  for (const a of $('#exports').querySelectorAll('a')) a.href = withKey(`${base}/export?format=${a.dataset.format}`);
  $('#exports').hidden = false;
}

// ---------- jobs ----------
function follow(kind, id, title) {
  state.source?.close();
  resetTree();
  showSurvey(title);
  state.jobId = id;
  state.kind = kind;
  const base = kind === 'batch' ? `/v2/batch/scrape/${id}` : `/v2/crawl/${id}`;
  const source = new EventSource(withKey(`${base}/stream`));
  state.source = source;
  const started = Date.now();
  $('#cancel').hidden = false;
  source.addEventListener('document', (event) => addPage(docEntry(JSON.parse(event.data))));
  source.addEventListener('status', (event) => {
    const s = JSON.parse(event.data);
    const rate = s.completed / Math.max(1, (Date.now() - started) / 60000);
    const dupes = s.duplicates ? `, ${s.duplicates} duplicates skipped` : '';
    setStatus(s.status === 'scraping'
      ? `${s.completed} of ${s.total || '?'} pages read${dupes}, about ${Math.round(rate)} pages a minute`
      : `${s.completed} pages read${dupes}`);
    setMeter(s.total ? s.completed / s.total : 0);
  });
  source.addEventListener('done', (event) => {
    const s = JSON.parse(event.data);
    source.close();
    $('#cancel').hidden = true;
    setMeter(1);
    const word = s.status === 'completed' ? 'Finished' : s.status === 'cancelled' ? 'Stopped' : 'Failed';
    setStatus(`${word}: ${s.completed} pages${s.duplicates ? `, ${s.duplicates} duplicates skipped` : ''}`, s.status === 'failed');
    showExports(kind, id);
    refreshJobs();
  });
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) setStatus('Lost the live connection. Pick the job in Recent jobs to reconnect.', true);
  };
}

$('#cancel').addEventListener('click', async () => {
  const base = state.kind === 'batch' ? `/v2/batch/scrape/${state.jobId}` : `/v2/crawl/${state.jobId}`;
  await api('DELETE', base).catch((err) => setStatus(err.message, true));
});

async function refreshJobs() {
  const list = $('#jobs');
  try {
    const { jobs } = await api('GET', '/v2/jobs?limit=25');
    if (!jobs.length) return list.replaceChildren(el('li', { class: 'muted' }, 'No jobs yet.'));
    list.replaceChildren(
      ...jobs.map((job) => {
        const when = new Date(job.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
        const label = job.status === 'scraping' ? 'Running now' : `${job.status[0].toUpperCase()}${job.status.slice(1)} ${when}`;
        return el(
          'li',
          {},
          el(
            'button',
            { type: 'button', onclick: () => follow(job.kind, job.id, job.url) },
            el('span', { class: 'job-url' }, job.url.replace(/^https?:\/\//, '')),
            el('span', { class: 'job-count' }, String(job.completed)),
            el('span', { class: `job-meta ${job.status}` }, label),
          ),
        );
      }),
    );
  } catch (err) {
    list.replaceChildren(el('li', { class: 'muted' }, err.message));
  }
}

// ---------- sessions ----------
async function refreshSessions() {
  const list = $('#sessions');
  const select = $('#sessionSelect');
  try {
    const { sessions } = await api('GET', '/v2/sessions');
    select.replaceChildren(el('option', { value: '' }, 'Nobody'), ...sessions.map((s) => el('option', { value: s.name }, s.name)));
    if (!sessions.length) return list.replaceChildren(el('li', { class: 'muted' }, 'None saved.'));
    list.replaceChildren(
      ...sessions.map((s) =>
        el(
          'li',
          {},
          el('div', {}, s.name, el('div', { class: 'domains' }, s.domains.slice(0, 3).join(', ') || 'no cookies')),
          el('button', { type: 'button', 'aria-label': `Delete session ${s.name}`, onclick: async () => { await api('DELETE', `/v2/sessions/${s.name}`); refreshSessions(); } }, 'Delete'),
        ),
      ),
    );
  } catch (err) {
    list.replaceChildren(el('li', { class: 'muted' }, err.message));
  }
}

const dialog = $('#sessionDialog');
const sessionForm = $('#sessionForm');
$('#openSessions').addEventListener('click', () => dialog.showModal());
$('#closeSessions').addEventListener('click', () => dialog.close());
sessionForm.addEventListener('change', () => {
  const login = sessionForm.source.value === 'login';
  $('.source-login', sessionForm).hidden = !login;
  $('.source-cookies', sessionForm).hidden = login;
});
sessionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('#sessionError');
  error.textContent = '';
  const f = sessionForm;
  const body = { name: f.name.value.trim() };
  try {
    if (f.source.value === 'login') {
      body.login = { url: f.loginUrl.value.trim(), actions: JSON.parse(f.actions.value) };
    } else {
      const text = f.cookies.value.trim();
      body.cookies = text.startsWith('[') ? JSON.parse(text) : text;
    }
    const submit = f.querySelector('button[type=submit]');
    submit.disabled = true;
    submit.textContent = f.source.value === 'login' ? 'Logging in…' : 'Saving…';
    try {
      await api('POST', '/v2/sessions', body);
    } finally {
      submit.disabled = false;
      submit.textContent = 'Save session';
    }
    dialog.close();
    f.reset();
    refreshSessions();
  } catch (err) {
    error.textContent = err instanceof SyntaxError ? 'That is not valid JSON.' : err.message;
  }
});

// ---------- command form ----------
const form = $('#command');
const goLabels = { crawl: 'Start crawl', scrape: 'Scrape page', map: 'Map URLs' };
function syncMode() {
  state.mode = form.mode.value;
  document.body.dataset.mode = state.mode;
  $('#go').textContent = goLabels[state.mode];
}
form.addEventListener('change', syncMode);
syncMode();

const list = (value) => value.split(',').map((s) => s.trim()).filter(Boolean);

function scrapeOptions() {
  const f = form;
  const options = {
    formats: ['markdown', ...(f.screenshot.checked && state.mode === 'scrape' ? ['screenshot'] : [])],
    onlyMainContent: f.onlyMainContent.checked,
    autoScroll: f.autoScroll.checked,
  };
  if (f.session.value) options.session = f.session.value;
  if (Number(f.waitFor.value) > 0) options.waitFor = Number(f.waitFor.value);
  return options;
}

async function scrapeInto(url) {
  showSurvey(url);
  resetTree();
  setStatus('Reading the page…');
  const { data } = await api('POST', '/v2/scrape', { url, ...scrapeOptions() });
  addPage(docEntry(data));
  setStatus(data.metadata?.error ? data.metadata.error : 'Done', Boolean(data.metadata?.error));
  setMeter(1);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = form.url.value.trim();
  const go = $('#go');
  go.disabled = true;
  try {
    if (state.mode === 'scrape') {
      await scrapeInto(url);
    } else if (state.mode === 'map') {
      showSurvey(url);
      resetTree();
      setStatus('Reading sitemaps and links…');
      const body = { url, limit: 5000 };
      if (form.search.value.trim()) body.search = form.search.value.trim();
      const { links } = await api('POST', '/v2/map', body);
      links.forEach((link) => addPage({ url: link.url, title: link.title }, { fresh: false }));
      setStatus(`${links.length} URLs found`);
      setMeter(1);
    } else {
      const body = { url, scrapeOptions: scrapeOptions(), limit: Number(form.limit.value) || 100 };
      if (form.maxDiscoveryDepth.value !== '') body.maxDiscoveryDepth = Number(form.maxDiscoveryDepth.value);
      if (form.includePaths.value.trim()) body.includePaths = list(form.includePaths.value);
      if (form.excludePaths.value.trim()) body.excludePaths = list(form.excludePaths.value);
      if (form.respectRobots.checked) body.ignoreRobotsTxt = false;
      if (form.crawlEntireDomain.checked) body.crawlEntireDomain = true;
      if (form.allowSubdomains.checked) body.allowSubdomains = true;
      const { id } = await api('POST', '/v2/crawl', body);
      follow('crawl', id, url);
      refreshJobs();
    }
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    go.disabled = false;
  }
});

// ---------- health ----------
async function refreshHealth() {
  try {
    const h = await (await fetch('/health')).json();
    const items = [
      [h.browserEngine, h.browserEngine ? 'Browser rendering on' : 'Browser rendering off'],
      [h.proxy, h.proxy ? 'Proxy configured' : 'No proxy'],
      [h.llm, h.llm ? 'LLM extraction on' : 'LLM extraction off'],
      [h.search, h.search ? 'Web search on' : 'Web search off'],
      [!h.respectRobotsTxt, h.respectRobotsTxt ? 'Obeys robots.txt' : 'Ignores robots.txt'],
      ...(h.adapters ?? []).map((a) => [a.on, a.label]),
    ];
    $('#health').replaceChildren(...items.map(([on, text]) => el('li', { class: on ? 'on' : '' }, text)));
  } catch {
    $('#health').replaceChildren(el('li', {}, 'Server unreachable'));
  }
}

function refreshAll() {
  refreshHealth();
  refreshJobs();
  refreshSessions();
}
refreshAll();
setInterval(refreshJobs, 15_000);
