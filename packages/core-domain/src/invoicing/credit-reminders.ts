import type { InvoiceReminder, OrderSettings, TaxInvoice } from '@saha-textile/contracts';

import { addDays, daysBetween } from '../purchasing/fiscal-year';
import { fromPaise, toPaise } from '../purchasing/money';

/**
 * Payment reminders for a tax invoice on credit (Order to Invoice brief, picture 18, approved 22 Dec 2026): "by email 3
 * days before, on the day, 7 days after, then every 7 days until it is paid. You can change the days." Credit days count
 * from the invoice date. Pure: the API asks which reminder falls on a day, and what an invoice still has due.
 *
 * The days are the store's own setting (`OrderSettings.creditReminders`), never written here.
 */
export type ReminderDays = Pick<OrderSettings['creditReminders'], 'daysBefore' | 'daysAfter' | 'repeatEveryDays'>;

/** The day the money is due: the invoice's date plus the business's credit days of that day. */
export function invoiceDueOn(invoiceDate: string, creditDays: number): string {
	return addDays(invoiceDate, Math.max(0, creditDays));
}

/** The reminder that falls on a day: which one (`key` is what is claimed on the invoice) and the day it was due to go. */
export type ReminderDue = Pick<InvoiceReminder, 'key' | 'stage' | 'on'>;

/**
 * The one reminder that falls on `today` for an invoice due on `dueOn`, or null.
 *
 * - Before: once, from `daysBefore` days before the due day until the day before it. Its window is those days, not
 *   one day, so a server that was down on the first of them, or a message switched on a day late, still sends it.
 * - On the day: the due day itself.
 * - Overdue: `daysAfter` days after, then every `repeatEveryDays`: each one owns the days until the next.
 * Between the due day and the first overdue reminder there is none.
 */
export function reminderOn(dueOn: string, today: string, days: ReminderDays): ReminderDue | null {
	const late = daysBetween(dueOn, today);
	if (late === 0) return { key: 'due', stage: 'due', on: dueOn };
	if (late < 0)
		return days.daysBefore > 0 && -late <= days.daysBefore
			? { key: 'before', stage: 'before', on: addDays(dueOn, -days.daysBefore) }
			: null;
	if (late < days.daysAfter) return null;
	const round = Math.floor((late - days.daysAfter) / days.repeatEveryDays);
	return {
		key: `overdue:${round}`,
		stage: 'overdue',
		on: addDays(dueOn, days.daysAfter + round * days.repeatEveryDays),
	};
}

/** The first three reminder days as the order page says them: "18 Jan, 21 Jan and 28 Jan 2027, then every 7 days". */
export function reminderDates(
	dueOn: string,
	days: ReminderDays,
): { before: string | null; due: string; after: string; everyDays: number } {
	return {
		before: days.daysBefore > 0 ? addDays(dueOn, -days.daysBefore) : null,
		due: dueOn,
		after: addDays(dueOn, days.daysAfter),
		everyDays: days.repeatEveryDays,
	};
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
