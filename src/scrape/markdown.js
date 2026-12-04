// HTML -> Markdown. ATX headings, "-" bullets, fenced code, GFM tables.
// Tables use an in-house rule (the gfm plugin crashes on malformed tables);
// any converter failure falls back to plain text instead of failing the scrape.
import TurndownService from 'turndown';
import { strikethrough, taskListItems } from 'turndown-plugin-gfm';

const turndown = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '*',
  linkStyle: 'inlined',
});
turndown.use([strikethrough, taskListItems]);

// Form controls carry no readable content.
turndown.remove(['button', 'input', 'select', 'textarea', 'form']);

// Keep a language hint on fenced code: <pre><code class="language-js">.
turndown.addRule('fencedCodeWithLanguage', {
  filter: (node) => node.nodeName === 'PRE' && node.firstChild?.nodeName === 'CODE',
  replacement: (_content, node) => {
    const code = node.firstChild;
    const language = /(?:language|lang)-(\S+)/.exec(code.getAttribute('class') ?? '')?.[1] ?? '';
    const text = code.textContent.replace(/\n$/, '');
    const fence = text.includes('```') ? '~~~' : '```';
    return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
  },
});

const cellText = (cell) =>
  turndown
    .turndown(cell.innerHTML ?? '')
    .replace(/\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();

function directRows(table) {
  const rows = [];
  const visit = (node) => {
    for (const child of node.childNodes ?? []) {
      if (child.nodeName === 'TR') rows.push(child);
      else if (['THEAD', 'TBODY', 'TFOOT'].includes(child.nodeName)) visit(child);
    }
  };
  visit(table);
  return rows;
}

// Layout tables (single column, nested tables) become plain blocks; data tables become GFM.
turndown.addRule('table', {
  filter: 'table',
  replacement: (content, node) => {
    const rows = directRows(node).map((tr) =>
      [...tr.childNodes].filter((c) => c.nodeName === 'TD' || c.nodeName === 'TH'),
    );
    const width = Math.max(0, ...rows.map((r) => r.length));
    const isLayout = width < 2 || node.querySelector?.('table') || rows.length === 0;
    if (isLayout) return `\n\n${content}\n\n`;
    const lines = rows.map((cells) => {
      const values = cells.map(cellText);
      while (values.length < width) values.push('');
      return `| ${values.join(' | ')} |`;
    });
    lines.splice(1, 0, `| ${Array(width).fill('---').join(' | ')} |`);
    return `\n\n${lines.join('\n')}\n\n`;
  },
});
// Rows/cells are rendered by the table rule; keep stray ones (outside a table) as text.
turndown.addRule('tableParts', {
  filter: ['thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption'],
  replacement: (content) => ` ${content} `,
});

function plainText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/** @param {string} html cleaned HTML */
export function htmlToMarkdown(html) {
  let markdown;
  try {
    markdown = turndown.turndown(html);
  } catch {
    markdown = plainText(html);
  }
  return markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
