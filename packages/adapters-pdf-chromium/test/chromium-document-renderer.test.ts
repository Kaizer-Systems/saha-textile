import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ChromiumDocumentRenderer } from '../src/chromium-document-renderer';
import { containerMemory } from '../src/container-memory';
import type * as watching from '../src/memory-watch';

/** The process groups of the browsers that were started, as their watches are told them. */
const { groups } = vi.hoisted(() => ({ groups: [] as number[] }));
vi.mock('../src/memory-watch', async (original) => {
	const { MemoryWatch } = await original<typeof watching>();
	return {
		MemoryWatch: class extends MemoryWatch {
			constructor(...told: ConstructorParameters<typeof MemoryWatch>) {
				super(...told);
				groups.push(...told[1]);
			}
		},
	};
});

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
		const folder = mkdtempSync(join(tmpdir(), 'saha-textile-memory-'));
		/** What the container holds from now on, where the watching thread reads it. */
		const holds = (megabytes: number) => {
			writeFileSync(join(folder, 'next'), `anon ${megabytes * MB}\n`);
			renameSync(join(folder, 'next'), join(folder, 'memory.stat'));
		};
		writeFileSync(join(folder, 'memory.max'), `${1024 * MB}\n`);
		holds(300);
		const guarded = new ChromiumDocumentRenderer({
			channel: process.env.PDF_CHROMIUM_CHANNEL || undefined,
			executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
			timeoutMs: 30_000,
			idleCloseMs: 1_000,
			concurrency: 1,
			memory: containerMemory(folder),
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
		const long = guarded.renderPdf(paper(40_000));
		const said = expect(long).rejects.toMatchObject({ name: 'DocumentRenderError', fault: 'document_too_large' });
		await new Promise((wait) => setTimeout(wait, 300));
		holds(850);
		// This thread does nothing at all meanwhile, as when the container is nearly full: the browser is ended without it.
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
		const from = performance.now();
		await said;
		expect(performance.now() - from).toBeLessThan(5_000);
		// The browser had drawn a paper before, so this one is drawn once more in a new browser: both are ended.
		expect(groups).toHaveLength(2);
		for (const group of groups)
			await vi.waitFor(() => expect(() => process.kill(-group, 0)).toThrow(/ESRCH/), 5_000);
		holds(300);
		const next = await guarded.renderPdf(paper(5));
		expect(Buffer.from(next.slice(0, 5)).toString()).toBe('%PDF-');
		await guarded.close();
	}, 60_000);
});
