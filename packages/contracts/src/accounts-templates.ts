import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { BusinessKind, GstTaxpayerKind } from './company';
import { DocumentKind } from './document-formats';
import { AccountNature, RoleKey } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Accounts templates (owner-approved 2026-11-24): charts of accounts, tax rule sets and report layouts are data made in a
 * builder, saved with a reference code and dated versions, and unlocked by the kind of company. Shared templates open for
 * every kind; exclusive ones only for theirs. Locked templates stay visible, greyed, with the reason (AT-D2).
 */

export const TemplateKind = z.enum(['chart', 'taxRules', 'report']);
export type TemplateKind = z.infer<typeof TemplateKind>;

/** CH-COMMON, CH-PROP, RS-RCM, RP-NCE-BS… */
export const TemplateCode = z.string().regex(/^[A-Z]{2}-[A-Z0-9-]{2,30}$/);
export type TemplateCode = z.infer<typeof TemplateCode>;

/** Shared (every kind) or exclusive to the kinds listed. */
export const AppliesTo = z.object({ all: z.boolean(), kinds: z.array(BusinessKind).default([]) });
export type AppliesTo = z.infer<typeof AppliesTo>;

const Key = z.string().regex(/^[a-z][a-z0-9_]{1,59}$/);

export const ChartTemplateGroup = z.object({
	key: Key,
	name: z.string().trim().min(1).max(120),
	parentKey: Key.nullable().default(null),
	nature: AccountNature,
	tradingAccount: z.boolean().default(false),
	roles: z.array(RoleKey).default([]),
});
export type ChartTemplateGroup = z.infer<typeof ChartTemplateGroup>;

export const ChartTemplateLedger = z.object({
	key: Key,
	name: z.string().trim().min(1).max(120),
	groupKey: Key,
	/** False: only documents post here. */
	handPosting: z.boolean().default(true),
	roles: z.array(RoleKey).default([]),
	/** A tax rule set this ledger follows (AT3's "Rule set link"), by its code. */
	ruleSetCode: TemplateCode.nullable().default(null),
	/** The law or guidance the ledger follows (AT3's "Source"). */
	source: z.string().trim().max(300).default(''),
});
export type ChartTemplateLedger = z.infer<typeof ChartTemplateLedger>;

export const ChartTemplateContent = z.object({
	kind: z.literal('chart'),
	groups: z.array(ChartTemplateGroup).default([]),
	ledgers: z.array(ChartTemplateLedger).default([]),
});
export type ChartTemplateContent = z.infer<typeof ChartTemplateContent>;

/**
 * MC-01: the Income-tax Act's classes of deductor. A company's kind maps to one (`kindEffects().tdsDeductorClass`):
 * a proprietorship deducts as an individual, a partnership or LLP as a firm, a private limited or OPC as a company.
 */
export const DeductorClass = z.enum(['individual_huf', 'firm', 'company']);
export type DeductorClass = z.infer<typeof DeductorClass>;

/**
 * MC-01: when a deductor of an entry's classes has to deduct. `always`; `prev_year_turnover_above`: only when the
 * preceding financial year's turnover crossed any of the named limits of the limits rule set (RS-LIMITS; each limit's
 * `code` says which turnover it measures, `business` or `profession`); `not_liable_under`: only when the deductor has no
 * duty under any of the named entries of the same set (194M against 194C, 194H and 194J; 194-IB against 194-I).
 */
export const DeductorTest = z.discriminatedUnion('test', [
	z.object({ test: z.literal('always') }),
	z.object({
		test: z.literal('prev_year_turnover_above'),
		limits: z.array(Key).min(1, 'template_entry_limit').max(4),
	}),
	z.object({ test: z.literal('not_liable_under'), keys: z.array(Key).min(1).max(30) }),
]);
export type DeductorTest = z.infer<typeof DeductorTest>;

/**
 * MC-01: a TDS or TCS entry's terms (RS-TDS). `deduct` is a section a payment deducts under (offered as a choice);
 * `collect` is tax collected on a sale (206C(1H)); `higher_rate` raises the rate for a payee (206AA without a PAN,
 * 206AB and 206CCA for a non-filer) and is never offered as a section. `salary` is the section payroll deducts tax
 * from salary under (its `code` names salary TDS on TDS payable and its challans; the tax itself is payroll's own
 * rule versions' slabs); `interest` is the interest on tax deducted or paid late, a month or part of a month
 * (`ratePercent`). Neither is offered as a section of a payment.
 */
