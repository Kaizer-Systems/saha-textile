import { z } from 'zod';

import { BankLine } from './bank-statement';
import { Id, IsoDateTime } from './common';
import { PaymentGatewayId } from './fx';
import { IsoDate } from './purchasing';

/**
 * Reconciling a bank account (accounts brief BA7, BA8, BA10): each statement line matched to entries in the books,
 * first as a draft the app suggests by its matching rules, final only when a person accepts it.
 */

/** BA10 "When the line": a reference the books hold, the amount and party, or words in the line. */
export const MatchWhen = z.enum(['gateway_ref', 'upi_ref', 'amount_party', 'words']);
export type MatchWhen = z.infer<typeof MatchWhen>;

/**
 * BA10 "Then": match the entry, suggest it, make a bank-charge or interest entry, or leave it for a person. Brief 26
 * revision 8 (E5): or suggest money paid to a payment gateway, on money going out, to cover its balance below zero.
 */
export const MatchThen = z.enum(['match', 'suggest', 'bank_charge', 'interest', 'leave', 'gateway_topup']);
export type MatchThen = z.infer<typeof MatchThen>;

export const MatchRuleWrite = z.object({
	id: Id.nullable().default(null),
	when: MatchWhen,
	/** For "words": any of these in the line's description (case ignored). */
	words: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
	/** Only on money coming in (interest on a deposit). */
	onlyIn: z.boolean().default(false),
	then: MatchThen,
	/**
	 * A bank-charge entry's GST rate, included in the line's amount. A technical bound only: the API checks the rate
	 * against RS-GST's dated `gst_rate` list (owner lock, 12 Dec 2026).
	 */
	gstPercent: z.number().nonnegative().max(100).nullable().default(null),
	/** Revision 8 (E5): the gateway money paid to it goes to (`gateway_topup`). */
	gateway: PaymentGatewayId.nullable().default(null),
	on: z.boolean().default(true),
});
export type MatchRuleWrite = z.infer<typeof MatchRuleWrite>;

/** `PUT .../matching-rules`: with the `updatedAt` of the rule it was filled from; null for a rule being added. */
export const MatchRuleSave = MatchRuleWrite.extend({ expectedUpdatedAt: IsoDateTime.nullable() });
export type MatchRuleSave = z.infer<typeof MatchRuleSave>;

export const MatchRule = MatchRuleWrite.extend({
	id: Id,
	/** Rules are tried in this order; the app's own rules come first and can be turned off, not removed. */
	order: z.number().int().nonnegative(),
	builtIn: z.boolean(),
	/**
	 * As the page shows a bank-charge rule, never stored: the rate RS-HSN-RATES gives a bank's charges today, which a
	 * rule with no `gstPercent` of its own takes on each line's day. Null when no entry is in force.
	 */
	lawGstPercent: z.number().nonnegative().nullable().optional(),
	updatedAt: IsoDateTime,
});
export type MatchRule = z.infer<typeof MatchRule>;

/** An entry in the books a line is or could be matched to, as the reconcile screens show it. */
export const BookEntry = z.object({
	voucherId: Id,
	number: z.string(),
	date: IsoDate,
	narration: z.string(),
	/** Money into the bank (its debit) or out of it (its credit), in paise. */
	inPaise: z.number().int().nonnegative(),
	outPaise: z.number().int().nonnegative(),
});
export type BookEntry = z.infer<typeof BookEntry>;

export const ReconcileTab = z.enum(['suggested', 'unmatched', 'accepted']);
export type ReconcileTab = z.infer<typeof ReconcileTab>;

export const ReconcileQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	tab: ReconcileTab.default('suggested'),
});
export type ReconcileQuery = z.infer<typeof ReconcileQuery>;

/**
 * One line of a draft entry (refunds brief D1, picture c1): its ledger and location (L1: one ledger, each line tagged
 * with its location), with their names as the page shows them. A role the chart maps to no ledger leaves `ledgerId`
 * empty, and Confirm is refused until a ledger is picked.
 */
export const DraftLine = z.object({
	ledgerId: z.string(),
	ledgerName: z.string(),
	locationId: z.string(),
	locationName: z.string(),
	debitPaise: z.number().int().nonnegative(),
	creditPaise: z.number().int().nonnegative(),
});
export type DraftLine = z.infer<typeof DraftLine>;

/**
 * D1: the entry the app suggests for a line (a rule's bank charges, interest, counter UPI money or money paid to a
 * gateway; or the rest of a split line), shown with its lines before anything is posted.
 */
