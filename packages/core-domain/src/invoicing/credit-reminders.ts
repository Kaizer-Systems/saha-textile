import type { InvoiceReminder, OrderSettings, TaxInvoice } from '@saha-textile/contracts';

import { addDays, daysBetween } from '../purchasing/fiscal-year';
import { fromPaise, toPaise } from '../purchasing/money';

/**
 * Payment reminders for a tax invoice on credit, by email with the invoice attached (owner, 24 Dec 2026). They follow
 * the day the tax invoice was first sent to the buyer:
 *
 * 1. every `weeklyEveryDays` days counted from that first send, for as long as the day falls before the earliest
 *    "before the due day" reminder;
 * 2. `beforeDueDays` days before the due day (7, then 3), and on the due day;
 * 3. past the due day, every `overdueEveryDays` days (every other day) until nothing is due.
 *
 * An invoice never gets two messages on one day, and the first send is that day's message: a reminder that falls on
 * or before the day of the first send does not exist (with 7 credit days the "7 days before" reminder is the first
 * send itself). An invoice nobody has sent has no reminders. Credit days count from the invoice date.
 *
 * Pure: the API asks which reminder falls on a day, and what an invoice still has due. Every number is the store's
 * own setting (`OrderSettings.creditReminders`), never written here.
 */
export type ReminderPlan = Pick<
	OrderSettings['creditReminders'],
	'weeklyEveryDays' | 'beforeDueDays' | 'onDueDay' | 'overdueEveryDays'
>;

/** The day the money is due: the invoice's date plus the business's credit days of that day. */
export function invoiceDueOn(invoiceDate: string, creditDays: number): string {
	return addDays(invoiceDate, Math.max(0, creditDays));
}

/** The reminder that falls on a day: which one (`key` is what is claimed on the invoice) and the day it was due to go. */
export type ReminderDue = Pick<InvoiceReminder, 'key' | 'stage' | 'on'>;

/** The key of the first send of a tax invoice ("Send tax invoice"), which its reminders follow. */
export const FIRST_SEND_KEY = 'first';

/** The day a tax invoice was first sent to its buyer, as its own record says; null while nobody has sent it. */
export function firstSentOn(invoice: Pick<TaxInvoice, 'reminders'>): string | null {
	const first = invoice.reminders?.find((reminder) => reminder.key === FIRST_SEND_KEY);
	return first ? (first.sentOn ?? first.on) : null;
}

/** The "before the due day" numbers that count, largest first, each once. */
const beforeDays = (plan: ReminderPlan): number[] => [...new Set(plan.beforeDueDays)].sort((x, y) => y - x);

/**
 * The reminders that fall on the due day or before it, in order, for an invoice first sent on `sentOn` and due on
 * `dueOn`: the weekly ones, then the ones before the due day, then the due day's. Only days after the first send.
 */
function upToDue(dueOn: string, sentOn: string, plan: ReminderPlan): ReminderDue[] {
	const before = beforeDays(plan).map((days) => ({ days, on: addDays(dueOn, -days) }));
	// Weekly reminders stop where the named ones begin: the earliest "before" day, else the due day.
	const stop = before[0]?.on ?? dueOn;
	const out: ReminderDue[] = [];
	for (let n = 1; ; n += 1) {
		const on = addDays(sentOn, n * plan.weeklyEveryDays);
		if (on >= stop) break;
		out.push({ key: `weekly:${n}`, stage: 'weekly', on });
	}
	for (const row of before) if (row.on > sentOn) out.push({ key: `before:${row.days}`, stage: 'before', on: row.on });
	if (plan.onDueDay && dueOn > sentOn) out.push({ key: 'due', stage: 'due', on: dueOn });
	return out;
}

/** The overdue reminder numbered `n` (1 is the first after the due day). */
const overdue = (dueOn: string, n: number, plan: ReminderPlan): ReminderDue => ({
	key: `overdue:${n}`,
	stage: 'overdue',
	on: addDays(dueOn, n * plan.overdueEveryDays),
});

