import { z } from 'zod';

import { AuditFieldDiff } from './audit';
import { BusinessKind } from './company';
import { BOOKS_PAISE_MAX, hasAtMostTwoDecimals, Id, IsoDateTime } from './common';
import { IsoDate, SavedDate } from './purchasing';

/**
 * The general ledger (accounts brief Q, T, D10; owner-approved 2026-11-23). One set of books per company: every
 * voucher posts balanced debits and credits in the same transaction as its document, and every line carries the
 * location it belongs to and that location's GST registration, stamped when written, never typed.
 *
 * Amounts are whole paise (integers), so sums never drift; screens show rupees.
 */

/** Where a group sits in the statements. */
export const AccountNature = z.enum(['asset', 'liability', 'equity', 'income', 'expense']);
export type AccountNature = z.infer<typeof AccountNature>;

/** A stable name for a group or ledger the system made, used for its translated title and by posting rules. */
export const SystemKey = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/, { message: 'system_key_shape' });

/**
 * A role a posting rule posts to ("customer_advances", "rcm_payable"): which ledger or group plays it is template data
 * (accounts templates, owner 2026-11-24), never code. Today's system keys are the first roles.
 */
export const RoleKey = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/);
export type RoleKey = z.infer<typeof RoleKey>;

export const AccountGroup = z.object({
	id: Id,
	systemKey: SystemKey.nullable().default(null),
	/** The roles this group or ledger plays; empty = only the role named by its systemKey. */
	roles: z.array(RoleKey).default([]),
	name: z.string().trim().min(2).max(80),
	parentId: Id.nullable().default(null),
	nature: AccountNature,
	/** Above the gross-profit line: sales, purchases, direct costs and incomes. */
	tradingAccount: z.boolean().default(false),
	order: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type AccountGroup = z.infer<typeof AccountGroup>;

export const AccountGroupWrite = AccountGroup.pick({ name: true, parentId: true }).extend({ parentId: Id });
export type AccountGroupWrite = z.infer<typeof AccountGroupWrite>;

export const Ledger = z.object({
	id: Id,
	systemKey: SystemKey.nullable().default(null),
	/** The roles this group or ledger plays; empty = only the role named by its systemKey. */
	roles: z.array(RoleKey).default([]),
	name: z.string().trim().min(2).max(80),
	groupId: Id,
	nature: AccountNature,
	/**
	 * False for control ledgers that only documents post to (output GST, stock-in-hand, debtors…): a journal
	 * typed by hand can't use them (Q1). Cash and bank stay open to receipts, payments and contras.
	 */
	handPosting: z.boolean().default(true),
	active: z.boolean().default(true),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
});
export type Ledger = z.infer<typeof Ledger>;

/** How long a ledger's name may be. */
export const LEDGER_NAME_MIN = 2;
export const LEDGER_NAME_MAX = 80;

export const LedgerWrite = z.object({
	name: z.string().trim().min(LEDGER_NAME_MIN).max(LEDGER_NAME_MAX),
	groupId: Id,
	active: z.boolean().default(true),
	expectedUpdatedAt: IsoDateTime.nullable().default(null),
});
export type LedgerWrite = z.infer<typeof LedgerWrite>;

export const ChartOfAccounts = z.object({ groups: z.array(AccountGroup), ledgers: z.array(Ledger) });
export type ChartOfAccounts = z.infer<typeof ChartOfAccounts>;

export const Paise = z.number().int().nonnegative().max(BOOKS_PAISE_MAX);

/**
 * Every kind of document or step that posts a voucher (audit A-15, NB-01), as one closed list: a posting names its
 * source from here and nowhere else, and core's `VOUCHER_SOURCES` table must place each one (its part of the books, how
 * it is undone), so a new source fails the compile until it is placed. A stored voucher's `source.type` stays a plain
 * string: books keep vouchers of sources retired since.
 */
export const VOUCHER_SOURCE_TYPES = [
	// Sales
	'taxInvoice',
	'creditNote',
	'creditNoteCancel',
	'debitNote',
	'courierClaim',
	// Money in and out that is no supply by itself
	'orderPayment',
	'businessReceipt',
	'refundVoucher',
	'creditNoteRefund',
	'paypalRefund',
	'paymentDispute',
	'chargebackRecovery',
	'chargebackWriteOff',
	'giftCard',
	'giftCardLapse',
	// Purchases
	'purchaseEntry',
	'purchaseReturn',
	'purchaseItcReversal',
	'supplierPayment',
	'expenseBill',
	'expenseBillCreditNote',
	'advanceSetOff',
	/** An advance set against a purchase entry or an opening bill; the supplier it is of. */
	'advanceUse',
	'prepaidUse',
	'feeInvoice',
	'selfInvoice',
	'paymentVoucher',
	'creditNoteInputTax',
	'creditNoteInputTaxCancel',
	'debitNoteInputTax',
	/** What a business owes us set off against what we owe it. */
	'businessSetOff',
	/** What a customer or a supplier owed, or had paid ahead, when the books started; the business it is of. */
	'partyOpening',
	// Stock
	'stockAdjustment',
	'stockTransfer',
	// Payroll and its statutory payments
	'payroll',
	'payrollPay',
	'payrollAdvance',
	'payrollOverpayment',
	'payrollOverpaymentSettle',
	'bonus',
	'statutoryPayment',
	// Bank
	'bankAccount',
	'bankLine',
	'bankTransfer',
	'bankDeposit',
	'bankWithdrawal',
	'settlement',
	// Cash
	'cashMove',
	'cashSettlement',
	'cashSuspenseRelease',
	'pettyExpense',
	'pettyRefill',
	'expenseClaim',
	'expenseClaimPayment',
	// Journals the books make themselves
	'commission',
	'commissionRestore',
	'commissionTakeBack',
	'commissionSalesmanChange',
	'depreciation',
	'fixedAsset',
	'govCorrection',
	'gstSetOff',
	'gstChallan',
	'compositionTax',
	'isdDistribution',
	'gstLapsedCredit',
	'tdsChallan',
	'yearClose',
	'profitShare',
	'import',
	'convert',
] as const;
export type VoucherSourceType = (typeof VOUCHER_SOURCE_TYPES)[number];

export const VoucherKind = z.enum(['journal', 'receipt', 'payment', 'contra', 'opening', 'document']);
export type VoucherKind = z.infer<typeof VoucherKind>;
/** The kinds a person types (Q3, Q4); `opening` and `document` are made by the system. */
export const HAND_VOUCHER_KINDS = ['journal', 'receipt', 'payment', 'contra'] as const;

/** The most letters one line's own narration holds. */
export const LINE_NARRATION_MAX = 200;

export const JournalLine = z.object({
	ledgerId: Id,
	locationId: Id,
	/** The location's GST registration at posting time; null where the location has none. */
	gstRegistrationId: Id.nullable().default(null),
	debitPaise: Paise.default(0),
	creditPaise: Paise.default(0),
	narration: z.string().trim().max(LINE_NARRATION_MAX).default(''),
});
export type JournalLine = z.infer<typeof JournalLine>;

/** A file kept with a voucher (Q3 Attach): a Media Library file, by id, with the name shown. */
export const VoucherAttachment = z.object({ assetId: Id, name: z.string().trim().min(1).max(200) });
export type VoucherAttachment = z.infer<typeof VoucherAttachment>;

/**
 * The most lines one voucher holds. The largest voucher there is brings in another program's balances, with a line for each
 * (Accounts › Import). A voucher of so many lines takes 4 to 5 MB in the database. A person types at most 100
 * (`JournalVoucherWrite`).
 */
export const VOUCHER_LINES_MAX = 20_000;

/**
 * The most one voucher may take in the database: half of the 16 MB a record there holds. Only an import can come near it,
 * with thousands of long names in its lines, so an import is measured before it is posted. A line takes
 * `VOUCHER_LINE_BYTES` beside the words of its narration.
 */
export const VOUCHER_BYTES_MAX = 8 * 1024 * 1024;
export const VOUCHER_LINE_BYTES = 240;

export const JournalVoucher = z.object({
	id: Id,
	number: z.string().min(1),
	kind: VoucherKind,
	/** The day it counts in (India), which decides its period and lock. */
	date: SavedDate,
	/**
	 * The document's own day, on an entry the books took on a later open day because that day's month was shut (the
	 * late-document rule): the day the cash really moved. Absent when the two are one.
	 */
	ownDate: IsoDate.optional(),
	narration: z.string().trim().max(500).default(''),
	lines: z.array(JournalLine).min(2).max(VOUCHER_LINES_MAX),
	/** The document that posted it (tax invoice, receipt, set-off…), when not typed by hand. */
	source: z
		.object({ type: z.string().min(1), id: Id, number: z.string().nullable().default(null) })
		.nullable()
		.default(null),
	reversalOfId: Id.nullable().default(null),
	reversedById: Id.nullable().default(null),
	/** A journal that undoes itself on this day (accruals, Q3). */
	reverseOn: IsoDate.nullable().default(null),
	/** Posting the same key again returns the first voucher instead of a second one. */
	idempotencyKey: z.string().min(8).max(120).nullable().default(null),
	attachments: z.array(VoucherAttachment).max(20).default([]),
	totalPaise: Paise,
	createdBy: Id.nullable().default(null),
	createdAt: IsoDateTime,
	/**
	 * E1 (owner, 19 Dec 2026): Edit makes the next version under the same number. Version 1 is the voucher first
	 * posted; each later one names the first (`firstVersionId`) and why it was made (`editReason`). An earlier version
	 * names the one that replaced it (`supersededById`) and is reversed in the books by a voucher of the same number;
	 * both are `replaced`: kept in the books, left out of the voucher lists and ledger statements, which show the latest.
	 */
	version: z.number().int().min(1).default(1),
	firstVersionId: Id.nullable().default(null),
	supersededById: Id.nullable().default(null),
	replaced: z.boolean().default(false),
	editReason: z.string().nullable().default(null),
});
export type JournalVoucher = z.infer<typeof JournalVoucher>;

/** A voucher typed by hand (Q3 journal; Q4 receipt, payment, contra). */
export const JournalVoucherWrite = z.object({
	kind: z.enum(HAND_VOUCHER_KINDS),
	date: IsoDate,
	narration: z.string().trim().max(500).default(''),
	lines: z
		.array(
			JournalLine.pick({
				ledgerId: true,
				locationId: true,
				debitPaise: true,
				creditPaise: true,
				narration: true,
			}),
		)
		.min(2)
		.max(100),
	reverseOn: IsoDate.nullable().default(null),
	attachments: z.array(VoucherAttachment).max(20).default([]),
	/** Made by the form once, so a double click or a retry never posts twice. */
	idempotencyKey: z.string().min(8).max(120),
	/** Posted from a saved draft: the draft goes in the same transaction. */
	draftId: Id.nullable().default(null),
});
export type JournalVoucherWrite = z.infer<typeof JournalVoucherWrite>;

/**
 * E1, E2 (owner, 19 Dec 2026): a posted voucher edited into its next version, with why. `expectedVersion` is the
 * version the page read: a save over an older one is refused (`voucher_changed`, someone else changed it).
 */
export const VoucherEdit = JournalVoucherWrite.omit({ draftId: true }).extend({
	reason: z.string().trim().min(5).max(300),
	expectedVersion: z.number().int().min(1),
});
export type VoucherEdit = z.infer<typeof VoucherEdit>;

/**
 * B6-ED3 (owner, 22 Dec 2026): the GST rate an entry's tax lines are worked out at on Edit, the one in force on the day
 * asked for the service its charge is for (a bank line's charge: RS-HSN-RATES on SAC heading 9971). `rated` false: the
 * entry's tax came as a figure (a payout file, a bill), so its tax lines can't be worked out again and the edit is
 * refused; `ratePercent` null: no rate is in force that day.
 */
export const VoucherTaxRate = z.object({
	date: IsoDate,
	rated: z.boolean(),
	ratePercent: z.number().min(0).max(100).nullable(),
});
export type VoucherTaxRate = z.infer<typeof VoucherTaxRate>;

export const VoucherTaxRateQuery = z.object({ date: IsoDate });
export type VoucherTaxRateQuery = z.infer<typeof VoucherTaxRateQuery>;

export const VoucherReverse = z.object({
	date: IsoDate,
	reason: z.string().trim().min(5).max(300),
	idempotencyKey: z.string().min(8).max(120),
});
export type VoucherReverse = z.infer<typeof VoucherReverse>;

/** Why a voucher can't be posted (shared by the API and the form). */
export const VoucherProblem = z.enum([
	'unbalanced',
	'empty',
	'line_both_sides',
	'line_zero',
	'ledger_unknown',
	'ledger_inactive',
	'ledger_not_by_hand',
	'location_unknown',
	'period_locked',
	'period_closed_for_staff',
	'reverse_on_before_date',
	'contra_needs_cash_or_bank',
	'receipt_needs_cash_or_bank_debit',
	'payment_needs_cash_or_bank_credit',
	'already_reversed',
	'gst_filed',
	/** V-14: dated before the company's books start (only the opening may sit on their eve). */
	'before_books_start',
	/** V-18 side point: a voucher typed by hand whose lines cancel out on every ledger at every location. */
	'moves_nothing',
]);
export type VoucherProblem = z.infer<typeof VoucherProblem>;

export const AccountStatementQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	locationIds: z.array(Id).max(200).default([]),
});
export type AccountStatementQuery = z.infer<typeof AccountStatementQuery>;

