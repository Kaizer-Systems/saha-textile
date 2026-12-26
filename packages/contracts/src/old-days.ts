import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { VoucherKind, YearMonth } from './ledger';
import { IsoDate } from './purchasing';

/**
 * What was saved before the date rules on a day they refuse (approved "Days to put right", 26 December 2026). Each entry
 * is undone and entered again on its own page; one in a month whose GST return is filed is signed off with a reason.
 * Nothing is changed by the list itself.
 */

/** An entry of the books by the kind of its voucher, or a paper with a day of its own that is judged by itself. */
export const OldDayKind = z.enum([...VoucherKind.options, 'purchase', 'expense', 'tdsChallan', 'gstFiling']);
export type OldDayKind = z.infer<typeof OldDayKind>;

/**
 * What is wrong with the day: there is none such (`no_such_day`; `goods_no_such_day` for the day goods came), it is
 * before the books start or after today (`bill_after_today` for the day on a supplier's bill), a challan pays a month
 * there isn't, or a return was marked filed before its period had ended.
 */
export const OldDayWhy = z.enum([
	'no_such_day',
	'goods_no_such_day',
	'before_books',
	'after_today',
	'bill_after_today',
	'no_such_month',
	'before_period_end',
]);
export type OldDayWhy = z.infer<typeof OldDayWhy>;

/** Why an entry that can't be undone is left as it is, who said so and when. It stays with the entry. */
export const OldDaySignOff = z.object({
	/** The row it signs: `<kind>:<the entry's id>`. An entry is signed off once. */
	id: z.string().min(1),
	kind: OldDayKind,
	recordId: z.string().min(1),
	/** What it signed, as the list showed it then. */
	number: z.string(),
	day: z.string(),
	why: OldDayWhy,
	reason: z.string(),
	by: Id.nullable().default(null),
	/** Kept as signed on purpose: the person's name that day. */
	byName: z.string().default(''),
	at: IsoDateTime,
});
export type OldDaySignOff = z.infer<typeof OldDaySignOff>;

export const OldDayRow = z.object({
	id: z.string(),
	kind: OldDayKind,
	/** The entry's own id; for a return marked filed, its GST registration, type and month. */
	recordId: z.string(),
	number: z.string(),
	/** The day as it was saved, real or not; for a challan of a month there isn't, that month. */
	day: z.string(),
	why: OldDayWhy,
	/** The first day of the books, when the day is before it. */
	booksStartOn: IsoDate.nullable(),
	/** The month whose GST return is filed, or the period a return was marked filed before the end of. */
	month: YearMonth.nullable(),
	/** Null for what has no amount (a return marked filed). */
	amountPaise: z.number().int().nullable(),
	/** It can't be undone, because the GST return of its month is filed: it is signed off instead. */
	signOff: z.boolean(),
	signed: z.object({ by: z.string(), on: IsoDate, reason: z.string() }).nullable(),
});
export type OldDayRow = z.infer<typeof OldDayRow>;

export const OldDaySignOffWrite = z.object({
	/** The row's id, as the list gave it. */
	id: z.string().trim().min(3).max(200),
	reason: z.string().trim().min(3).max(500),
});
export type OldDaySignOffWrite = z.infer<typeof OldDaySignOffWrite>;
