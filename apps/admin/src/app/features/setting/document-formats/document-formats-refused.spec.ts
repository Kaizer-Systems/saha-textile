import { NEVER } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DOCUMENT_FORMATS_NAMED, DOCUMENT_FORMATS_PAGES } from '@core/accounts/page-refusals';
import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { DocumentFormatService } from '@data-access/services/document-format.service';

import { DocumentFormatsSettings } from './document-formats';
import { FormatBuilder } from './format-builder/format-builder';
import { SignaturePanel } from './format-builder/signature-panel';

import type { DocumentFormat } from '@saha-textile/contracts';

/** A document format or a signature the server refuses says why, in the reader's language, once. */

const FORMAT = {
	id: 'dfm_1',
	doc: 'packingSlip',
	name: 'Slip',
	about: '',
	paper: 'a4',
	output: 'pdf',
	blocks: [],
	active: true,
	version: 1,
} as unknown as DocumentFormat;
const clicked = () => ({ target: { checked: false } }) as unknown as Event;
/** The words of a code: under the pages' prefix, or the key another screen's words have. */
const wordsOf = (lang: 'en' | 'bn', code: string) =>
	said(lang, DOCUMENT_FORMATS_NAMED[code] ?? `${DOCUMENT_FORMATS_PAGES.prefix}${code}`);

describe.each(['en', 'bn'] as const)('a refused document format, in %s', (lang) => {
	const list = (code: string) =>
		refusedScreen(DocumentFormatsSettings, lang, refusedStep(code), { gateways: [[DocumentFormatService]] });

	it('says beside the document why its format stays on', async () => {
		for (const [code, key] of [
			['document_format_only_format', 'docf_only_format'],
			['document_format_switch_another', 'docf_switch_another'],
			['document_format_already_off', 'docf_problem_document_format_already_off'],
			['document_format_not_found', 'docf_not_found'],
		] as const) {
			const { page, notices } = list(code);
			await page.toggle(FORMAT, clicked());
			expect([code, page.note(), notices]).toEqual([
				code,
				{ kind: 'warning', doc: 'packingSlip', key, params: { doc: said(lang, 'docf_doc_packingSlip') } },
				[],
			]);
			expect(said(lang, key, page.note()?.params)).not.toMatch(/docf_|\{\{/);
		}
	});

	it('says why a format was not switched on, copied, deleted or printed', async () => {
		const steps: [code: string, step: (page: DocumentFormatsSettings) => Promise<void>][] = [
			['document_format_not_found', (page) => page.toggle({ ...FORMAT, active: false }, clicked())],
			['document_format_not_found', (page) => page.duplicate(FORMAT)],
			['documents_unavailable', (page) => page.pdf(FORMAT, false)],
			['document_format_missing', (page) => page.pdf(FORMAT, true)],
		];
		for (const [code, step] of steps) {
			const { page, notices } = list(code);
			await step(page);
			expect([code, notices]).toEqual([code, [wordsOf(lang, code)]]);
			expect(notices[0]).not.toMatch(/docf_|document_/);
		}
	});

	it('says why the layout was not saved or drawn: the layout’s own mistakes above the page, anything else in the notice', async () => {
		const builder = (refusal: unknown) => {
			const made = refusedScreen(FormatBuilder, lang, refusal, {
				gateways: [
					[DocumentFormatService, { one: () => NEVER }],
					[LocationsGateway, { list: () => NEVER }],
				],
			});
			made.page.format.set(FORMAT);
			return made;
		};
		const changed = builder(refusedStep('document_format_changed'));
		await changed.page.save();
		expect([changed.notices, changed.page.problems()]).toEqual([[said(lang, 'docf_changed')], []]);
		const unavailable = builder(refusedStep('documents_unavailable'));
		await unavailable.page.previewPdf();
		const why = said(lang, 'docf_problem_documents_unavailable');
		expect([unavailable.notices, unavailable.page.problems()]).toEqual([[why], []]);
		const locked = builder(refusedStep('locked_field_missing', { field: 'gstin' }));
		await locked.page.save();
		expect([locked.notices, locked.page.problems()]).toEqual([
			[said(lang, 'docf_save_failed')],
			[said(lang, 'docf_problem_locked_field_missing', { field: said(lang, 'docf_field_gstin') })],
		]);
		// A preview that can't be drawn says why too, instead of an empty page.
		vi.useFakeTimers();
		try {
			const drawn = builder(refusedStep('documents_unavailable'));
			drawn.page.setPaper('a5');
			await vi.advanceTimersByTimeAsync(400);
			expect([drawn.notices, drawn.page.previewError(), drawn.page.problems()]).toEqual([[], true, [why]]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('says why a signature was not taken off', async () => {
		for (const code of [
			'document_signature_super_admin_only',
			'document_signature_no_place',
			'document_signature_not_found',
			'document_format_changed',
		]) {
			const { page, notices } = refusedScreen(SignaturePanel, lang, refusedStep(code), {
				gateways: [[DocumentFormatService]],
				inputs: { block: { id: 'signature' }, spec: { fields: [] }, doc: 'taxInvoice', formatId: 'dfm_1' },
			});
			await page.remove();
			expect([code, notices]).toEqual([code, [wordsOf(lang, code)]]);
			expect(notices[0]).not.toMatch(/docf_|document_/);
		}
	});
});
