import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * Paper invoice books (date rules, version 2, approved 26 Dec 2026, pictures 1, 2 and 5): the numbered books a shop
 * writes its sales in by hand while the system is down. Each book is a number series of its own (CGST rule 46(b)), so
 * the system's own series never jump, and every leaf is accounted for: entered as a tax invoice, or marked cancelled
 * with a reason. A leaf that is neither, while a later one is, is missing.
 */

/** A leaf as printed: digits only, with its zeros. */
export const LeafDigits = z
	.string()
	.trim()
	.regex(/^\d{1,8}$/, { message: 'leaf_digits' });

export const PaperBookWrite = z.object({
	/** The shop whose name, address and GSTIN are printed on the book: it decides the GST registration. */
	locationId: Id,
	/** As printed before the leaf's digits, with its slash or dash (`HB/`). Rule 46(b): letters, digits, `/` and `-`. */
	prefix: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z][A-Z0-9/-]{0,14}$/, { message: 'prefix_shape' }),
	first: LeafDigits,
	last: LeafDigits,
	/** The revision of the book being edited, as the editor read it; null for a new book. */
	revision: z.number().int().nonnegative().nullable().default(null),
});
export type PaperBookWrite = z.infer<typeof PaperBookWrite>;

export const PaperBook = z.object({
	id: Id,
	locationId: Id,
	/**
	 * The registration whose GSTIN is printed on the book. Copied value, kept as printed on purpose: a shop that later
	 * moves under another registration does not change the paper, and its next book is set up anew.
	 */
	gstRegistrationId: Id,
	prefix: z.string().min(1),
	firstLeaf: z.number().int().positive(),
	lastLeaf: z.number().int().positive(),
	/** How many digits a leaf is printed with, zeros included. */
	digits: z.number().int().min(1).max(8),
	/** A leaf has been entered or cancelled: from then on the numbers can't be changed. */
	started: z.boolean(),
	revision: z.number().int().nonnegative(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable(),
});
export type PaperBook = z.infer<typeof PaperBook>;

/** One leaf's own line, written once: a leaf of a book is entered, or cancelled, and never both. */
const LeafLine = z.object({
	bookId: Id,
	leaf: z.number().int().positive(),
	/** The invoice number as printed on the paper (`HB/0041`). */
	number: z.string().min(1).max(16),
	at: IsoDateTime,
	by: Id.nullable(),
});
export const PaperLeaf = z.discriminatedUnion('state', [
	LeafLine.extend({
		state: z.literal('used'),
		orderId: Id,
		invoiceId: Id,
		/** Its GST return reports it in a later month than its own day's. Set once, with the invoice, and never moved. */
		reportedLater: z.boolean(),
		/**
		 * Items the leaf sold while no place had them: they came in as found with the sale, at this shop, and wait to be
		 * counted again. `countedIn` is the count that settled one. Left out when every piece was in stock.
		 */
		countAgain: z
			.array(
				z.object({
					variantId: Id,
					locationId: Id,
					/** Pieces, or tenths of a metre for cloth. */
					units: z.number().int().positive(),
					countedIn: Id.nullable(),
				}),
			)
			.optional(),
	}),
	LeafLine.extend({ state: z.literal('cancelled'), reason: z.string().min(1).max(300) }),
]);
export type PaperLeaf = z.infer<typeof PaperLeaf>;

/** How many of a book's leaves are used, cancelled, missing and not used yet; the four add up to the whole book. */
export const PaperBookCounts = z.object({
	used: z.number().int().nonnegative(),
	cancelled: z.number().int().nonnegative(),
	missing: z.number().int().nonnegative(),
	unused: z.number().int().nonnegative(),
});
export type PaperBookCounts = z.infer<typeof PaperBookCounts>;

/** One book as the settings card and the head of its leaves page show it. */
export const PaperBookRow = PaperBookCounts.extend({
	id: Id,
	locationId: Id,
	locationName: z.string(),
	gstin: z.string(),
	prefix: z.string(),
	/** The first and the last leaf as printed after the prefix, with their zeros. */
	first: z.string(),
	last: z.string(),
	firstNumber: z.string(),
	lastNumber: z.string(),
	started: z.boolean(),
	revision: z.number().int().nonnegative(),
});
export type PaperBookRow = z.infer<typeof PaperBookRow>;

export const PaperBooksView = z.object({
	books: z.array(PaperBookRow),
	/** The shops a book can be set up for, each with the GSTIN printed on it. Empty for someone who may not set one up. */
	shops: z.array(z.object({ locationId: Id, name: z.string(), gstin: z.string() })),
	/** The reader may add and change books: the Administrator role, as for every number format. */
	canEdit: z.boolean(),
});
export type PaperBooksView = z.infer<typeof PaperBooksView>;

export const PaperLeafTab = z.enum(['all', 'missing', 'cancelled', 'later']);
export type PaperLeafTab = z.infer<typeof PaperLeafTab>;

export const PaperLeavesQuery = z.object({
	tab: PaperLeafTab.default('all'),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaperLeavesQuery = z.infer<typeof PaperLeavesQuery>;

/** One leaf of the leaves page. */
export const PaperLeafRow = z.discriminatedUnion('state', [
	z.object({
		state: z.literal('used'),
		leaf: z.number().int(),
		number: z.string(),
		orderId: Id,
		orderNumber: z.string(),
		/** The day written on the leaf: the invoice's own date. */
		day: IsoDate,
		/** Null for a walk-in buyer without a name. */
		buyer: z.string().nullable(),
		amountINR: z.number(),
		/** The day the books took it. */
		booksOn: IsoDate,
		/** The month (`2026-12`) whose GST return reports it; null when no return could take it any more. */
		returnMonth: z
			.string()
			.regex(/^\d{4}-\d{2}$/)
			.nullable(),
		reportedLater: z.boolean(),
	}),
	z.object({
		state: z.literal('cancelled'),
		leaf: z.number().int(),
		number: z.string(),
		reason: z.string(),
		byName: z.string().nullable(),
		at: IsoDateTime,
	}),
	z.object({
		state: z.literal('missing'),
		leaf: z.number().int(),
		number: z.string(),
		/** The next leaf after it that is entered or cancelled: what shows this one was passed over. */
		later: z.object({ number: z.string(), state: z.enum(['used', 'cancelled']) }),
	}),
]);
export type PaperLeafRow = z.infer<typeof PaperLeafRow>;

export const PaperLeavesView = z.object({
	book: PaperBookRow,
	tabs: z.record(PaperLeafTab, z.number().int().nonnegative()),
	tab: PaperLeafTab,
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
	/** How many leaves the open tab has. */
	total: z.number().int().nonnegative(),
	leaves: z.array(PaperLeafRow),
	/** The leaves after the last one entered or cancelled; null once the book is full. */
	rest: z.object({ count: z.number().int().positive(), first: z.string(), last: z.string() }).nullable(),
	/** The reader may enter or cancel a leaf of this book: the counter's permission, at the book's shop. */
	canAct: z.boolean(),
});
export type PaperLeavesView = z.infer<typeof PaperLeavesView>;

export const PaperLeafCancel = z.object({ reason: z.string().trim().min(3).max(500) });
export type PaperLeafCancel = z.infer<typeof PaperLeafCancel>;

/** Why a book can't be saved as typed. */
export const PaperBookProblem = z.enum([
	'last_before_first',
	/** Leaves count from 1, as every number in the register of issued numbers does. */
	'starts_at_zero',
	/** The last leaf as typed is not what the first leaf's zeros would print (`0001` and `100`). */
	'last_leaf_zeros',
	'too_long_for_gst',
	'prefix_used',
	/** Without the slash or dash (the SMS form, a search) it could be read as another series' number. */
	'prefix_too_close',
]);
export type PaperBookProblem = z.infer<typeof PaperBookProblem>;
