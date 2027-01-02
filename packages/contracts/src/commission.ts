import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { YearMonth } from './ledger';
import { PayrollRunStatus } from './payroll';
import { IsoDate } from './purchasing';
import {
	RuleBlockId,
	RuleIssueView,
	ruleBuilderSchemas,
	type RuleBand,
	type RuleBandsNode,
	type RuleCondition,
	type RuleConditionGroup,
	type RuleIfNode,
	type RuleNode,
	type RuleResultNode,
} from './rule-builder';

/**
 * Salesman and commission (brief decided by the owner on 23 Dec 2026, https://claude.ai/artifact/1Yg9P6ui5EFuf52N3oX91n).
 *
 * Every counter bill names one salesman from the counter shop's own staff, whether Sales commission is on or off (the
 * owner's note on R3-2), so reports always know who sold what. Commission is worked out only while Sales commission is
 * on for the business (R3-1) and for the shop (per location), on counter sales only for now (S10), by a commission rule
 * set built in the shared rule builder (S1): per line, on its taxable value, with when it is paid. A sale's commission
 * is earned on the bill and paid by payroll in the month its pay date falls in, never before the end of the return
 * window (S6). A return takes it back (S7); a leaver's on-hold commission is paid in the full and final settlement
 * (S8); the books show the expense on the sale day with a "Commission on hold" liability until payroll pays it (S9).
 *
 * Every amount is in rupees, kept to the paisa (owner's money rule, 19 Dec 2026).
 */

/** A rupee amount a rule holds (two decimals at most). */
export const CommissionAmountINR = z
	.number()
	.finite()
	.nonnegative()
	.max(10_000_000)
	.refine((value) => Math.abs(Math.round(value * 100) - value * 100) < 1e-6, { message: 'two_decimals' });
export type CommissionAmountINR = z.infer<typeof CommissionAmountINR>;

/** A rupee amount a draft may leave empty. */
const DraftAmount = CommissionAmountINR.nullable();

/**
 * What a condition can look at (picture c2): the line, the bill, the salesman and the month. `line.*` describes the
 * line in hand; the rest are the same for every line of the bill.
 */
export const CommissionConditionField = z.enum([
	'line.category',
	'line.mainCategory',
	'line.product',
	'line.taxableValue',
	'line.sellingPrice',
	'line.mrp',
	'line.discounted',
	'line.discountPercent',
	'line.onSaleEvent',
	'line.saleEvent',
	'line.soldBy',
	'line.quantity',
	'bill.value',
	'bill.pieces',
	'bill.paidBy',
	'bill.buyerHasGstin',
	'bill.store',
	'salesman.designation',
	'salesman.department',
	'salesman.person',
	'salesman.monthsSinceJoining',
	'month.dayOfWeek',
	'month.saleDate',
	'month.salesmanSales',
]);
export type CommissionConditionField = z.infer<typeof CommissionConditionField>;

/** Fields a "Choose by value" block can band on (the slabs). */
export const CommissionBandField = z.enum([
	'line.taxableValue',
	'line.sellingPrice',
	'line.mrp',
	'line.discountPercent',
	'line.quantity',
	'bill.value',
	'bill.pieces',
	'salesman.monthsSinceJoining',
	'month.salesmanSales',
]);
export type CommissionBandField = z.infer<typeof CommissionBandField>;

/** A condition's value: a yes/no, a number, a text or id, a list, a number range, or a date range (a festival). */
export const CommissionConditionValue = z.union([
	z.boolean(),
	z.number().finite(),
	z.string().max(200),
	z.array(z.string().max(200)).max(200),
	z.tuple([z.number().finite(), z.number().finite()]),
	z.tuple([IsoDate, IsoDate]),
]);
export type CommissionConditionValue = z.infer<typeof CommissionConditionValue>;

/**
 * When a result is paid: in the month of the sale, or a number of days after it (30, 60, 90 or any number). Either way
 * never before the end of the return window (S6).
 */
export const CommissionPayWhen = z.discriminatedUnion('after', [
	z.object({ after: z.literal('saleMonth') }),
	z.object({ after: z.literal('days'), days: z.number().int().min(1).max(730).nullable() }),
]);
export type CommissionPayWhen = z.infer<typeof CommissionPayWhen>;

/**
 * What a branch ends in: a percentage of the line's taxable value, a rupee amount once per line or per piece, or
 * nothing (the line earns nothing). A result that earns says when it is paid.
 */