export const AccountStatementRow = z.object({
	voucherId: Id,
	number: z.string(),
	kind: VoucherKind,
	date: IsoDate,
	narration: z.string(),
	locationId: Id,
	debitPaise: Paise,
	creditPaise: Paise,
	/** Debit positive, credit negative. */
	balancePaise: z.number().int(),
});
export type AccountStatementRow = z.infer<typeof AccountStatementRow>;

export const AccountStatement = z.object({
	ledger: Ledger,
	from: IsoDate,
	to: IsoDate,
	openingPaise: z.number().int(),
	rows: z.array(AccountStatementRow),
	debitPaise: Paise,
	creditPaise: Paise,
	closingPaise: z.number().int(),
});
export type AccountStatement = z.infer<typeof AccountStatement>;

/**
 * The parts of the books a month can be closed or locked for, one by one (T1, T2). `money` (audit A-15, A-05) is
 * money in and out that is no supply by itself: order payments, business receipts, refunds, gift card sales, spends
 * and lapses. It carries no GST, so a filed return never shuts it; only its own month lock does.
 */
export const BookPart = z.enum(['sales', 'purchases', 'stock', 'cash', 'bank', 'journal', 'payroll', 'money']);
export type BookPart = z.infer<typeof BookPart>;
export const BOOK_PARTS = BookPart.options;