export const ReconcileDraft = z.object({
	kind: z.enum(['receipt', 'payment']),
	date: IsoDate,
	narration: z.string(),
	/** The draft's own amount: the line's, less what the entries it also pays come to. */
	amountPaise: z.number().int().positive(),
	lines: z.array(DraftLine),
});
export type ReconcileDraft = z.infer<typeof ReconcileDraft>;

export const ReconcileRow = BankLine.extend({
	entries: z.array(BookEntry),
	/** The draft a suggested line carries until it is confirmed; null for every other line. */
	draft: ReconcileDraft.nullable().default(null),
});
export type ReconcileRow = z.infer<typeof ReconcileRow>;

export const ReconcileView = z.object({
	items: z.array(ReconcileRow),
	counts: z.record(ReconcileTab, z.number().int().nonnegative()),
	/** Suggestions marked sure, which "Accept all sure matches" takes (never a draft, D2). */
	sure: z.number().int().nonnegative(),
	/** L2: drafts show each line's location only when the company has more than one location. */
	showLocation: z.boolean().default(true),
});
export type ReconcileView = z.infer<typeof ReconcileView>;

/** The period the person is looking at: Accept, Reject and Accept all act on the suggestions shown for it. */
export const ReconcilePeriod = z.object({ from: IsoDate, to: IsoDate });
export type ReconcilePeriod = z.infer<typeof ReconcilePeriod>;

/**
 * BA8: link a line to entries of the books (one, or several that add up to it). Brief 26 revision 8 (E5): or, for money
 * going out, make the entry of money paid to a payment gateway, for the line's whole amount.
 */
export const BankLineLink = z
	.object({
		voucherIds: z.array(Id).max(50).default([]),
		topUp: PaymentGatewayId.nullable().default(null),
		/** The line has a suggestion, shown for this period: it is turned down in the step that links the line. */
		instead: ReconcilePeriod.optional(),
	})
	.refine((link) => link.voucherIds.length > 0 !== (link.topUp !== null), { message: 'bank_link_one_way' });
export type BankLineLink = z.infer<typeof BankLineLink>;

/** BA8 "Find what it pays": entries on the account not matched yet, by words or amount. */
export const BookEntryQuery = z.object({ q: z.string().trim().max(80).default('') });
export type BookEntryQuery = z.infer<typeof BookEntryQuery>;

/** D1 "Edit before confirming": a draft's line as the person leaves it (the New voucher lines: any ledger, any split). */
export const DraftLineWrite = z.object({
	ledgerId: Id,
	locationId: Id,
	debitPaise: z.number().int().nonnegative().max(1_000_000_000_000),
	creditPaise: z.number().int().nonnegative().max(1_000_000_000_000),
});
export type DraftLineWrite = z.infer<typeof DraftLineWrite>;

/**
 * D1 Confirm: posts the draft shown for the line in the period and matches the line. `lines` null posts it as drafted;
 * edited lines must still take the draft's amount out of (or into) the bank's ledger.
 */
export const DraftConfirm = ReconcilePeriod.extend({
	lines: z.array(DraftLineWrite).min(2).max(100).nullable().default(null),
	narration: z.string().trim().max(500).nullable().default(null),
});
export type DraftConfirm = z.infer<typeof DraftConfirm>;

/** D2: drafts ticked in the list, confirmed together, each as drafted. */
export const DraftsConfirm = ReconcilePeriod.extend({ lineIds: z.array(Id).min(1).max(200) });
export type DraftsConfirm = z.infer<typeof DraftsConfirm>;

/** BA9: the bank reconciliation statement as at a day. */
export const BrsQuery = z.object({ asAt: IsoDate });
export type BrsQuery = z.infer<typeof BrsQuery>;

export const BrsRowKind = z.enum(['unpresented', 'uncredited', 'bank_in', 'bank_out', 'bank_charges', 'before_start']);
export type BrsRowKind = z.infer<typeof BrsRowKind>;

export const BrsItem = z.object({ date: IsoDate, text: z.string(), paise: z.number().int() });
export type BrsItem = z.infer<typeof BrsItem>;

export const Brs = z.object({
	asAt: IsoDate,
	/** Debit less credit of the account's ledger at the end of the day, in paise. */
	bookPaise: z.number().int(),
	/** Each step from the books to the bank, signed as it changes the balance, with the items behind it. */
	rows: z.array(z.object({ kind: BrsRowKind, paise: z.number().int(), items: z.array(BrsItem) })),
	/** The books, with every step, as the bank should show it. */
	computedPaise: z.number().int(),
	/** The bank's balance by its statements (the first import's opening plus every line to the day); null before any. */
	statementPaise: z.number().int().nullable(),
	/** The first day of the imported statements; items before it are in the statement's opening. */
	startsOn: IsoDate.nullable(),
});
export type Brs = z.infer<typeof Brs>;