export const CommissionResult = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('percent'),
		percent: z.number().finite().min(0).max(100).nullable(),
		pay: CommissionPayWhen,
	}),
	z.object({
		kind: z.literal('amount'),
		amount: DraftAmount,
		per: z.enum(['line', 'piece']),
		pay: CommissionPayWhen,
	}),
	z.object({ kind: z.literal('nothing') }),
]);
export type CommissionResult = z.infer<typeof CommissionResult>;
export type CommissionResultKind = CommissionResult['kind'];

/**
 * The shared builder's blocks (decision S1) with commission's fields, values, band fields and results. Each schema is
 * declared with its named type, as shipping's are and for the same reason (see `shipping-rules.ts`).
 */
const CommissionTree = ruleBuilderSchemas({
	field: CommissionConditionField,
	value: CommissionConditionValue,
	bandField: CommissionBandField,
	result: CommissionResult,
});

export type CommissionCondition = RuleCondition<CommissionConditionField, CommissionConditionValue>;
export const CommissionCondition: z.ZodType<CommissionCondition> = CommissionTree.Condition;
export type CommissionConditionGroup = RuleConditionGroup<CommissionConditionField, CommissionConditionValue>;
export const CommissionConditionGroup: z.ZodType<CommissionConditionGroup> = CommissionTree.ConditionGroup;
export type CommissionResultNode = RuleResultNode<CommissionResult>;
export type CommissionIfNode = RuleIfNode<
	CommissionConditionField,
	CommissionConditionValue,
	CommissionBandField,
	CommissionResult
>;
export type CommissionBand = RuleBand<
	CommissionConditionField,
	CommissionConditionValue,
	CommissionBandField,
	CommissionResult
>;
export type CommissionBandsNode = RuleBandsNode<
	CommissionConditionField,
	CommissionConditionValue,
	CommissionBandField,
	CommissionResult
>;
export type CommissionNode = RuleNode<
	CommissionConditionField,
	CommissionConditionValue,
	CommissionBandField,
	CommissionResult
>;
export const CommissionNode: z.ZodType<CommissionNode> = CommissionTree.Node;

/**
 * A step: "For each line on the bill" (the only loop for now; a monthly target step is a later decision, S14). The
 * steps of a set add up per line.
 */
export const CommissionStep = z.object({
	id: RuleBlockId,
	scope: z.enum(['eachLine']).default('eachLine'),
	node: CommissionNode.nullable(),
});
export type CommissionStep = z.infer<typeof CommissionStep>;

/** Changes to the bill's total, in order, after the lines are added up ("at most ₹5,000 per bill"). */
export const CommissionAdjust = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('maximum'), id: RuleBlockId, amount: DraftAmount }),
	z.object({ kind: z.literal('minimum'), id: RuleBlockId, amount: DraftAmount }),
	/** Rounds the bill's total down to a multiple of this amount. */
	z.object({ kind: z.literal('roundDown'), id: RuleBlockId, to: DraftAmount }),
]);
export type CommissionAdjust = z.infer<typeof CommissionAdjust>;

/** What earns nothing beyond what never earns (GST, gift cards sold, pieces taken back). */
export const CommissionLeavesOut = z.object({
	/** Pieces on a sale event earn nothing. */
	saleEventPieces: z.boolean().default(false),
	/** Pieces sold more than this % below MRP earn nothing; null: no limit. */
	discountAbovePercent: z.number().finite().min(0).max(100).nullable().default(null),
});
export type CommissionLeavesOut = z.infer<typeof CommissionLeavesOut>;

/** The days a version applies to sales made on (inclusive); null: no start or no end. */
export const CommissionInForce = z.object({
	from: IsoDate.nullable().default(null),
	to: IsoDate.nullable().default(null),
});
export type CommissionInForce = z.infer<typeof CommissionInForce>;

/** The blocks of a commission rule set (picture c1). */
export const CommissionRuleSetBody = z.object({
	steps: z.array(CommissionStep).max(5),
	/** Combine the lines: add up every line, or the highest line only. */
	combine: z.enum(['sum', 'highest']).default('sum'),
	adjust: z.array(CommissionAdjust).max(10).default([]),
	leavesOut: CommissionLeavesOut.default({ saleEventPieces: false, discountAbovePercent: null }),
	inForce: CommissionInForce.default({ from: null, to: null }),
});
export type CommissionRuleSetBody = z.infer<typeof CommissionRuleSetBody>;
export type CommissionRuleSetBodyInput = z.input<typeof CommissionRuleSetBody>;

/** Which sales a set is meant for; only counter sales earn for now (S10). */
export const CommissionRuleSetUse = z.enum(['counter', 'adminOrders', 'both']);
export type CommissionRuleSetUse = z.infer<typeof CommissionRuleSetUse>;