/** Open; closed for staff (an accounts manager may still post, with a reason); locked for everyone. */
export const PeriodState = z.enum(['open', 'closed_for_staff', 'locked']);
export type PeriodState = z.infer<typeof PeriodState>;

export const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month_shape' });

export const PeriodLock = z.object({
	month: YearMonth,
	part: BookPart,
	state: PeriodState,
	reason: z.string().default(''),
	by: Id.nullable().default(null),
	at: IsoDateTime.nullable().default(null),
	/**
	 * Owner, 23 Dec 2026: a locked month that was reopened locks itself again at the end of the day it was reopened.
	 * The day (India) the Administrator took it out of `locked`: the row's `state` holds through that day, and from
	 * the next day the month reads as locked again (core `periodStateOf`). Null on a row that never left `locked`.
	 */
	reopenedOn: IsoDate.nullable().default(null),
});
export type PeriodLock = z.infer<typeof PeriodLock>;

export const PeriodLockWrite = z.object({
	months: z.array(YearMonth).min(1).max(24),
	parts: z.array(BookPart).min(1),
	state: PeriodState,
	reason: z.string().trim().min(5).max(300),
});
export type PeriodLockWrite = z.infer<typeof PeriodLockWrite>;

/**
 * The late-document rule's choice (owner, 23 Dec 2026; audit A-21, A-15): a document whose own month is shut for its
 * part of the books is refused with the first open day in the refusal's `bookOn`; the person who accepts "Book it on
 * <day>" sends the post again with that day here. The document keeps its true dates; only its voucher is dated the
 * day booked, with the true day in its narration. Null posts on the document's own day.
 */
export const LateDocumentChoice = z.object({ bookOn: IsoDate.nullable().default(null) });
export type LateDocumentChoice = z.infer<typeof LateDocumentChoice>;

/** Someone is editing a document; others are told who (D10). */
export const DocumentLock = z.object({
	documentType: z.string().min(1).max(60),
	documentId: Id,
	holderId: Id,
	holderName: z.string(),
	since: IsoDateTime,
	lastActiveAt: IsoDateTime,
	/** B7 "Ask them to release it": who asked the holder, and when (shown only when asked after `since`). */
	releaseAskedBy: z.string().nullable().default(null),
	releaseAskedAt: IsoDateTime.nullable().default(null),
});
export type DocumentLock = z.infer<typeof DocumentLock>;

/**
 * One row of a document's edit log (Q11, B5): who (and their role), when, what, each field before and after,
 * and why. Read from the audit log; nothing in the app can change it.
 */
export const EditLogEntry = z.object({
	at: IsoDateTime,
	/** Null for what the system did on its own (the posting after Issue). */
	who: z.string().nullable(),
	role: z.string().nullable(),
	action: z.string(),
	diffs: z.array(AuditFieldDiff),
	metadata: z.record(z.string(), z.unknown()),
});
export type EditLogEntry = z.infer<typeof EditLogEntry>;

/** Accounts › Vouchers list (A: period presets, kinds, search). */
export const VoucherListQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	kinds: z
		.union([VoucherKind, z.array(VoucherKind)])
		.transform((value) => (Array.isArray(value) ? value : [value]))
		.default([]),
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
export type VoucherListQuery = z.infer<typeof VoucherListQuery>;

export const VoucherPage = z.object({
	items: z.array(JournalVoucher),
	total: z.number().int().nonnegative(),
	page: z.number().int(),
	pageSize: z.number().int(),
});
export type VoucherPage = z.infer<typeof VoucherPage>;

/** V-14: the entries dated before the books start that still stand, the opening balances on their eve left out. */
export const VouchersBeforeBooksQuery = VoucherListQuery.pick({ page: true, pageSize: true });
export type VouchersBeforeBooksQuery = z.infer<typeof VouchersBeforeBooksQuery>;
export const VouchersBeforeBooks = VoucherPage.extend({
	/** The first day of the books; null while it isn't set, when no day is before them. */
	booksStartOn: IsoDate.nullable(),
});
export type VouchersBeforeBooks = z.infer<typeof VouchersBeforeBooks>;

