import type { DocumentBlock, TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	blankBlocks,
	checkFormatBlocks,
	documentSpec,
	ourBlocks,
	printedBlocks,
	seedDocumentFormats,
	specOn,
} from '../src/documents/index';

/**
 * Owner lock (12 Dec 2026, no law value in code): which seller lines a GST document must print (CGST rule 46) and which
 * more ours ticks are dated rule entries (RS-DOC-FIELDS), each read by the day it applies to: the document's own date
 * when it prints, today in the builder. A change in the rule is a new entry, never a code change.
 */

const entry = (
	key: string,
	line: string,
	print: 'locked' | 'ticked',
	from: string,
	to: string | null = null,
): TaxRuleEntry =>
	({
		key,
		name: key,
		code: '',
		ratePercent: 0,
		expenseRole: null,
		kinds: null,
		from,
		to,
		source: 'test',
		caReview: 'pending',
		limitINR: null,
		limitPer: null,
		due: null,
		field: { documents: 'gst', line, print },
	}) as TaxRuleEntry;

/** Rule 46's four lines from 2017, and the PAN: ticked to 31 December 2026, then (a made-up change) locked. */
const RULES: TaxRuleEntry[] = [
	entry('seller_legal_name', 'legalName', 'locked', '2017-07-01'),
	entry('seller_address', 'address', 'locked', '2017-07-01'),
	entry('seller_state', 'state', 'locked', '2017-07-01'),
	entry('seller_gstin', 'gstin', 'locked', '2017-07-01'),
	entry('seller_pan', 'pan', 'ticked', '2017-07-01', '2026-12-31'),
	entry('seller_pan', 'pan', 'locked', '2027-01-01'),
];
const on = (day: string) => ({ entries: RULES, day });
const brand = (blocks: readonly DocumentBlock[]) => blocks.find((item) => item.type === 'brand');
const withoutPan = (blocks: DocumentBlock[]) =>
	blocks.map((item) => (item.type === 'brand' ? { ...item, fields: item.fields.filter((f) => f !== 'pan') } : item));

describe('seller lines by dated rules (RS-DOC-FIELDS)', () => {
	it('locks and ticks by the entry in force on each side of the boundary', () => {
		const before = specOn('taxInvoice', on('2026-12-31')).blocks.find((item) => item.type === 'brand');
		const after = specOn('taxInvoice', on('2027-01-01')).blocks.find((item) => item.type === 'brand');
		expect(before?.lockedFields).toEqual(['legalName', 'address', 'state', 'gstin']);
		expect(after?.lockedFields).toEqual(['legalName', 'address', 'state', 'gstin', 'pan']);
		// Ours ticks the PAN on both days; the builder may untick it only while it is not locked.
		expect(brand(ourBlocks('taxInvoice', 'pdf', on('2026-12-31')))?.fields).toContain('pan');
		const unticked = withoutPan(ourBlocks('taxInvoice', 'pdf', on('2026-12-31')));
		expect(checkFormatBlocks('taxInvoice', unticked, 'pdf', on('2026-12-31'))).toEqual([]);
		expect(checkFormatBlocks('taxInvoice', unticked, 'pdf', on('2027-01-01'))).toEqual([
			{ code: 'locked_field_missing', blockId: 'brand', field: 'pan' },
		]);
		// A blank start carries what is locked that day; the builder's spec says the same.
		expect(brand(blankBlocks('taxInvoice', 'pdf', on('2027-01-01')))?.fields).toEqual([
			'legalName',
			'address',
			'state',
			'gstin',
			'pan',
		]);
		expect(documentSpec('taxInvoice', on('2026-12-31')).blocks.find((item) => item.type === 'brand')).toMatchObject(
			{ lockedFields: ['legalName', 'address', 'state', 'gstin'] },
		);
		expect('seller' in (documentSpec('taxInvoice').blocks[0] as object)).toBe(false);
	});

	it('prints each document by its own date: a line locked after the format was saved prints from that day', () => {
		const saved = withoutPan(ourBlocks('taxInvoice', 'pdf', on('2026-12-31')));
		// Dated 31 December: printed as the format says (the very same blocks).
		expect(printedBlocks('taxInvoice', saved, on('2026-12-31'))).toBe(saved);
		// Dated 1 January: the PAN prints in its place among the lines, the rest as saved.
		const printed = printedBlocks('taxInvoice', saved, on('2027-01-01'));
		expect(brand(printed)?.fields).toEqual([
			'logo',
			'legalName',
			'name',
			'address',
			'state',
			'gstin',
			'phone',
			'email',
			'pan',
		]);
		expect(printed.filter((item) => item.type !== 'brand')).toEqual(saved.filter((item) => item.type !== 'brand'));
		// Not a GST document, or no seller block in the format: as saved.
		const slip = ourBlocks('packingSlip');
		expect(printedBlocks('packingSlip', slip, on('2027-01-01'))).toBe(slip);
		const headless = saved.filter((item) => item.type !== 'brand');
		expect(printedBlocks('taxInvoice', headless, on('2027-01-01'))).toBe(headless);
	});

	it('locks none of those lines without rules, and leaves other documents’ seller blocks as they are', () => {
		expect(specOn('taxInvoice').blocks.find((item) => item.type === 'brand')?.lockedFields).toEqual([]);
		expect(specOn('taxInvoice', { entries: [], day: '2026-12-12' })).toBe(specOn('taxInvoice'));
		// A day before the rules start: none in force.
		expect(
			specOn('taxInvoice', on('2017-06-30')).blocks.find((item) => item.type === 'brand')?.lockedFields,
		).toEqual([]);
		// A rule naming a line the block does not have is passed over.
		const odd = specOn('taxInvoice', {
			entries: [entry('x', 'nowhere', 'locked', '2017-07-01')],
			day: '2026-12-12',
		});
		expect(odd.blocks.find((item) => item.type === 'brand')?.lockedFields).toEqual([]);
		// The payer always names itself; the packing slip's block locks nothing whatever the rules.
		expect(
			specOn('paymentVoucher', on('2027-01-01')).blocks.find((item) => item.type === 'brand')?.lockedFields,
		).toEqual(['legalName']);
		expect(
			specOn('packingSlip', on('2027-01-01')).blocks.find((item) => item.type === 'brand')?.lockedFields,
		).toEqual([]);
	});

	it('seeds ours with the lines of the day', () => {
		const seeded = seedDocumentFormats(on('2026-12-12'));
		const invoice = seeded.find((format) => format.id === 'dfm_taxInvoice_standard');
		expect(brand(invoice?.blocks ?? [])?.fields).toContain('pan');
		const counter = seeded.find((format) => format.id === 'dfm_taxInvoice_counter');
		expect(brand(counter?.blocks ?? [])?.fields).toContain('pan');
		expect(
			brand(seedDocumentFormats().find((f) => f.id === 'dfm_taxInvoice_standard')?.blocks ?? [])?.fields,
		).not.toContain('pan');
	});
});