/* ---------------------------------------------------------------------------------------------- */
/* What the engine works out: a sale snapshot built on the server from the bill                   */
/* ---------------------------------------------------------------------------------------------- */

/** How a bill was paid, for `bill.paidBy`; a gift card or the wallet never lowers commission. */
export const CommissionPaidBy = z.enum(['cash', 'upi', 'card', 'wallet', 'giftCard']);
export type CommissionPaidBy = z.infer<typeof CommissionPaidBy>;

export const CommissionSaleLine = z.object({
	lineId: z.string().min(1),
	productId: Id,
	title: z.string(),
	categoryIds: z.array(Id).default([]),
	mainCategoryId: Id.nullable().default(null),
	soldBy: z.enum(['piece', 'metre']).default('piece'),
	/** Pieces, or metres of fabric. */
	quantity: z.number().positive(),
	/** After any discount on the line, before GST, in rupees: what commission is worked on. */
	taxableINR: z.number().nonnegative(),
	/** Per piece or metre, as sold (GST included at the counter). */
	sellingPriceINR: z.number().nonnegative(),
	mrpINR: z.number().nonnegative().nullable().default(null),
	onSaleEvent: z.boolean().default(false),
	saleEventId: Id.nullable().default(null),
	/** A gift card sold is money held for the buyer, not a sale: it never earns. */
	giftCard: z.boolean().default(false),
	/** The line's own return window, when it has one; else the shop's (S6). */
	returnWindowDays: z.number().int().nonnegative().nullable().default(null),
});
export type CommissionSaleLine = z.infer<typeof CommissionSaleLine>;
export type CommissionSaleLineInput = z.input<typeof CommissionSaleLine>;

export const CommissionSalesmanFacts = z.object({
	employeeId: Id,
	designation: z.string().default(''),
	department: z.string().default(''),
	joinedOn: IsoDate,
});
export type CommissionSalesmanFacts = z.infer<typeof CommissionSalesmanFacts>;

export const CommissionSale = z.object({
	saleDate: IsoDate,
	locationId: Id,
	paidBy: z.array(CommissionPaidBy).default([]),
	buyerHasGstin: z.boolean().default(false),
	lines: z.array(CommissionSaleLine).max(500),
	salesman: CommissionSalesmanFacts,
	/** The salesman's taxable counter sales this month before this bill (targets read it). */
	salesmanSalesThisMonthINR: z.number().nonnegative().default(0),
	/** The shop's return window in days (`accounts.returns`). */
	returnWindowDays: z.number().int().nonnegative(),
});
export type CommissionSale = z.infer<typeof CommissionSale>;
export type CommissionSaleInput = z.input<typeof CommissionSale>;

/** How one line's amount was worked out, for Try it, the statement and the entry ("V1 · band 3 · 2.5% · 90 days"). */
export const CommissionRuleTrace = z.object({
	stepId: z.string(),
	/** The blocks taken, outermost first. */
	path: z.array(z.string()),
	/** 1-based band of a Choose by value block, when the line took one. */
	band: z.number().int().positive().nullable().default(null),
	/** True when the line fell to an Otherwise. */
	otherwise: z.boolean().default(false),
	result: z.enum(['percent', 'amount', 'nothing', 'none']),
	percent: z.number().nullable().default(null),
	unitAmountINR: z.number().nullable().default(null),
	/** Days after the sale it is paid; null: in the month of the sale. */
	delayDays: z.number().int().nullable().default(null),
});
export type CommissionRuleTrace = z.infer<typeof CommissionRuleTrace>;

/* ---------------------------------------------------------------------------------------------- */
/* Stored rule sets, versions, test sales                                                         */
/* ---------------------------------------------------------------------------------------------- */

/** A sale kept with a rule set; each must still give its expected amount before a version goes live. */
export const CommissionTestSale = z.object({
	id: RuleBlockId,
	name: z.string().trim().min(1).max(80),
	locationId: Id.nullable().default(null),
	saleDate: IsoDate.nullable().default(null),
	employeeId: Id.nullable().default(null),
	lines: z
		.array(
			z.object({
				productId: Id,
				variationId: Id.nullable().default(null),
				quantity: z.number().int().positive().max(99),
			}),
		)
		.min(1)
		.max(50),
	/** Null until the amount it gives is accepted. */
	expectedINR: z.number().nonnegative().nullable(),
});
export type CommissionTestSale = z.infer<typeof CommissionTestSale>;

