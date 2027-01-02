import { z } from 'zod';

import { EnteredINR, FormKey, Id, IsoDateTime } from './common';
import { Gstin } from './gst';
import { LateDocumentChoice, VoucherDraftLine, YearMonth } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Fixed assets (accounts brief R1–R4): the register, each asset's book and tax depreciation, and the month's
 * depreciation run posted once as one journal.
 */

export const AssetMethod = z.enum(['slm', 'wdv']);
export type AssetMethod = z.infer<typeof AssetMethod>;

/**
 * `cancelled`: never an asset of the business after all. Its bill was cancelled while nothing had been charged on it,
 * or it was entered as an asset by mistake and its cost moved to the right ledger. Kept for its history.
 */
export const AssetStatus = z.enum(['active', 'disposed', 'cancelled']);
export type AssetStatus = z.infer<typeof AssetStatus>;

/**
 * How the asset reaches the books: its purchase is already posted (F-06: in the ledger under Fixed assets that holds
 * its cost, its kind's ledger when none is named), or this posts Asset Dr against a ledger.
 */
export const AssetAcquisition = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('books'), ledgerId: Id.optional() }),
	z.object({ kind: z.literal('post'), ledgerId: Id }),
]);
export type AssetAcquisition = z.infer<typeof AssetAcquisition>;

export const FixedAssetWrite = z.object({
	/** As long as an expense bill's line may be: equipment on a bill takes its line's words. */
	name: z.string().trim().min(1).max(200),
	categoryKey: z.string().trim().min(2).max(40),
	locationId: Id,
	costINR: EnteredINR.positive().max(100_000_000_000),
	putToUseOn: IsoDate,
	method: AssetMethod.default('slm'),
	lifeMonths: z.number().int().min(1).max(1200),
	residualINR: EnteredINR,
	run: z.enum(['monthly', 'yearly']).default('monthly'),
	taxRatePct: z.number().min(0).max(100),
	inputGst: z.enum(['claimed', 'blocked']).default('claimed'),
	/** Where it came from, as the owner wrote it (a purchase entry and line, a bill), or a bill's number and supplier. */
	reference: z.string().trim().max(260).default(''),
	/**
	 * V-14 (CA round 4 K1.1 a): an asset used before the books start comes in at its original cost and date with the
	 * depreciation the earlier books charged up to the books' eve; these books depreciate it from their first month.
	 * Such an asset is refused until this is answered (0 when nothing was charged); any other leaves it out.
	 */
	depreciationBeforeBooksINR: EnteredINR.max(100_000_000_000).optional(),
	acquisition: AssetAcquisition.default({ kind: 'books' }),
});
export type FixedAssetWrite = z.infer<typeof FixedAssetWrite>;
export type FixedAssetWriteInput = z.input<typeof FixedAssetWrite>;

/** An asset added on the form, with the key made when the form opened: one opening adds one asset, however often it is sent. */
export const FixedAssetCreate = FixedAssetWrite.extend({ requestKey: FormKey });
export type FixedAssetCreate = z.infer<typeof FixedAssetCreate>;
export type FixedAssetCreateInput = z.input<typeof FixedAssetCreate>;

/**
 * A month's depreciation as it was charged on one asset. `chargedIn`: the month whose run posted it, when that is a
 * later one (an asset that joined after its month was posted, or one depreciated once a year).
 */
export const AssetMonthCharge = z.object({
	month: YearMonth,
	paise: z.number().int().nonnegative(),
	chargedIn: YearMonth.optional(),
});
export type AssetMonthCharge = z.infer<typeof AssetMonthCharge>;

const GstStateCode = z.string().regex(/^\d{2}$/);
const PaiseAmount = z.number().int().nonnegative();