export const TdsTerms = z.object({
	effect: z.enum(['deduct', 'collect', 'higher_rate', 'salary', 'interest']).default('deduct'),
	/** The deductor classes the entry is for; null = every class. */
	deductors: z.array(DeductorClass).min(1).max(3).nullable().default(null),
	test: DeductorTest.default({ test: 'always' }),
	/** Taxed only on the part of the year's amount above the year's limit (194Q, 206C(1H)). */
	onExcess: z.boolean().default(false),
	/** The rate when the payee has no PAN, where the law sets one apart from the general rate (194Q's 5%). */
	noPanRatePercent: z.number().min(0).max(100).nullable().default(null),
	/**
	 * The statement it goes on: 24Q or 26Q under a TAN, 27EQ for collections, or a challan-cum-statement by PAN. An id
	 * kept as it was first written: what the statement is called on a day is dated rule data (RS-TDS-FORMS: Form 140).
	 */
	form: z.enum(['24Q', '26Q', '26QB', '26QC', '26QD', '27EQ']).default('26Q'),
	/** False: deposited by the deductor's PAN without a TAN (194M on Form 26QD, 194-IB on Form 26QC). */
	tanNeeded: z.boolean().default(true),
	/** When it is deducted: on each payment or credit, or once in the year's last month or when the tenancy ends (194-IB). */
	deductAt: z.enum(['payment_or_credit', 'year_or_tenancy_end']).default('payment_or_credit'),
	/**
	 * `us`: a section the company never deducts under, only others deduct it from the company (an e-commerce operator, on
	 * what is sold through its platform). No supplier's payment offers it; a customer's receipt does. Left out on every
	 * section the company deducts under itself.
	 */
	deductedFrom: z.literal('us').optional(),
});
export type TdsTerms = z.infer<typeof TdsTerms>;

/**
 * RS-DOC-FIELDS: how a seller line prints on a family of documents (`gst`: every GST document, tax invoice, bill of
 * supply, credit and debit notes). `locked`: always printed, the format builder cannot untick it (rule 46); `ticked`: on
 * in the starter format, a person may untick it. The lines are the document specs' seller lines, and `formerName`: the name
 * a company had before, under the present one, for as long as the entry's `count` says (Companies Act 2013 s.12(3)).
 * `documents: 'named'` is for the papers in `papers` alone.
 */
export const DocumentFieldRule = z.object({
	documents: z.enum(['gst', 'named']),
	papers: z.array(DocumentKind).min(1).max(40).optional(),
	line: z.enum([
		'legalName',
		'name',
		'address',
		'state',
		'gstin',
		'phone',
		'email',
		'shopsEstablishment',
		'pan',
		'formerName',
	]),
	print: z.enum(['locked', 'ticked']),
});
export type DocumentFieldRule = z.infer<typeof DocumentFieldRule>;

/**
 * RS-HSN-RATES: a GST rate's price band for an HSN prefix (the entry's `code`): above `aboveINR` and up to `upToINR`
 * (null = no bound), on the price `priceBasis` names. Today's basis is a piece's price with tax included (per metre for
 * fabric); the CA is asked whether the law's value without tax is meant (audit A-09).
 */
export const HsnRateBand = z.object({
	aboveINR: z.number().nonnegative().nullable().default(null),
	upToINR: z.number().nonnegative().nullable().default(null),
	priceBasis: z.enum(['tax_included_unit_price']).default('tax_included_unit_price'),
});
export type HsnRateBand = z.infer<typeof HsnRateBand>;

/**
 * F-01 (second pass, 12 Dec 2026): the day the law tests a rule on, which the caller must pass: a GST rate on the time
 * of supply (CGST s.12–14), s.16(4) and rule 37 on the supplier's invoice date, s.34(2) on the original invoice's
 * financial year, s.40A(3) and s.269ST on the day the cash moved, TDS on the earlier of credit in the books or payment,
 * TCS on receipt, a year's test on the year's end, a due date on its return period, interest on each day of delay, and
 * anything else on the document's own date. Never the posting period, never today unless the event is today.
 */
export const RuleTestDate = z.enum([
	'time_of_supply',
	'invoice_date',
	'invoice_year',
	'cash_moved',
	'credit_or_payment',
	'receipt',
	'year_end',
	'return_period',
	'period_of_delay',
	'document_date',
]);
export type RuleTestDate = z.infer<typeof RuleTestDate>;

/**
 * A window around a financial year's end (RS-STOCK's year-end count window): from this day of the year's last month
 * to this many days after the year ends.
 */
export const YearEndWindow = z.object({
	fromDayOfLastMonth: z.number().int().min(1).max(31),
	daysAfterYearEnd: z.number().int().min(0).max(366),
});
export type YearEndWindow = z.infer<typeof YearEndWindow>;

/**
 * One entry of a tax rule set (the reverse-charge list, TDS sections…), dated and sourced. F-01 (owner, 12 Dec 2026):
 * an entry applies by its own law dates (`from`, `to`) to a document of that date, whatever version holds it, so
 * entries for the same key (and code, kinds and scope) may co-exist with different boundary dates but never overlap.
 */