export const CommissionRuleSet = z.object({
	id: Id,
	name: z.string().trim().min(1).max(80),
	description: z.string().trim().max(300).default(''),
	use: CommissionRuleSetUse.default('counter'),
	/** Pre-made rule sets are seeded and locked; copies are `own`. */
	kind: z.enum(['premade', 'own']),
	premadeKey: z.string().max(40).nullable().default(null),
	copiedFromId: Id.nullable().default(null),
	/** The newest version made active; null until the first. */
	activeVersion: z.number().int().positive().nullable().default(null),
	/** The working copy; equals the active version's body when there are no unsaved changes. */
	draft: CommissionRuleSetBody,
	hasDraftChanges: z.boolean().default(true),
	testSales: z.array(CommissionTestSale).max(20).default([]),
	/** Optimistic concurrency: a save names the revision it started from. */
	revision: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
	updatedBy: z.string().nullable().default(null),
});
export type CommissionRuleSet = z.infer<typeof CommissionRuleSet>;

/** A version made active; never changed afterwards. Each commission entry names the version that worked it out. */
export const CommissionRuleSetVersion = z.object({
	ruleSetId: Id,
	version: z.number().int().positive(),
	body: CommissionRuleSetBody,
	activatedAt: IsoDateTime,
	activatedBy: z.string().nullable().default(null),
	acceptedChanges: z
		.array(z.object({ testSaleId: z.string(), fromINR: z.number().nullable(), toINR: z.number() }))
		.default([]),
});
export type CommissionRuleSetVersion = z.infer<typeof CommissionRuleSetVersion>;

/* ---------------------------------------------------------------------------------------------- */
/* Where commission rules apply: the business switch, each shop, exceptions                       */
/* ---------------------------------------------------------------------------------------------- */

export const CommissionShopSetting = z.object({
	locationId: Id,
	/** The shop's own switch; commission is worked out only while this and the business switch are on. */
	enabled: z.boolean().default(false),
	ruleSetId: Id.nullable().default(null),
	/** When the shop's switch or rule set last changed ("Since 1 Apr 2026"). */
	since: IsoDateTime.nullable().default(null),
	updatedBy: z.string().nullable().default(null),
});
export type CommissionShopSetting = z.infer<typeof CommissionShopSetting>;

export const CommissionSettings = z.object({
	/** Sales commission for the whole business (R3-1). */
	enabled: z.boolean().default(false),
	/** When and by whom the switch was last turned ("Off since 23 Dec 2026, turned off by Shop Owner"). */
	switchedAt: IsoDateTime.nullable().default(null),
	switchedBy: z.string().nullable().default(null),
	shops: z.array(CommissionShopSetting).max(200).default([]),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.optional(),
	updatedBy: z.string().nullable().default(null),
});
export type CommissionSettings = z.infer<typeof CommissionSettings>;

/** An exception: one person's own rule set, or a designation's, at every shop or one shop. */
export const CommissionExceptionTarget = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('employee'), employeeId: Id }),
	z.object({ kind: z.literal('designation'), designation: z.string().trim().min(1).max(80) }),
]);
export type CommissionExceptionTarget = z.infer<typeof CommissionExceptionTarget>;

/** What an exception gives: a rule set, or no commission at all. */
export const CommissionExceptionChoice = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('ruleSet'), ruleSetId: Id }),
	z.object({ kind: z.literal('none') }),
]);
export type CommissionExceptionChoice = z.infer<typeof CommissionExceptionChoice>;

export const CommissionException = z.object({
	id: Id,
	target: CommissionExceptionTarget,
	/** Null: every shop. */
	locationId: Id.nullable().default(null),
	choice: CommissionExceptionChoice,
	note: z.string().trim().max(200).default(''),
	since: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
	updatedBy: z.string().nullable().default(null),
});
export type CommissionException = z.infer<typeof CommissionException>;

/* ---------------------------------------------------------------------------------------------- */
/* Commission entries: what each sale earned, what was taken back, what payroll paid               */
/* ---------------------------------------------------------------------------------------------- */

/**
 * One line's commission (`earned`), or a minus line taking back commission already paid (`takeBack`, S7). The
 * salesman's name and code, the bill's numbers, the item and the rule set's name are copies kept as issued on purpose:
 * a statement keeps the facts of its day, so a renamed employee or rule set never changes a past line.
 */