/** Q2's query string: one or several locations, or none for all the person may see. */
export const AccountStatementSearch = z.object({
	from: IsoDate,
	to: IsoDate,
	locationIds: z
		.union([Id, z.array(Id)])
		.transform((value) => (Array.isArray(value) ? value : [value]))
		.default([]),
});

/**
 * What holds a month shut, for Lock a month to say before it is saved: the parts a filed GST return shuts for good, with
 * the returns that do, and its financial year once that is closed or finalised (core `lockChangeRefusal` refuses the
 * same). A month nothing holds has none.
 */
export const PeriodHeld = z.object({
	month: YearMonth,
	parts: z.array(BookPart),
	returns: z.array(z.object({ returnType: z.string(), filedOn: IsoDate })),
	/** The company's own financial year the month is in ("2025-26"), and how it stands. */
	year: z.string(),
	yearStanding: z.enum(['open', 'closed', 'finalised']),
});
export type PeriodHeld = z.infer<typeof PeriodHeld>;

export const PeriodGrid = z.object({
	months: z.array(YearMonth),
	locks: z.array(PeriodLock),
	filings: z.array(z.lazy(() => GstReturnFiling)).default([]),
	/** The GSTR-3B periods that can be marked filed today, by GSTIN: over, and next in order. */
	gstr3bToFile: z.array(z.object({ gstRegistrationId: Id, month: YearMonth })).default([]),
	/** The GSTR-3B filings an Administrator can take back: the latest of each GSTIN. */
	gstr3bToTakeBack: z.array(z.object({ gstRegistrationId: Id, month: YearMonth })).default([]),
	/**
	 * Owner, 23 Dec 2026: the months and parts taken out of `locked` today, with who reopened each (their name as
	 * read now) and the day it holds through: from the next day the month reads as locked again.
	 */
	reopened: z
		.array(z.object({ month: YearMonth, part: BookPart, byName: z.string(), reopenedOn: IsoDate }))
		.default([]),
	held: z.array(PeriodHeld).default([]),
	/** The month the books start in; null while it is not set. A month before it is never open. */
	booksStartMonth: YearMonth.nullable().default(null),
});
export type PeriodGrid = z.infer<typeof PeriodGrid>;

/** The document a lock is about (D10). */
export const DocumentLockTarget = z.object({
	documentType: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,59}$/),
	documentId: Id,
});
export type DocumentLockTarget = z.infer<typeof DocumentLockTarget>;

/** Q1's balances on a day. */
export const BalancesQuery = z.object({ on: IsoDate });
export type BalancesQuery = z.infer<typeof BalancesQuery>;

/** A draft line may be half filled: Save draft keeps whatever is typed; Post checks it all (Q3). */
export const VoucherDraftLine = z.object({
	ledgerId: z.string().max(80).default(''),
	locationId: z.string().max(80).default(''),
	debitPaise: Paise.default(0),
	creditPaise: Paise.default(0),
	narration: z.string().trim().max(200).default(''),
});
export type VoucherDraftLine = z.infer<typeof VoucherDraftLine>;

/** Q3 Save draft: a voucher not yet posted, with no number; anyone who may post can open and finish it. */
export const VoucherDraft = z.object({
	id: Id,
	kind: z.enum(HAND_VOUCHER_KINDS),
	date: IsoDate,
	narration: z.string().trim().max(500).default(''),
	lines: z.array(VoucherDraftLine).max(100).default([]),
	reverseOn: IsoDate.nullable().default(null),
	attachments: z.array(VoucherAttachment).max(20).default([]),
	createdBy: Id.nullable().default(null),
	createdByName: z.string().default(''),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
	/**
	 * Made once per key: a recurring entry's draft carries `recurring:<entryId>:<day>` (unique in the store), so a
	 * second run for the same day makes nothing. Null on drafts written by hand.
	 */
	key: z.string().max(200).nullable().default(null),
	/**
	 * B-21: posting uses a draft up exactly once. The voucher the draft became and its number, set in the posting's
	 * own transaction only while still empty; a second post of the same draft is refused naming that number. A posted
	 * draft is kept as that record and leaves the drafts list.
	 */
	postedVoucherId: Id.nullable().default(null),
	postedNumber: z.string().nullable().default(null),
});
export type VoucherDraft = z.infer<typeof VoucherDraft>;

export const VoucherDraftWrite = VoucherDraft.pick({
	kind: true,
	date: true,
	narration: true,
	lines: true,
	reverseOn: true,
	attachments: true,
}).extend({ expectedUpdatedAt: IsoDateTime.nullable().default(null) });
export type VoucherDraftWrite = z.infer<typeof VoucherDraftWrite>;

/** A voucher as its page reads it: with each attachment's link. */
export const VoucherDetail = JournalVoucher.extend({
	attachmentLinks: z.array(VoucherAttachment.extend({ url: z.string().nullable() })).default([]),
	/** E3: a document posted it, so it changes only through that document (its Edit and Reverse are hidden). */
	postedByDocument: z.boolean().default(false),
	/**
	 * NB-01: for an entry a document posted, how it is undone (core `VOUCHER_SOURCES`): by the document's own undo,
	 * never (the next document of its kind corrects it), or by an undo not built yet. Null on a plain book entry.
	 */
	undoWay: z.enum(['undo', 'next_document', 'owed']).nullable().default(null),
	/**
	 * For an entry dated before the books start, still standing and reversed on this page: the day before they start, on
	 * which its reversal leaves the books' own years as they are. Null for any other entry.
	 */
	booksEve: IsoDate.nullable().default(null),
	/** E1: how many versions the voucher has, and the latest one's id when a later version replaced this one. */
	versionCount: z.number().int().min(1).default(1),
	latestId: Id.nullable().default(null),
});
export type VoucherDetail = z.infer<typeof VoucherDetail>;

/**
 * D5 (owner, 19 Dec 2026): everything that happened to a voucher, read beneath it: each version as posted, and every
 * row of the audit log written for any of them (drafted, edited before confirming, confirmed, posted, edited into a
 * new version, reversed), oldest first, with who and their role.
 */