/** The tax invoice an asset was sold on, and its buyer. */
export const AssetSale = z.object({
	invoiceNumber: z.string().trim().min(1).max(40),
	buyerName: z.string().trim().min(2).max(120),
	buyerGstin: Gstin.nullable().default(null),
	/** The place of supply (a GST State code): another State than the seller's registration means IGST. */
	stateCode: GstStateCode,
	/** The asset's HSN code, as its invoice shows it. */
	hsn: z.string().regex(/^\d{4}(\d{2}){0,2}$/),
	/** A GST rate in force on the day of the sale. */
	gstRatePct: z.number().min(0).max(100),
});
export type AssetSale = z.infer<typeof AssetSale>;

/** GST payable on a sale beyond the tax on its price, by head. It cannot be charged to the buyer. */
export const AssetExtraGst = z.object({
	cgstINR: EnteredINR.default(0),
	sgstINR: EnteredINR.default(0),
	igstINR: EnteredINR.default(0),
});
export type AssetExtraGst = z.infer<typeof AssetExtraGst>;

/** What a disposal comes to, in paise. `depreciationPaise` is below zero when months charged after the day are taken back. */
export const AssetDisposalFigures = z.object({
	depreciationPaise: z.number().int(),
	/** All the depreciation taken on the asset, up to the day it went. */
	accumulatedPaise: PaiseAmount,
	/** Cost less that depreciation: what the asset stood at on the day it went. */
	bookValuePaise: PaiseAmount,
	pricePaise: PaiseAmount,
	cgstPaise: PaiseAmount,
	sgstPaise: PaiseAmount,
	igstPaise: PaiseAmount,
	roundOffPaise: z.number().int(),
	/** The price with its GST in whole rupees: the money the buyer pays. */
	receivedPaise: PaiseAmount,
	extraGstPaise: PaiseAmount,
	/** Profit on the sale, or a loss below zero. */
	resultPaise: z.number().int(),
});
export type AssetDisposalFigures = z.infer<typeof AssetDisposalFigures>;

/**
 * How a disposal stands in the books: posted from the register (`voucherId`), or entered before by a hand journal the
 * accountant named (`journalNumber`). Absent on an asset marked disposed while a disposal posted nothing.
 */
export const AssetDisposalEntry = z.object({
	voucherId: Id.nullable(),
	journalNumber: z.string().nullable().default(null),
	/** The day the books carry it: the day it went, or the first open day when that month was shut. */
	bookedOn: IsoDate,
	figures: AssetDisposalFigures.nullable().default(null),
	receivedInLedgerId: Id.nullable().default(null),
	sale: AssetSale.nullable().default(null),
	extraGst: AssetExtraGst.nullable().default(null),
	/**
	 * The GST registration the sale is reported under. Copied from the asset's location in the disposal's transaction
	 * and kept as issued on purpose: a location linked elsewhere later doesn't move a sale already made.
	 */
	gstRegistrationId: Id.nullable().default(null),
	/** The asset's depreciation as it stood before, which undoing the disposal puts back. */
	before: z.object({
		accumulatedPaise: PaiseAmount,
		depreciatedThrough: YearMonth.nullable(),
		charges: z.array(AssetMonthCharge),
	}),
	by: Id.nullable(),
	at: IsoDateTime,
});
export type AssetDisposalEntry = z.infer<typeof AssetDisposalEntry>;

/** The credit note a sold asset was taken back with: the number on the paper given to the buyer, and its day. */
export const AssetSaleNote = z.object({ number: z.string().trim().min(1).max(40), date: IsoDate });
export type AssetSaleNote = z.infer<typeof AssetSaleNote>;

/**
 * A sale with GST that was taken back; the asset is in use again. Copied from the disposal and kept as issued on
 * purpose: the GST returns read it (the documents issued, the sale of a month already filed, its credit note) after the
 * asset's own `disposal` is gone.
 *
 * `note` null: undone in the sale's own GST month, so the sale left that month's return and only its number stays, as
 * cancelled. With a note: the sale stays in the return of the month it was booked in, and the note lowers the return of
 * the month of `takenBackOn`.
 */
