import { z } from 'zod';

import { ReportPreview } from './accounts-templates';
import { Id, IsoDateTime } from './common';
import { BusinessKind } from './company';
import { YearMonth } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Reports (accounts brief U, V): the financial statements from the installed report layouts, by location, and the
 * custom report builder's definitions.
 */

export const StatementKind = z.enum(['balanceSheet', 'profitLoss']);
export type StatementKind = z.infer<typeof StatementKind>;

/** Compare with (statements brief v2): the year before (a balance sheet's last year-end), or nothing. */
export const StatementCompare = z.enum(['yearBefore', 'none']);
export type StatementCompare = z.infer<typeof StatementCompare>;

/**
 * U2, statements brief v2 (7 Dec 2026): a balance sheet as at a day (`asAt`, or `to`); profit and loss for a period
 * (`from`–`to`; `asAt` alone reads the financial year to that day). The whole business, or one location.
 */
export const StatementQuery = z.object({
	asAt: IsoDate.optional(),
	from: IsoDate.optional(),
	to: IsoDate.optional(),
	compare: StatementCompare.optional(),
	locationId: Id.optional(),
});
export type StatementQuery = z.infer<typeof StatementQuery>;

/** A statement as a PDF or an Excel file: the screen's choices, and whether its notes go with it. */
export const StatementFileQuery = StatementQuery.extend({ notes: z.enum(['yes', 'no']).optional() });
export type StatementFileQuery = z.infer<typeof StatementFileQuery>;

/** A statement as a file: the document the PDF button opens, or the workbook Excel saves. */
export const StatementFileFormat = z.enum(['pdf', 'xlsx']);
export type StatementFileFormat = z.infer<typeof StatementFileFormat>;

/** A statement from the installed layout for the kind of business, with the layout it came from. */
/**
 * Revision 6, C3: the owners' funds as a capital account (paise, credit positive; drawings positive as taken). A
 * proprietor's reads in rows under the owner's funds line, in place of the year's profit row that capital already holds;
 * a firm's or an LLP's has a column for each partner's capital and current account.
 */
export const CapitalAccountColumn = z.object({
	name: z.string(),
	openingPaise: z.number().int(),
	broughtInPaise: z.number().int(),
	profitPaise: z.number().int(),
	drawingsPaise: z.number().int(),
	/** Anything else posted to these accounts in the year; zero when every entry is one of the above. */
	otherPaise: z.number().int(),
	closingPaise: z.number().int(),
});
export type CapitalAccountColumn = z.infer<typeof CapitalAccountColumn>;

export const CapitalAccount = z.object({
	style: z.enum(['rows', 'columns']),
	/** The balance sheet line it explains, and the lines it takes the place of. */
	underKey: z.string(),
	replaces: z.array(z.string()),
	/** The first day of the year the opening balance is on. */
	openingOn: IsoDate,
	columns: z.array(CapitalAccountColumn),
});
export type CapitalAccount = z.infer<typeof CapitalAccount>;

/** Who signs a statement for the business: the proprietor, the partners, the designated partners or the directors. */
export const StatementPerson = z.object({
	name: z.string(),
	role: z.enum(['proprietor', 'partner', 'designatedPartner', 'director']),
});
export type StatementPerson = z.infer<typeof StatementPerson>;

/**
 * Statements brief v2: the business a statement is of, as its header prints it: the trade name; the proprietor and PAN
 * (a company's CIN, an LLP's LLPIN); the address; every GSTIN with its State; the place it is signed at.
 */
export const StatementCompany = z.object({
	tradeName: z.string(),
	legalName: z.string(),
	kind: BusinessKind,
	pan: z.string().nullable(),
	cin: z.string().nullable(),
	llpin: z.string().nullable(),
	people: z.array(StatementPerson),
	address: z.string(),
	place: z.string(),
	gstins: z.array(z.object({ gstin: z.string(), state: z.string() })),
	/** §9: the company's phone and email, for a header that ticks "Phone and email". */
	phone: z.string().default(''),
	email: z.string().default(''),
	/**
	 * §9b: a location's statement prints that location's details: its address on one line and its GSTIN with its
	 * State (null when it has none); null for the whole business.
	 */
	here: z
		.object({ address: z.string(), gstin: z.string().nullable(), state: z.string(), place: z.string() })
		.nullable()
		.default(null),
});
export type StatementCompany = z.infer<typeof StatementCompany>;