export const VoucherHistory = z.object({
	versions: z.array(JournalVoucher),
	entries: z.array(EditLogEntry),
});
export type VoucherHistory = z.infer<typeof VoucherHistory>;

/**
 * T2's checks before a month is locked. Each says whether something in that month still needs doing; a lock may
 * go ahead anyway, as drawn. A check whose feature is not built yet says so (`not_in_use`) instead of passing.
 */
export const PeriodCheckKey = z.enum([
	'cash_sheets',
	'transfers',
	'depreciation',
	'payroll',
	'drafts',
	'reversals',
	'stock_counts',
	'stock_approvals',
]);
export type PeriodCheckKey = z.infer<typeof PeriodCheckKey>;

export const PeriodCheck = z.object({
	key: PeriodCheckKey,
	state: z.enum(['ok', 'attention', 'not_in_use']),
	count: z.number().int().nonnegative().default(0),
});
export type PeriodCheck = z.infer<typeof PeriodCheck>;

export const PeriodChecksQuery = z.object({ month: YearMonth });

/**
 * GST returns recorded as filed (accounts brief G3, G8): monthly GSTR-1 and GSTR-3B (quarterly under QRMP, with IFF
 * and the PMT-06 payment in the quarter's first two months), CMP-08 and GSTR-4 for composition, GSTR-6 for an ISD, and
 * the annual GSTR-9 under its year's last month (audit 2 C-07: its filing day can end the year's credit, s.16(4)).
 */
export const GstReturnType = z.enum(['GSTR-1', 'GSTR-3B', 'IFF', 'PMT-06', 'CMP-08', 'GSTR-4', 'GSTR-6', 'GSTR-9']);
export type GstReturnType = z.infer<typeof GstReturnType>;

/**
 * The parts of the books a filed return locks for its GSTIN and the months it covers (G8: sales under that GSTIN
 * lock). A payment (PMT-06) and the yearly GSTR-4 and GSTR-9 lock nothing of their own.
 */
export const GST_RETURN_LOCKS: Readonly<Record<GstReturnType, readonly BookPart[]>> = {
	'GSTR-1': ['sales'],
	'GSTR-3B': ['sales', 'purchases'],
	IFF: ['sales'],
	'PMT-06': [],
	'CMP-08': ['sales', 'purchases'],
	'GSTR-4': [],
	'GSTR-6': ['purchases'],
	'GSTR-9': [],
};

/** The portal's acknowledgement reference number, as printed. */
export const GstArn = z
	.string()
	.trim()
	.transform((value) => value.toUpperCase().replace(/\s+/g, ''))
	.pipe(z.string().regex(/^[A-Z0-9]{10,20}$/, { message: 'arn_shape' }));

/** G8 Mark filed: a return filed on the GST portal, entered here with its ARN; it locks that month for that GSTIN. */
export const GstReturnFiling = z.object({
	gstRegistrationId: Id,
	gstin: z.string(),
	returnType: GstReturnType,
	month: YearMonth,
	arn: GstArn,
	filedOn: SavedDate,
	acknowledgement: VoucherAttachment.nullable().default(null),
	by: Id.nullable().default(null),
	at: IsoDateTime,
	/** Every month the return covers (a quarter's three for a quarterly return); empty means only `month`. */
	months: z.array(YearMonth).max(12).default([]),
});
export type GstReturnFiling = z.infer<typeof GstReturnFiling>;

/** The months a filing locks: its own list, else its month. */
export const filingMonths = (filing: Pick<GstReturnFiling, 'month' | 'months'>): string[] =>
	filing.months.length ? [...filing.months] : [filing.month];

export const GstReturnFilingWrite = GstReturnFiling.pick({
	gstRegistrationId: true,
	returnType: true,
	month: true,
	arn: true,
	acknowledgement: true,
}).extend({ filedOn: IsoDate });
export type GstReturnFilingWrite = z.infer<typeof GstReturnFilingWrite>;

/**
 * A filing marked by mistake, taken back by an Administrator with a reason: the months it shut open again to what their
 * own locks say, and the edit log keeps the filing as it was.
 */
export const GstReturnFilingTakeBack = GstReturnFiling.pick({
	gstRegistrationId: true,
	returnType: true,
	month: true,
}).extend({ reason: z.string().trim().min(3).max(300) });
export type GstReturnFilingTakeBack = z.infer<typeof GstReturnFilingTakeBack>;

/**
 * Where money lands (approved 24 Nov, AP-D1): the ledger each way of paying posts to. Null means the role's own ledger
 * (gateway clearing, UPI and card clearing, COD receivable, cash); bank transfers and cheques need a bank account set.
 */
export const MoneyLanding = z.object({
	receivedByGateway: Id.nullable().default(null),
	receivedByUpi: Id.nullable().default(null),
	receivedByBank: Id.nullable().default(null),
	cashOnDelivery: Id.nullable().default(null),
	paidByBank: Id.nullable().default(null),
	paidInCash: Id.nullable().default(null),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type MoneyLanding = z.infer<typeof MoneyLanding>;

export const MoneyLandingWrite = MoneyLanding.omit({ updatedAt: true, updatedBy: true });
export type MoneyLandingWrite = z.infer<typeof MoneyLandingWrite>;

/** "Post them" on Accounts › Periods and locks (Postings and Convert brief AP3, AP-D3): documents saved before the books took them. */
export const CatchUpKind = z.enum([
	'receipts',
	'purchaseEntries',
	'supplierPayments',
	'purchaseReturns',
	'returnRefunds',
	'businessReceipts',
	/** A payment taken back after the invoice whose debt still sits on Customer advances (older bounces). */
	'takenBackReceipts',
	/** What a business's receipt that bounced before the books took it leaves to book: its TDS, and the bank's charge. */
	'bouncedReceipts',
]);
export type CatchUpKind = z.infer<typeof CatchUpKind>;

const Count = z.number().int().nonnegative();
const CatchUpCounts = z.object({
	receipts: Count,
	purchaseEntries: Count,
	supplierPayments: Count,
	purchaseReturns: Count,
	returnRefunds: Count,
	businessReceipts: Count,
	takenBackReceipts: Count,
	bouncedReceipts: Count,
});

export const BooksCatchUp = z.object({ waiting: CatchUpCounts });
export type BooksCatchUp = z.infer<typeof BooksCatchUp>;

export const BooksCatchUpResult = z.object({
	posted: CatchUpCounts,
	/** Each one the books couldn't take, with why (a locked month, a missing bank account…); never unlocked by this. */
	skipped: z.array(z.object({ kind: CatchUpKind, number: z.string().nullable(), date: IsoDate, reason: z.string() })),
});
export type BooksCatchUpResult = z.infer<typeof BooksCatchUpResult>;

/** Convert (Postings and Convert brief AC1, AC2): the kind of business changed once the books exist. */
export const ConvertQuery = z.object({ kind: BusinessKind, lastDay: IsoDate });
export type ConvertQuery = z.infer<typeof ConvertQuery>;

/** Where an owners' account (or the profit so far, `from: 'profit'`) goes: a ledger, the new kind's ledger by key, or a new one. */
export const ConvertTarget = z.union([
	z.object({ ledgerId: Id }),
	z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/) }),
	z.object({ newName: z.string().trim().min(2).max(120) }),
]);
export type ConvertTarget = z.infer<typeof ConvertTarget>;