export const CommissionEntry = z.object({
	id: Id,
	kind: z.enum(['earned', 'takeBack']),
	/**
	 * Once per (owner lock, any number of copies): what made it, so a second write of the same thing is refused by a
	 * unique index: `earn:sale:{orderId}:{lineId}:{stepId}`, `earn:change:{changeId}:…`, `back:cn:{creditNoteId}:{entryId}`,
	 * `back:change:{changeId}:{entryId}`; for a credit note undone, `earn:restore:{creditNoteId}:{entryId}`, or, once the
	 * bill's salesman was changed, `earn:restore:{creditNoteId}:{lineId}:{stepId}` and `back:restore:{creditNoteId}:{entryId}`.
	 */
	key: z.string().min(1).max(200),
	employeeId: Id,
	employeeName: z.string(),
	employeeCode: z.string().default(''),
	locationId: Id,
	orderId: Id,
	orderNumber: z.string(),
	invoiceId: Id.nullable().default(null),
	invoiceNumber: z.string().nullable().default(null),
	lineId: z.string(),
	/** The rule set's step that worked it out (a set's steps add up per line). */
	stepId: z.string().default(''),
	itemTitle: z.string(),
	saleDate: IsoDate,
	/** The line's taxable value (negative on a take-back of a return). */
	taxableINR: z.number(),
	/** What it earns now (positive) or takes back (negative); a return before payout cuts it down. */
	amountINR: z.number(),
	/** What it earned on the bill, before any cut. */
	earnedINR: z.number(),
	ruleSetId: Id.nullable().default(null),
	ruleSetName: z.string().default(''),
	ruleSetVersion: z.number().int().positive().nullable().default(null),
	trace: CommissionRuleTrace.nullable().default(null),
	/**
	 * The bill's and the salesman's facts the rules read beside the lines, as they were on the sale day: copies kept as
	 * issued on purpose, so a return works the bill out again the same way (a slab on the bill's value, a cap per bill).
	 */
	saleFacts: z
		.object({
			paidBy: z.array(CommissionPaidBy).default([]),
			buyerHasGstin: z.boolean().default(false),
			salesmanSalesThisMonthINR: z.number().nonnegative().default(0),
			designation: z.string().default(''),
			department: z.string().default(''),
			joinedOn: IsoDate,
			returnWindowDays: z.number().int().nonnegative(),
		})
		.nullable()
		.default(null),
	/** Not before the end of the return window; a take-back's is the day of the return. */
	payDate: IsoDate,
	/** The payroll run that paid it (earned) and its month; null while on hold or due. */
	paidMonth: YearMonth.nullable().default(null),
	paidRunId: Id.nullable().default(null),
	/** Cuts made before it was paid (a return, a changed salesman): no money moves. */
	cuts: z
		.array(
			z.object({
				at: IsoDateTime,
				by: z.string().nullable(),
				amountINR: z.number().nonnegative(),
				creditNoteId: Id.nullable().default(null),
				creditNoteNumber: z.string().nullable().default(null),
				reason: z.enum(['return', 'salesmanChanged']),
			}),
		)
		.default([]),
	/** A take-back: the entry it takes back from, and why. */
	takesBack: z
		.object({
			entryId: Id,
			creditNoteId: Id.nullable().default(null),
			creditNoteNumber: z.string().nullable().default(null),
			reason: z.enum(['return', 'salesmanChanged']),
			/** When the earned entry was paid ("paid in March"). */
			paidMonth: YearMonth.nullable().default(null),
		})
		.nullable()
		.default(null),
	/** A take-back's recoveries by payroll month: from the month's commission first, else a payslip deduction. */
	recovered: z.array(z.object({ month: YearMonth, amountINR: z.number().nonnegative(), runId: Id })).default([]),
	/**
	 * `open` while it counts; `cancelled` when cut to nothing before payout; `writtenOff` when a take-back is not
	 * recovered because the person has left (S8: a return after leaving is written off).
	 */
	status: z.enum(['open', 'cancelled', 'writtenOff']).default('open'),
	/**
	 * A take-back a full and final settlement could not recover: the payroll run that wrote the rest off, and how much,
	 * so that run's posting moves it from the on-hold ledger to the expense. Null on one written off the day it was
	 * made (the person had already left: the books never held it).
	 */
	writtenOffBy: z
		.object({ month: YearMonth, runId: Id, amountINR: z.number().nonnegative() })
		.nullable()
		.default(null),
	createdAt: IsoDateTime,
	createdBy: z.string().nullable().default(null),
	/** Optimistic concurrency: a write names the version it read. */
	version: z.number().int().nonnegative().default(0),
});
export type CommissionEntry = z.infer<typeof CommissionEntry>;
export type CommissionEntryInput = z.input<typeof CommissionEntry>;