export const AssetSaleTakenBack = z.object({
	/** Which of the asset's disposals it was (`disposalRuns`), as its voucher's key counts them. */
	run: z.number().int().positive(),
	soldOn: IsoDate,
	bookedOn: IsoDate,
	figures: AssetDisposalFigures,
	sale: AssetSale.nullable(),
	extraGst: AssetExtraGst.nullable(),
	gstRegistrationId: Id.nullable(),
	soldAt: IsoDateTime,
	note: AssetSaleNote.nullable(),
	/** The day the books carry the undo or the note. */
	takenBackOn: IsoDate,
	voucherId: Id.nullable(),
	reason: z.string(),
	by: Id.nullable(),
	at: IsoDateTime,
});
export type AssetSaleTakenBack = z.infer<typeof AssetSaleTakenBack>;

/** Why an asset left the register without being sold or scrapped. */
export const AssetCancellation = z.object({
	kind: z.enum(['bill_cancelled', 'not_an_asset', 'purchase_undone']),
	on: IsoDate,
	reason: z.string(),
	/** The voucher that took its cost out; and, for an asset entered by mistake, the ledger the cost moved to. */
	voucherId: Id.nullable().default(null),
	ledgerId: Id.nullable().default(null),
	by: Id.nullable(),
	at: IsoDateTime,
});
export type AssetCancellation = z.infer<typeof AssetCancellation>;