export const ConvertPreview = z.object({
	from: BusinessKind,
	to: BusinessKind,
	lastDay: IsoDate,
	openingDate: IsoDate,
	rows: z.array(z.object({ from: z.string(), name: z.string(), balancePaise: z.number().int() })),
	/** What a row can go to: owners' ledgers in the books, and the new kind's that the books don't have yet. */
	targets: z.array(z.object({ ledgerId: Id.nullable(), key: z.string().nullable(), name: z.string() })),
	/** Codes the admin puts in words; a row not yet mapped is shown on the row instead. */
	problems: z.array(z.string()),
	/** Months the conversion locks (all parts). */
	months: z.array(z.string()),
});
export type ConvertPreview = z.infer<typeof ConvertPreview>;

export const ConvertWrite = ConvertQuery.extend({
	mapping: z.array(z.object({ from: z.string().min(1).max(60), to: ConvertTarget })).max(200),
});
export type ConvertWrite = z.infer<typeof ConvertWrite>;

export const ConvertResult = z.object({ voucherId: Id.nullable(), months: z.number().int().nonnegative() });
export type ConvertResult = z.infer<typeof ConvertResult>;

/**
 * NB-01 (owner, 23 Dec 2026): a document's own undo. An entry a document posted changes only through its document,
 * so each such document has an undo of its own, with a reason; the entry is turned round on `on` (left out: today in
 * India), never before the entry's own day and never after today.
 */
export const DocumentUndo = z.object({
	reason: z.string().trim().min(3).max(300),
	on: IsoDate.optional(),
});
export type DocumentUndo = z.infer<typeof DocumentUndo>;

/** NB-01: the mark an undone document keeps: when, by whom, why, and the entry that turned its own round. */
export const DocumentUndone = z.object({
	on: IsoDate,
	reason: z.string(),
	at: IsoDateTime,
	by: Id.nullable(),
	voucherId: Id.nullable(),
});
export type DocumentUndone = z.infer<typeof DocumentUndone>;

/** T3: closing a financial year. */
export const YearCloseCheckKey = z.enum([
	'cash',
	'banks',
	'stock_count',
	'transfers',
	'depreciation',
	'payroll',
	'gst',
	'suspense',
	'accruals',
	'closing',
]);
export type YearCloseCheckKey = z.infer<typeof YearCloseCheckKey>;

export const YearCloseCheck = z.object({
	key: YearCloseCheckKey,
	state: z.enum(['ok', 'attention', 'warning', 'not_in_use']),
	count: z.number().int(),
	of: z.number().int().nullable(),
	amountPaise: z.number().int().nullable(),
});
export type YearCloseCheck = z.infer<typeof YearCloseCheck>;

/**
 * Where the year's profit goes (brief 25 YC1): kept in the profit and loss account; a proprietor's moved to capital (with
 * drawings closed into it, or kept apart); a firm's or LLP's shared as the deed says or in the ratio only; a company's
 * kept as surplus with part moved to general reserve.
 */
export const ProfitChoiceOption = z.enum([
	'keep',
	'to_capital',
	'to_capital_keep_drawings',
	'deed',
	'ratio_only',
	'to_general_reserve',
]);
export type ProfitChoiceOption = z.infer<typeof ProfitChoiceOption>;

export const ProfitChoice = z.object({
	option: ProfitChoiceOption,
	/** General reserve only: an amount in rupees, or a % of the year's profit. */
	reserveBasis: z.enum(['amount', 'percent']).default('percent'),
	reserveValue: z
		.number()
		.nonnegative()
		.max(1e12)
		.refine(hasAtMostTwoDecimals, { message: 'two_decimals' })
		.default(0),
});
export type ProfitChoice = z.infer<typeof ProfitChoice>;

const SignedPaise = z.number().int();

/** One partner's line in the sharing (YC3). */
export const ProfitShareRow = z.object({
	partnerId: z.string(),
	name: z.string(),
	/** The ratio over the year, days weighted when a deed changed. */
	sharePercent: z.number(),
	interestPaise: SignedPaise,
	/** The part of the interest within 12% a year, allowed for tax. */
	interestAllowedPaise: SignedPaise,
	remunerationPaise: SignedPaise,
	sharePaise: SignedPaise,
	totalPaise: SignedPaise,
	/** TDS on interest and remuneration (s.194T, 10% once the year's total passes ₹20,000). */
	tdsPaise: SignedPaise,
});
export type ProfitShareRow = z.infer<typeof ProfitShareRow>;

/** What the chosen option posts, worked out on today's books (YC1, YC3). */
export const ProfitPlan = z.object({
	option: ProfitChoiceOption,
	profitPaise: SignedPaise,
	rows: z.array(ProfitShareRow),
	/** Firms and LLPs: book profit (after interest within 12%), the remuneration limit, and what goes over it. */
	bookProfitPaise: SignedPaise.nullable(),
	remunerationLimitPaise: SignedPaise.nullable(),
	remunerationDisallowedPaise: SignedPaise,
	interestDisallowedPaise: SignedPaise,
	/** Whether interest and remuneration are posted this year (a loss year only when the deed says so). */
	chargesApplied: z.boolean(),
	/** Proprietorship: drawings closed into capital, and the capital after. */
	drawingsPaise: SignedPaise,
	capitalAfterPaise: SignedPaise.nullable(),
	/** Company: what moves to general reserve. */
	reservePaise: SignedPaise,
	lines: z.array(
		z.object({ ledgerName: z.string(), debitPaise: SignedPaise, creditPaise: SignedPaise, narration: z.string() }),
	),
	problems: z.array(z.string()),
});
export type ProfitPlan = z.infer<typeof ProfitPlan>;

