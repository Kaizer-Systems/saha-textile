import { Reflector } from '@nestjs/core';
import { DocumentFormat, type DocumentKind } from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { previewDocument } from '../src/documents/document-previews';
import { DocumentFormatsController } from '../src/documents/document-formats.controller';
import { DocumentFormatsService } from '../src/documents/document-formats.service';

/**
 * Brief 26 N12: deleting a format not in use while its document keeps another, the format in use kept with a document
 * as issued, and a document drawn again on the format it was issued with.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const codeOf = (error: unknown) => (error as { response?: { code?: string } }).response?.code;

const format = (id: string, doc: DocumentKind, active: boolean, over: Partial<DocumentFormat> = {}) =>
	DocumentFormat.parse({ id, doc, name: id, blocks: ourBlocks(doc), active, ...over });

function service(formats: DocumentFormat[], renderer: unknown = null) {
	const store = new Map(formats.map((row) => [row.id, row]));
	const repo = {
		list: async () => [...store.values()],
		findById: async (id: string) => store.get(id) ?? null,
		findActive: async (doc: DocumentKind) =>
			[...store.values()].find((row) => row.doc === doc && row.active) ?? null,
		remove: vi.fn(async (id: string) => void store.delete(id)),
	};
	const paperwork = {
		logo: async () => ({ asset: null, shopName: 'K.R. Marketing', themeColor: '#0e6b5c' }),
		loadStatic: async () => [],
	};
	return {
		formats: new DocumentFormatsService(repo as never, {} as never, paperwork as never, renderer as never),
		repo,
		store,
	};
}

describe('deleting a format (N12)', () => {
	const FORMATS = [
		format('dfm_invoice_standard', 'taxInvoice', true),
		format('dfm_invoice_compact', 'taxInvoice', false),
		format('dfm_payslip_old', 'payslip', false),
		format('dfm_taxInvoice_counter', 'taxInvoice', false, { seeded: true }),
	];

	it('deletes a format not in use when its document keeps another', async () => {
		const { formats, repo, store } = service(FORMATS);
		expect(await formats.remove('dfm_invoice_compact')).toEqual({ done: true });
		expect(repo.remove).toHaveBeenCalledWith('dfm_invoice_compact');
		expect(store.has('dfm_invoice_compact')).toBe(false);
	});

	it('refuses the format in use, a document’s last format, and one it doesn’t know', async () => {
		const { formats, repo } = service(FORMATS);
		const refused = (id: string) => formats.remove(id).catch((e: unknown) => [status(e), codeOf(e)]);
		expect(await refused('dfm_invoice_standard')).toEqual([409, 'document_format_delete_active']);
		expect(await refused('dfm_payslip_old')).toEqual([409, 'document_format_delete_only_format']);
		expect(await refused('dfm_taxInvoice_counter')).toEqual([409, 'document_format_delete_seeded']);
		expect(await refused('dfm_gone')).toEqual([404, 'document_format_not_found']);
		expect(repo.remove).not.toHaveBeenCalled();
	});

	it('is deleted at DELETE :id by those who may change settings', () => {
		const formats = { remove: vi.fn(() => 'removed') };
		const controller = new DocumentFormatsController(formats as never);
		expect(controller.remove('dfm_invoice_compact')).toBe('removed');
		expect(formats.remove).toHaveBeenCalledWith('dfm_invoice_compact');
		expect(new Reflector().get(PERMISSIONS_KEY, DocumentFormatsController.prototype.remove)).toEqual([
			'setting.edit',
		]);
		expect(Reflect.getMetadata('path', DocumentFormatsController.prototype.remove)).toBe(':id');
	});
});

describe('the format a document is issued with (N12)', () => {
	it('is the format in use, or our standard on A4 when the document has none', async () => {
		const letter = format('dfm_letter', 'revisionLetter', true, { name: 'Letterhead', paper: 'a5' });
		const { formats } = service([letter]);
		const kept = await formats.activeFormat('revisionLetter');
		expect(kept).toEqual({ name: 'Letterhead', paper: 'a5', blocks: letter.blocks });
		// A copy, so a later change to the format never changes what was kept.
		expect(kept.blocks).not.toBe(letter.blocks);
		expect(await formats.activeFormat('payslip')).toEqual({
			name: 'Saha Textile standard',
			paper: 'a4',
			blocks: ourBlocks('payslip'),
		});
	});

	it('draws a document again on the format it was issued with', async () => {
		const renderer = { renderPdf: vi.fn(async () => new Uint8Array([37, 80])) };
		const { formats } = service([], renderer);
		const data = previewDocument('revisionLetter');
		const pdf = await formats.renderWith(
			{ name: 'Letterhead', paper: 'a5', blocks: ourBlocks('revisionLetter') },
			data,
		);
		expect([...pdf]).toEqual([37, 80]);
		expect(renderer.renderPdf).toHaveBeenCalledWith(
			expect.objectContaining({ title: `${data.title} ${data.number}`, html: expect.stringContaining('<html') }),
		);
		const none = await service([])
			.formats.renderWith({ name: 'Letterhead', paper: 'a4', blocks: ourBlocks('revisionLetter') }, data)
			.catch((e: unknown) => e);
		expect([status(none), codeOf(none)]).toEqual([503, 'documents_unavailable']);
	});
});