/**
 * Words a statement writes itself, in the reader's language: a balance sheet's side total ("Total"), a section's
 * total ("Total income", `totalOf` its label), and the profit and loss account's last line by its sign, for the year
 * or a shorter period, taken to the capital account for a proprietor.
 */
export const StatementWords = z.enum([
	'total',
	'totalOf',
	'profitYear',
	'lossYear',
	'profitPeriod',
	'lossPeriod',
	'profitYearCapital',
	'lossYearCapital',
	'profitPeriodCapital',
	'lossPeriodCapital',
]);
export type StatementWords = z.infer<typeof StatementWords>;

/** A figure's column: the statement's own, or the one compared with it. */
export const StatementColumn = z.enum(['this', 'last']);
export type StatementColumn = z.infer<typeof StatementColumn>;

/**
 * One line of a statement as it reads: a section's heading (no figures), a line (with its note's number), a section's
 * total (ruled above), or the final line of a side or of the account (ruled above, double below). Paise, as the layout
 * signs them (credit-side lines read credit as positive); null where a column has no figure.
 */
export const StatementViewLine = z.object({
	key: z.string(),
	kind: z.enum(['heading', 'line', 'total', 'grand']),
	label: z.string(),
	words: StatementWords.nullable(),
	depth: z.number().int().nonnegative(),
	note: z.number().int().positive().nullable(),
	thisPaise: z.number().int().nullable(),
	lastPaise: z.number().int().nullable(),
	/** The columns whose figure here a check warns about (an opening difference sits in it). */
	warn: z.array(StatementColumn),
});
export type StatementViewLine = z.infer<typeof StatementViewLine>;

/**
 * One row of a note: a ledger (its statement one click away), a bank or cash ledger overdrawn and counted as a bank
 * overdraft, the year's result on a balance sheet, or a row of a proprietor's capital account.
 */
export const StatementNoteRow = z.object({
	ledgerId: Id.nullable(),
	label: z.string(),
	words: z
		.enum([
			'overdraft',
			'yearProfit',
			'yearLoss',
			'capitalOpening',
			'capitalBroughtIn',
			'capitalProfit',
			'capitalLoss',
			'capitalDrawings',
			'capitalOther',
		])
		.nullable(),
	paise: z.number().int(),
});
export type StatementNoteRow = z.infer<typeof StatementNoteRow>;

/**
 * One line of a note in words, with no figure (audit A-27, C-19): a warehouse not physically counted at the year's
 * end, a stock count further from it than the company's distance and accepted for the year, or months whose payroll
 * was paid outside the app; each with the reason the person gave when they closed the year.
 */
export const StatementNoteText = z.object({
	words: z.enum(['stockNotCounted', 'stockCountedAfter', 'stockCountedBefore', 'payrollOutside']),
	/** The warehouse, by name; null for a line about the whole business. */
	place: z.string().nullable(),
	/** The count accepted: its number, its day, and how many days that is from the year's last day. */
	count: z.object({ number: z.string(), on: IsoDate, days: z.number().int().positive() }).nullable(),
	months: z.array(YearMonth),
	reason: z.string(),
});
export type StatementNoteText = z.infer<typeof StatementNoteText>;

/**
 * A note: a line's ledgers with their figures for the statement's own column (the profit and loss account for the
 * period, the balance sheet as at its day), or a proprietor's capital account from `openingOn` to the statement's day.
 * Numbered in the order the lines read; a balance sheet's follow the profit and loss account's.
 */
export const StatementNote = z.object({
	number: z.number().int().positive(),
	key: z.string(),
	title: z.string(),
	/**
	 * `contingent` (E10): demands under appeal, not paid, as at the statement's day; it sits under no line. So do
	 * `stockCount` (a balance sheet at a year's end) and `payrollOutside` (a profit and loss account), which are in
	 * words only: `texts` instead of rows, no title and nothing in `paise`.
	 */
	kind: z.enum(['ledgers', 'capital', 'contingent', 'stockCount', 'payrollOutside']),
	rows: z.array(StatementNoteRow),
	texts: z.array(StatementNoteText).optional(),
	paise: z.number().int(),
	openingOn: IsoDate.nullable(),
});
export type StatementNote = z.infer<typeof StatementNote>;

/**
 * A balance sheet's checks in words: both sides agree (on the statement's own column), the sides are apart in a
 * column, or the opening balances were apart in a column (in the line the difference sits in; for the compared
 * column, whether it is cleared by the statement's day).
 */