/** Who made a year-close mark, when, and why (kept on the year-close record). */
export const YearCloseMark = z.object({
	reason: z.string(),
	by: Id.nullable(),
	byName: z.string(),
	at: IsoDateTime,
});
export type YearCloseMark = z.infer<typeof YearCloseMark>;

/**
 * C-10 (owner, 23 Dec 2026): what makes a closed year final, after which nothing in it changes and a correction goes
 * only as a prior-period entry in the open year: its accounts were approved, it was audited, or its income-tax return
 * was filed.
 */
export const YEAR_FINAL_BASES = ['accounts_approved', 'audited', 'income_tax_return_filed'] as const;
export const YearFinalBasis = z.enum(YEAR_FINAL_BASES);
export type YearFinalBasis = z.infer<typeof YearFinalBasis>;

/** C-10: the "finalised" mark on a closed year: which of the three it rests on, that paper's day, and who set it. */
export const YearFinalised = z.object({
	basis: YearFinalBasis,
	/** The day the accounts were approved, the audit report was signed or the return was filed. */
	on: IsoDate,
	/** The paper's own reference (a UDIN, an acknowledgement number), when it has one. */
	reference: z.string().nullable().default(null),
	by: Id.nullable(),
	byName: z.string(),
	at: IsoDateTime,
});
export type YearFinalised = z.infer<typeof YearFinalised>;

/** C-10: a request to reopen the latest closed year, waiting for a second person who may lock months. */
export const YearReopenRequest = z.object({
	id: Id,
	reason: z.string(),
	askedBy: Id,
	askedByName: z.string(),
	askedAt: IsoDateTime,
	/**
	 * The last day it can be answered, from the dated rule data in force on the day it was asked (RS-YEARS
	 * `year_reopen_request_days`); null where no such entry is in force: it then waits until it is answered.
	 */
	lapsesOn: IsoDate.nullable().default(null),
});
export type YearReopenRequest = z.infer<typeof YearReopenRequest>;

/** C-10: one line of a year's history of closes and reopens; nothing here is ever overwritten. */
export const YearCloseEvent = z.object({
	kind: z.enum(['closed', 'reopen_asked', 'reopen_refused', 'reopen_lapsed', 'reopened', 'finalised']),
	by: Id.nullable(),
	byName: z.string(),
	at: IsoDateTime,
	reason: z.string().nullable().default(null),
	/** An answer's other person: who had asked (reopened, refused, lapsed). */
	askedByName: z.string().nullable().default(null),
	/** Reopened by the Administrator alone, because nobody else who may lock months was active. */
	alone: z.boolean().default(false),
	/** Finalised: the basis and its day. */
	basis: YearFinalBasis.nullable().default(null),
	on: IsoDate.nullable().default(null),
});
export type YearCloseEvent = z.infer<typeof YearCloseEvent>;

/** C-10: ask to reopen the latest closed year. */
export const YearReopenAsk = z.object({ reason: z.string().trim().min(10).max(500) });
export type YearReopenAsk = z.infer<typeof YearReopenAsk>;

/** C-10: the second person's answer to a standing request, named by its id so an old screen answers nothing newer. */
export const YearReopenAnswer = z
	.object({
		requestId: Id,
		approve: z.boolean(),
		reason: z.string().trim().max(500).default(''),
	})
	.refine((answer) => answer.approve || answer.reason.length >= 10, { message: 'reason_needed', path: ['reason'] });
export type YearReopenAnswer = z.infer<typeof YearReopenAnswer>;

/** C-10: mark a closed year as finalised. */
export const YearFinalise = z.object({
	basis: YearFinalBasis,
	on: IsoDate,
	reference: z.string().trim().max(80).nullable().default(null),
});
export type YearFinalise = z.infer<typeof YearFinalise>;

/** A-27: how the year-end stock stands. */
export const YearEndStock = z.object({
	yearEnd: IsoDate,
	/** The distance in days a full count may lie from the year's end without a reason (null: none set or in force). */
	rollDays: z.number().int().nonnegative().nullable(),
	rollDaysFrom: z.enum(['company', 'rule_data', 'none']),
	cycleCounts: z.boolean(),
	locations: z.array(
		z.object({
			locationId: Id,
			name: z.string(),
			how: z
				.enum(['counted_on_year_end', 'worked_back', 'worked_forward', 'cycle_counts', 'not_counted'])
				.nullable(),
			countId: Id.nullable(),
			countNumber: z.string().nullable(),
			countedOn: IsoDate.nullable(),
			/** Days from the year's end to the count (negative before it). */
			daysFromYearEnd: z.number().int().nullable(),
			/** The reason a count further than the distance was accepted, or the not-counted note. */
			mark: YearCloseMark.nullable(),
			/** Cycle counts: items held at the year's end that no count of the year counted. */
			notCountedItems: z.number().int().nonnegative().nullable(),
		}),
	),
	/** Full counts further from the year's end than the distance, which count for the year only with a reason. */
	farCounts: z.array(
		z.object({
			countId: Id,
			number: z.string(),
			locationId: Id.nullable(),
			countedOn: IsoDate,
			daysFromYearEnd: z.number().int(),
			accepted: YearCloseMark.nullable(),
		}),
	),
});
export type YearEndStock = z.infer<typeof YearEndStock>;

