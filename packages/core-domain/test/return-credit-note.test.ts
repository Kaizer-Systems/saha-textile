import { describe, expect, it } from 'vitest';

import { creditNoteShare, returnCreditNoteKey } from '../src/purchasing/return-credit-note';

/**
 * Money arithmetic: one supplier credit note settling several purchase returns. Each return keeps its own share, and the
 * shares of all of them never come to more than the note's total, whatever order they are taken in. Amounts in paise.
 */
describe('a return’s share of a supplier’s credit note', () => {
	const ok = (total: number, used: number) => ({ ok: true, totalPaise: total, usedPaise: used });
	const no = (problem: string, total: number, left: number) => ({
		ok: false,
		problem,
		totalPaise: total,
		leftPaise: left,
	});
	/** Name, total typed, total kept, already used, this share, what comes of it. */
	const cases: Array<[string, number | null, number | null, number, number, object]> = [
		['first share, total typed', 1_000_000, null, 0, 600_000, ok(1_000_000, 600_000)],
		['first share, no total: the note is for it alone', null, null, 0, 600_000, ok(600_000, 600_000)],
		['second share up to the last paisa', null, 1_000_000, 600_000, 400_000, ok(1_000_000, 1_000_000)],
		['one paisa too much', null, 1_000_000, 600_000, 400_001, no('credit_note_over_total', 1_000_000, 400_000)],
		['a used-up note', null, 1_000_000, 1_000_000, 1, no('credit_note_over_total', 1_000_000, 0)],
		['first share above its total', 500_000, null, 0, 500_001, no('credit_note_over_total', 500_000, 500_000)],
		['a higher total corrects a slip', 1_500_000, 1_000_000, 1_000_000, 500_000, ok(1_500_000, 1_500_000)],
		['a lower total that covers what is used', 900_000, 1_000_000, 600_000, 300_000, ok(900_000, 900_000)],
		['a total below what is used', 599_999, 1_000_000, 600_000, 1, no('credit_note_below_used', 599_999, 0)],
		[
			'shares from before a total was kept',
			1_000_000,
			null,
			700_000,
			400_000,
			no('credit_note_over_total', 1_000_000, 300_000),
		],
		['the same, no total typed', null, null, 700_000, 400_000, ok(1_100_000, 1_100_000)],
	];
	it.each(cases)('%s', (_name, statedPaise, keptPaise, usedPaise, sharePaise, then) => {
		expect(creditNoteShare({ statedPaise, keptPaise, usedPaise, sharePaise })).toEqual(then);
	});

	it('never goes over the total, however ₹10,000 is shared out', () => {
		let used = 0;
		for (const share of [333_333, 333_333, 333_333, 2, 1, 5]) {
			const got = creditNoteShare({
				statedPaise: null,
				keptPaise: 1_000_000,
				usedPaise: used,
				sharePaise: share,
			});
			if (got.ok) used = got.usedPaise;
			expect(used).toBeLessThanOrEqual(1_000_000);
		}
		expect(used).toBe(1_000_000);
	});

	it('knows one note by its supplier, its number however typed, and the year of its own date', () => {
		const years = { gstYears: [], booksStartMonth: 4 };
		const key = (supplierId: string, number: string, date: string) =>
			returnCreditNoteKey({ supplierId, number, date }, years);
		expect(key('sup_1', 'CN-5', '2026-12-01')).toBe(key('sup_1', ' cn/5 ', '2027-03-31'));
		expect(key('sup_1', 'CN-5', '2026-12-01')).not.toBe(key('sup_1', 'CN-5', '2027-04-01'));
		expect(key('sup_1', 'CN-5', '2026-12-01')).not.toBe(key('sup_2', 'CN-5', '2026-12-01'));
		expect(key('sup_1', ' - ', '2026-12-01')).toBeNull();
	});
});
