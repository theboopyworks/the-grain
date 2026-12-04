// Job exports: JSONL, llms.txt, llms-full.txt, and a ZIP of markdown files
// (minimal ZIP writer: deflate + crc32 from node:zlib, no dependency).
import zlib from 'node:zlib';
import { documentsTable } from './store.js';

function docTitle(doc) {
  const title = doc.metadata?.title ?? doc.metadata?.ogTitle;
  return (Array.isArray(title) ? title[0] : title) || doc.metadata?.url || 'Untitled';
}

export function* jsonl(jobId) {
  for (const doc of documentsTable.iterate(jobId)) yield `${JSON.stringify(doc)}\n`;
}

/** https://llmstxt.org — an index of the crawled pages. */
export function* llmsTxt(jobId, job) {
  const docs = documentsTable.iterate(jobId);
  const first = docs.next().value;
  const site = job.params.url ? new URL(job.params.url).host : 'Batch scrape';
  const name = first ? docTitle(first).split(/ [|–-] /).pop().trim() || site : site;
  yield `# ${name}\n\n`;
  if (first?.metadata?.description) yield `> ${first.metadata.description}\n\n`;
  yield '## Pages\n\n';
  const line = (doc) => {
    const description = doc.metadata?.description ? `: ${String(doc.metadata.description).slice(0, 200)}` : '';
    return `- [${docTitle(doc).replace(/[[\]]/g, '')}](${doc.metadata?.url ?? doc.metadata?.sourceURL})${description}\n`;
  };
  if (first) yield line(first);
  for (const doc of docs) yield line(doc);
}

/** Every page's markdown in one file, for LLM context. */
export function* llmsFullTxt(jobId) {
  for (const doc of documentsTable.iterate(jobId)) {
    yield `# ${docTitle(doc)}\n\nSource: ${doc.metadata?.url ?? doc.metadata?.sourceURL}\n\n${doc.markdown ?? ''}\n\n---\n\n`;
  }
}

function fileNameFor(doc, used) {
  const url = new URL(doc.metadata?.url ?? doc.metadata?.sourceURL ?? 'https://unknown/');
  let name = `${url.host}${url.pathname}`.replace(/\/+$/, '').replace(/\/index\.\w+$/, '') || url.host;
  name = name.replace(/[^A-Za-z0-9._/-]+/g, '_').replace(/\.\.+/g, '_').replace(/\.(html?|php|aspx?|pdf|docx)$/i, '');
  if (url.search) name += `_${url.search.slice(1).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 60)}`;
  let candidate = `${name}.md`;
  for (let i = 2; used.has(candidate); i++) candidate = `${name}-${i}.md`;
  used.add(candidate);
  return candidate;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

/** Yields ZIP file chunks: one markdown file per document. */
export function* zipMarkdown(jobId) {
  const central = [];
  const used = new Set();
  let offset = 0;
  const { time, day } = dosDateTime(new Date());
  for (const doc of documentsTable.iterate(jobId)) {
    const name = Buffer.from(fileNameFor(doc, used));
    const content = Buffer.from(`<!-- source: ${doc.metadata?.url ?? ''} -->\n\n${doc.markdown ?? ''}`);
    const compressed = zlib.deflateRawSync(content);
    const crc = zlib.crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    yield Buffer.concat([local, name, compressed]);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(content.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([header, name]));
    offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([directory, end]);
}

export const EXPORTS = {
  jsonl: { type: 'application/x-ndjson', ext: 'jsonl', make: (id) => jsonl(id) },
  'llms.txt': { type: 'text/plain; charset=utf-8', ext: 'llms.txt', make: (id, job) => llmsTxt(id, job) },
  'llms-full.txt': { type: 'text/plain; charset=utf-8', ext: 'llms-full.txt', make: (id) => llmsFullTxt(id) },
  zip: { type: 'application/zip', ext: 'zip', make: (id) => zipMarkdown(id) },
};