export const TaxRuleEntry = z.object({
	key: Key,
	name: z.string().trim().min(1).max(200),
	/** SAC or HSN, or a section number for TDS. */
	code: z.string().trim().max(20).default(''),
	ratePercent: z.number().min(0).max(100),
	/** The role the expense posts to (a self-invoice's expense ledger). */
	expenseRole: RoleKey.nullable().default(null),
	/**
	 * RS-RCM: the roles of the other ledgers such a service is booked to (a transporter's bill on Courier charges, R5-12).
	 * A line on one of them with no service code is asked about too; a self-invoice still posts to `expenseRole`.
	 */
	alsoRoles: z.array(RoleKey).max(10).optional(),
	/** The kinds it applies to; null = every kind the rule set applies to. */
	kinds: z.array(BusinessKind).nullable().default(null),
	from: IsoDate,
	to: IsoDate.nullable().default(null),
	source: z.string().trim().max(300).default(''),
	/** AT5's "CA review" tag: every rule stays pending until the CA confirms it (AT-D6). */
	caReview: z.enum(['pending', 'reviewed']).default('pending'),
	/** TDS sections and limits (AT5b, AT5c): the amount in rupees, and what it counts (a payment, a month, a year). */
	limitINR: z.number().nonnegative().nullable().default(null),
	limitPer: z.enum(['payment', 'month', 'year']).nullable().default(null),
	/**
	 * Return due dates (RS-DUE): which return, under which scheme, for which States (none = all), due on `day` of the
	 * month `monthsAfter` the period. With `period`, a one-off extension for that month only, which wins over the rule.
	 */
	due: z
		.object({
			/**
			 * GST returns (RS-DUE), and (owner lock 12 Dec 2026: no law value in code) the TDS and TAN dates of RS-TDS-DUE:
			 * a month's TDS paid by challan, a quarter's TDS return (24Q, 26Q), applying for a TAN after the first deduction.
			 */
			returnType: z.enum([
				'GSTR-1',
				'GSTR-3B',
				'GSTR-9',
				'IFF',
				'PMT-06',
				'CMP-08',
				'GSTR-4',
				'GSTR-6',
				'TDS-PAYMENT',
				'TDS-RETURN',
				'TAN-APPLY',
			]),
			scheme: z.enum(['monthly', 'qrmp']).nullable().default(null),
			day: z.number().int().min(1).max(31),
			monthsAfter: z.number().int().min(1).max(12).default(1),
			states: z
				.array(z.string().regex(/^\d{2}$/))
				.max(40)
				.default([]),
			period: z
				.string()
				.regex(/^\d{4}-(0[1-9]|1[0-2])$/)
				.nullable()
				.default(null),
			/** The calendar months of the period the rule is for (March's TDS, a quarter's last month); none = every month. */
			months: z.array(z.number().int().min(1).max(12)).max(12).optional(),
			/**
			 * Counted from the period's last day: due `monthsAfter` months after it, on the same day (a shorter month's last
			 * day), as "within one month from the end of the month" reads; `day` is then not read.
			 */
			fromPeriodEnd: z.boolean().optional(),
			/**
			 * Counted in days from the period's last day, as "within thirty days from the end of the month" reads; `day` and
			 * `monthsAfter` are then not read.
			 */
			daysAfter: z.number().int().min(1).max(366).optional(),
			/**
			 * The TDS sections (their keys in RS-TDS) a day of their own is for: property, and rent and contract work paid by
			 * someone with no other TDS duty. None = every section no other rule in force names.
			 */
			sections: z.array(z.string().trim().min(1).max(60)).max(40).optional(),
		})
		.nullable()
		.default(null),
	/*
	 * F-01 / owner lock (12 Dec 2026): the values below are optional, so entries written before them stay as they are.
	 */
	/** A law value counted in days (rule 37's 180 days; RS-STOCK's most days a count may be worked back or forward). */
	days: z.number().int().positive().max(3660).nullable().optional(),
	/**
	 * A law value counted in another unit: months (s.36's 72 months, rule 96A's 3 months), years (ages), working days
	 * (Code on Wages s.17(2)), kilometres a day (rule 138(10)), days before a year starts (composition's opt-in), or a
	 * GSTIN's own return periods (how long a supplier's note may be kept pending on the portal).
	 */
	count: z
		.object({
			value: z.number().nonnegative().max(100_000),
			unit: z.enum(['months', 'years', 'working_days', 'km_per_day', 'days_before_year_start', 'return_periods']),
		})
		.optional(),
	/** A calendar month a law value names (RS-YEARS: the month a law's year starts in, 4 = April). */
	month: z.number().int().min(1).max(12).optional(),
	/**
	 * The numbered row of a return's table the entry lists its `code` in (RS-GSTR1-DOCS: the "nature of document" row
	 * of GSTR-1 table 13 a numbered paper is reported in; `code` is the paper's document type; RS-GST-RETURNS: the row of
	 * GSTR-3B table 4(B) credit taken back for a reason is reported in; `code` is the reason).
	 */
	tableRow: z.number().int().min(1).max(99).optional(),
	/** A window around the financial year's end (RS-STOCK's year-end count window). */
	window: YearEndWindow.nullable().optional(),
	/** TDS and TCS terms (RS-TDS, MC-01); null on an older entry = a section deducted by every class, always. */
	tds: TdsTerms.nullable().optional(),
	/** A document line's rule (RS-DOC-FIELDS). */
	field: DocumentFieldRule.nullable().optional(),
	/** A GST rate's price band for the HSN prefix in `code` (RS-HSN-RATES); null = the rate applies at any price. */
	hsnRate: HsnRateBand.nullable().optional(),
	/**
	 * The GST States (codes) a State-wise law value is for (the special-category States' composition limit, a State's
	 * e-way bill limit); none = every State. A due-date rule keeps its States in `due.states`.
	 */
	states: z
		.array(z.string().regex(/^\d{2}$/))
		.max(40)
		.optional(),
	/** The day the law tests the entry on (see `RuleTestDate`); the caller passes that day. */
	testedOn: RuleTestDate.optional(),
	/**
	 * RS-RCM (audit A-03): whose supplies the entry is for (`unregistered`: only a supplier with no GST registration;
	 * `any`: whoever supplies it) and the kinds of registered buyer it leaves out. Absent on an older entry: not said.
	 * `registeredPaper` (CA round 2, D6.4): the paper a supply from a supplier registered for GST takes: a self-invoice
	 * of ours (also when absent), or the supplier's own bill alone. The tax is ours to pay either way.
	 */
	reverseCharge: z
		.object({
			supplier: z.enum(['unregistered', 'any']),
			exceptBuyers: z.array(GstTaxpayerKind).max(4).default([]),
			registeredPaper: z.enum(['self_invoice', 'supplier_bill']).optional(),
		})
		.optional(),
	/**
	 * RS-TDS-CHALLANS: the line of a TDS section a challan pays and the return quotes, for the TDS section of the same
	 * `key` (RS-TDS); `code` is the section code of that line and `name` its words. `companyPan` is the fourth letter of
	 * a company's PAN where TDS on company payees goes on a challan apart from everyone else's; null = one challan.
	 */
	challan: z.object({ companyPan: z.string().length(1).nullable() }).optional(),
});
export type TaxRuleEntry = z.infer<typeof TaxRuleEntry>;