/**
 * The one reminder that falls on `today`, or null. Each reminder owns the days from its own day until the day before
 * the next one, so a server that was down on its day, or a message switched on a day late, still sends it;
 * `reminderToSend` leaves out one that has gone, and the claim keeps an invoice to one message a day.
 * `sentOn`: the day the tax invoice was first sent (null: none has gone, so no reminder falls).
 */
export function reminderOn(
	input: { dueOn: string; sentOn: string | null; today: string },
	plan: ReminderPlan,
): ReminderDue | null {
	const { dueOn, sentOn, today } = input;
	if (!sentOn || today <= sentOn) return null;
	if (today > dueOn) {
		const late = daysBetween(dueOn, today);
		const n = Math.floor(late / plan.overdueEveryDays);
		// The overdue reminders count from the due day; one that fell on or before the first send does not exist.
		if (n >= 1 && addDays(dueOn, n * plan.overdueEveryDays) > sentOn) return overdue(dueOn, n, plan);
	}
	// On or before the due day, or between it and the first overdue reminder: the latest one whose day has come.
	return (
		upToDue(dueOn, sentOn, plan)
			.filter((row) => row.on <= today)
			.at(-1) ?? null
	);
}

/**
 * The reminder to send today for an invoice, or null: the one that falls today (`reminderOn`), unless it has gone, or
 * another message about the invoice went on its day or since. That message stands in for it, as the first send does:
 * a reminder asked for by hand on the "3 days before" day is that day's reminder, and no second one follows the next
 * morning. `invoice.reminders` are the messages kept on the invoice.
 */
export function reminderToSend(
	invoice: Pick<TaxInvoice, 'reminders'>,
	input: { dueOn: string; today: string },
	plan: ReminderPlan,
): ReminderDue | null {
	const due = reminderOn({ ...input, sentOn: firstSentOn(invoice) }, plan);
	if (!due) return null;
	const stoodIn = invoice.reminders?.some((sent) => sent.key === due.key || (sent.sentOn ?? sent.on) >= due.on);
	return stoodIn ? null : due;
}

/**
 * The next days a reminder goes by itself after `today`, soonest first, at most `count`: what the order page's
 * Credit card says ("Next reminders by email: 28 Dec, 4 Jan and 11 Jan 2027"). None before the first send.
 */
export function nextReminders(
	input: { dueOn: string; sentOn: string | null; today: string },
	plan: ReminderPlan,
	count: number,
): string[] {
	const { dueOn, sentOn, today } = input;
	if (!sentOn) return [];
	const days = upToDue(dueOn, sentOn, plan)
		.map((row) => row.on)
		.filter((on) => on > today);
	const from = today > sentOn ? today : sentOn;
	for (let n = 1; days.length < count; n += 1) {
		const on = addDays(dueOn, n * plan.overdueEveryDays);
		if (on > from) days.push(on);
	}
	return days.slice(0, count);
}

/** "3 days", "1 day": how long until the due day, or since it. */
export function reminderDaysWords(dueOn: string, today: string): string {
	const apart = Math.abs(daysBetween(dueOn, today));
	return `${apart} ${apart === 1 ? 'day' : 'days'}`;
}

/**
 * What each issued tax invoice of an order still has due. The order money rule says what the order still owes
 * (`dueINR`) and what it is worth (`worthINR`); money received settles what is invoiced before what is not, and the
 * oldest invoice first. So what is due on the invoices is the order's due less whatever is not invoiced yet, and it
 * sits on the newest invoices. `invoices`: issued ones, oldest first.
 */
export function invoiceDues(input: {
	dueINR: number;
	worthINR: number;
	invoices: readonly Pick<TaxInvoice, 'id' | 'totalINR'>[];
}): Map<string, number> {
	const invoiced = input.invoices.reduce((sum, invoice) => sum + toPaise(invoice.totalINR), 0);
	const notInvoiced = Math.max(0, toPaise(input.worthINR) - invoiced);
	let left = Math.min(invoiced, Math.max(0, toPaise(input.dueINR) - notInvoiced));
	const dues = new Map<string, number>();
	for (const invoice of [...input.invoices].reverse()) {
		const due = Math.min(left, toPaise(invoice.totalINR));
		dues.set(invoice.id, fromPaise(due));
		left -= due;
	}
	return dues;
}