export const FixedAsset = FixedAssetWrite.omit({ acquisition: true }).extend({
	id: Id,
	/** FA-0007. */
	tag: z.string(),
	status: AssetStatus,
	disposedOn: IsoDate.nullable().default(null),
	disposalINR: z.number().nonnegative().nullable().default(null),
	/** Book depreciation taken so far (paise), and the last month it was taken for. */
	accumulatedPaise: z.number().int().nonnegative().default(0),
	depreciatedThrough: YearMonth.nullable().default(null),
	/** What each month charged, from the first month the register kept it. */
	charges: z.array(AssetMonthCharge).default([]),
	/**
	 * Written-down value: the book value (paise) the books' year being charged started from, by the year's first day.
	 * Kept when the year's first month is charged, so every month of the year takes the same twelfth.
	 */
	yearOpening: z.object({ from: IsoDate, paise: z.number().int().nonnegative() }).nullable().optional(),
	disposal: AssetDisposalEntry.nullable().default(null),
	/** How many disposals were posted for it, undone ones included: each has a key of its own. */
	disposalRuns: z.number().int().nonnegative().default(0),
	/** Its sales with GST that were taken back, oldest first. */
	salesTakenBack: z.array(AssetSaleTakenBack).default([]),
	cancellation: AssetCancellation.nullable().default(null),
	assetLedgerId: Id,
	acquisitionVoucherId: Id.nullable().default(null),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type FixedAsset = z.infer<typeof FixedAsset>;

export const FixedAssetEdit = FixedAssetWrite.omit({ acquisition: true, costINR: true, putToUseOn: true }).extend({
	/** F-06: the ledger under Fixed assets that holds an asset already in the books (left out: unchanged). */
	assetLedgerId: Id.optional(),
	version: z.number().int().nonnegative(),
});
export type FixedAssetEdit = z.infer<typeof FixedAssetEdit>;

export const AssetDisposal = z
	.object({
		on: IsoDate,
		/** The price without GST (0 when scrapped or given away for nothing). */
		proceedsINR: EnteredINR.max(100_000_000_000),
		/** The cash box or bank ledger the money went into; needed with a price. */
		receivedInLedgerId: Id.nullable().default(null),
		/** Its tax invoice; left out when no GST was charged. */
		sale: AssetSale.nullable().default(null),
		extraGst: AssetExtraGst.nullable().default(null),
		version: z.number().int().nonnegative(),
	})
	.extend(LateDocumentChoice.shape);
export type AssetDisposal = z.infer<typeof AssetDisposal>;
export type AssetDisposalInput = z.input<typeof AssetDisposal>;

/** An asset marked disposed whose entry in the books was made by hand: the voucher that made it. */
export const AssetDisposalJournalled = z.object({
	voucherNumber: z.string().trim().min(1).max(40),
	version: z.number().int().nonnegative(),
});
export type AssetDisposalJournalled = z.infer<typeof AssetDisposalJournalled>;

export const AssetDisposalUndo = z.object({
	reason: z.string().trim().min(3).max(300),
	version: z.number().int().nonnegative(),
});
export type AssetDisposalUndo = z.infer<typeof AssetDisposalUndo>;

/** A credit note given for a sold asset the buyer sent back, or whose GST month is shut: the asset is in use again. */
export const AssetSaleNoteWrite = z
	.object({
		number: AssetSaleNote.shape.number,
		on: IsoDate,
		reason: z.string().trim().min(3).max(300),
		version: z.number().int().nonnegative(),
	})
	.extend(LateDocumentChoice.shape);
export type AssetSaleNoteWrite = z.infer<typeof AssetSaleNoteWrite>;
export type AssetSaleNoteWriteInput = z.input<typeof AssetSaleNoteWrite>;

/**
 * An asset entered by mistake: its cost moves to the ledger it belonged to on `on`, and the depreciation these books
 * charged on it is taken back.
 */
export const AssetCorrection = z
	.object({
		on: IsoDate,
		ledgerId: Id,
		reason: z.string().trim().min(3).max(300),
		version: z.number().int().nonnegative(),
	})
	.extend(LateDocumentChoice.shape);
export type AssetCorrection = z.infer<typeof AssetCorrection>;
export type AssetCorrectionInput = z.input<typeof AssetCorrection>;

/** The purchase the register posted for an asset, taken back: the asset leaves the register with it. */
export const AssetPurchaseUndo = AssetDisposalUndo;
export type AssetPurchaseUndo = z.infer<typeof AssetPurchaseUndo>;

/** A month's posted depreciation taken back, the latest month first. */
export const DepreciationUndo = z.object({ reason: z.string().trim().min(3).max(300) });
export type DepreciationUndo = z.infer<typeof DepreciationUndo>;

export const DepreciationRow = z.object({
	assetId: Id,
	tag: z.string(),
	name: z.string(),
	method: AssetMethod,
	lifeMonths: z.number().int(),
	costPaise: z.number().int(),
	thisMonthPaise: z.number().int(),
	bookValueAfterPaise: z.number().int(),
	/** The first month the row charges: earlier than the run's for an asset that joined after those months were posted. */
	fromMonth: YearMonth.optional(),
});
export type DepreciationRow = z.infer<typeof DepreciationRow>;

/** R3: a month's depreciation, before or after it is posted. */
export const DepreciationRun = z.object({
	month: YearMonth,
	rows: z.array(DepreciationRow),
	totalPaise: z.number().int(),
	/** The journal, once posted for the month. */
	voucherId: Id.nullable(),
	/**
	 * Tags of written-down-value assets with no residual value, which hold the month: that method has no rate without
	 * one, so each is given a residual value or moved to straight line first.
	 */
	needResidual: z.array(z.string()).default([]),
	/**
	 * Tags of assets put to use before the books start with nothing said of what the earlier books charged, which hold
	 * the month: these books would depreciate their whole value again.
	 */
	needEarlier: z.array(z.string()).default([]),
});
export type DepreciationRun = z.infer<typeof DepreciationRun>;

/** V-14, F-06: the asset register tied to the ledgers under Fixed assets on a day (`on`, left out: today). */
export const AssetLedgerTieQuery = z.object({ on: IsoDate.optional() });
export type AssetLedgerTieQuery = z.infer<typeof AssetLedgerTieQuery>;

export const AssetLedgerTie = z.object({
	on: IsoDate,
	/**
	 * Each ledger under Fixed assets but the accumulated depreciation: the cost of the assets the register files in it
	 * (put to use by the day and still in the books on it), its balance in the books (debit positive) and the
	 * difference; a ledger with no asset shows its balance as the difference.
	 */
	ledgers: z.array(
		z.object({
			ledgerId: Id,
			name: z.string(),
			assets: z.number().int().nonnegative(),
			registerPaise: z.number().int(),
			booksPaise: z.number().int(),
			differencePaise: z.number().int(),
		}),
	),
	/**
	 * Depreciation taken: the register against the accumulated depreciation ledger (its credit shown positive). Known
	 * on the books' eve (the earlier books' depreciation, CA round 4 K1.1) and from the last month posted onwards;
	 * null on a day between, where the register keeps no month-by-month figure.
	 */
	accumulated: z
		.object({
			ledgerId: Id.nullable(),
			registerPaise: z.number().int(),
			booksPaise: z.number().int(),
			differencePaise: z.number().int(),
		})
		.nullable(),
});
export type AssetLedgerTie = z.infer<typeof AssetLedgerTie>;

/**
 * Written-down-value assets whose months charged by a twelfth of the yearly rate on each month's own book value come
 * to less than the yearly rate on the year's opening value (Schedule II). Posted months stay as posted.
 */
export const AssetMethodCheck = z.object({
	rows: z.array(
		z.object({
			assetId: Id,
			tag: z.string(),
			name: z.string(),
			fromMonth: YearMonth,
			throughMonth: YearMonth,
			takenPaise: z.number().int(),
			byMethodPaise: z.number().int(),
			/** Above zero: the method asks for more than was taken. */
			differencePaise: z.number().int(),
		}),
	),
});
export type AssetMethodCheck = z.infer<typeof AssetMethodCheck>;

/** R2's presets: each kind's Schedule II life and Income Tax block rate, and the residual % suggested. */
export const AssetCategories = z.object({
	categories: z.array(z.object({ key: z.string(), lifeYears: z.number(), taxRatePct: z.number() })),
	residualPercent: z.number(),
});
export type AssetCategories = z.infer<typeof AssetCategories>;

/* R5: rent and recurring entries, made on their day as drafts for someone to check and post. */

export const RecurringEntryWrite = z.object({
	what: z.string().trim().min(2).max(120),
	party: z.string().trim().max(120).default(''),
	kind: z.enum(['journal', 'payment']).default('journal'),
	every: z.enum(['monthDay', 'monthEnd']).default('monthDay'),
	/** The day of the month (1–28) for `monthDay`. */
	day: z.number().int().min(1).max(28).default(1),
	/** The draft's lines; an amount of 0 is filled in by whoever checks it ("from last bill"). */
	lines: z.array(VoucherDraftLine).min(1).max(20),
	/** A journal undone the next day (an expense accrued at month end, reversed on the 1st). */
	reverseNextDay: z.boolean().default(false),
	startOn: IsoDate,
	endOn: IsoDate.nullable().default(null),
	active: z.boolean().default(true),
});
export type RecurringEntryWrite = z.infer<typeof RecurringEntryWrite>;
export type RecurringEntryWriteInput = z.input<typeof RecurringEntryWrite>;

export const RecurringEntry = RecurringEntryWrite.extend({
	id: Id,
	/** The next day a draft is made. */
	nextOn: IsoDate,
	/** The latest day a draft was made for. No day up to it is picked again. */
	lastMadeOn: IsoDate.nullable().default(null),
	lastDraftId: Id.nullable().default(null),
	/** Days of the schedule that went by with no draft, oldest first, until a person makes each one or lets it go. */
	missedOn: z.array(IsoDate).default([]),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type RecurringEntry = z.infer<typeof RecurringEntry>;

export const RecurringEntryEdit = RecurringEntryWrite.extend({ version: z.number().int().nonnegative() });
export type RecurringEntryEdit = z.infer<typeof RecurringEntryEdit>;

/** A day that was missed: its draft is made, or it isn't needed. */
export const RecurringMissedDay = z.object({
	day: IsoDate,
	make: z.boolean(),
	version: z.number().int().nonnegative(),
});
export type RecurringMissedDay = z.infer<typeof RecurringMissedDay>;