/**
 * What a tax rule set lists (AT5-D1): its columns follow it, and it is fixed once the set is published. `lawValues`
 * holds dated law values that are not rates of a supply: time limits, day counts, percentages, code lists and windows
 * (RS-GST, RS-STOCK, RS-CARO, RS-YEARS, RS-LABOUR, RS-GSTR1-DOCS, RS-GST-RETURNS, RS-TDS-CHALLANS); `documentFields` the lines a document prints (RS-DOC-FIELDS); `hsnRates` the GST rate
 * of an HSN prefix by price band (RS-HSN-RATES).
 */
export const TaxRuleList = z.enum([
	'reverseCharge',
	'tds',
	'limits',
	'dueDates',
	'lawValues',
	'documentFields',
	'hsnRates',
]);
export type TaxRuleList = z.infer<typeof TaxRuleList>;

export const TaxRuleSetContent = z.object({
	kind: z.literal('taxRules'),
	list: TaxRuleList.default('reverseCharge'),
	entries: z.array(TaxRuleEntry).default([]),
});
export type TaxRuleSetContent = z.infer<typeof TaxRuleSetContent>;

/**
 * What a report line adds up: the ledgers playing a role, every ledger under a group, or one ledger, by key. `rest`
 * (audit A-25) is a heading's catch-all, by the group's key: every ledger under that group that no other source of the
 * layout reads, so a ledger made later straight under Current liabilities (gift cards, a ledger an accountant adds)
 * lands on the heading's "Other" line instead of on no line at all. The line's note names each ledger it caught.
 */
export const ReportSource = z.object({ kind: z.enum(['role', 'group', 'ledger', 'rest']), key: Key });
export type ReportSource = z.infer<typeof ReportSource>;

/**
 * One line of a report (AT6 "Lines"): its own sources plus the lines under it. Income and expense ledgers count their
 * movement for the year, every other ledger its closing balance; a line holding any liability, equity or income reads
 * credit balances as positive.
 */
export const ReportLine = z.object({
	key: Key,
	label: z.string().trim().min(1).max(160),
	parentKey: Key.nullable().default(null),
	sources: z.array(ReportSource).default([]),
	/**
	 * Government corrections (E9, 19 Dec 2026): what this line leaves to another line, though its sources reach it (Other
	 * expenses reads Indirect expenses but leaves Prior-period items to their own line).
	 */
	except: z.array(ReportSource).optional(),
	/**
	 * How the line's note reads: its ledgers (the default), or (`periods`) what it holds by the period each amount belongs
	 * to, from the government corrections register, with anything else as other entries (the prior-period items line).
	 */
	noteRows: z.enum(['ledgers', 'periods']).optional(),
});
export type ReportLine = z.infer<typeof ReportLine>;