export const StatementCheck = z.object({
	/**
	 * Gift cards brief (7 Dec 2026): at a balance sheet's date the open gift card lots must equal the Gift cards
	 * outstanding ledger: `giftCardsAgree` (both `paise`) or `giftCardsApart` (`paise` the ledger, `lotsPaise` the lots).
	 */
	kind: z.enum(['balanced', 'unbalanced', 'openingDifference', 'giftCardsAgree', 'giftCardsApart']),
	column: StatementColumn,
	paise: z.number().int(),
	line: z.string().nullable(),
	cleared: z.boolean().nullable(),
	lotsPaise: z.number().int().nullable().optional(),
});
export type StatementCheck = z.infer<typeof StatementCheck>;

/** A company's financial year: its first and last days, and its name (`2025-26`, or `2026` for a calendar year). */
export const FinancialYearSpan = z.object({ from: IsoDate, to: IsoDate, label: z.string().min(4).max(9) });
export type FinancialYearSpan = z.infer<typeof FinancialYearSpan>;

export const FinancialStatement = ReportPreview.extend({
	code: z.string(),
	name: z.string(),
	version: z.number().int(),
	capitalAccount: CapitalAccount.nullable().default(null),
	/**
	 * Statements brief v2. The statement's period (a balance sheet's is its one day), the compared column's (blank when
	 * it lies before the books start), the location it is of (null: the whole business), the business, and the lines,
	 * notes and checks as they read on screen, in the PDF and in Excel.
	 */
	kind: StatementKind,
	from: IsoDate,
	to: IsoDate,
	compare: z.object({ from: IsoDate, to: IsoDate, blank: z.boolean() }).nullable(),
	booksStartOn: IsoDate.nullable(),
	/**
	 * Owner lock (12 Dec 2026, no law value in code): the company's financial year the statement's last day falls in,
	 * as Settings › Company's year start sets it. A period equal to it is named as that year ("FY 2025-26").
	 */
	financialYear: FinancialYearSpan,
	location: z.object({ id: Id, name: z.string() }).nullable(),
	company: StatementCompany,
	lines: z.array(StatementViewLine),
	notes: z.array(StatementNote),
	checks: z.array(StatementCheck),
});
export type FinancialStatement = z.infer<typeof FinancialStatement>;

/** U3: profit and loss for a period, one column per location. */
export const PlByLocationQuery = z.object({ from: IsoDate, to: IsoDate });
export type PlByLocationQuery = z.infer<typeof PlByLocationQuery>;

/** P&L by location as a file; `notes: 'yes'` adds the lines under each section, as Show notes does on screen. */
export const PlByLocationFileQuery = PlByLocationQuery.extend({ notes: z.enum(['yes', 'no']).optional() });
export type PlByLocationFileQuery = z.infer<typeof PlByLocationFileQuery>;

export const PlByLocation = z.object({
	from: IsoDate,
	to: IsoDate,
	code: z.string(),
	name: z.string(),
	/** Statements brief v2: each location's short code heads its column, with the name under it. */
	locations: z.array(z.object({ id: Id, name: z.string(), shortCode: z.string().default('') })),
	rows: z.array(
		z.object({
			key: z.string(),
			label: z.string(),
			depth: z.number().int().nonnegative(),
			side: z.enum(['debit', 'credit']),
			/** Paise by location id. */
			byLocation: z.record(z.string(), z.number().int()),
			totalPaise: z.number().int(),
		}),
	),
	problems: z.array(z.string()),
	/** Statements brief v2: the business, for the page's line and the files' header. */
	company: StatementCompany.optional(),
	/** The company's financial year the period's last day falls in (owner lock, 12 Dec 2026). */
	financialYear: FinancialYearSpan,
});
export type PlByLocation = z.infer<typeof PlByLocation>;

/* V1, V2: the custom report builder. */

export const ReportDataset = z.enum([
	'ledgerLines',
	'invoiceLines',
	'invoices',
	'auditLines',
	// Business Insights B3 (owner, 2026-11-29): sales, stock, purchases and shipments as sources.
	'orderLines',
	'orders',
	'customers',
	'returns',
	'stock',
	'purchases',
	'shipments',
	// Brief 26 revision 11 (K9): payments by location, method and machine or QR code.
	'payments',
]);
export type ReportDataset = z.infer<typeof ReportDataset>;

