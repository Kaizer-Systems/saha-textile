import type { CommissionEntry } from '@saha-textile/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { insightWeekId } from '../src/catalog/weekly-badges';
import { commissionFigures } from '../src/commission/index';
import { holdOverdue, oldestPieceDays } from '../src/purchasing/stock-rules';
import { runReport } from '../src/reports/report-engine';

/**
 * A stored time counts on its day in India, 5½ hours ahead of UTC: from 18:30 UTC to midnight that is the day after
 * the UTC one.
 */
describe('a time counts on its day in India', () => {
	afterEach(() => vi.useRealTimers());

	/** ₹30.48 of commission cut at a moment, in one person's figures for a payroll month. */
	const takenBack = (at: string, month: string): number => {
		const entry = {
			id: 'e1',
			kind: 'earned',
			amountINR: 0,
			earnedINR: 30.48,
			status: 'cancelled',
			saleDate: '2027-03-20',
			payDate: '2027-04-20',
			paidMonth: null,
			recovered: [],
			cuts: [{ at, by: null, amountINR: 30.48, creditNoteId: null, creditNoteNumber: null, reason: 'return' }],
		} as unknown as CommissionEntry;
		return commissionFigures([entry], month, new Set()).takenBackINR;
	};

	it('commission taken back belongs to the books year and month of its day', () => {
		// 23:59 on 31 March: the year that ends.
		expect(takenBack('2027-03-31T18:29:59.999Z', '2027-03')).toBe(30.48);
		expect(takenBack('2027-03-31T18:29:59.999Z', '2027-04')).toBe(0);
		// 00:00 and 05:29 on 1 April: the year that starts, never the one closed at midnight.
		for (const at of ['2027-03-31T18:30:00.000Z', '2027-03-31T23:59:59.999Z', '2027-04-01T00:00:00.000Z']) {
			expect(takenBack(at, '2027-03'), at).toBe(0);
			expect(takenBack(at, '2027-04'), at).toBe(30.48);
		}
		// A month's end within the year: cut at 01:00 on 1 June, it is not yet in May's figures.
		expect(takenBack('2027-05-31T19:30:00.000Z', '2027-05')).toBe(0);
		expect(takenBack('2027-05-31T19:30:00.000Z', '2027-06')).toBe(30.48);
	});

	it('a piece received at 01:00 is as old as one received later that day', () => {
		const age = (receivedAt: string) =>
			oldestPieceDays([{ id: 'l1', receivedAt, quantityRemaining: 1, unitCostINR: 100 } as never], '2026-12-26');
		expect(age('2026-12-15T18:29:59.999Z')).toBe(11);
		expect(age('2026-12-15T19:30:00.000Z')).toBe(10);
		expect(age('2026-12-16T09:00:00.000Z')).toBe(10);
	});

	it('a hold made at 01:00 is reminded of after the same number of days as one made later that day', () => {
		expect(holdOverdue('2026-12-15T18:29:59.999Z', '2026-12-26', 10)).toBe(true);
		expect(holdOverdue('2026-12-15T19:30:00.000Z', '2026-12-26', 10)).toBe(false);
		expect(holdOverdue('2026-12-16T09:00:00.000Z', '2026-12-26', 10)).toBe(false);
	});

	it('a report run at 02:00 on 1 April is about April', () => {
		const ran = (now: string) => {
			vi.useFakeTimers({ now: new Date(now) });
			const rows = ['2027-03-31', '2027-04-01'].map((date) => ({ date, document: date }));
			const table = runReport(
				'invoices',
				rows,
				{
					columns: ['document'],
					filters: [{ field: 'date', op: 'thisMonth', values: [] }],
					groupBy: [],
					totals: [],
					sort: null,
				} as never,
				10,
			);
			return table.rows.flat();
		};
		expect(ran('2027-03-31T18:29:59.999Z')).toEqual(['2027-03-31']);
		expect(ran('2027-03-31T20:30:00.000Z')).toEqual(['2027-04-01']);
	});

	it('the weekly job, run at 04:00 on Monday, names the week that starts', () => {
		// Sunday 27 December 23:59, then Monday 28 December 04:00 and 09:00.
		expect(insightWeekId(new Date('2026-12-27T18:29:59.999Z'))).toBe('insight_2026_w52');
		expect(insightWeekId(new Date('2026-12-27T22:30:00.000Z'))).toBe('insight_2026_w53');
		expect(insightWeekId(new Date('2026-12-28T03:30:00.000Z'))).toBe('insight_2026_w53');
		// 1 January 2027 is still in the week of Thursday 31 December; Monday 4 January starts week 1.
		expect(insightWeekId(new Date('2026-12-31T20:00:00.000Z'))).toBe('insight_2026_w53');
		expect(insightWeekId(new Date('2027-01-03T22:30:00.000Z'))).toBe('insight_2027_w01');
	});
});