export const YearCloseView = z.object({
	year: z.string(),
	from: IsoDate,
	to: IsoDate,
	kind: BusinessKind,
	/** The choice in force (saved, or the kind's default) and the choices the kind offers. */
	profitChoice: ProfitChoice,
	profitChoices: z.array(ProfitChoiceOption),
	profitPlan: ProfitPlan.nullable(),
	profitVoucherId: Id.nullable(),
	checks: z.array(YearCloseCheck),
	done: z.number().int(),
	/** Whether the closing entries, and the close itself, may go ahead now. */
	canPostClosing: z.boolean(),
	canClose: z.boolean(),
	closingVoucherId: Id.nullable(),
	profitPaise: z.number().int().nullable(),
	suspenseNote: z.string().nullable(),
	accrualsConfirmedAt: IsoDateTime.nullable(),
	closedAt: IsoDateTime.nullable(),
	closedBy: Id.nullable(),
	/**
	 * V-15: each bank account at the year's end: its balance in the books, the statement balance the accountant
	 * confirmed for that day (null: none), and how it stands (left out: switched off with nothing in it).
	 */
	banks: z
		.array(
			z.object({
				bankAccountId: Id,
				name: z.string(),
				state: z.enum(['left_out', 'reconciled', 'confirmed', 'open']),
				booksPaise: z.number().int(),
				confirmedPaise: z.number().int().nullable(),
			}),
		)
		.default([]),
	/**
	 * A-27, V-17: how each warehouse's year-end stock is settled (a full count on the year's last day, one worked back
	 * or forward to it, cycle counts, or the owner's not-counted note), the rules read, and the full counts further
	 * from the year's end than the distance that may be accepted with a reason. Null where stock isn't kept.
	 */
	stock: YearEndStock.nullable().default(null),
	/**
	 * C-19 (second-pass review): the months someone was on the rolls, from the books start, with their run's state, or
	 * the owner's logged "paid outside the app" mark.
	 */
	payroll: z
		.array(
			z.object({
				month: YearMonth,
				state: z.enum(['posted', 'outside', 'open']),
				outside: YearCloseMark.nullable(),
			}),
		)
		.default([]),
	/** C-10: the finalised mark; once set nothing in the year changes. */
	finalised: YearFinalised.nullable().default(null),
	/** C-10: the request to reopen that stands now (a lapsed one is not shown). */
	reopenRequest: YearReopenRequest.nullable().default(null),
	/** C-10: every close, request, answer, reopen and the finalised mark, oldest first. */
	history: z.array(YearCloseEvent).default([]),
	/**
	 * C-10: why the year can't be asked to reopen now (`year_not_closed`, `year_finalised`, `year_later_closed`), or
	 * null when it can; `laterYear` names the later closed year that must be reopened first.
	 */
	reopenBlocked: z.string().nullable().default(null),
	laterYear: z.string().nullable().default(null),
	/**
	 * C-10: the people who may lock months (active accounts), listed while the year is closed and not finalised. A
	 * reopening is approved by one of them other than the asker; when the asker is the only one, the Administrator
	 * reopens alone, with a reason.
	 */
	lockHolders: z.array(z.object({ userId: Id, name: z.string() })).default([]),
	/** C-10: reopened since its closing entries were posted: they are posted again before the year closes again. */
	closingOutOfDate: z.boolean().default(false),
	/**
	 * C-10: the year before was reopened after this year's figures were worked out from it (partners' interest on
	 * capital, closing entries already posted): this year's closing entries are posted again once that year is closed.
	 */
	openingChanged: z.object({ year: z.string(), at: IsoDateTime }).nullable().default(null),
	/** DT-06: the year before, inside the books and not closed yet: this year closes only after it. */
	waitsForYear: z.string().nullable().default(null),
});
export type YearCloseView = z.infer<typeof YearCloseView>;

/** A-27: the owner's (or a super admin's) note that a warehouse was not physically counted; null takes it back. */
export const YearCloseStockNote = z.object({
	/** The warehouse; null for every warehouse. */
	locationId: Id.nullable(),
	reason: z.string().trim().min(10).max(500).nullable(),
});
export type YearCloseStockNote = z.infer<typeof YearCloseStockNote>;

/** A-27: a full count further from the year's end than the distance, accepted for the year with a reason; null withdraws. */
export const YearCloseCountAccept = z.object({ reason: z.string().trim().min(10).max(500).nullable() });
export type YearCloseCountAccept = z.infer<typeof YearCloseCountAccept>;

/** C-19: months the owner paid the staff outside the app, marked with the reason; null reason takes the mark back. */
export const YearClosePayrollOutside = z.object({
	months: z.array(YearMonth).min(1).max(12),
	reason: z.string().trim().min(10).max(500).nullable(),
});
export type YearClosePayrollOutside = z.infer<typeof YearClosePayrollOutside>;

/**
 * A-27 (SA 501): a count's lines worked to the year's last day from the movements that happened in between (by the
 * day they happened, the moment recorded for rows that carry no day): what was found, the books' and the physical
 * quantity at the year's end, and the difference there.
 */
export const YearEndCountLines = z.object({
	countId: Id,
	number: z.string(),
	locationId: Id.nullable(),
	countedOn: IsoDate,
	yearEnd: IsoDate,
	direction: z.enum(['back', 'forward', 'none']),
	lines: z.array(
		z.object({
			variantId: Id,
			sku: z.string(),
			title: z.string(),
			soldBy: z.enum(['piece', 'metre']),
			counted: z.number().int().nullable(),
			movedBetween: z.number().int(),
			booksAtYearEnd: z.number().int(),
			physicalAtYearEnd: z.number().int().nullable(),
			differenceAtYearEnd: z.number().int().nullable(),
		}),
	),
});
export type YearEndCountLines = z.infer<typeof YearEndCountLines>;

/**
 * V-15: a bank account's balance on the year's last day as its statement (or the bank's balance confirmation) shows it:
 * negative when overdrawn or owed. Null takes a confirmation back.
 */
export const YearCloseBankConfirm = z.object({
	statementBalanceINR: z.number().min(-1e12).max(1e12).nullable(),
});
export type YearCloseBankConfirm = z.infer<typeof YearCloseBankConfirm>;

/** T3 actions: confirm accruals and prepaid expenses are in, or carry what is left in suspense with a note. */
export const YearCloseConfirm = z.object({
	accruals: z.boolean().default(false),
	suspenseNote: z.string().trim().max(300).nullable().default(null),
	/** YC1: where the profit goes; takes effect when the closing entries are posted (again). */
	profitChoice: ProfitChoice.nullable().default(null),
});
export type YearCloseConfirm = z.infer<typeof YearCloseConfirm>;
