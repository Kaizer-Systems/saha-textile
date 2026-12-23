import { describe, expect, it } from 'vitest';

import {
	invoiceDueOn,
	invoiceDues,
	reminderDates,
	reminderDaysWords,
	reminderOn,
	type ReminderDays,
} from '../src/invoicing/credit-reminders';

/**
 * Payment reminders for a tax invoice on credit (Order to Invoice brief, picture 18): the days they fall on, and the
 * money still due on each invoice of an order.
 */
const days: ReminderDays = { daysBefore: 3, daysAfter: 7, repeatEveryDays: 7 };

describe('the due day and the reminder days', () => {
	it('counts credit days from the invoice date: 22 December plus 30 days is 21 January', () => {
		expect(invoiceDueOn('2026-12-22', 30)).toBe('2027-01-21');
		expect(invoiceDueOn('2026-12-22', 0)).toBe('2026-12-22');
		expect(invoiceDueOn('2026-12-22', -5)).toBe('2026-12-22');
	});

	it('says the picture’s line: 18 Jan, 21 Jan and 28 Jan 2027, then every 7 days', () => {
		expect(reminderDates('2027-01-21', days)).toEqual({
			before: '2027-01-18',
			due: '2027-01-21',
			after: '2027-01-28',
			everyDays: 7,
		});
		expect(reminderDates('2027-01-21', { ...days, daysBefore: 0 }).before).toBeNull();
	});

	it('gives each day at most one reminder, and each reminder its own key', () => {
		const table: [string, string | null, string | null][] = [
			['2027-01-17', null, null],
			['2027-01-18', 'before', '2027-01-18'],
			['2027-01-19', 'before', '2027-01-18'],
			['2027-01-20', 'before', '2027-01-18'],
			['2027-01-21', 'due', '2027-01-21'],
			['2027-01-22', null, null],
			['2027-01-27', null, null],
			['2027-01-28', 'overdue:0', '2027-01-28'],
			['2027-02-03', 'overdue:0', '2027-01-28'],
			['2027-02-04', 'overdue:1', '2027-02-04'],
			['2027-02-11', 'overdue:2', '2027-02-11'],
		];
		for (const [today, key, on] of table) {
			const due = reminderOn('2027-01-21', today, days);
			expect([today, due?.key ?? null, due?.on ?? null]).toEqual([today, key, on]);
		}
	});

	it('follows the store’s own days, and sends none before when that is set to 0', () => {
		const own: ReminderDays = { daysBefore: 0, daysAfter: 2, repeatEveryDays: 3 };
		expect(reminderOn('2027-01-21', '2027-01-20', own)).toBeNull();
		expect(reminderOn('2027-01-21', '2027-01-21', own)?.key).toBe('due');
		expect(reminderOn('2027-01-21', '2027-01-22', own)).toBeNull();
		expect(reminderOn('2027-01-21', '2027-01-23', own)?.key).toBe('overdue:0');
		expect(reminderOn('2027-01-21', '2027-01-26', own)).toMatchObject({ key: 'overdue:1', stage: 'overdue' });
	});

	it('words the days until or since the due day', () => {
		expect(reminderDaysWords('2027-01-21', '2027-01-18')).toBe('3 days');
		expect(reminderDaysWords('2027-01-21', '2027-01-22')).toBe('1 day');
		expect(reminderDaysWords('2027-01-21', '2027-01-21')).toBe('0 days');
	});
});

describe('what is still due on each tax invoice of an order', () => {
	const one = [{ id: 'a', totalINR: 11_548 }];
	const two = [
		{ id: 'a', totalINR: 2_100 },
		{ id: 'b', totalINR: 1_800 },
	];
	const dues = (dueINR: number, worthINR: number, invoices: typeof two) =>
		Object.fromEntries(invoiceDues({ dueINR, worthINR, invoices }));

	it('one invoice on credit: all of it until money comes, then what is left, then nothing', () => {
		expect(dues(11_548, 11_548, one)).toEqual({ a: 11_548 });
		expect(dues(6_548, 11_548, one)).toEqual({ a: 6_548 });
		expect(dues(0, 11_548, one)).toEqual({ a: 0 });
	});

	it('two invoices: money received settles the oldest first', () => {
		expect(dues(3_900, 3_900, two)).toEqual({ a: 2_100, b: 1_800 });
		expect(dues(2_900, 3_900, two)).toEqual({ a: 1_100, b: 1_800 });
		expect(dues(1_800, 3_900, two)).toEqual({ a: 0, b: 1_800 });
		expect(dues(500, 3_900, two)).toEqual({ a: 0, b: 500 });
		expect(dues(0, 3_900, two)).toEqual({ a: 0, b: 0 });
	});

	it('pieces not invoiced yet take the order’s due first: money received settles what is invoiced', () => {
		// Worth ₹3,900, only the first place invoiced (₹2,100). Nothing paid: all of the invoice is due.
		expect(dues(3_900, 3_900, [two[0]!])).toEqual({ a: 2_100 });
		// ₹2,100 paid: it settles the invoice; the ₹1,800 still due is for the pieces not invoiced yet.
		expect(dues(1_800, 3_900, [two[0]!])).toEqual({ a: 0 });
		// ₹1,000 paid: ₹1,100 of the invoice is still due.
		expect(dues(2_900, 3_900, [two[0]!])).toEqual({ a: 1_100 });
	});

	it('never says more is due on an invoice than the invoice, nor less than nothing', () => {
		// A credit note lowered the order's worth below its invoices: the due is all on the invoices.
		expect(dues(1_500, 1_500, one)).toEqual({ a: 1_500 });
		expect(dues(20_000, 11_548, one)).toEqual({ a: 11_548 });
		expect(dues(-5, 11_548, one)).toEqual({ a: 0 });
		expect(dues(100.5, 100.5, [{ id: 'p', totalINR: 100.5 }])).toEqual({ p: 100.5 });
	});
});
