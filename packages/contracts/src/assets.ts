import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { VoucherDraftLine, YearMonth } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Fixed assets (accounts brief R1–R4): the register, each asset's book and tax depreciation, and the month's
 * depreciation run posted once as one journal.
 */

export const AssetMethod = z.enum(['slm', 'wdv']);
export type AssetMethod = z.infer<typeof AssetMethod>;

export const AssetStatus = z.enum(['active', 'disposed']);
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
	name: z.string().trim().min(2).max(120),
	categoryKey: z.string().trim().min(2).max(40),
	locationId: Id,
	costINR: z.number().positive().max(100_000_000_000),
	putToUseOn: IsoDate,
	method: AssetMethod.default('slm'),
	lifeMonths: z.number().int().min(1).max(1200),
	residualINR: z.number().nonnegative(),
	run: z.enum(['monthly', 'yearly']).default('monthly'),
	taxRatePct: z.number().min(0).max(100),
	inputGst: z.enum(['claimed', 'blocked']).default('claimed'),
	/** Where it came from, as the owner wrote it (a purchase entry and line, a bill). */
	reference: z.string().trim().max(120).default(''),
	/**
	 * V-14 (CA round 4 K1.1 a): an asset used before the books start comes in at its original cost and date with the
	 * depreciation the earlier books charged up to the books' eve; these books depreciate it from their first month.
	 * Left out: none.
	 */
	depreciationBeforeBooksINR: z.number().nonnegative().max(100_000_000_000).optional(),
	acquisition: AssetAcquisition.default({ kind: 'books' }),
});
export type FixedAssetWrite = z.infer<typeof FixedAssetWrite>;
export type FixedAssetWriteInput = z.input<typeof FixedAssetWrite>;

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
	/**
	 * Written-down value (audit 2 A-23): the book value (paise) the financial year being depreciated started from,
	 * kept when the year's first month is charged so every month of the year takes the same twelfth (left out: none
	 * kept yet).
	 */
	yearOpening: z
		.object({ year: z.string().regex(/^\d{4}-\d{2}$/), paise: z.number().int().nonnegative() })
		.nullable()
		.optional(),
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

export const AssetDisposal = z.object({
	on: IsoDate,
	/** What it sold for (0 when scrapped). */
	proceedsINR: z.number().nonnegative(),
	version: z.number().int().nonnegative(),
});
export type AssetDisposal = z.infer<typeof AssetDisposal>;

export const DepreciationRow = z.object({
	assetId: Id,
	tag: z.string(),
	name: z.string(),
	method: AssetMethod,
	lifeMonths: z.number().int(),
	costPaise: z.number().int(),
	thisMonthPaise: z.number().int(),
	bookValueAfterPaise: z.number().int(),
});
export type DepreciationRow = z.infer<typeof DepreciationRow>;

/** R3: a month's depreciation, before or after it is posted. */
export const DepreciationRun = z.object({
	month: YearMonth,
	rows: z.array(DepreciationRow),
	totalPaise: z.number().int(),
	/** The journal, once posted for the month. */
	voucherId: Id.nullable(),
});
export type DepreciationRun = z.infer<typeof DepreciationRun>;

/** V-14, F-06: the asset register tied to the ledgers under Fixed assets on a day (`on`, left out: today). */
export const AssetLedgerTieQuery = z.object({ on: IsoDate.optional() });
export type AssetLedgerTieQuery = z.infer<typeof AssetLedgerTieQuery>;

export const AssetLedgerTie = z.object({
	on: IsoDate,
	/**
	 * Each ledger under Fixed assets but the accumulated depreciation: the cost of the assets the register files in it
	 * (put to use by the day, sold ones too while a sale posts nothing), its balance in the books (debit positive) and
	 * the difference; a ledger with no asset shows its balance as the difference.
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
 * Audit 2 A-23: each asset whose depreciation taken in these books differs from what its method charges for the same
 * months (the written-down-value months charged before the yearly working), for a one-off correction posted on
 * purpose after the CA's word; past vouchers are never re-posted.
 */
export const AssetMethodCheck = z.object({
	rows: z.array(
		z.object({
			assetId: Id,
			tag: z.string(),
			name: z.string(),
			method: AssetMethod,
			fromMonth: YearMonth,
			throughMonth: YearMonth,
			takenPaise: z.number().int(),
			byMethodPaise: z.number().int(),
			/** Positive: the method wants more than was taken. */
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
	lastMadeOn: IsoDate.nullable().default(null),
	lastDraftId: Id.nullable().default(null),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type RecurringEntry = z.infer<typeof RecurringEntry>;

export const RecurringEntryEdit = RecurringEntryWrite.extend({ version: z.number().int().nonnegative() });
export type RecurringEntryEdit = z.infer<typeof RecurringEntryEdit>;
