import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const MAX_AI_PDF_BYTES = 30 * 1024 * 1024;
const MAX_AI_PDF_PAGES = 150;
const MAX_AI_PDF_TEXT_CHARS = 120_000;

export class PdfTextLimitError extends Error {}

export async function extractPdfText(pdfBytes: Buffer): Promise<string> {
  if (pdfBytes.byteLength > MAX_AI_PDF_BYTES) throw new PdfTextLimitError('PDF exceeds the AI text extraction size limit.');
  const loadingTask = getDocument({
    data: Uint8Array.from(pdfBytes),
    isEvalSupported: false,
    useSystemFonts: true,
    stopAtErrors: true,
    maxImageSize: 0,
    verbosity: 0,
  });
  const document = await loadingTask.promise;
  try {
    if (document.numPages > MAX_AI_PDF_PAGES) throw new PdfTextLimitError('PDF has too many pages for AI text extraction.');
    const pages: string[] = [];
    let totalChars = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const text = content.items.flatMap((item) => ('str' in item && item.str.trim() ? [item.str.trim()] : [])).join(' ');
        totalChars += text.length;
        if (totalChars > MAX_AI_PDF_TEXT_CHARS) throw new PdfTextLimitError('PDF contains too much text for AI indexing.');
        if (text) pages.push(text);
      } finally {
        page.cleanup();
      }
    }
    return pages.join('\n\n').trim();
  } finally {
    await document.destroy();
  }
}
