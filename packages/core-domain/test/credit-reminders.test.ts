import type { InvoiceReminder } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	FIRST_SEND_KEY,
	firstSentOn,
	invoiceDueOn,
	invoiceDues,
	nextReminders,
	reminderDaysWords,
	reminderOn,
	type ReminderPlan,
	reminderToSend,
} from '../src/invoicing/credit-reminders';
import { addDays } from '../src/purchasing/fiscal-year';

/**
 * Payment reminders for a tax invoice on credit (owner, 24 Dec 2026): the days they fall on, counted from the day the
 * tax invoice was first sent, and the money still due on each invoice of an order.
 */
const plan: ReminderPlan = { weeklyEveryDays: 7, beforeDueDays: [7, 3], onDueDay: true, overdueEveryDays: 2 };
const DAY0 = '2027-01-01';
const day = (n: number) => addDays(DAY0, n);
/** The days, counted from day 0, on which a reminder first falls, up to `until`, for an invoice due on day `credit`. */
function schedule(credit: number, sent: number, until: number, with_: ReminderPlan = plan): [number, string][] {
	const seen = new Set<string>();
	const out: [number, string][] = [];
	for (let n = 0; n <= until; n += 1) {
		const due = reminderOn({ dueOn: day(credit), sentOn: day(sent), today: day(n) }, with_);
		if (!due || seen.has(due.key)) continue;
		seen.add(due.key);
		// A reminder first falls on its own day.
		expect(due.on).toBe(day(n));
		out.push([n, due.key]);
	}
	return out;
}