/** A report's layout (AT6): its lines and the drawn settings (columns, a note per line, the ICAI level). */
export const ReportTemplateContent = z.object({
	kind: z.literal('report'),
	columns: z.enum(['thisYear', 'thisAndLast']).default('thisAndLast'),
	/** "Notes: one per line": each line lists the ledgers behind it. */
	notes: z.boolean().default(false),
	/** Non-corporate statements' level (ICAI Level I–IV), or worked out from turnover and borrowings. */
	level: z.enum(['auto', 'I', 'II', 'III', 'IV']).nullable().default(null),
	lines: z.array(ReportLine).default([]),
	/**
	 * E10 (19 Dec 2026): a balance sheet's note of contingent liabilities, under this title (the layout's own words):
	 * every demand under appeal, less what was paid, as at the statement's day. Left out: no such note.
	 */
	contingentNote: z.string().trim().min(1).max(160).optional(),
});
export type ReportTemplateContent = z.infer<typeof ReportTemplateContent>;

export const TemplateContent = z.discriminatedUnion('kind', [
	ChartTemplateContent,
	TaxRuleSetContent,
	ReportTemplateContent,
]);
export type TemplateContent = z.infer<typeof TemplateContent>;

export const TemplateVersion = z.object({
	version: z.number().int().positive(),
	/**
	 * A chart's or report's first day. For a tax rule set (F-01) the day the version was published ("published on"):
	 * what applies on a day comes from each entry's own dates, never from this.
	 */
	validFrom: IsoDate,
	validTo: IsoDate.nullable().default(null),
	/** The law or guidance it follows. */
	source: z.string().trim().max(500).default(''),
	caReview: z.enum(['pending', 'reviewed']).default('pending'),
	notes: z.string().trim().max(1000).default(''),
	content: TemplateContent,
	publishedAt: IsoDateTime,
	publishedBy: Id.nullable().default(null),
});
export type TemplateVersion = z.infer<typeof TemplateVersion>;

/** The builder's working copy (AT3 Save draft); Publish turns it into the next version. */
export const TemplateDraft = z.object({
	content: TemplateContent,
	validFrom: IsoDate,
	source: z.string().trim().max(500).default(''),
	notes: z.string().trim().max(1000).default(''),
	savedAt: IsoDateTime,
	savedBy: Id.nullable().default(null),
});
export type TemplateDraft = z.infer<typeof TemplateDraft>;