/** Where an entry stands for a payroll month (d2's status column). */
export const CommissionEntryStatus = z.enum(['onHold', 'due', 'paid', 'takenBack']);
export type CommissionEntryStatus = z.infer<typeof CommissionEntryStatus>;

/* ---------------------------------------------------------------------------------------------- */
/* Admin API: Settings › Commission rules (b1, c1, c2), Where commission rules apply (b2, f1)      */
/* ---------------------------------------------------------------------------------------------- */

export const CommissionIssueView = RuleIssueView;
export type CommissionIssueView = RuleIssueView;

/** Where a rule set is used: shops that chose it, and exceptions. A set in use can't be deleted. */
export const CommissionRuleSetUsage = z.object({
	locationIds: z.array(Id),
	exceptionIds: z.array(Id),
});
export type CommissionRuleSetUsage = z.infer<typeof CommissionRuleSetUsage>;

export const AdminCommissionRuleSetRow = z.object({
	ruleSet: CommissionRuleSet,
	usage: CommissionRuleSetUsage,
	/** The names of the shops using it, for "Madhyamgram shop". */
	usedAt: z.array(z.string()).default([]),
	updatedByName: z.string().nullable().default(null),
});
export type AdminCommissionRuleSetRow = z.infer<typeof AdminCommissionRuleSetRow>;

export const AdminCommissionRuleSetDetail = z.object({
	ruleSet: CommissionRuleSet,
	usage: CommissionRuleSetUsage,
	usedAt: z.array(z.string()).default([]),
	versions: z.array(
		z.object({
			version: z.number().int().positive(),
			activatedAt: IsoDateTime,
			activatedBy: z.string().nullable(),
			inForce: CommissionInForce,
		}),
	),
	issues: z.array(CommissionIssueView),
	canActivate: z.boolean(),
});
export type AdminCommissionRuleSetDetail = z.infer<typeof AdminCommissionRuleSetDetail>;

/** New rule set: blank, or a copy of another (a pre-made one or the business's own). */
export const CommissionRuleSetCreate = z.object({
	name: z.string().trim().min(1).max(80),
	description: z.string().trim().max(300).default(''),
	use: CommissionRuleSetUse.default('counter'),
	copyFromId: Id.nullable().default(null),
});
export type CommissionRuleSetCreate = z.infer<typeof CommissionRuleSetCreate>;

/** Saves the working copy (a draft: payroll.edit, S13); never changes an active version. */
export const CommissionRuleSetSave = z.object({
	name: z.string().trim().min(1).max(80),
	description: z.string().trim().max(300).default(''),
	use: CommissionRuleSetUse.default('counter'),
	draft: CommissionRuleSetBody,
	testSales: z.array(CommissionTestSale).max(20).default([]),
	revision: z.number().int().nonnegative(),
});
export type CommissionRuleSetSave = z.infer<typeof CommissionRuleSetSave>;

/** Makes the saved working copy a new active version (payroll.post, S13); changed test sales are accepted by name. */
export const CommissionRuleSetActivate = z.object({
	revision: z.number().int().nonnegative(),
	acceptChanges: z
		.array(z.object({ testSaleId: z.string(), toINR: z.number().nonnegative() }))
		.max(20)
		.default([]),
});
export type CommissionRuleSetActivate = z.infer<typeof CommissionRuleSetActivate>;

export const CommissionTestSaleChange = z.object({
	testSaleId: z.string(),
	name: z.string(),
	fromINR: z.number().nullable(),
	toINR: z.number().nullable(),
});
export type CommissionTestSaleChange = z.infer<typeof CommissionTestSaleChange>;

export const CommissionRuleSetActivateResult = z.discriminatedUnion('outcome', [
	z.object({
		outcome: z.literal('activated'),
		version: z.number().int().positive(),
		detail: AdminCommissionRuleSetDetail,
	}),
	z.object({ outcome: z.literal('invalid'), issues: z.array(CommissionIssueView) }),
	/** Test sales whose amount would change; activate again with them in `acceptChanges`. */
	z.object({ outcome: z.literal('testSalesChanged'), changes: z.array(CommissionTestSaleChange) }),
]);
export type CommissionRuleSetActivateResult = z.infer<typeof CommissionRuleSetActivateResult>;

