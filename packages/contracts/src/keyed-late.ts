import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { DateLateKind } from './date-rules';
import { IsoDate } from './purchasing';

/**
 * Accounts › Keyed late (date rules, version 2): entries keyed more days after they happened than Settings › Date rules
 * allows for, for the accountant to look at once. Nothing on it is refused or changed.
 */

/** The list's chips: what is still to look at, that by kind, what was seen, and everything. */
export const KeyedLateChip = z.enum(['to_look_at', ...DateLateKind.options, 'seen', 'all']);
export type KeyedLateChip = z.infer<typeof KeyedLateChip>;

/** `undone`: reversed since, or its day was put right; it is nothing to look at any more. */
export const KeyedLateStatus = z.enum(['to_look_at', 'seen', 'undone']);
export type KeyedLateStatus = z.infer<typeof KeyedLateStatus>;

/** By the day it was keyed, in India; both ends included. */
export const KeyedLateQuery = z
	.object({
		from: IsoDate,
		to: IsoDate,
		chip: KeyedLateChip.default('to_look_at'),
		/** One location of those the person may see; null: all of them. */
		location: z.string().trim().max(80).nullable().default(null),
		/** A number, a name, or the person who keyed it. */
		search: z.string().trim().max(80).default(''),
		page: z.coerce.number().int().min(1).default(1),
		pageSize: z.coerce.number().int().min(1).max(100).default(30),
	})
	.refine((query) => query.from <= query.to, { message: 'period_backwards', path: ['from'] });
export type KeyedLateQuery = z.infer<typeof KeyedLateQuery>;

export const KeyedLateRow = z.object({
	/** The line of the audit log it stands on. */
	id: Id,
	kind: DateLateKind,
	/** What was keyed: the document's kind as the books name an entry's source, or a parcel's step. */
	what: z.string(),
	documentId: Id.nullable(),
	number: z.string(),
	/** Its entry in the books; null for what posts none. */
	voucherId: Id.nullable(),
	party: z.string().nullable(),
	amountINR: z.number().nullable(),
	/** The location's name; null: the record has none. */
	place: z.string().nullable(),
	keyedAt: IsoDateTime,
	happenedOn: IsoDate,
	daysLate: z.number().int().nonnegative(),
	by: z.string().nullable(),
	role: z.string().nullable(),
	/** The day the books took it on, only where that is another day. */
	booksOn: IsoDate.nullable(),
	reason: z.string().nullable(),
	/** A parcel that left before its invoice was made: the invoices, and the GST of its pieces on them. */
	beforeInvoice: z
		.object({ invoices: z.array(z.object({ number: z.string(), date: IsoDate })), taxINR: z.number() })
		.nullable(),
	status: KeyedLateStatus,
	seenBy: z.string().nullable(),
	seenAt: IsoDateTime.nullable(),
});
export type KeyedLateRow = z.infer<typeof KeyedLateRow>;

export const KeyedLateList = z.object({
	items: z.array(KeyedLateRow),
	total: z.number().int().nonnegative(),
	/** A kind counts what is still to look at; All counts the seen and the undone too. */
	counts: z.record(KeyedLateChip, z.number().int().nonnegative()),
});
export type KeyedLateList = z.infer<typeof KeyedLateList>;

/** What is still to look at, whenever it was keyed: the menu's number. */
export const KeyedLateWaiting = z.object({ count: z.number().int().nonnegative() });
export type KeyedLateWaiting = z.infer<typeof KeyedLateWaiting>;

/** Seen: one look for every line named. */
export const KeyedLateSeenWrite = z.object({ ids: z.array(Id).min(1).max(100) }).strict();
export type KeyedLateSeenWrite = z.infer<typeof KeyedLateSeenWrite>;

export const KeyedLateSeen = z.object({ marked: z.number().int().nonnegative() });
export type KeyedLateSeen = z.infer<typeof KeyedLateSeen>;
