import { z } from 'zod';

import { EnteredINR, FormKey, Id, IsoDateTime, SignedEnteredINR } from './common';
import { IsoDate } from './purchasing';

/**
 * Bank accounts (accounts brief BA1–BA3, addendum AD1): each is a ledger in the books with the bank's details beside it.
 * A cash credit or overdraft sits under the bank overdraft group with its limit; a fixed deposit keeps its rate and
 * maturity. The account number is kept whole for the owner and the accountant, masked for everyone else.
 */

/** `credit_card` (brief 26 revision 10, R10-D2): a company credit card, its statement imported and paid off like a bank's. */
export const BankAccountKind = z.enum([
	'current',
	'savings',
	'cash_credit',
	'overdraft',
	'fixed_deposit',
	'credit_card',
]);
export type BankAccountKind = z.infer<typeof BankAccountKind>;

/** RBI's IFSC: four letters for the bank, a zero, six letters or digits for the branch. */
export const Ifsc = z
	.string()
	.trim()
	.toUpperCase()
	.regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, { message: 'ifsc_shape' });

export const BankAccountWrite = z.object({
	kind: BankAccountKind,
	ifsc: Ifsc,
	bankName: z.string().trim().min(2).max(80),
	branch: z.string().trim().max(80).default(''),
	holder: z.string().trim().min(2).max(120),
	/** The whole number as the bank gives it. */
	number: z
		.string()
		.trim()
		.regex(/^[0-9A-Z]{6,20}$/, { message: 'account_number_shape' }),
	shortName: z.string().trim().min(2).max(60),
	/** Cash credit or overdraft: the sanctioned limit. */
	limitINR: EnteredINR.nullable().default(null),
	/** Fixed deposit: the rate and the day it matures. */
	ratePercent: z.number().nonnegative().max(100).nullable().default(null),
	maturesOn: IsoDate.nullable().default(null),
	/** The location its own vouchers (the opening, bank charges) are booked at; the first it is used at when set. */
	locationId: Id.nullable().default(null),
	/**
	 * Brief 26 B6: the locations it is used at, whose cash sheets may deposit into it (none: not linked to any). A
	 * location with none of its own can't deposit or move cash (B7).
	 */
	locationIds: z.array(Id).max(200).default([]),
	/** Money in it on the opening day: negative for an overdrawn or borrowed balance. */
	openingINR: SignedEnteredINR.default(0),
	openingOn: IsoDate.nullable().default(null),
	chequeFrom: z.string().trim().max(12).default(''),
	chequeTo: z.string().trim().max(12).default(''),
	upiIds: z.array(z.string().trim().min(3).max(80)).max(10).default([]),
	active: z.boolean().default(true),
});
export type BankAccountWrite = z.infer<typeof BankAccountWrite>;

/** BA2 Save on an existing account: its details over the version the screen read. */
export const BankAccountEdit = BankAccountWrite.extend({ version: z.number().int().nonnegative() });
export type BankAccountEdit = z.infer<typeof BankAccountEdit>;

/** BA2's IFSC box: the code typed so far. */
export const IfscQuery = z.object({ code: z.string().trim().min(4).max(11) });
export type IfscQuery = z.infer<typeof IfscQuery>;

export const BankAccount = BankAccountWrite.extend({
	id: Id,
	ledgerId: Id,
	/** The opening voucher, when there was an opening balance. */
	openingVoucherId: Id.nullable().default(null),
	version: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
});
export type BankAccount = z.infer<typeof BankAccount>;

/** BA1: an account as the list shows it; the number is masked unless the person may see it whole. */
export const BankAccountRow = BankAccount.extend({
	numberShown: z.string(),
	/** Debit less credit in the books, in paise. */
	balancePaise: z.number().int(),
	/** Filled by statement imports (BA4–BA6). */
	lastStatementOn: IsoDate.nullable().default(null),
	toMatch: z.number().int().nonnegative().default(0),
	/** What lands here, from Where money lands. */
	lands: z.array(z.string()).default([]),
	/** B6 "Used at": the locations it is linked to, by name. */
	usedAt: z.array(z.object({ id: Id, name: z.string() })).default([]),
});
export type BankAccountRow = z.infer<typeof BankAccountRow>;

export const BANK_CHIPS = ['all', 'current', 'credit', 'deposits'] as const;
export const BankChip = z.enum(BANK_CHIPS);
export type BankChip = z.infer<typeof BankChip>;

export const BankAccountList = z.object({
	items: z.array(BankAccountRow),
	counts: z.record(BankChip, z.number().int().nonnegative()),
	/** The person may add and edit accounts and see numbers whole. */
	manage: z.boolean(),
});
export type BankAccountList = z.infer<typeof BankAccountList>;

/**
 * The accounts as Settings pages choose one (what a payment gateway or a payment method pays into, the accounts used
 * at a location), for a person who does not see the books: names and where they are used, with no number, balance,
 * limit, statement date or line left to match.
 */
export const BankAccountChoice = BankAccountRow.pick({ id: true, shortName: true, active: true, locationIds: true });
export type BankAccountChoice = z.infer<typeof BankAccountChoice>;
export const BankAccountChoices = z.object({ items: z.array(BankAccountChoice) });
export type BankAccountChoices = z.infer<typeof BankAccountChoices>;

/** BA2's IFSC lookup: the bank the code's first four letters name, from the app's own list. */
export const IfscLookup = z.object({ ifsc: z.string(), bankName: z.string().nullable() });
export type IfscLookup = z.infer<typeof IfscLookup>;

/** Brief 26 B6: money moved from one bank account to another, posted as one contra. */
export const BankTransferWrite = z
	.object({
		fromId: Id,
		toId: Id,
		amountPaise: z
			.number()
			.int()
			.refine((value) => value > 0, { message: 'amount_required' }),
		date: IsoDate,
		reference: z.string().trim().max(60).default(''),
		note: z.string().trim().max(200).default(''),
		/** Made when the pop-up opens, so a double press or a retry moves the money once. */
		requestKey: FormKey,
		/**
		 * The first open day the person accepted ("Book it on <day>?") when the money moved in a month shut for the bank.
		 * The transfer keeps its own day; only its entry in the books takes this one. Left out, a shut month refuses it
		 * with the day to offer.
		 */
		bookOn: IsoDate.nullable().optional(),
	})
	.refine((t) => t.fromId !== t.toId, { message: 'bank_transfer_same_account', path: ['toId'] });
export type BankTransferWrite = z.infer<typeof BankTransferWrite>;

/** B7: the location form's "Bank accounts" section: the accounts used at this location. */
export const LocationBanksWrite = z.object({
	/** The accounts the person ticked at this location. */
	ticked: z.array(Id).max(200),
	/** The accounts they took the tick off. One in neither list stays as it is, whoever changed it meanwhile. */
	unticked: z.array(Id).max(200),
});
export type LocationBanksWrite = z.infer<typeof LocationBanksWrite>;
