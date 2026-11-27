import type { DocumentFormat } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { deleteRefusal, ourBlocks } from '../src/documents/formats';

/** Brief 26 N12: a format is deleted only when it isn't in use and its document keeps another. */

const format = (id: string, doc: 'taxInvoice' | 'payslip', active: boolean): DocumentFormat => ({
	id,
	doc,
	name: id,
	about: '',
	paper: 'a4',
	blocks: ourBlocks(doc),
	active,
	seeded: false,
	version: 1,
	updatedAt: null,
	updatedBy: null,
});
const FORMATS = [
	format('dfm_invoice_standard', 'taxInvoice', true),
	format('dfm_invoice_compact', 'taxInvoice', false),
	// A payslip format left alone, though not in use (as old data can be).
	format('dfm_payslip_old', 'payslip', false),
];

describe('whether a format may be deleted (N12)', () => {
	it('refuses the format in use, and a document’s last format', () => {
		expect(deleteRefusal(FORMATS, 'dfm_invoice_standard')).toBe('active');
		expect(deleteRefusal(FORMATS, 'dfm_payslip_old')).toBe('only_format');
	});

	it('lets another format of the document go, and has nothing to say about one it doesn’t know', () => {
		expect(deleteRefusal(FORMATS, 'dfm_invoice_compact')).toBeNull();
		expect(deleteRefusal(FORMATS, 'dfm_gone')).toBeNull();
	});
});
