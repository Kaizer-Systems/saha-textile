import { z } from 'zod';

import { Id, IsoDate, IsoDateTime } from './common';
import { DetailChange, DetailRow } from './dated-details';
import { Gstin, GstStateCode, Pan, UdyamNumber } from './gst';

/**
 * Company setup (accounts brief sections J and CT, addendum AD4–AD6; owner-approved 2026-11-23).
 * One business per deployment. The kind of business picks the chart of accounts, the statement
 * format, the depreciation books and how owners are paid. Public limited is not offered (owner:
 * "don't go for public limited because we are not going that big of a scale").
 */
export const BusinessKind = z.enum(['proprietorship', 'partnership', 'llp', 'private_limited_opc', 'private_limited']);
export type BusinessKind = z.infer<typeof BusinessKind>;
export const BUSINESS_KINDS = BusinessKind.options;

const Money = z.number().nonnegative().max(1e12);
const Percent = z.number().min(0).max(100);
const Name = z.string().trim().min(1).max(200);
/** Director Identification Number or Designated Partner Identification Number: 8 digits. */
export const Din = z
	.string()
	.trim()
	.regex(/^\d{8}$/, { message: 'din_shape' });
/** Company Identification Number (21 characters). */
export const Cin = z
	.string()
	.trim()
	.regex(/^[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/, { message: 'cin_shape' });
/** LLP Identification Number, e.g. AAA-0000. */
export const Llpin = z
	.string()
	.trim()
	.regex(/^[A-Z]{3}-\d{4}$/, { message: 'llpin_shape' });
/** Tax deduction account number: 4 letters, 5 digits, 1 letter. */
export const Tan = z
	.string()
	.trim()
	.regex(/^[A-Z]{4}\d{5}[A-Z]$/, { message: 'tan_shape' });

export const Proprietor = z.object({ name: Name, pan: Pan, openingCapitalINR: Money.default(0) });
export type Proprietor = z.infer<typeof Proprietor>;

/** A proprietor's other business under the same PAN: here as a location, or its own deployment. */
export const OtherBusiness = z.object({
	tradeName: Name,
	gstin: Gstin.nullable().default(null),
	runsAs: z.enum(['own_deployment', 'location_here']),
});
export type OtherBusiness = z.infer<typeof OtherBusiness>;

/** How a working partner's remuneration is set in the deed (brief 25 YC2): a fixed sum a month, a % of book profit, or none. */
export const RemunerationBasis = z.enum(['monthly', 'percent_of_book_profit', 'none']);
export type RemunerationBasis = z.infer<typeof RemunerationBasis>;

/** Interest on capital worked on each day's capital (money brought in or taken out counts from the next day), or on the year's opening capital only. */
export const InterestBasis = z.enum(['daily', 'opening']);
export type InterestBasis = z.infer<typeof InterestBasis>;

export const Partner = z.object({
	id: Id,
	name: Name,
	pan: Pan,
	/** A working partner may be paid remuneration (Income Tax s.40(b)). */
	working: z.boolean().default(true),
	capitalINR: Money.default(0),
	profitSharePercent: Percent,
	/** At most 12% is allowed as a deduction (s.40(b)); more can be agreed but is disallowed for tax. */
	interestOnCapitalPercent: Percent.default(0),
	monthlyRemunerationINR: Money.default(0),
	remunerationBasis: RemunerationBasis.default('monthly'),
	/** With `percent_of_book_profit`: the partner's % of the year's book profit (s.40(b) meaning). */
	remunerationPercent: Percent.default(0),
	/** LLP only: designated partner and their DPIN. */
	designated: z.boolean().default(false),
	dpin: Din.nullable().default(null),
});
export type Partner = z.infer<typeof Partner>;

/** One partner's terms under a deed: what the year's sharing reads (YC2, YC3). */
export const DeedTerm = Partner.pick({
	id: true,
	name: true,
	working: true,
	profitSharePercent: true,
	interestOnCapitalPercent: true,
	monthlyRemunerationINR: true,
	remunerationBasis: true,
	remunerationPercent: true,
});
export type DeedTerm = z.infer<typeof DeedTerm>;

/** An earlier deed, kept when a new one starts ("A new deed from a date"): it ruled from `from` (null: from the start) to `to`. */
export const PartnerDeed = z.object({
	from: IsoDate.nullable(),
	to: IsoDate,
	interestBasis: InterestBasis,
	lossYearCharges: z.boolean(),
	partners: z.array(DeedTerm).max(50),
});
export type PartnerDeed = z.infer<typeof PartnerDeed>;

export const Director = z.object({
	id: Id,
	name: Name,
	din: Din,
	since: IsoDate,
	paidAs: z.enum(['remuneration', 'sitting_fees', 'none']).default('none'),
});
export type Director = z.infer<typeof Director>;

export const Shareholder = z.object({ id: Id, name: Name, shares: z.number().int().positive() });
export type Shareholder = z.infer<typeof Shareholder>;

/** A financial year as `2025-26`. */
export const FinancialYearLabel = z.string().regex(/^\d{4}-\d{2}$/, { message: 'financial_year_shape' });
export type FinancialYearLabel = z.infer<typeof FinancialYearLabel>;

/**
 * MC-01: a financial year's income-tax turnover for the whole PAN (every business of the proprietor, here or not), split
 * into business and profession, as the owner or the CA confirms it each April for the year just ended. The TDS duty of
 * an individual (194A, 194C, 194H, 194-I, 194J) and 194Q's buyer test read the preceding year's figure.
 */
export const YearTurnover = z.object({
	financialYear: FinancialYearLabel,
	/** Total sales, gross receipts or turnover from business. */
	businessINR: Money,
	/** Gross receipts from a profession. */
	professionINR: Money.default(0),
	confirmedAt: IsoDateTime,
	confirmedBy: Id.nullable().default(null),
	note: z.string().trim().max(300).default(''),
});
export type YearTurnover = z.infer<typeof YearTurnover>;

/** MC-01: the owner or the CA confirms a year's turnover (the worklist asks for the year just ended each April). */
export const YearTurnoverWrite = YearTurnover.pick({
	financialYear: true,
	businessINR: true,
	professionINR: true,
	note: true,
}).extend({ expectedUpdatedAt: z.string().nullable() });
export type YearTurnoverWrite = z.infer<typeof YearTurnoverWrite>;

/** MC-01: the day whose preceding year is read (today when left out). */
export const TurnoverQuery = z.object({ day: IsoDate.optional() });
export type TurnoverQuery = z.infer<typeof TurnoverQuery>;

/** SA-02: a year's row on Settings › Company, with its figures and who confirmed them, or none yet. */
export const TurnoverRow = z.object({
	financialYear: FinancialYearLabel,
	record: YearTurnover.nullable(),
	/** The name today of who confirmed it, read each time; null when nobody did or the person can't be read. */
	confirmedByName: z.string().nullable(),
});
export type TurnoverRow = z.infer<typeof TurnoverRow>;

/**
 * SA-02: whether the confirmed turnovers ask for e-invoices on a day, by the limit in force on it. `needed` once a year is
 * above the limit; not needed once every year since the limit's first one is confirmed and none is; until then nobody
 * can say, and `missingYears` names the years nobody confirmed, oldest first. No e-invoice is made before it is needed.
 */
export const EInvoiceByTurnover = z.object({
	needed: z.boolean(),
	limitINR: Money,
	since: FinancialYearLabel,
	missingYears: z.array(FinancialYearLabel),
});
export type EInvoiceByTurnover = z.infer<typeof EInvoiceByTurnover>;

/** MC-01: the year a day's TDS duty reads (the one before the day's year), with its confirmed turnover if any. */
export const TurnoverStatus = z.object({
	financialYear: FinancialYearLabel,
	record: YearTurnover.nullable(),
	years: z.array(YearTurnover),
	/** The day's own year, whose TDS duty reads `financialYear`. */
	readIn: FinancialYearLabel,
	/** SA-02: a row for each year from the one before the books start (an older confirmed one first) to `financialYear`, newest first. */
	rows: z.array(TurnoverRow),
	/** SA-02: the years before the last of `rows` that can be added, newest first, back to the first year of GST. */
	earlier: z.array(FinancialYearLabel),
	/** What the years say about e-invoices on the day; null when no limit is in force or none of its years is over. */
	eInvoice: EInvoiceByTurnover.nullable(),
	/** The company profile's last save, which a confirmation is checked against; null before the company is set up. */
	updatedAt: IsoDateTime.nullable(),
});
export type TurnoverStatus = z.infer<typeof TurnoverStatus>;

/**
 * What an asset's first month of use is charged for depreciation, an accounting policy of the company: the whole month,
 * or its days from the day it was put to use.
 */
export const AssetFirstMonthBasis = z.enum(['full_month', 'by_days']);
export type AssetFirstMonthBasis = z.infer<typeof AssetFirstMonthBasis>;

/** The policy for the assets put to use from a day on, until the next choice's day. */
export const AssetFirstMonthChoice = z.object({
	from: IsoDate,
	basis: AssetFirstMonthBasis,
	by: Id.nullable(),
	at: IsoDateTime,
});
export type AssetFirstMonthChoice = z.infer<typeof AssetFirstMonthChoice>;

/** A choice for today on, never for a day already past: months already charged keep the policy they were charged by. */
export const AssetFirstMonthWrite = AssetFirstMonthChoice.pick({ from: true, basis: true }).extend({
	expectedUpdatedAt: z.string().nullable(),
});
export type AssetFirstMonthWrite = z.infer<typeof AssetFirstMonthWrite>;

/** The company's names and PAN as they hold from a day. */
export const CompanyNames = DetailRow.extend({
	legalName: z.string(),
	tradeName: z.string(),
	pan: Pan.nullable(),
});
export type CompanyNames = z.infer<typeof CompanyNames>;

export const CompanyProfile = z.object({
	kind: BusinessKind.default('private_limited'),
	legalName: z.string().trim().max(200).default(''),
	tradeName: z.string().trim().max(200).default(''),
	pan: Pan.nullable().default(null),
	/**
	 * The names and the PAN by the day they hold from, in the order they were written down; absent until the first change
	 * of a name that papers carry. The three fields above are always today's.
	 */
	names: z.array(CompanyNames).optional(),
	tan: Tan.nullable().default(null),
	cin: Cin.nullable().default(null),
	llpin: Llpin.nullable().default(null),
	udyam: UdyamNumber.nullable().default(null),
	/** 4 = April, the Indian financial year. */
	financialYearStartMonth: z.number().int().min(1).max(12).default(4),
	/**
	 * DT-03 (owner-approved 12 Dec 2026): the first day of the books. Required before the first posting (empty only
	 * on a company not yet set up); once documents are posted it never moves after the earliest of them, and only a
	 * super admin moves it earlier. Opening balances are dated the day before.
	 */
	booksStartOn: IsoDate.nullable().default(null),
	/** When and by whom the books start day was confirmed (DT-03: a proposed day is confirmed once); absent until then. */
	booksStartConfirmedAt: IsoDateTime.nullable().optional(),
	booksStartConfirmedBy: Id.nullable().optional(),
	/** MC-01: each year's confirmed turnover for the whole PAN, newest first; absent until the first is confirmed. */
	yearTurnovers: z.array(YearTurnover).max(100).optional(),
	/**
	 * How an asset's first month of use is depreciated, by the day it was put to use, oldest choice first; absent until
	 * one is made, and before the first of them the whole month is charged.
	 */
	assetFirstMonth: z.array(AssetFirstMonthChoice).max(50).optional(),
	homeCurrency: z.literal('INR').default('INR'),
	proprietor: Proprietor.nullable().default(null),
	otherBusinesses: z.array(OtherBusiness).max(50).default([]),
	partners: z.array(Partner).max(50).default([]),
	partnersCapital: z.enum(['fixed_with_current', 'fluctuating']).default('fixed_with_current'),
	/** The partners' terms above are the deed in force from this day (null: from the start of the books). */
	deedFrom: IsoDate.nullable().default(null),
	interestBasis: InterestBasis.default('daily'),
	/** Whether the deed pays interest on capital and remuneration in a year of loss too. */
	lossYearCharges: z.boolean().default(false),
	/** Deeds that ruled before `deedFrom`, oldest first. */
	earlierDeeds: z.array(PartnerDeed).max(50).default([]),
	directors: z.array(Director).max(50).default([]),
	shareholders: z.array(Shareholder).max(500).default([]),
	authorisedCapitalINR: Money.default(0),
	paidUpCapitalINR: Money.default(0),
	faceValueINR: Money.default(10),
	/** One-person company only. */
	nomineeName: z.string().trim().max(200).nullable().default(null),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type CompanyProfile = z.infer<typeof CompanyProfile>;
/** What Settings › Company saves; the names over time, who confirmed the books start and the yearly turnovers have steps of their own. */
export const CompanyProfileWrite = CompanyProfile.omit({
	updatedAt: true,
	updatedBy: true,
	names: true,
	booksStartConfirmedAt: true,
	booksStartConfirmedBy: true,
	yearTurnovers: true,
	assetFirstMonth: true,
});
export type CompanyProfileWrite = z.infer<typeof CompanyProfileWrite>;

export const CompanyProfileSave = z.object({
	profile: CompanyProfileWrite,
	expectedUpdatedAt: z.string().nullable(),
	/** What kind of change a new name or PAN is; asked when papers carry the old one. */
	change: DetailChange.nullable().optional(),
});
export type CompanyProfileSave = z.infer<typeof CompanyProfileSave>;

/** The company's names and PAN over time, as Settings › Company lists them under the present ones: the newest on top. */
export const CompanyNamesOverTime = z.object({
	/** Since when the present legal name holds; null when it was there from the start. */
	since: IsoDate.nullable(),
	rows: z.array(
		z.object({
			id: Id,
			/** What changed, as it was then: the legal name, the trade name or the PAN. */
			names: z.array(z.string()),
			from: IsoDate.nullable(),
			to: IsoDate.nullable(),
			/** It holds from a day to come: it can still be taken back. */
			next: z.boolean(),
			/** Who wrote the change down, by name, and when. */
			by: z.string().nullable(),
			at: IsoDateTime,
		}),
	),
});
export type CompanyNamesOverTime = z.infer<typeof CompanyNamesOverTime>;

/** Takes back names whose day hasn't come, over the profile that was read. */
export const CompanyNamesUndo = z.object({ expectedUpdatedAt: z.string().nullable() });
export type CompanyNamesUndo = z.infer<typeof CompanyNamesUndo>;

/**
 * DT-03: the books start day as it stands, and for a company with no day yet the one proposed from its books: the day
 * after the opening balances, or else the first day of the earliest financial year with entries.
 */
export const BooksStartState = z.object({
	booksStartOn: IsoDate.nullable(),
	confirmedAt: IsoDateTime.nullable(),
	proposed: IsoDate.nullable(),
	basis: z.enum(['set', 'opening_balances', 'earliest_entry', 'none']),
	/** The earliest posted document other than the opening balances: the day can never move after it. */
	earliestEntryOn: IsoDate.nullable(),
	openingBalancesOn: IsoDate.nullable(),
	/** The day the books themselves give, while the day set is not confirmed by anyone; absent otherwise. */
	fromBooks: IsoDate.optional(),
});
export type BooksStartState = z.infer<typeof BooksStartState>;

/**
 * How law updates install (owner-approved 12 Dec 2026, builder RI): a newer version of an installed law rule set that
 * changes no recorded document installs with the release (`automatic`), or every law update waits for a person
 * (`always_ask`, for a CA who wants to see each one). A brand-new rule set installs with the release either way, or
 * the law's checks would run with no data.
 */
export const LawUpdateMode = z.enum(['automatic', 'always_ask']);
export type LawUpdateMode = z.infer<typeof LawUpdateMode>;

export const LawUpdateSettings = z.object({
	lawUpdates: LawUpdateMode.default('automatic'),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type LawUpdateSettings = z.infer<typeof LawUpdateSettings>;

/** RI: save "Law updates that change no recorded document" over the copy read. */
export const LawUpdateSettingsSave = z.object({ lawUpdates: LawUpdateMode, expectedUpdatedAt: z.string().nullable() });
export type LawUpdateSettingsSave = z.infer<typeof LawUpdateSettingsSave>;

/** DT-03: confirm the books start day (the proposed one or another); a move earlier needs a super admin. */
export const BooksStartConfirm = z.object({ booksStartOn: IsoDate, expectedUpdatedAt: z.string().nullable() });
export type BooksStartConfirm = z.infer<typeof BooksStartConfirm>;

/** GST taxpayer kinds the software handles (addendum G1, G2; ISD for shared costs, AD8). */
export const GstTaxpayerKind = z.enum(['regular', 'composition', 'isd', 'casual']);
export type GstTaxpayerKind = z.infer<typeof GstTaxpayerKind>;
/** Monthly returns, or quarterly under QRMP (turnover up to ₹5 crore). */
export const GstReturnScheme = z.enum(['monthly', 'qrmp']);
export type GstReturnScheme = z.infer<typeof GstReturnScheme>;

/** One dated setting of a registration: a change applies from its date, earlier periods keep theirs. */
export const GstRegistrationTerms = z.object({
	from: IsoDate,
	kind: GstTaxpayerKind,
	scheme: GstReturnScheme,
	/** Composition only: % of turnover paid from the business's own pocket (1% for traders). */
	compositionRatePercent: Percent.nullable().default(null),
	/** Last financial year's aggregate turnover, as confirmed by the owner or the CA. */
	lastYearTurnoverINR: Money.default(0),
	/** Confirmed by the owner or the CA, worked out from turnover each April (AD6). */
	eInvoice: z.boolean().default(false),
	/** Report each e-invoice within 30 days (turnover of ₹10 crore and more). */
	eInvoiceThirtyDays: z.boolean().default(false),
	annualReturn: z.boolean().default(true),
	reconciliationStatement: z.boolean().default(false),
	/** HSN digits printed on invoices: 6 on every invoice from day one (owner's answer to B2.1, final); 4 stays allowed. */
	hsnDigits: z.union([z.literal(4), z.literal(6)]).default(6),
});
export type GstRegistrationTerms = z.infer<typeof GstRegistrationTerms>;

/** SA-18: what a registration's form asks the checks for: the turnover typed, the GSTIN's State and the terms' first day. */
export const RegistrationChecksQuery = z.object({
	turnover: z.coerce.number().nonnegative(),
	/** The GSTIN's first two digits; left out until they are typed. */
	state: z
		.string()
		.regex(/^\d{2}$/)
		.optional(),
	day: IsoDate,
});
export type RegistrationChecksQuery = z.infer<typeof RegistrationChecksQuery>;

const RegistrationCheck = z.object({
	/** The limit's key in the limits rule set. */
	key: z.string(),
	holds: z.boolean(),
	/** The limit it was worked out with; null when none is in force on the day, and then it doesn't hold. */
	limitINR: Money.nullable(),
	name: z.string().nullable(),
});

/** SA-18: what last year's turnover sets for a registration, by the limits the company has installed. */
export const RegistrationChecks = z.object({
	day: IsoDate,
	/** The installed limits rule set; null when the company has none, and the limits are those the app came with. */
	set: z.object({ code: z.string(), version: z.number().int().positive() }).nullable(),
	/** Some of the limits below are not in the installed version at all yet, so they are the newest the app came with. */
	someNewer: z.boolean(),
	eInvoice: RegistrationCheck,
	eInvoiceThirtyDays: RegistrationCheck,
	annualReturn: RegistrationCheck,
	reconciliationStatement: RegistrationCheck,
	quarterly: RegistrationCheck,
	/** `lowerINR`: the limit of the States with a lower one, when the State asked about isn't one of them. */
	composition: RegistrationCheck.extend({ lowerINR: Money.nullable() }),
	hsnDigits: z.union([z.literal(4), z.literal(6)]),
});
export type RegistrationChecks = z.infer<typeof RegistrationChecks>;

/**
 * A letter of undertaking for exports (decision 7, locations and money brief §6): its ARN and the last day it covers,
 * furnished once a financial year per GSTIN. While one is in force an export invoice goes out under it, without IGST.
 */
export const GstLut = z.object({
	arn: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^AD[0-9A-Z]{13}$/, 'lut_arn_shape'),
	validTill: IsoDate,
});
export type GstLut = z.infer<typeof GstLut>;

/**
 * Audit V-01: where the electronic credit ledger of a GSTIN stood when its returns moved into this app, so its first
 * GSTR-3B here starts from the portal's own figure and the last month filed elsewhere is never counted twice. Typed from
 * the portal by a person and kept as typed on purpose (nothing here follows the portal later); it stands until the first
 * GSTR-3B that used it is approved.
 */
const CreditHeads = z.object({
	igst: z.number().int().nonnegative(),
	cgst: z.number().int().nonnegative(),
	sgst: z.number().int().nonnegative(),
});
export const GstOpeningCredit = z.object({
	/** `last_return`: GSTR-3Bs were filed elsewhere up to `lastPeriod`; `none`: no GSTR-3B was filed before. */
	basis: z.enum(['last_return', 'none']),
	/** The last return period filed elsewhere, `YYYY-MM` (a quarter's last month for a quarterly return). */
	lastPeriod: z
		.string()
		.regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month_shape' })
		.nullable(),
	/** The credit ledger's balance after that return, by head, in paise. */
	credit: CreditHeads,
	/** Credit taken back in table 4(B)(2) of earlier returns and not claimed again yet, by head, in paise. */
	toReclaim: CreditHeads,
	by: Id.nullable(),
	byName: z.string(),
	at: IsoDateTime,
});
export type GstOpeningCredit = z.infer<typeof GstOpeningCredit>;

/** The names on a registration as they hold from a day. */
export const RegistrationNames = DetailRow.extend({ legalName: z.string(), tradeName: z.string() });
export type RegistrationNames = z.infer<typeof RegistrationNames>;

export const GstRegistration = z.object({
	id: Id,
	gstin: Gstin,
	stateCode: GstStateCode,
	legalName: z.string().trim().max(200).default(''),
	tradeName: z.string().trim().max(200).default(''),
	/** The two names by the day they hold from; absent until the first change of a name that papers carry. */
	names: z.array(RegistrationNames).optional(),
	/** Newest first; never edited once a period under them is filed (a change adds a version). */
	terms: z.array(GstRegistrationTerms).min(1),
	active: z.boolean().default(true),
	/** Decision 7: the LUT for exports, kept while export is on; absent on registrations that never had one. */
	lut: GstLut.nullable().optional(),
	/** Audit V-01: the credit its first GSTR-3B here starts from; absent until someone records it. */
	openingCredit: GstOpeningCredit.optional(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type GstRegistration = z.infer<typeof GstRegistration>;

export const GstRegistrationWrite = z.object({
	gstin: Gstin,
	legalName: z.string().trim().max(200).default(''),
	tradeName: z.string().trim().max(200).default(''),
	terms: GstRegistrationTerms,
	active: z.boolean().default(true),
	/** Sent only while export is on: a LUT, or null to clear it; left out, the registration keeps the one it has. */
	lut: GstLut.nullable().optional(),
	/** What kind of change a new name is; asked when papers carry the old one. */
	change: DetailChange.nullable().optional(),
});
export type GstRegistrationWrite = z.infer<typeof GstRegistrationWrite>;

/** `PUT /admin/company/registrations/:id`: with the `updatedAt` of the registration the form was filled from. */
export const GstRegistrationUpdate = GstRegistrationWrite.extend({ expectedUpdatedAt: IsoDateTime });
export type GstRegistrationUpdate = z.infer<typeof GstRegistrationUpdate>;

/** Feature switches (section J3). Off: screens, menus and report columns hide, and nothing posts. */
export const FeatureKey = z.enum([
	'locations',
	'stores',
	'exports',
	'business_accounts',
	'paypal',
	'cash_on_delivery',
	'reverse_charge',
	'fixed_assets',
	'payroll',
	'pf',
	'esi',
	'bonus',
	'gratuity',
	'lwf',
	'tds',
	'budgets',
	/** Tax invoices: every goods order is packed, and every counter sale made, through one. On in a new database. */
	'tax_invoices',
	// Wallet brief W24: a PayPal refund may be set off against unpaid invoices (off until the CA answers A2.9).
	'paypal_set_off',
	/**
	 * What a business owes us set off against what we owe it, under a written agreement with it. Off until a company that
	 * uses it turns it on; turned off again, set-offs already recorded stay, and can be read and undone.
	 */
	'business_set_off',
]);
export type FeatureKey = z.infer<typeof FeatureKey>;
export const FEATURE_KEYS = FeatureKey.options;
/**
 * The switches a new database starts with on (every other switch starts off). A new shop's first release step writes
 * them; a database already in use is never changed by this list.
 */
export const FEATURES_ON_AT_START: readonly FeatureKey[] = ['tax_invoices'];

export const FeatureSwitches = z.object({
	on: z.partialRecord(FeatureKey, z.boolean()).default({}),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type FeatureSwitches = z.infer<typeof FeatureSwitches>;

export const FeatureSwitchesSave = z.object({
	on: z.partialRecord(FeatureKey, z.boolean()),
	expectedUpdatedAt: z.string().nullable(),
});
export type FeatureSwitchesSave = z.infer<typeof FeatureSwitchesSave>;

/** A switch as Settings › Features shows it: on or off, and how many records use it. */
export const FeatureRow = z.object({
	key: FeatureKey,
	on: z.boolean(),
	inUse: z.number().int().nonnegative(),
	/** Switches that must be on first (Stores needs Locations; PF needs Payroll). */
	needs: z.array(FeatureKey),
});
export type FeatureRow = z.infer<typeof FeatureRow>;
