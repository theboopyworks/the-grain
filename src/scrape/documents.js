// Non-HTML documents: PDF -> markdown (unpdf/pdf.js), DOCX -> HTML (mammoth).

export function documentKind(contentType = '', url = '') {
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (/application\/pdf/i.test(contentType) || (path.endsWith('.pdf') && !/html/i.test(contentType))) return 'pdf';
  if (/wordprocessingml/i.test(contentType) || (path.endsWith('.docx') && !/html/i.test(contentType))) return 'docx';
  return null;
}

function pdfTextToMarkdown(pages) {
  return pages
    .map((text, index) => {
      const body = text
        .replace(/\r/g, '')
        .replace(/[ \t]+\n/g, '\n')
        // Join lines broken mid-sentence; keep paragraph breaks.
        .replace(/([^\n.!?:;])\n(?=[a-z0-9(])/g, '$1 ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return pages.length > 1 ? `<!-- page ${index + 1} -->\n\n${body}` : body;
    })
    .join('\n\n');
}

/** @returns {Promise<{markdown: string, metadata: object}>} */
export async function parsePdf(buffer, { maxPages } = {}) {
  const { getDocumentProxy, extractText, getMeta } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = maxPages ? text.slice(0, maxPages) : text;
  const meta = await getMeta(pdf).catch(() => ({ info: {} }));
  return {
    markdown: pdfTextToMarkdown(pages),
    metadata: {
      title: meta.info?.Title || undefined,
      author: meta.info?.Author || undefined,
      numPages: totalPages,
      pagesParsed: pages.length,
    },
  };
}

/** @returns {Promise<string>} HTML that then flows through the normal HTML pipeline */
export async function docxToHtml(buffer) {
  const mammoth = (await import('mammoth')).default;
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(buffer) });
  return `<html><body><main>${value}</main></body></html>`;
}
