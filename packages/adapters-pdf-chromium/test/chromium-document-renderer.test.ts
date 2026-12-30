import { describe, expect, it, vi } from 'vitest';

import { ChromiumDocumentRenderer } from '../src/chromium-document-renderer';

/**
 * Renders a real document with a real browser. Needs a Chromium: the installed Chrome locally
 * (`PDF_CHROMIUM_CHANNEL=chrome`) or Playwright's headless shell in the server image.
 *
 *   RUN_PDF_IT=1 PDF_CHROMIUM_CHANNEL=chrome pnpm --filter @saha-textile/adapters-pdf-chromium test
 */
const enabled = process.env.RUN_PDF_IT === '1';

describe.skipIf(!enabled)('Chromium document renderer (real browser)', () => {
	const renderer = new ChromiumDocumentRenderer({
		channel: process.env.PDF_CHROMIUM_CHANNEL || undefined,
		executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
		timeoutMs: 20_000,
		idleCloseMs: 1_000,
		concurrency: 2,
	});
	const page = { size: 'A4' as const, landscape: false, marginMm: { top: 10, right: 10, bottom: 10, left: 10 } };

	it('makes a PDF from HTML and its own stylesheet, with Bengali text', async () => {
		const pdf = await renderer.renderPdf({
			html: '<!doctype html><html><head><meta charset="utf-8"><title>Test</title><link rel="stylesheet" href="doc.css"></head><body><h1>Purchase order</h1><p>শ্রী সাহা টেক্সটাইল ₹1,83,750</p></body></html>',
			assets: [{ path: 'doc.css', contentType: 'text/css', data: new TextEncoder().encode('h1{color:#0da487}') }],
			kind: 'purchaseOrder',
			title: 'Test',
			author: 'Saha Textile',
			page,
		});
		expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-');
		expect(pdf.length).toBeGreaterThan(1_000);
	}, 60_000);

	it('never reaches the network: an outside picture is refused, the document still renders', async () => {
		const pdf = await renderer.renderPdf({
			html: '<!doctype html><html><body><img src="https://example.com/x.png"><img src="file:///etc/passwd"><p>Still here</p></body></html>',
			assets: [],
			kind: 'purchaseOrder',
			title: 'Blocked',
			author: 'Saha Textile',
			page,
		});
		expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-');
		await renderer.close();
	}, 60_000);

	it('ends a real browser with all its parts when the container is nearly full, and prints the next document', async () => {
		const MB = 1024 * 1024;
		let held = 300 * MB;
		const guarded = new ChromiumDocumentRenderer({
			channel: process.env.PDF_CHROMIUM_CHANNEL || undefined,
			executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
			timeoutMs: 30_000,
			idleCloseMs: 1_000,
			concurrency: 1,
			memory: { limit: 1024 * MB, mark: 800 * MB, held: () => held },
		});
		const row = '<tr><td>Kanjivaram silk saree</td><td>₹15,900</td><td>12</td></tr>';
		const paper = (rows: number) => ({
			html: `<!doctype html><html><body><table>${row.repeat(rows)}</table></body></html>`,
			assets: [],
			kind: 'stockCount',
			title: 'Count',
			author: 'Saha Textile',
			page,
		});
		await guarded.renderPdf(paper(5));
		const kill = vi.spyOn(process, 'kill');
		const long = guarded.renderPdf(paper(40_000));
		const said = expect(long).rejects.toMatchObject({ name: 'DocumentRenderError', fault: 'document_too_large' });
		await new Promise((wait) => setTimeout(wait, 300));
		held = 850 * MB;
		const from = performance.now();
		await said;
		expect(performance.now() - from).toBeLessThan(5_000);
		const group = kill.mock.calls[0]?.[0] as number;
		kill.mockRestore();
		expect(group).toBeLessThan(-1);
		await vi.waitFor(() => expect(() => process.kill(group, 0)).toThrow(/ESRCH/), 5_000);
		held = 300 * MB;
		const next = await guarded.renderPdf(paper(5));
		expect(Buffer.from(next.slice(0, 5)).toString()).toBe('%PDF-');
		await guarded.close();
	}, 60_000);
});