describe('the due day and the reminder days', () => {
	it('counts credit days from the invoice date: 22 December plus 30 days is 21 January', () => {
		expect(invoiceDueOn('2026-12-22', 30)).toBe('2027-01-21');
		expect(invoiceDueOn('2026-12-22', 0)).toBe('2026-12-22');
		expect(invoiceDueOn('2026-12-22', -5)).toBe('2026-12-22');
	});

	it('follows the owner’s schedule for 30, 10, 7, 45 and 3 credit days (first send on the invoice day)', () => {
		expect(schedule(30, 0, 34)).toEqual([
			[7, 'weekly:1'],
			[14, 'weekly:2'],
			[21, 'weekly:3'],
			[23, 'before:7'],
			[27, 'before:3'],
			[30, 'due'],
			[32, 'overdue:1'],
			[34, 'overdue:2'],
		]);
		expect(schedule(10, 0, 14)).toEqual([
			[3, 'before:7'],
			[7, 'before:3'],
			[10, 'due'],
			[12, 'overdue:1'],
			[14, 'overdue:2'],
		]);
		// 7 credit days: the first send IS the "7 days before" day, so that reminder does not exist.
		expect(schedule(7, 0, 11)).toEqual([
			[4, 'before:3'],
			[7, 'due'],
			[9, 'overdue:1'],
			[11, 'overdue:2'],
		]);
		expect(schedule(45, 0, 47)).toEqual([
			[7, 'weekly:1'],
			[14, 'weekly:2'],
			[21, 'weekly:3'],
			[28, 'weekly:4'],
			[35, 'weekly:5'],
			[38, 'before:7'],
			[42, 'before:3'],
			[45, 'due'],
			[47, 'overdue:1'],
		]);
		// 3 credit days: no "7 before" day, and "3 before" is the first send.
		expect(schedule(3, 0, 7)).toEqual([
			[3, 'due'],
			[5, 'overdue:1'],
			[7, 'overdue:2'],
		]);
	});

	it('counts the weekly days from a late first send, and never sends on or before that day', () => {
		// Sent on day 20 of 30: the next weekly day (27) is not before day 23, so none; then 23, 27, 30.
		expect(schedule(30, 20, 32)).toEqual([
			[23, 'before:7'],
			[27, 'before:3'],
			[30, 'due'],
			[32, 'overdue:1'],
		]);
		// Sent on the due day itself: the due-day reminder is that send; the overdue ones follow.
		expect(schedule(30, 30, 34)).toEqual([
			[32, 'overdue:1'],
			[34, 'overdue:2'],
		]);
		// Sent after the due day (day 33): the overdue days still count from the due day; the next one is day 34.
		expect(schedule(30, 33, 36)).toEqual([
			[34, 'overdue:2'],
			[36, 'overdue:3'],
		]);
		for (const n of [0, 10, 20])
			expect(reminderOn({ dueOn: day(30), sentOn: day(20), today: day(n) }, plan)).toBeNull();
	});

	it('gives an invoice nobody has sent no reminder at all', () => {
		for (const n of [0, 7, 23, 30, 32])
			expect(reminderOn({ dueOn: day(30), sentOn: null, today: day(n) }, plan)).toBeNull();
		expect(nextReminders({ dueOn: day(30), sentOn: null, today: day(5) }, plan, 3)).toEqual([]);
	});

	it('lets a reminder that was missed on its day still go until the next one falls', () => {
		const on = (n: number) => reminderOn({ dueOn: day(30), sentOn: day(0), today: day(n) }, plan);
		expect([on(21)?.key, on(22)?.key]).toEqual(['weekly:3', 'weekly:3']);
		expect([on(24)?.key, on(26)?.key]).toEqual(['before:7', 'before:7']);
		expect([on(28)?.key, on(29)?.key]).toEqual(['before:3', 'before:3']);
		expect([on(31)?.key, on(33)?.key]).toEqual(['due', 'overdue:1']);
	});

	it('sends one reminder for a day: a message that went on its day or since stands in for it', () => {
		const at = '2027-01-02T04:00:00.000Z';
		const went = (key: string, stage: InvoiceReminder['stage'], n: number): InvoiceReminder => ({
			key,
			stage,
			on: day(n),
			sentOn: day(n),
			at,
			by: null,
		});
		const first = went(FIRST_SEND_KEY, 'first', 0);
		const send = (n: number, ...sent: InvoiceReminder[]) =>
			reminderToSend({ reminders: [first, ...sent] }, { dueOn: day(30), today: day(n) }, plan)?.key ?? null;
		expect(send(27)).toBe('before:3');
		// Gone already: not again on the days it owns.
		expect(send(28, went('before:3', 'before', 27))).toBeNull();
		// One asked for by hand, or the invoice sent again, on the reminder's own day or after it: that was the reminder.
		expect(send(28, went(`asked:${day(27)}`, 'asked', 27))).toBeNull();
		expect(send(28, went(`again:${day(27)}`, 'again', 27))).toBeNull();
		expect(send(29, went(`asked:${day(28)}`, 'asked', 28))).toBeNull();
		// The day before is another day: the reminder still goes, and so does the next one.
		expect(send(27, went(`asked:${day(26)}`, 'asked', 26))).toBe('before:3');
		expect(send(30, went(`asked:${day(27)}`, 'asked', 27))).toBe('due');
		// Past the due day every other day, whatever went before.
		expect(send(32, went('due', 'due', 30))).toBe('overdue:1');
		expect(send(33, went('overdue:1', 'overdue', 32))).toBeNull();
		// Nobody has sent the invoice: no reminder, even when one was asked for once.
		expect(
			reminderToSend(
				{ reminders: [went(`asked:${day(1)}`, 'asked', 1)] },
				{ dueOn: day(30), today: day(27) },
				plan,
			),
		).toBeNull();
		expect(reminderToSend({}, { dueOn: day(30), today: day(27) }, plan)).toBeNull();
	});

	it('reads every number from the plan', () => {
		const other: ReminderPlan = { weeklyEveryDays: 10, beforeDueDays: [5], onDueDay: false, overdueEveryDays: 3 };
		expect(schedule(30, 0, 36, other)).toEqual([
			[10, 'weekly:1'],
			[20, 'weekly:2'],
			[25, 'before:5'],
			[33, 'overdue:1'],
			[36, 'overdue:2'],
		]);
		// No named day at all: weekly until the due day, then the overdue ones.
		const bare: ReminderPlan = { weeklyEveryDays: 7, beforeDueDays: [], onDueDay: false, overdueEveryDays: 2 };
		expect(schedule(15, 0, 17, bare)).toEqual([
			[7, 'weekly:1'],
			[14, 'weekly:2'],
			[17, 'overdue:1'],
		]);
	});

	it('says the next days a reminder goes, soonest first', () => {
		const next = (n: number) =>
			nextReminders({ dueOn: day(30), sentOn: day(0), today: day(n) }, plan, 3).map(
				(d) => Number(d.slice(8)) - 1,
			);
		expect(next(0)).toEqual([7, 14, 21]);
		expect(next(21)).toEqual([23, 27, 30]);
		expect(nextReminders({ dueOn: day(30), sentOn: day(0), today: day(29) }, plan, 3)).toEqual([
			day(30),
			day(32),
			day(34),
		]);
		expect(nextReminders({ dueOn: day(30), sentOn: day(0), today: day(40) }, plan, 2)).toEqual([day(42), day(44)]);
	});

	it('reads the first send from the invoice’s own record', () => {
		expect(firstSentOn({})).toBeNull();
		expect(firstSentOn({ reminders: [] })).toBeNull();
		const at = '2027-01-02T04:00:00.000Z';
		expect(
			firstSentOn({
				reminders: [
					{ key: 'asked:2027-01-01', stage: 'asked', on: '2027-01-01', at, by: null },
					{ key: FIRST_SEND_KEY, stage: 'first', on: '2027-01-02', sentOn: '2027-01-02', at, by: 'u1' },
				],
			}),
		).toBe('2027-01-02');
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
