import { describe, expect, it } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';

import { leafBooksText, leafReturnText, type LeafSold } from './leaf-words';

/** The leaf of the approved pictures: HB/0041 of 28 November 2026, entered on 14 December. */
const sold = (plan: Partial<LeafSold['plan']> = {}): LeafSold => ({
	day: '2026-11-28',
	plan: {
		number: 'HB/0041',
		booksOn: '2026-12-01',
		why: 'gst_filed',
		laterReturn: { month: '2026-12', filedOn: '2026-12-11' },
		repeat: null,
		...plan,
	},
});
const saying = (lang: 'en' | 'bn') => {
	const words = shippedWords(lang, /^cp_/);
	return (key: string, params: Record<string, string> = {}) =>
		(words[key] ?? key).replace(/{{(\w+)}}/g, (_all, name: string) => params[name] ?? `{{${name}}}`);
};
const en = saying('en');
const bn = saying('bn');

describe('where a leaf of a paper book goes, in words', () => {
	it('names the books’ day and why it is not the leaf’s own', () => {
		expect(leafBooksText(sold(), en)).toBe(
			"1 Dec 2026, because November's GST return is filed. The entry still says sold on 28 Nov 2026.",
		);
		expect(leafBooksText(sold({ why: 'month_locked' }), en)).toContain('because November is locked.');
		expect(leafBooksText(sold({ why: 'month_closed' }), en)).toContain('because November is closed for staff.');
		for (const why of ['gst_filed', 'month_locked', 'month_closed'] as const)
			expect(leafBooksText(sold({ why }), bn)).not.toMatch(/{{|cp_/);
	});

	it('says nothing of the books when they take the leaf on its own day, or on no day yet', () => {
		expect(leafBooksText(sold({ booksOn: '2026-11-28', why: null }), en)).toBeNull();
		expect(leafBooksText(sold({ booksOn: null }), en)).toBeNull();
	});

	it('names the return that takes the leaf, and the one it is too late for', () => {
		expect(leafReturnText(sold(), en)).toBe(
			"December's GSTR-1, as a missed invoice of 28 Nov 2026. November's was filed on 11 Dec 2026.",
		);
		// Approved here, not marked filed yet: there is no filing day to name.
		expect(leafReturnText(sold({ laterReturn: { month: '2026-12', filedOn: null } }), en)).toBe(
			"December's GSTR-1, as a missed invoice of 28 Nov 2026. November's is approved already.",
		);
		expect(leafReturnText(sold({ laterReturn: { month: null, filedOn: '2026-12-11' } }), en)).toBe(
			'none, because the time to add it to one is over. Tell your accountant.',
		);
		expect(leafReturnText(sold({ laterReturn: null }), en)).toBeNull();
		for (const laterReturn of [
			{ month: '2026-12', filedOn: '2026-12-11' },
			{ month: '2026-12', filedOn: null },
			{ month: null, filedOn: null },
		])
			expect(leafReturnText(sold({ laterReturn }), bn)).not.toMatch(/{{|cp_/);
	});
});
