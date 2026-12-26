import { describe, expect, it } from 'vitest';

import {
	advanceUndone,
	oldestOpenAdvanceDay,
	paidOverAdvanceId,
	shortageAdvanceId,
	voucherSourceRule,
	wasGiven,
} from '../src';

/** An advance given by mistake is undone: what the person owes then, worked by hand. */

const advance = (rupees: number, createdAt: string, perMonth?: { setINR: number; beforeINR: number }) => ({
	amountPaise: rupees * 100,
	createdAt,
	...(perMonth ? { perMonth } : {}),
});
const NOVEMBER = advance(12_000, '2026-11-05T06:00:00.000Z', { setINR: 2_000, beforeINR: 0 });
const DECEMBER = advance(5_000, '2026-12-05T06:00:00.000Z', { setINR: 1_000, beforeINR: 2_000 });
const person = (advanceDueINR: number, advancePerMonthINR: number, repayInCashINR = 0) => ({
	advanceDueINR,
	advancePerMonthINR,
	repayInCashINR,
});

describe('the oldest advance still owed', () => {
	const given = (givenOn: string, rupees: number, undone?: true) => ({
		givenOn,
		amountPaise: rupees * 100,
		...(undone ? { undone: { reason: 'Typed twice' } as never } : {}),
	});
	/** ₹12,000 on 5 November and ₹5,000 on 5 December: ₹17,000 owed until some of it comes back. */
	const TWO = [given('2026-11-05', 12_000), given('2026-12-05', 5_000)];

	it.each([
		['all of it: November’s', 17_000, '2026-11-05'],
		['₹12,000 has come back, so only December’s is left', 5_000, '2026-12-05'],
		['a rupee less has come back: November’s is still open', 5_001, '2026-11-05'],
		['part of December’s has come back too', 1_000, '2026-12-05'],
		['nothing is owed', 0, null],
		['more is owed than the two: it began before any advance on file', 17_001, null],
	])('%s', (_, owed, day) => {
		expect(oldestOpenAdvanceDay(TWO, owed * 100)).toBe(day);
		expect(oldestOpenAdvanceDay([...TWO].reverse(), owed * 100)).toBe(day);
	});

	it('leaves out one that was undone, and has no day without advances', () => {
		expect(oldestOpenAdvanceDay([given('2026-10-01', 9_000, true), ...TWO], 1_700_000)).toBe('2026-11-05');
		expect(oldestOpenAdvanceDay([given('2026-12-20', 9_000, true), ...TWO], 500_000)).toBe('2026-12-05');
		expect(oldestOpenAdvanceDay([], 500_000)).toBeNull();
	});
});

describe('undoing a staff advance', () => {
	it('leaves nothing owed, and the monthly amount as it was before', () => {
		expect(advanceUndone({ advance: NOVEMBER, others: [], person: person(12_000, 2_000) })).toEqual({
			advanceDueINR: 0,
			advancePerMonthINR: 0,
			takenBackPaise: 0,
		});
	});

	it('says how much has been taken back already, whole advance or part', () => {
		// ₹12,000 less ₹2,000 of one payroll: ₹10,000 due, ₹2,000 already back.
		expect(advanceUndone({ advance: NOVEMBER, others: [], person: person(10_000, 2_000) }).takenBackPaise).toBe(
			200_000,
		);
		expect(advanceUndone({ advance: NOVEMBER, others: [], person: person(0, 2_000) }).takenBackPaise).toBe(
			1_200_000,
		);
	});

	it('of two advances undoes one: the last gives the monthly amount back, the first leaves it', () => {
		// ₹12,000 and ₹5,000 = ₹17,000. Without December's: ₹12,000, ₹2,000 a month again.
		expect(advanceUndone({ advance: DECEMBER, others: [NOVEMBER], person: person(17_000, 1_000) })).toEqual({
			advanceDueINR: 12_000,
			advancePerMonthINR: 2_000,
			takenBackPaise: 0,
		});
		// Without November's: ₹5,000 at the ₹1,000 a month December's set.
		expect(advanceUndone({ advance: NOVEMBER, others: [DECEMBER], person: person(17_000, 1_000) })).toEqual({
			advanceDueINR: 5_000,
			advancePerMonthINR: 1_000,
			takenBackPaise: 0,
		});
		// ₹2,000 taken by a payroll came off the two together: ₹15,000 due still holds the whole ₹12,000.
		expect(advanceUndone({ advance: NOVEMBER, others: [DECEMBER], person: person(15_000, 1_000) })).toEqual({
			advanceDueINR: 3_000,
			advancePerMonthINR: 1_000,
			takenBackPaise: 0,
		});
	});

	it('leaves a monthly amount somebody changed since, and one of an advance that never kept it', () => {
		expect(advanceUndone({ advance: NOVEMBER, others: [], person: person(12_000, 2_500) }).advancePerMonthINR).toBe(
			2_500,
		);
		const older = advance(12_000, '2026-11-05T06:00:00.000Z');
		expect(advanceUndone({ advance: older, others: [], person: person(12_000, 2_000) }).advancePerMonthINR).toBe(
			2_000,
		);
	});

	it('never lets money to be repaid in cash pay for the advance', () => {
		// ₹12,000 of the advance and ₹500 of a cash shortage repaid in cash.
		expect(advanceUndone({ advance: NOVEMBER, others: [], person: person(12_500, 2_000, 500) })).toEqual({
			advanceDueINR: 500,
			advancePerMonthINR: 0,
			takenBackPaise: 0,
		});
		expect(
			advanceUndone({ advance: NOVEMBER, others: [], person: person(12_000, 2_000, 500) }).takenBackPaise,
		).toBe(50_000);
	});

	it('is only for an advance given, and its entry only through it', () => {
		expect(wasGiven({ id: 'adv_1' })).toBe(true);
		expect(wasGiven({ id: paidOverAdvanceId('2026-11', 'emp_1') })).toBe(false);
		expect(wasGiven({ id: shortageAdvanceId('sheet_1') })).toBe(false);
		expect(voucherSourceRule('payrollAdvance')).toEqual({ part: 'payroll', undo: 'document', way: 'undo' });
	});
});
