import { z } from 'zod';

import { BusinessOpenOrder, LedgerSide } from './business';
import { BOOKS_INR_MAX, EnteredINR, FormKey, Id, IsoDateTime, PriceINR } from './common';
import { BusinessSetOffShare, IsoDate } from './purchasing';
import { SelfInvoicePayWrite } from './self-invoices';

/**
 * The opening balances of customers and suppliers: what was unpaid, either way, on the day before the company's books
 * start, entered bill by bill so each can be paid, set off, aged and shown on the statement. On the supplier's side
 * (`payable`) a bill is owed by us and an advance is money of ours the supplier held; on the customer's side
 * (`receivable`) a bill is owed to us and an advance is money of theirs lying with us. A business that is both has both.
 */
export const PartyOpeningKind = z.enum(['bill', 'advance']);
export type PartyOpeningKind = z.infer<typeof PartyOpeningKind>;

/** Where a party's balance already stands in the books: one line of an import's opening entry. */
export const BroughtInLine = z.object({ voucherId: Id, line: z.number().int().nonnegative() });
export type BroughtInLine = z.infer<typeof BroughtInLine>;

export const PartyOpening = z.object({
	id: Id,
	businessId: Id,
	/** Copied value: the party's name as it was entered, kept as issued on purpose. */
	partyName: z.string(),
	side: LedgerSide,
	kind: PartyOpeningKind,
	/** The bill's own number (theirs on a supplier's bill, ours on a customer's), or the receipt or payment of an advance. */
	number: z.string(),
	/** The bill's own day (an advance: the day the money was paid), before the books start. */
	date: IsoDate,
	/** The day a bill falls due; null on an advance. */
	dueOn: IsoDate.nullable(),
	/** What was still unpaid (or unused) when the books started. */
	amountINR: PriceINR,
	note: z.string().nullable().default(null),
	/** The day it stands in the books from: the day before they start. */
	bookedOn: IsoDate,
	locationId: Id,
	/** Its line in the opening balances already brought in; null when entering it posted it. */
	broughtIn: BroughtInLine.nullable().default(null),
	/** Its own entry in the books; null for a bill that is part of a balance brought in, which already stands there. */
	journalVoucherId: Id.nullable(),
	/** What has been settled of a bill since: its payments, receipts and set-offs. */
	paidINR: PriceINR.default(0),
	paymentVouchers: z.array(z.object({ id: Id, number: z.string() })).default([]),
	/** What settled it beside payment vouchers: receipts on account, set-offs, an advance (counted in `paidINR`). */
	businessSetOffs: z.array(BusinessSetOffShare).optional(),
	status: z.enum(['standing', 'undone']).default('standing'),
	undone: z.object({ at: IsoDateTime, by: Id.nullable(), reason: z.string() }).nullable().default(null),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type PartyOpening = z.infer<typeof PartyOpening>;

export const PartyOpeningWrite = z
	.object({
		/** Made when the form opens and sent with every press: it is entered once. */
		requestKey: FormKey,
		side: LedgerSide,
		kind: PartyOpeningKind,
		number: z.string().trim().min(1).max(60),
		date: IsoDate,
		dueOn: IsoDate.nullable().default(null),
		amountINR: EnteredINR.positive().max(BOOKS_INR_MAX),
		note: z.string().trim().max(300).nullable().default(null),
		broughtIn: BroughtInLine.nullable().default(null),
	})
	.superRefine((value, ctx) => {
		if (value.kind === 'bill' && !value.dueOn)
			ctx.addIssue({ code: 'custom', path: ['dueOn'], message: 'opening_due_day_needed' });
		if (value.dueOn && value.dueOn < value.date)
			ctx.addIssue({ code: 'custom', path: ['dueOn'], message: 'opening_due_before_bill' });
	});
export type PartyOpeningWrite = z.infer<typeof PartyOpeningWrite>;

/** One party's balance as an import brought it in, and how much of it has no bill or advance entered for it yet. */
export const BroughtInBalance = BroughtInLine.extend({
	/** The party's name in the other program. */
	name: z.string(),
	side: LedgerSide,
	kind: PartyOpeningKind,
	amountINR: PriceINR,
	leftINR: PriceINR,
	locationId: Id,
});
export type BroughtInBalance = z.infer<typeof BroughtInBalance>;

/** A business's opening balances, and what the form needs to take another. */
export const PartyOpenings = z.object({
	items: z.array(PartyOpening),
	/** The day the books start; null when it isn't set, and nothing can be entered. */
	booksStartOn: IsoDate.nullable(),
	/** Why none can be entered or undone now (a refusal's code), or null. */
	closed: z.string().nullable(),
	/** The balances an import brought in that still wait for their bills. */
	broughtIn: z.array(BroughtInBalance),
});
export type PartyOpenings = z.infer<typeof PartyOpenings>;

/** Pay a supplier's opening bill. No TDS: it was deducted, if due, when the bill was entered in the earlier books. */
export const PartyOpeningPayWrite = SelfInvoicePayWrite.omit({ tds: true });
export type PartyOpeningPayWrite = z.infer<typeof PartyOpeningPayWrite>;

export const PartyOpeningUndoWrite = z.object({ reason: z.string().trim().min(3).max(300) });
export type PartyOpeningUndoWrite = z.infer<typeof PartyOpeningUndoWrite>;

/** The papers of a supplier that an advance they hold can be set against, beside an expense bill's own set-off. */
export const AdvancePaperKind = z.enum(['purchaseEntry', 'openingBill']);
export type AdvancePaperKind = z.infer<typeof AdvancePaperKind>;

export const AdvanceUseWrite = z.object({
	requestKey: FormKey,
	kind: AdvancePaperKind,
	id: Id,
	amountINR: EnteredINR.positive().max(BOOKS_INR_MAX),
	date: IsoDate,
});
export type AdvanceUseWrite = z.infer<typeof AdvanceUseWrite>;

/**
 * Money of a customer's that lies on their account and is on no order or bill yet: an opening advance, or what a
 * receipt left over. Putting it on their orders moves nothing in the books; the orders stop being due.
 */
export const AccountMoney = z.object({
	unspentINR: PriceINR,
	papers: z.array(BusinessOpenOrder),
});
export type AccountMoney = z.infer<typeof AccountMoney>;

export const AccountMoneyWrite = z.object({
	requestKey: FormKey,
	amountINR: EnteredINR.positive().max(BOOKS_INR_MAX),
	/** The part put on each order or opening bill, adding up to the amount. Left empty: the oldest first. */
	allocations: z
		.array(z.object({ orderId: Id, amountINR: EnteredINR.positive() }))
		.max(50)
		.default([]),
});
export type AccountMoneyWrite = z.infer<typeof AccountMoneyWrite>;