/** Try it on a sale (picture c1): a body, saved or not, worked out on real products, without saving anything. */
export const CommissionTryRequest = z.object({
	body: CommissionRuleSetBody,
	locationId: Id,
	saleDate: IsoDate,
	/** The salesman, for the salesman's fields; none: those conditions don't hold. */
	employeeId: Id.nullable().default(null),
	lines: z
		.array(
			z.object({
				productId: Id,
				variationId: Id.nullable().default(null),
				quantity: z.number().int().positive().max(99),
			}),
		)
		.min(1)
		.max(50),
	paidBy: z.array(CommissionPaidBy).max(5).default(['cash']),
	buyerHasGstin: z.boolean().default(false),
});
export type CommissionTryRequest = z.infer<typeof CommissionTryRequest>;

export const CommissionTryLine = z.object({
	lineId: z.string(),
	productId: Id,
	title: z.string(),
	quantity: z.number(),
	sellingPriceINR: z.number(),
	taxableINR: z.number(),
	amountINR: z.number(),
	/** Why it earns nothing, when it is left out: a gift card, a sale event, too far below MRP. */
	leftOut: z.enum(['giftCard', 'saleEvent', 'discount']).nullable().default(null),
	trace: z.array(CommissionRuleTrace),
	payDate: IsoDate.nullable(),
	/** The payroll month it reaches (the month of its pay date). */
	payrollMonth: YearMonth.nullable(),
});
export type CommissionTryLine = z.infer<typeof CommissionTryLine>;

export const CommissionTryResult = z.object({
	status: z.enum(['worked', 'noResult']),
	totalINR: z.number(),
	lines: z.array(CommissionTryLine),
	adjustments: z.array(z.object({ adjustId: z.string(), kind: z.string(), fromINR: z.number(), toINR: z.number() })),
	/** Where a branch gave no result (only possible in a draft). */
	noResult: z.array(z.object({ stepId: z.string(), lineIds: z.array(z.string()), blockId: z.string() })),
	/** Whether the body is in force on the sale date. */
	inForce: z.boolean(),
});
export type CommissionTryResult = z.infer<typeof CommissionTryResult>;

/** Settings › Commission rules › Where commission rules apply, as the page reads it. */
export const AdminCommissionWhere = z.object({
	/** The saved settings; a business that never saved them starts with Sales commission off. */
	settings: CommissionSettings,
	switchedByName: z.string().nullable().default(null),
	/** Shops with a counter (warehouses don't sell over a counter, so they aren't listed). */
	shops: z.array(
		z.object({
			locationId: Id,
			name: z.string(),
			enabled: z.boolean(),
			ruleSetId: Id.nullable(),
			ruleSetName: z.string().nullable(),
			activeVersion: z.number().int().positive().nullable(),
			since: IsoDateTime.nullable(),
		}),
	),
	exceptions: z.array(
		z.object({
			exception: CommissionException,
			/** "Anindita Roy · E003", or the designation. */
			employeeName: z.string().nullable(),
			employeeCode: z.string().nullable(),
			locationName: z.string().nullable(),
			ruleSetName: z.string().nullable(),
			activeVersion: z.number().int().positive().nullable(),
		}),
	),
	ruleSets: z.array(
		z.object({ id: Id, name: z.string(), kind: z.enum(['premade', 'own']), activeVersion: z.number().nullable() }),
	),
	/** Designations on the payroll, for a designation exception. */
	designations: z.array(z.string()),
	/**
	 * The people on the payroll today, for a person's exception: who they are and nothing of their pay. Sent with
	 * the page so someone who holds Pay payroll alone can add a person's exception (the employees list asks for See
	 * payroll, which this page does not). Read from the employees when the page is read, never kept.
	 */
	people: z
		.array(z.object({ employeeId: Id, name: z.string(), code: z.string(), designation: z.string() }))
		.default([]),
});
export type AdminCommissionWhere = z.infer<typeof AdminCommissionWhere>;

/** Turns Sales commission on or off for the whole business (payroll.post, audit trail). */
export const CommissionSwitchWrite = z.object({
	enabled: z.boolean(),
	revision: z.number().int().nonnegative(),
});
export type CommissionSwitchWrite = z.infer<typeof CommissionSwitchWrite>;

/** Each shop's switch and rule set (payroll.post). */
export const CommissionShopsWrite = z.object({
	shops: z.array(z.object({ locationId: Id, enabled: z.boolean(), ruleSetId: Id.nullable() })).max(200),
	revision: z.number().int().nonnegative(),
});
export type CommissionShopsWrite = z.infer<typeof CommissionShopsWrite>;

export const CommissionExceptionWrite = CommissionException.omit({
	id: true,
	since: true,
	updatedAt: true,
	updatedBy: true,
});
export type CommissionExceptionWrite = z.infer<typeof CommissionExceptionWrite>;

