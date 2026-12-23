import type { DocumentFormat } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { deleteRefusal, ourBlocks } from '../src/documents/formats';

/** Brief 26 N12: a format is deleted only when it isn't in use and its document keeps another. */

const format = (id: string, doc: 'taxInvoice' | 'payslip', active: boolean, seeded = false): DocumentFormat => ({
	id,
	doc,
	name: id,
	about: '',
	paper: 'a4',
	output: 'pdf',
	blocks: ourBlocks(doc),
	active,
	seeded,
	version: 1,
	updatedAt: null,
	updatedBy: null,
});
const FORMATS = [
	format('dfm_invoice_standard', 'taxInvoice', true),
	format('dfm_invoice_compact', 'taxInvoice', false),
	// Ours, written by the release step, switched off.
	format('dfm_taxInvoice_counter', 'taxInvoice', false, true),
	// A payslip format left alone, though not in use (as old data can be).
	format('dfm_payslip_old', 'payslip', false),
];

describe('whether a format may be deleted (N12)', () => {
	it('refuses the format in use, a document’s last format, and one of ours', () => {
		expect(deleteRefusal(FORMATS, 'dfm_invoice_standard')).toBe('active');
		expect(deleteRefusal(FORMATS, 'dfm_payslip_old')).toBe('only_format');
		// One of ours never goes, in use or not: the release step would only write it back.
		expect(deleteRefusal(FORMATS, 'dfm_taxInvoice_counter')).toBe('seeded');
	});

	it('lets another format of the document go, and has nothing to say about one it doesn’t know', () => {
		expect(deleteRefusal(FORMATS, 'dfm_invoice_compact')).toBeNull();
		expect(deleteRefusal(FORMATS, 'dfm_gone')).toBeNull();
	});
});
