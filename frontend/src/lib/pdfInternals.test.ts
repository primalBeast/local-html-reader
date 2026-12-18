// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import appPkg from '../../package.json';
import pdfjsPkg from '../../node_modules/pdfjs-dist/package.json';

/**
 * PdfViewer.svelte selects a PDF hit by writing PDFFindController fields and
 * dispatching updatetextlayermatches. Those are pdf.js internals. This test runs a
 * real PDFFindController find and checks the fields exist on the instance.
 */
const PDF_HIT_SELECTION = [
  '_selected',
  '_offset',
  '_scrollMatches',
  '_dirtyMatch',
  '_pendingFindMatches',
  '_resumePageIdx',
] as const;

const EXPECTED_VERSION = '6.3.289';

function makePdf(text: string): Uint8Array {
  const content = `BT /F1 12 Tf 40 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe('pdf.js hit-selection internals', () => {
  it('PDFFindController still has the internals PdfViewer.svelte writes', async () => {
    const spec = appPkg.dependencies['pdfjs-dist'];
    expect(spec, 'pdfjs-dist must be pinned exactly, with no ^ or ~').toBe(EXPECTED_VERSION);
    const version = pdfjsPkg.version;
    expect(
      version,
      `pdf.js internals changed: expected pdfjs-dist ${EXPECTED_VERSION}, found ${version}; PdfViewer.svelte PDF hit selection relies on that build`,
    ).toBe(EXPECTED_VERSION);

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const viewer = await import('pdfjs-dist/web/pdf_viewer.mjs');
    // @ts-expect-error no types for the worker bundle
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as Record<string, unknown>).pdfjsWorker = worker;
    const doc = await pdfjs.getDocument({ data: makePdf('lantern alpha lantern beta'), useSystemFonts: false }).promise;
    const bus = new viewer.EventBus();
    const links = new viewer.PDFLinkService({ eventBus: bus });
    Object.defineProperty(links, 'pagesCount', { get: () => doc.numPages });
    Object.defineProperty(links, 'page', { get: () => 1, set: () => {} });
    const finder = new viewer.PDFFindController({ linkService: links, eventBus: bus });
    links.setDocument(doc);
    finder.setDocument(doc);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<void>((resolve) => {
      bus.on('updatefindcontrolstate', (evt: { state?: number }) => {
        if (evt.state !== 3) resolve(); // 3 = PENDING
      });
      timer = setTimeout(resolve, 5000);
    });
    bus.dispatch('find', {
      source: null,
      type: '',
      query: 'lantern',
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: false,
    });
    await done;
    clearTimeout(timer);

    const instance = finder as unknown as Record<string, unknown>;
    for (const name of PDF_HIT_SELECTION) {
      if (!(name in instance)) {
        throw new Error(
          `pdf.js internals changed: PDFFindController.${name} is missing in pdfjs-dist ${version}; PdfViewer.svelte PDF hit selection relies on it`,
        );
      }
    }
    const selected = instance._selected as { pageIdx: number; matchIdx: number };
    expect(typeof selected, 'PDFFindController._selected should be an object').toBe('object');
    const found = Array.isArray(finder.pageMatches) ? finder.pageMatches[0]?.length ?? 0 : -1;
    expect(
      found,
      `pdf.js internals changed: PDFFindController.pageMatches did not record the 2 matches of a real find (got ${found}); PdfViewer.svelte PDF hit selection relies on it`,
    ).toBe(2);
    
  }, 15000);
});
