import { describe, expect, it } from 'vitest';

import { booksFactsOf, isBooksOpening } from '../src/company/books-start';

const posted = (kind: string, sourceType: string | null, first: string, last = first) => ({
	kind,
	sourceType,
	first,
	last,
});

describe('what the books say about where they start', () => {
	it('knows the opening balances: an import, or an opening entry that is not one bank account’s own', () => {
		expect(isBooksOpening('journal', 'import')).toBe(true);
		expect(isBooksOpening('opening', null)).toBe(true);
		expect(isBooksOpening('opening', 'bankAccount')).toBe(false);
		expect(isBooksOpening('journal', null)).toBe(false);
	});

	it('takes the latest day of the opening balances and the earliest of everything else', () => {
		expect(
			booksFactsOf([
				posted('opening', null, '2026-03-30'),
				posted('journal', 'import', '2026-03-31'),
				posted('opening', 'conversion', '2026-03-29'),
				posted('sale', 'invoice', '2026-04-09', '2026-11-30'),
				posted('journal', null, '2026-04-05', '2026-06-30'),
				posted('payment', null, '2026-04-20'),
			]),
		).toEqual({ earliestEntryOn: '2026-04-05', openingBalancesOn: '2026-03-31' });
		expect(booksFactsOf([])).toEqual({ earliestEntryOn: null, openingBalancesOn: null });
	});

	it('counts a bank account’s own opening balance on the day after it', () => {
		expect(booksFactsOf([posted('opening', 'bankAccount', '2026-03-31')])).toEqual({
			earliestEntryOn: '2026-04-01',
			openingBalancesOn: null,
		});
	});
});