export const ReportFieldType = z.enum(['text', 'number', 'money', 'date', 'percent']);
export type ReportFieldType = z.infer<typeof ReportFieldType>;

/** A field a kind of data offers (V1 "Columns"). */
export const ReportFieldInfo = z.object({ key: z.string(), type: ReportFieldType, summable: z.boolean() });
export type ReportFieldInfo = z.infer<typeof ReportFieldInfo>;

export const ReportCatalogue = z.record(ReportDataset, z.array(ReportFieldInfo));
export type ReportCatalogue = z.infer<typeof ReportCatalogue>;

const FieldKey = z.string().trim().min(1).max(40);

export const ReportFilter = z.object({
	field: FieldKey,
	op: z.enum([
		'is',
		'isNot',
		'in',
		'contains',
		'gt',
		'lt',
		'between',
		// Brief 26 N9 (approved 2026-11-27): the wider set of tests.
		'notIn',
		'notContains',
		'startsWith',
		'endsWith',
		'empty',
		'notEmpty',
		'gte',
		'lte',
		'notBetween',
		'lastDays',
		'thisMonth',
		'prevMonth',
		'timeBetween',
		'sameAs',
		'notSameAs',
	]),
	values: z.array(z.string().max(80)).max(50),
});
export type ReportFilter = z.infer<typeof ReportFilter>;

/** N9: how a group's conditions join. */
export const ReportMatch = z.enum(['all', 'any', 'none']);
export type ReportMatch = z.infer<typeof ReportMatch>;

/** N9: conditions joined by all, any or none, with groups inside; a report's groups nest up to three deep. */
export interface ReportConditionGroup {
	match: ReportMatch;
	filters: ReportFilter[];
	groups?: ReportConditionGroup[];
}
const depthOf = (group: ReportConditionGroup): number => 1 + Math.max(0, ...(group.groups ?? []).map(depthOf));
export const ReportConditionGroup: z.ZodType<ReportConditionGroup> = z.lazy(() =>
	z.object({
		match: ReportMatch,
		filters: z.array(ReportFilter).max(10),
		groups: z.array(ReportConditionGroup).max(10).optional(),
	}),
);

/** B3: how a value column is summed up in groups and totals; sum when not said. */
export const ReportAggregate = z.enum(['sum', 'count', 'avg', 'min', 'max', 'distinct']);
export type ReportAggregate = z.infer<typeof ReportAggregate>;
/** B3: a date column read as its day, week (from Monday), month, quarter or financial year (from April). */
export const ReportBucket = z.enum(['day', 'week', 'month', 'quarter', 'fy']);
export type ReportBucket = z.infer<typeof ReportBucket>;

const FieldChoice = <T extends z.ZodType>(value: T) =>
	z
		.record(z.string().min(1).max(40), value)
		.refine((choices) => Object.keys(choices).length <= 20, { message: 'report_too_many_choices' });

/** What a report shows: the data, the columns, filters, groups, totals and sort (never the figures). */
export const ReportSpec = z.object({
	dataset: ReportDataset,
	columns: z.array(FieldKey).min(1).max(20),
	filters: z.array(ReportFilter).max(10).default([]),
	/** N9: how the report's own conditions join (all when not said, as saved reports read), and its groups. */
	match: ReportMatch.default('all'),
	groups: z
		.array(ReportConditionGroup)
		.max(10)
		.refine((groups) => groups.every((g) => depthOf(g) <= 3), { message: 'report_groups_too_deep' })
		.default([]),
	groupBy: z.array(FieldKey).max(3).default([]),
	totals: z.array(FieldKey).max(12).default([]),
	sort: z
		.object({ field: FieldKey, direction: z.enum(['asc', 'desc']) })
		.nullable()
		.default(null),
	/** B3: counts, averages, lowest, highest and distinct alongside sums, per value column. */
	aggregates: FieldChoice(ReportAggregate).default({}),
	/** B3: date columns grouped by week, month, quarter or financial year. */
	buckets: FieldChoice(ReportBucket).default({}),
	/** B3: the Columns shelf; its values spread the grouped list into a pivot. */
	pivot: FieldKey.nullable().default(null),
});
export type ReportSpec = z.infer<typeof ReportSpec>;
export type ReportSpecInput = z.input<typeof ReportSpec>;