/** `PUT /admin/commission/exceptions/:id`: with the `updatedAt` of the exception it was filled from. */
export const CommissionExceptionUpdate = CommissionExceptionWrite.extend({ expectedUpdatedAt: IsoDateTime.nullable() });
export type CommissionExceptionUpdate = z.infer<typeof CommissionExceptionUpdate>;

/* ---------------------------------------------------------------------------------------------- */
/* The counter (a1, a2, f2) and the bill's salesman                                               */
/* ---------------------------------------------------------------------------------------------- */

/** The Sold by search: this shop's own staff on the payroll, not left, by name or employee code (S4). */
export const CounterSalesmenQuery = z.object({
	locationId: Id,
	q: z.string().trim().max(60).default(''),
});
export type CounterSalesmenQuery = z.infer<typeof CounterSalesmenQuery>;

/** One person the Sold by list offers ("Sohini Pal · E015 · Sales"). */
export const CounterSalesman = z.object({
	employeeId: Id,
	name: z.string(),
	code: z.string(),
	designation: z.string(),
});
export type CounterSalesman = z.infer<typeof CounterSalesman>;

export const CounterCommissionQuery = z.object({ locationId: Id });
export type CounterCommissionQuery = z.infer<typeof CounterCommissionQuery>;

/**
 * The Salesman card's help line (a2, f2): whether commission is worked out at this shop now, and the shop's rule set
 * and version in force today. Never an amount (S11).
 */
export const CounterCommissionStatus = z.object({
	businessOn: z.boolean(),
	shopOn: z.boolean(),
	ruleSet: z.object({ id: Id, name: z.string(), version: z.number().int().positive() }).nullable(),
});
export type CounterCommissionStatus = z.infer<typeof CounterCommissionStatus>;

/**
 * Changes a bill's salesman (order.edit, with a reason, in the order's history). While its commission isn't paid the
 * entries move to the new salesman; after that the old salesman's is taken back and the new one earns.
 */
export const OrderSalesmanWrite = z.object({
	employeeId: Id,
	reason: z.string().trim().min(3).max(300),
});
export type OrderSalesmanWrite = z.infer<typeof OrderSalesmanWrite>;

/* ---------------------------------------------------------------------------------------------- */
/* Payroll › Sales commission (d1, d2) and My commission                                          */
/* ---------------------------------------------------------------------------------------------- */

export const CommissionMonthQuery = z.object({ month: YearMonth });
export type CommissionMonthQuery = z.infer<typeof CommissionMonthQuery>;

const CommissionFigures = z.object({
	earnedThisYearINR: z.number(),
	onHoldINR: z.number(),
	dueINR: z.number(),
	paidINR: z.number(),
	takenBackINR: z.number(),
});

/** d1: each person's commission for the payroll month, with totals. */
export const CommissionMonthView = z.object({
	month: YearMonth,
	/** The month's payroll run, if prepared; an approved run has taken what was due. */
	runStatus: PayrollRunStatus.nullable(),
	/** Sales commission's business switch now (each page says when it is off, R3-6). */
	commissionOn: z.boolean(),
	rows: z.array(
		CommissionFigures.extend({
			employeeId: Id,
			name: z.string(),
			code: z.string(),
			locationId: Id,
			locationName: z.string(),
		}),
	),
	totals: CommissionFigures,
});
export type CommissionMonthView = z.infer<typeof CommissionMonthView>;

/** One line of a statement (d2): an entry and where it stands for the month asked. */
export const CommissionStatementRow = CommissionEntry.extend({
	/** Where it stands for the month asked (the Status column); `status` is the entry's own. */
	standing: CommissionEntryStatus,
	/** The payroll month it reaches or reached; null when it never will (taken back before payout). */
	payrollMonth: YearMonth.nullable(),
});
export type CommissionStatementRow = z.infer<typeof CommissionStatementRow>;

/** d2 and My commission: one person's commission, sale by sale. */
export const CommissionStatement = z.object({
	month: YearMonth,
	commissionOn: z.boolean(),
	employee: z.object({
		id: Id,
		name: z.string(),
		code: z.string(),
		designation: z.string(),
		locationId: Id,
		locationName: z.string(),
		/** The shop's rule set now, for "Madhyamgram — sales staff". */
		ruleSetName: z.string().nullable(),
	}),
	figures: CommissionFigures,
	counts: z.object({
		all: z.number().int(),
		onHold: z.number().int(),
		due: z.number().int(),
		paid: z.number().int(),
		takenBack: z.number().int(),
	}),
	rows: z.array(CommissionStatementRow),
});
export type CommissionStatement = z.infer<typeof CommissionStatement>;