export const AccountsTemplate = z.object({
	id: Id,
	code: TemplateCode,
	kind: TemplateKind,
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(500).default(''),
	appliesTo: AppliesTo,
	/** Empty for a template made in the builder and not yet published: nothing uses it until it has a version. */
	versions: z.array(TemplateVersion),
	draft: TemplateDraft.nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type AccountsTemplate = z.infer<typeof AccountsTemplate>;

/**
 * How rule sets and templates install (owner-approved 12 Dec 2026, builder RI): a release's own id, as the deploy
 * names it (`yyyymmdd-hhmmss-<commit>`), or `local-…` for a run on a computer.
 */
export const ReleaseId = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
export type ReleaseId = z.infer<typeof ReleaseId>;

/**
 * RI: who installed a template version. A release installs a brand-new law rule set (`new_rule_set`) and a newer
 * version that changes no recorded document (`no_documents`) or no figure at all (`no_figures_change`). A person
 * installs from Settings › Accounts templates. The system records a version on its first use before any release
 * step ran (`first_use`), at the books' set-up with nobody named (`set_up`), for books kept from before templates
 * (`books_before_templates`), and `unrecorded` reads an install saved before who installed it was kept.
 */
const ReleaseActor = z.object({
	by: z.literal('release'),
	release: ReleaseId,
	reason: z.enum(['new_rule_set', 'no_documents', 'no_figures_change']),
});
const PersonActor = z.object({ by: z.literal('person'), userId: Id });
const SystemActor = z.object({
	by: z.literal('system'),
	reason: z.enum(['first_use', 'set_up', 'books_before_templates', 'unrecorded']),
});
export const InstallActor = z.discriminatedUnion('by', [ReleaseActor, PersonActor, SystemActor]);
export type InstallActor = z.infer<typeof InstallActor>;

/** RI: who installed a version, as Settings › Accounts templates shows it: a person by name. */
export const InstallActorView = z.discriminatedUnion('by', [
	ReleaseActor,
	PersonActor.extend({ name: z.string().nullable() }),
	SystemActor,
]);
export type InstallActorView = z.infer<typeof InstallActorView>;

/**
 * RI: why a newer law version waits for a person: it would change documents of still-open periods (`documents`); the
 * company asks to see every law update (`always_ask`); or it changes days already past in a rule set whose readers
 * keep no rule references, so the documents it may change can't be listed (`unlisted`).
 */
export const WaitCause = z.enum(['documents', 'always_ask', 'unlisted']);
export type WaitCause = z.infer<typeof WaitCause>;

/** RI: a newer law rule set version a release left for a person to install, with what it would change. */
export const TemplateWaiting = z.object({
	version: z.number().int().positive(),
	/** Documents of still-open periods whose figures it would change. */
	documents: z.number().int().nonnegative(),
	/** Documents of filed or locked periods, which keep their figures whatever is installed. */
	keptLocked: z.number().int().nonnegative(),
	cause: WaitCause,
	/** When a release first left this version waiting, and which release. */
	since: IsoDateTime,
	release: ReleaseId,
});
export type TemplateWaiting = z.infer<typeof TemplateWaiting>;

/** RI: a person's "Not now" on a newer version: it leaves the worklist until the next release raises it again. */
export const TemplateNotNow = z.object({
	version: z.number().int().positive(),
	at: IsoDateTime,
	by: Id.nullable(),
	reason: z.string().trim().max(500).default(''),
});
export type TemplateNotNow = z.infer<typeof TemplateNotNow>;

/** Which version of a template the company's books were installed from. */
export const TemplateInstall = z.object({
	code: TemplateCode,
	version: z.number().int().positive(),
	installedAt: IsoDateTime,
	/** The person's id when a person installed it; null otherwise. */
	installedBy: Id.nullable().default(null),
	/** RI: who installed it; absent on installs saved before 12 Dec 2026 (read with `installActorOf`). */
	actor: InstallActor.optional(),
	/** RI: the reason a person gave when installing (optional). */
	reason: z.string().trim().max(500).default(''),
	/** RI: a newer law version a release left for a person, or null. */
	waiting: TemplateWaiting.nullable().default(null),
	/** RI: a person's "Not now" on a newer version, or null. */
	notNow: TemplateNotNow.nullable().default(null),
});
export type TemplateInstall = z.infer<typeof TemplateInstall>;

/** Settings › Accounts templates (AT2): every template with whether this company's kind unlocks it. */
export const TemplateLibraryRow = AccountsTemplate.omit({ versions: true, draft: true }).extend({
	/** Null while the template has only a draft. */
	latestVersion: z.number().int().positive().nullable(),
	/** The newest version's first day and CA review state (AT2's Version column). */
	validFrom: IsoDate.nullable(),
	caReview: TemplateVersion.shape.caReview.nullable(),
	hasDraft: z.boolean(),
	locked: z.boolean(),
	lockReason: z.enum(['not_this_kind']).nullable(),
	installedVersion: z.number().int().positive().nullable(),
	updateAvailable: z.boolean(),
	/** RI: when the installed version was installed and by whom (null while none is). */
	installedAt: IsoDateTime.nullable(),
	installedBy: InstallActorView.nullable(),
	/** RI: the reason a person gave when installing it. */
	installReason: z.string(),
	/** RI: a newer law version waiting for a person, with what it would change. */
	waiting: TemplateWaiting.nullable(),
	/** RI: a person's "Not now" on the newest version, until the next release. */
	notNow: TemplateNotNow.nullable(),
});
export type TemplateLibraryRow = z.infer<typeof TemplateLibraryRow>;

/** AT1: what the kind of company chosen at setup opens. */
export const TemplatesOpenQuery = z.object({ kind: BusinessKind });
export type TemplatesOpenQuery = z.infer<typeof TemplatesOpenQuery>;

const OpenTemplate = z.object({ code: TemplateCode, name: z.string(), version: z.number().int().positive() });

/** What the income-tax law allows a firm for its partners this year (RS-PARTNERS), as Settings › Company says it. */
export const PartnerPayAllowed = z.object({
	interestCapPercent: z.number(),
	leastINR: z.number(),
	firstPartINR: z.number(),
	firstPercent: z.number(),
	restPercent: z.number(),
});
export type PartnerPayAllowed = z.infer<typeof PartnerPayAllowed>;

export const TemplatesOpen = z.object({
	charts: z.array(OpenTemplate),
	taxRules: z.array(OpenTemplate.extend({ entries: z.number().int().nonnegative() })),
	reports: z.array(OpenTemplate),
	/** Templates of other kinds, listed greyed. */
	locked: z.number().int().nonnegative(),
	/** The books are installed: from then on the kind stays. */
	booksSetUp: z.boolean(),
	/** For a kind with partners, the rule in force for the year running today; null for any other kind. */
	partnerPay: PartnerPayAllowed.nullable().default(null),
});
export type TemplatesOpen = z.infer<typeof TemplatesOpen>;

/** AT2 New template: a code, a type, who it applies to, and optionally an existing template's newest version to start from. */
export const TemplateNew = z.object({
	code: TemplateCode,
	kind: TemplateKind,
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(500).default(''),
	appliesTo: AppliesTo,
	startFrom: TemplateCode.nullable().default(null),
	/** A tax rule set's list (AT5-D1), chosen here and fixed after; other types leave it. */
	list: TaxRuleList.default('reverseCharge'),
});
export type TemplateNew = z.infer<typeof TemplateNew>;

/** AT3 Save draft. */
export const TemplateDraftWrite = TemplateDraft.pick({
	content: true,
	validFrom: true,
	source: true,
	notes: true,
}).extend({
	expectedUpdatedAt: IsoDateTime,
});
export type TemplateDraftWrite = z.infer<typeof TemplateDraftWrite>;

/** AT3 Publish vN. */
export const TemplatePublish = z.object({ expectedUpdatedAt: IsoDateTime });
export type TemplatePublish = z.infer<typeof TemplatePublish>;

/**
 * F-01: the rule entry a calculated document used, kept on the document: the rule set, the version it was read from,
 * the entry's position in that version (versions never change once published), and its key, code and first day so a
 * person can read it. A later version never changes what a document recorded.
 */
export const RuleEntryRef = z.object({
	setCode: TemplateCode,
	version: z.number().int().positive(),
	entry: z.number().int().nonnegative(),
	key: Key,
	code: z.string().max(20).default(''),
	from: IsoDate,
});
export type RuleEntryRef = z.infer<typeof RuleEntryRef>;

/** F-01: a document in a still-open period whose figures would change under a newer version of a rule set. */
export const RuleImpactRow = z.object({
	documentType: z.string().min(1).max(60),
	documentId: Id,
	number: z.string().max(60).nullable(),
	date: IsoDate,
	used: RuleEntryRef,
	/** The entry the newer version gives for the document's date and scope; null when it gives none. */
	wouldUse: RuleEntryRef.nullable(),
});
export type RuleImpactRow = z.infer<typeof RuleImpactRow>;

/**
 * F-01: what a version of a rule set would change once the company uses it: the documents of still-open periods whose
 * figures would change (nothing is recomputed by itself), and how many documents of filed or locked periods keep theirs.
 */
export const RuleImpact = z.object({
	setCode: TemplateCode,
	version: z.number().int().positive(),
	documents: z.array(RuleImpactRow),
	keptLocked: z.number().int().nonnegative(),
});
export type RuleImpact = z.infer<typeof RuleImpact>;

/** SA-04: an impact as the screens list it, each entry with the name its version gives it. */
export const RuleImpactAnswer = RuleImpact.extend({
	documents: z.array(
		RuleImpactRow.extend({
			/** Null when the version no longer has the entry the document names. */
			usedName: z.string().nullable(),
			/** Null when the newer version gives the document no entry. */
			wouldUseName: z.string().nullable(),
		}),
	),
	/**
	 * Whether every area that reads the rule set reports its documents. When not, an empty list says nothing about the
	 * documents, and the screens say that instead of "none".
	 */
	listed: z.boolean(),
});
export type RuleImpactAnswer = z.infer<typeof RuleImpactAnswer>;

/** F-01: which version's impact to read (none: the draft as it would publish). */
export const RuleImpactQuery = z.object({ version: z.coerce.number().int().positive().optional() });
export type RuleImpactQuery = z.infer<typeof RuleImpactQuery>;

/** AT3 Publish's answer: the template, and for a tax rule set what the new version would change (F-01). */
export const TemplatePublished = AccountsTemplate.extend({ impact: RuleImpactAnswer.nullable() });
export type TemplatePublished = z.infer<typeof TemplatePublished>;

/** AT3 "Changes from vN": keys added, removed and renamed between the newest version and the draft. */
export const TemplateChanges = z.object({
	added: z.array(z.string()),
	removed: z.array(z.string()),
	renamed: z.array(z.string()),
	/** AT5 "Compare with vN": rule set entries whose code, rate, role, kinds, dates, source or review state changed. */
	changed: z.array(z.string()).default([]),
});
export type TemplateChanges = z.infer<typeof TemplateChanges>;

/** AT4: a role the engine posts to, who plays it in this company's books, and the template that set it. */
export const RoleRow = z.object({
	key: RoleKey,
	target: z.enum(['ledger', 'group']),
	usedBy: z.array(z.string()),
	holderId: Id.nullable(),
	holderName: z.string().nullable(),
	fromTemplate: z.string().nullable(),
	problem: z.enum(['missing', 'ambiguous']).nullable(),
});
export type RoleRow = z.infer<typeof RoleRow>;

/** AT4: a super admin points a ledger role at another ledger. */
export const RolePoint = z.object({ ledgerId: Id });
export type RolePoint = z.infer<typeof RolePoint>;

/** AT6 "Preview with this company": the report as the books stand on a day, with the year before beside it. */
export const ReportPreviewQuery = z.object({ asAt: IsoDate.optional() });
export type ReportPreviewQuery = z.infer<typeof ReportPreviewQuery>;

const PreviewFigure = z.object({ thisYearPaise: z.number().int(), lastYearPaise: z.number().int().nullable() });

export const ReportPreviewRow = PreviewFigure.extend({
	key: Key,
	label: z.string(),
	depth: z.number().int().nonnegative(),
	side: z.enum(['debit', 'credit']),
	/**
	 * The ledgers behind the line, when the report has a note per line. Statements brief v2 (7 Dec 2026): each names
	 * its ledger, and a cash or bank ledger overdrawn on a column's day is counted on the bank overdraft line instead
	 * (`overdraft`), with nothing on its own line for that column.
	 */
	ledgers: z.array(
		PreviewFigure.extend({
			id: Id,
			name: z.string(),
			overdraft: z.boolean().default(false),
			/** A-25: the line's catch-all (`rest`) caught this ledger; such ledgers are listed whatever the notes setting. */
			caught: z.boolean().optional(),
		}),
	),
});
export type ReportPreviewRow = z.infer<typeof ReportPreviewRow>;

export const ReportPreview = z.object({
	asAt: IsoDate,
	/** The last column's day, or null when the report shows this year only. */
	lastAsAt: IsoDate.nullable(),
	rows: z.array(ReportPreviewRow),
	/** Sources the books don't have, as `report_source_unknown:<kind>:<key>`. */
	problems: z.array(z.string()),
});
export type ReportPreview = z.infer<typeof ReportPreview>;

/** AT7 "Your own change kept": a name the company changed, or a role it gave to a ledger of its own. */
export const KeptChange = z.object({
	kind: z.enum(['name', 'role']),
	/** The template's item, or the rule set entry whose expense goes elsewhere. */
	label: z.string(),
	/** What the company's books have. */
	ours: z.string(),
	/** What the template has. */
	theirs: z.string(),
});
export type KeptChange = z.infer<typeof KeptChange>;

/**
 * AT7 "Update available": a newer version than the one installed (or, RI, the first version of a template the kind
 * opens that was never installed), what it changes and what of the company's is kept.
 */
export const TemplateUpdate = z.object({
	code: TemplateCode,
	name: z.string(),
	kind: TemplateKind,
	/** Null for a template never installed. */
	installedVersion: z.number().int().positive().nullable(),
	version: z.number().int().positive(),
	/** The day the newer version applies from ("Install from 1 Dec 2026"); documents dated before keep theirs. */
	validFrom: IsoDate,
	changes: TemplateChanges,
	kept: z.array(KeptChange),
	/** RI: for a tax rule set, the documents of still-open periods it would change, shown before Install; else null. */
	impact: RuleImpactAnswer.nullable(),
	/** RI: what a release recorded when it left this version waiting, and a person's "Not now" on it. */
	waiting: TemplateWaiting.nullable(),
	notNow: TemplateNotNow.nullable(),
});
export type TemplateUpdate = z.infer<typeof TemplateUpdate>;

/**
 * AT7 Install: the version the person saw, so a newer one published meanwhile is never installed unseen; RI: with an
 * optional reason, kept on the install and in the audit entry.
 */
export const TemplateInstallWrite = z.object({
	version: z.number().int().positive(),
	reason: z.string().trim().max(500).default(''),
});
export type TemplateInstallWrite = z.infer<typeof TemplateInstallWrite>;

/** RI "Not now": the version the person saw, and why (optional); the next release raises it again. */
export const TemplateNotNowWrite = z.object({
	version: z.number().int().positive(),
	reason: z.string().trim().max(500).default(''),
});
export type TemplateNotNowWrite = z.infer<typeof TemplateNotNowWrite>;

/**
 * RI: a template that needs a person: a law update waiting (`waiting`), a newer version to install by hand
 * (`available`: a chart or a report, or a rule set no release has weighed yet), or a template the kind opens that was
 * never installed (`missing`: a tax rule set, or a chart once the books are set up).
 */
export const TemplateAttentionRow = z.object({
	code: TemplateCode,
	name: z.string(),
	kind: TemplateKind,
	state: z.enum(['waiting', 'available', 'missing']),
	installedVersion: z.number().int().positive().nullable(),
	version: z.number().int().positive(),
	validFrom: IsoDate,
	publishedAt: IsoDateTime,
	waiting: TemplateWaiting.nullable(),
	notNow: TemplateNotNow.nullable(),
});
export type TemplateAttentionRow = z.infer<typeof TemplateAttentionRow>;

/**
 * RI: what the templates need from a person, for the bell, the worklist and the Go Live check (which lists the
 * waiting law updates and the missing templates): every row, and how many of each.
 */
export const TemplateAttention = z.object({
	rows: z.array(TemplateAttentionRow),
	waiting: z.number().int().nonnegative(),
	available: z.number().int().nonnegative(),
	missing: z.number().int().nonnegative(),
});
export type TemplateAttention = z.infer<typeof TemplateAttention>;