/** Run a spec over a period: the preview shows the first 50 rows, a run up to 5,000. */
export const ReportRun = z.object({
	spec: ReportSpec,
	from: IsoDate,
	to: IsoDate,
	preview: z.boolean().default(false),
});
export type ReportRun = z.infer<typeof ReportRun>;
export type ReportRunInput = z.input<typeof ReportRun>;

export const ReportTable = z.object({
	columns: z.array(z.object({ key: z.string(), type: ReportFieldType })),
	rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
	totals: z.array(z.number().nullable()),
	count: z.number().int().nonnegative(),
	truncated: z.boolean(),
});
export type ReportTable = z.infer<typeof ReportTable>;

/** V2 Save as template: the choices, never the figures; who can open it; and whether the period moves. */
export const ReportDefinitionWrite = z.object({
	name: z.string().trim().min(1).max(80),
	folder: z.string().trim().min(1).max(60).default('Saved by you'),
	spec: ReportSpec,
	/** A moving period's preset (`this_month`), or null to keep the days saved. */
	periodPreset: z.string().trim().max(30).nullable().default(null),
	from: IsoDate,
	to: IsoDate,
	openTo: z.enum(['me', 'roles', 'all']).default('me'),
	roleIds: z.array(Id).max(20).default([]),
});
export type ReportDefinitionWrite = z.infer<typeof ReportDefinitionWrite>;
export type ReportDefinitionWriteInput = z.input<typeof ReportDefinitionWrite>;

