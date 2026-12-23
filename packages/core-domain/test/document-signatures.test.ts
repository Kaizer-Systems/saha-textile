import { describe, expect, it } from 'vitest';

import {
	COMPUTER_MADE_LINE,
	COMPUTER_MADE_LINE_HAND,
	DOCUMENT_SPECS,
	LETTER_WORDS,
	PAYSLIP_TAX_ROWS,
	SIGNATORY_FIELDS,
	SIGNATURE_SIZES_MM,
	checkFormatBlocks,
	computerMadeDefault,
	ourBlocks,
	upgradeFormatBlocks,
} from '../src/documents/index';

/**
 * Payroll documents brief, revisions 4–6 (approved 2 Dec 2026): the brand block's phone and email (PD5), the letter's
 * own words (PD3), the payslip's tax rows (PD2), and a signature block on every document with the computer-made line
 * and the authorised signatory's place (PD6, PD-D8 to PD-D12).
 */
describe('document rules for contact details, letters and signatures (payroll documents brief)', () => {
	const block = (doc: keyof typeof DOCUMENT_SPECS, type: string) =>
		DOCUMENT_SPECS[doc].blocks.find((item) => item.type === type);

	it('lets every heading leave out its phone or email (seller lines since §9b; a statement has its company header)', () => {
		for (const spec of Object.values(DOCUMENT_SPECS)) {
			const brand = spec.blocks.find((item) => item.type === 'brand');
			if (spec.group === 'statements') {
				expect(brand).toBeUndefined();
				continue;
			}
			expect(brand?.fields).toEqual(expect.arrayContaining(['phone', 'email']));
			expect(brand?.lockedFields).not.toContain('phone');
			expect(brand?.lockedFields).not.toContain('email');
		}
	});

	it('gives every document but a statement a signature block with the computer-made line, the return note included', () => {
		for (const spec of Object.values(DOCUMENT_SPECS)) {
			const sign = spec.blocks.find((item) => item.type === 'signature');
			if (spec.group === 'statements') expect(sign).toBeUndefined();
			else expect(sign?.fields).toContain('computerMade');
		}
		expect(block('returnNote', 'signature')?.fields).toEqual(['computerMade']);
		expect(
			ourBlocks('returnNote')
				.map((item) => item.type)
				.slice(-2),
		).toEqual(['signature', 'footer']);
	});

	it('names the authorised signatory places a signature image may stamp, and their sizes on paper', () => {
		expect(SIGNATORY_FIELDS).toEqual(['signature', 'signatory']);
		expect(block('taxInvoice', 'signature')?.lockedFields).toEqual(['signature']);
		expect(block('packingSlip', 'signature')?.fields).toEqual(['packedBy', 'computerMade']);
		expect(SIGNATURE_SIZES_MM).toEqual({ small: [36, 12], standard: [45, 15], large: [54, 18] });
	});

	it('signs our payslip and letter, with the computer-made line ticked for when they are not', () => {
		expect(ourBlocks('payslip').find((item) => item.type === 'signature')?.fields).toEqual([
			'signatory',
			'computerMade',
		]);
		expect(ourBlocks('revisionLetter').find((item) => item.type === 'signature')?.fields).toEqual([
			'signatory',
			'computerMade',
		]);
	});

	it('prints "needs no signature" only where no one signs by hand', () => {
		expect(computerMadeDefault('taxInvoice')).toBe(COMPUTER_MADE_LINE);
		expect(computerMadeDefault('returnNote')).toBe(COMPUTER_MADE_LINE);
		expect(computerMadeDefault('payslip')).toBe(COMPUTER_MADE_LINE);
		expect(computerMadeDefault('packingSlip')).toBe(COMPUTER_MADE_LINE_HAND);
		expect(computerMadeDefault('journal')).toBe(COMPUTER_MADE_LINE_HAND);
	});

	it('gives our letter its own words before the table and a closing, filled in with the person and the date', () => {
		const blocks = ourBlocks('revisionLetter');
		const letter = blocks.find((item) => item.type === 'letter');
		expect(letter).toMatchObject({ id: 'letter', text: LETTER_WORDS.text, heading: 'With best wishes,' });
		expect(letter?.text).toContain('{name}');
		expect(letter?.text).toContain('{date}');
		expect(blocks.map((item) => item.type)).toEqual([
			'brand',
			'title',
			'facts',
			'letter',
			'revision',
			'signature',
			'footer',
		]);
		// Each copy is its own: changing one format's words never changes ours.
		expect(letter).not.toBe(LETTER_WORDS);
		expect(checkFormatBlocks('revisionLetter', blocks)).toEqual([]);
	});

	it('ticks every income tax row on our payslip', () => {
		const tax = ourBlocks('payslip').find((item) => item.type === 'taxWorking');
		expect(tax?.fields).toEqual(['label', 'value', ...PAYSLIP_TAX_ROWS]);
	});
});

describe('release step 0020: formats saved before gain the new ticks and blocks', () => {
	const b = (type: string, fields: string[], id = type) =>
		({ id, type, hidden: false, fields, heading: '', text: '', sizes: {} }) as Parameters<
			typeof upgradeFormatBlocks
		>[1][number];

	it('adds phone and email, the tax rows, the computer-made tick and the letter’s words, keeping the rest', () => {
		const payslip = upgradeFormatBlocks('payslip', [
			b('brand', ['logo', 'shop']),
			b('taxWorking', ['label', 'value']),
			b('signature', ['computerMade']),
		]);
		expect(payslip?.map((item) => item.fields)).toEqual([
			['logo', 'shop', 'phone', 'email'],
			['label', 'value', ...PAYSLIP_TAX_ROWS],
			['computerMade'],
		]);
		const letter = upgradeFormatBlocks('revisionLetter', [
			b('brand', ['logo', 'shop', 'email']),
			b('facts', ['employeeName']),
			b('revision', ['head', 'after']),
			b('signature', ['computerMade', 'signatory']),
		]);
		expect(letter?.map((item) => item.type)).toEqual(['brand', 'facts', 'letter', 'revision', 'signature']);
		// A heading that already chose its contact details keeps them as chosen.
		expect(letter?.[0]?.fields).toEqual(['logo', 'shop', 'email']);
		const invoice = upgradeFormatBlocks('taxInvoice', [b('signature', ['declaration', 'signature'])]);
		expect(invoice?.[0]?.fields).toEqual(['declaration', 'signature', 'computerMade']);
	});

	it('gives the return note its signature block before the footer, or at the end without one', () => {
		expect(
			upgradeFormatBlocks('returnNote', [b('facts', ['returnNo']), b('footer', ['pageNumber'])])?.map(
				(item) => item.type,
			),
		).toEqual(['facts', 'signature', 'footer']);
		expect(upgradeFormatBlocks('returnNote', [b('facts', ['returnNo'])])?.map((item) => item.type)).toEqual([
			'facts',
			'signature',
		]);
	});

	it('leaves a format that has everything alone, and a payslip’s tax rows as it ticked them', () => {
		expect(upgradeFormatBlocks('revisionLetter', ourBlocks('revisionLetter'))).toBeNull();
		expect(upgradeFormatBlocks('returnNote', ourBlocks('returnNote'))).toBeNull();
		expect(upgradeFormatBlocks('payslip', [b('taxWorking', ['label', 'value', 'taxSlab'])])).toBeNull();
		// Another document's tax table (Form 16) has no row ticks to add.
		expect(upgradeFormatBlocks('form16', [b('taxWorking', ['label', 'value'])])).toBeNull();
	});
});