export const ReportDefinition = ReportDefinitionWrite.extend({
	id: Id,
	createdBy: Id.nullable(),
	createdByName: z.string(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type ReportDefinition = z.infer<typeof ReportDefinition>;

export const ReportDefinitionEdit = ReportDefinitionWrite.extend({ version: z.number().int().nonnegative() });
export type ReportDefinitionEdit = z.infer<typeof ReportDefinitionEdit>;

/* U5: outstanding with ageing; U8: the audit report. */

export const AgeingSide = z.enum(['customers', 'suppliers']);
export type AgeingSide = z.infer<typeof AgeingSide>;

/**
 * V-12 (audit, 12 Dec 2026): the day the dues are aged on, so the 31 March schedule can be printed after April's
 * entries exist. Left out: today. A day after today is refused (`ageing_as_at_future`).
 */
export const OutstandingAgeingQuery = z.object({ asAt: IsoDate.optional() });
export type OutstandingAgeingQuery = z.infer<typeof OutstandingAgeingQuery>;

const Buckets = z.object({
	notDue: z.number().int(),
	days1to30: z.number().int(),
	days31to60: z.number().int(),
	days61to90: z.number().int(),
	over90: z.number().int(),
	total: z.number().int(),
});

export const OutstandingAgeing = z.object({
	side: AgeingSide,
	asAt: IsoDate,
	rows: z.array(Buckets.extend({ partyId: Id, name: z.string() })),
	totals: Buckets,
});
export type OutstandingAgeing = z.infer<typeof OutstandingAgeing>;

/** Order to Invoice brief, picture 20: an order whose money the customer still has with us, and since when. */
export const CustomerMoneyOrder = z.object({ orderId: Id, orderNumber: z.string(), since: IsoDateTime.nullable() });
export type CustomerMoneyOrder = z.infer<typeof CustomerMoneyOrder>;

/** One customer's money we hold, in paise: paid for orders not invoiced yet, held and not decided, in their wallet. */
export const CustomerMoneyRow = z.object({
	partyId: Id,
	/** Whose page the name opens: a shop customer's, a business account's, or a guest's order. */
	kind: z.enum(['customer', 'business', 'guest']),
	name: z.string(),
	paidNotInvoiced: z.number().int(),
	paidOrders: z.array(CustomerMoneyOrder),
	held: z.number().int(),
	heldOrders: z.array(CustomerMoneyOrder),
	wallet: z.number().int(),
	total: z.number().int(),
});
export type CustomerMoneyRow = z.infer<typeof CustomerMoneyRow>;

/**
 * "Customer money we hold" (Accounts › Reports, picture 20): every customer's money that is theirs, whatever its state,
 * with the two ledgers it sits in (Customer advances, Customer wallet balances; credit positive, in paise) so the totals
 * can be checked against the books; null before the books are set up.
 */
export const CustomerMoneyReport = z.object({
	asAt: IsoDate,
	rows: z.array(CustomerMoneyRow),
	totals: z.object({
		paidNotInvoiced: z.number().int(),
		held: z.number().int(),
		wallet: z.number().int(),
		total: z.number().int(),
	}),
	books: z
		.object({
			advances: z.number().int(),
			wallet: z.number().int(),
			/**
			 * The two ledgers hold exactly what the table adds up to: Customer advances is paid, not invoiced yet plus
			 * held, and the wallet ledger is the wallets. Worked out by the API with the figures it sends; a screen
			 * never compares them itself.
			 */
			tied: z.boolean().optional(),
			/**
			 * The two ledgers as the company's own chart names them, each with the group it sits under, for the line
			 * under the table. Read from the chart at each request (a renamed ledger reads by its new name); no
			 * wallet ledger until a wallet is first used.
			 */
			ledgers: z
				.object({
					advances: z.object({ name: z.string(), group: z.string() }),
					wallet: z.object({ name: z.string(), group: z.string() }).nullable(),
				})
				.optional(),
		})
		.nullable(),
});
export type CustomerMoneyReport = z.infer<typeof CustomerMoneyReport>;

export const AuditChip = z.enum(['all', 'edits', 'backdated', 'cancelled', 'unlocks', 'takeovers', 'superAdmin']);
export type AuditChip = z.infer<typeof AuditChip>;

export const AuditReportQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	chip: AuditChip.default('all'),
	q: z.string().trim().max(80).optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(500).default(50),
});
export type AuditReportQuery = z.infer<typeof AuditReportQuery>;

export const AuditReportRow = z.object({
	id: Id,
	at: IsoDateTime,
	who: z.string(),
	action: z.string(),
	entityType: z.string().nullable(),
	entityId: z.string().nullable(),
	/** The fields changed, before and after, as one line. */
	detail: z.string(),
	categories: z.array(AuditChip.exclude(['all'])),
});
export type AuditReportRow = z.infer<typeof AuditReportRow>;

export const AuditReport = z.object({
	rows: z.array(AuditReportRow),
	total: z.number().int().nonnegative(),
	counts: z.record(AuditChip, z.number().int().nonnegative()),
	/**
	 * False when the period holds more audit entries than one read takes, so the rows, the total and the counts are
	 * of its newest entries only: the screen says so and asks for a shorter period. Absent or true: the whole period.
	 */
	complete: z.boolean().optional(),
});
export type AuditReport = z.infer<typeof AuditReport>;

/* Cash flow (indirect method) and ratios. */

export const PeriodQuery = z.object({ from: IsoDate, to: IsoDate });
export type PeriodQuery = z.infer<typeof PeriodQuery>;

export const CashFlow = z.object({
	from: IsoDate,
	to: IsoDate,
	lines: z.array(
		z.object({
			section: z.enum(['operating', 'investing', 'financing']),
			key: z.string(),
			paise: z.number().int(),
		}),
	),
	sections: z.object({ operating: z.number().int(), investing: z.number().int(), financing: z.number().int() }),
	netChange: z.number().int(),
	openingCash: z.number().int(),
	closingCash: z.number().int(),
});
export type CashFlow = z.infer<typeof CashFlow>;

export const Ratios = z.object({
	from: IsoDate,
	to: IsoDate,
	values: z.record(z.string(), z.number().nullable()),
});
export type Ratios = z.infer<typeof Ratios>;

/** CARO 2020 3(ii)(a): each posted count's discrepancy by class of stock, flagged at 10% or more. */
export const CaroClassRow = z.object({
	soldBy: z.enum(['piece', 'metre']),
	bookQty: z.number().int(),
	countedQty: z.number().int(),
	differenceQty: z.number().int(),
	percent: z.number().nullable(),
	differenceINR: z.number(),
	reportable: z.boolean(),
});
export type CaroClassRow = z.infer<typeof CaroClassRow>;

/** Brief 25 SC2: the CARO report for a period, for one location's counts or every count. */
export const CaroStockQuery = z.object({
	from: IsoDate,
	to: IsoDate,
	locationId: Id.nullable().default(null),
});
export type CaroStockQuery = z.infer<typeof CaroStockQuery>;

export const CaroStockReport = z.object({
	from: IsoDate,
	to: IsoDate,
	locationId: Id.nullable().default(null),
	counts: z.array(
		z.object({
			id: Id,
			number: z.string(),
			label: z.string(),
			/** The location counted; null for a count of every location. */
			locationId: Id.nullable().default(null),
			postedAt: IsoDateTime,
			classes: z.array(CaroClassRow),
		}),
	),
	reportable: z.number().int(),
	/**
	 * Whether CARO 2020 applies to the financial year the period ends in (RS-CARO on its last day, only for a kind whose
	 * effects say it may), why not, and the line in force; null when it was not worked out. Where it does not apply the
	 * report lists no counts.
	 */
	caro: z
		.object({
			yearEnd: IsoDate,
			applies: z.boolean(),
			basis: z.enum(['not_a_company', 'excluded_kind', 'small_company', 'private_within_limits', 'applies']),
			linePercent: z.number().nullable(),
		})
		.nullable()
		.default(null),
});
export type CaroStockReport = z.infer<typeof CaroStockReport>;

/** Form 3CD clause 35: the quantities of goods traded in a financial year (`2026-27`). */
export const Clause35Query = z.object({ year: z.string().regex(/^\d{4}-\d{2}$/, { message: 'financial_year_shape' }) });
export type Clause35Query = z.infer<typeof Clause35Query>;

export const Clause35Report = z.object({
	year: z.string(),
	from: IsoDate,
	to: IsoDate,
	/**
	 * Whether a tax audit applies (RS-LIMITS on the year's last day): on the year's turnover, the owner's confirmed one
	 * for the whole PAN when there is one, else the books' sales; between the two limits it turns on the cash share.
	 */
	taxAudit: z.object({
		turnoverINR: z.number(),
		turnoverFrom: z.enum(['confirmed', 'books']),
		limitINR: z.number().nullable(),
		lowCashLimitINR: z.number().nullable(),
		applies: z.enum(['yes', 'no', 'depends_on_cash_share', 'no_rule_data']),
	}),
	/** Each item's quantities (pieces, or tenths of a metre for fabric), by the day each movement happened. */
	items: z.array(
		z.object({
			productId: Id,
			title: z.string(),
			soldBy: z.enum(['piece', 'metre']),
			opening: z.number().int(),
			openingLoaded: z.number().int(),
			purchases: z.number().int(),
			purchaseReturns: z.number().int(),
			sales: z.number().int(),
			salesReturns: z.number().int(),
			shortage: z.number().int(),
			excess: z.number().int(),
			other: z.number().int(),
			closing: z.number().int(),
		}),
	),
});
export type Clause35Report = z.infer<typeof Clause35Report>;

/**
 * Cash paid above the day's limit in a financial year (audit A-70), for the tax computation and Form 3CD clause 21(d):
 * each person paid more cash in a day than the limit of that day, with every payment of theirs that day.
 */
export const CashPaidOverLimitQuery = Clause35Query;
export type CashPaidOverLimitQuery = z.infer<typeof CashPaidOverLimitQuery>;

/**
 * How a payment stands: one of the exceptions, paid anyway and not deductible, or not answered: a payment within the
 * limit by itself that a later one carried over it, or one recorded before the question was asked.
 */
export const CashPaidAnswer = z.enum(['exception', 'not_deductible', 'not_answered']);
export type CashPaidAnswer = z.infer<typeof CashPaidAnswer>;

export const CashPaidOverLimitReport = z.object({
	year: z.string(),
	from: IsoDate,
	to: IsoDate,
	rows: z.array(
		z.object({
			day: IsoDate,
			payee: z.string(),
			pan: z.string().nullable(),
			limitINR: z.number(),
			paidINR: z.number(),
			payments: z.array(
				z.object({
					kind: z.enum([
						'supplierBill',
						'paymentVoucher',
						'pettyExpense',
						'expenseClaim',
						'payroll',
						'bonus',
						'staffAdvance',
					]),
					id: Id,
					/** The payment's paper; empty for pay, a bonus and an advance, which are known by their month, year and day. */
					number: z.string(),
					/** What it paid for: the bill, the expense's own words, the salary's month, the bonus's year, the advance's note. */
					what: z.string(),
					amountINR: z.number(),
					/** It paid for a fixed asset: the CA leaves the amount out of the asset's cost for depreciation. */
					asset: z.boolean(),
					answer: CashPaidAnswer,
					exception: z.string().nullable(),
					answeredBy: z.string().nullable(),
					answeredAt: z.string().nullable(),
				}),
			),
		}),
	),
	totals: z.object({ exceptionINR: z.number(), notDeductibleINR: z.number(), notAnsweredINR: z.number() }),
});
export type CashPaidOverLimitReport = z.infer<typeof CashPaidOverLimitReport>;
