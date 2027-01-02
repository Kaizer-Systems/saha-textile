import type {
	AccountsTemplate,
	BusinessKind,
	ChartTemplateContent,
	TaxRuleEntry,
	TemplateContent,
} from '@saha-textile/contracts';

import { type ChartGroupSeed, type ChartLedgerSeed, defaultChart } from '../ledger/chart';
import { IMPORT_OF_SERVICES } from './reverse-charge-rules';
import {
	COMMON_EXPENSE_LEDGERS,
	DUE_DATES,
	DUE_DATES_V2,
	DUE_DATES_V3,
	FIRM_SHARE_LEDGERS,
	FIRM_SHARE_SOURCE,
	KIND_PACKS,
	LIMITS,
	LIMITS_V2,
	OWNERS_LOAN_INTEREST,
	STARTER_REPORTS,
	TDS_DUE_DATES,
	TDS_DUE_DATES_V2,
	TDS_SECTIONS,
} from './starter-packs';
import {
	CARO_LIMITS,
	DOCUMENT_FIELDS,
	DOCUMENT_FIELDS_V2,
	GST_LAW,
	GST_LAW_V2,
	GST_LAW_V3,
	GST_RETURN_RULES,
	GSTR1_DOCUMENT_ROWS,
	HSN_RATES,
	LABOUR_LAW,
	LABOUR_LAW_V2,
	LAW_YEARS,
	LAW_YEARS_V2,
	LAW_YEARS_V3,
	LIMITS_V3,
	STOCK_COUNT_DEFAULTS,
	TDS_CHALLAN_LINES,
	TDS_CHALLAN_RULE_SET,
	TDS_SECTIONS_V2,
	TDS_SECTIONS_V3,
	TDS_SECTIONS_V4,
	TDS_SECTIONS_V5,
} from './law-packs';
import { PARTNER_PAY, PARTNER_PAY_SET } from './partner-rules';
import { BLOCKED_CREDIT, BLOCKED_CREDIT_SET } from './blocked-credit';
import { CASH_EXCEPTIONS, CASH_EXCEPTIONS_SET } from './cash-exceptions';
import { SMALL_SUPPLIER_RULES, SMALL_SUPPLIER_SET } from './small-supplier-rules';
import { TDS_FORM_SET, TDS_FORMS } from './tds-forms';
import { CASH_LEDGERS, PETTY_GROUP } from '../cash/cash-rules';
import { BANK_LEDGERS } from '../bank/bank-rules';
import { DISPUTE_LEDGERS } from '../disputes/dispute-rules';
import { CUSTOMER_WALLET_LEDGERS, WALLET_LEDGERS } from '../wallet/wallet-rules';
import { GIFT_CARD_LEDGERS } from '../gift-cards/gift-card-rules';
import { TRANSFER_LEDGERS } from '../locations/transfer-rules';
import { MONEY_ON_ITS_WAY_GROUP } from '../payments/payment-methods';
import { GOV_CORRECTION_CHART_LEDGERS, PRIOR_PERIOD_GROUP } from '../gov-corrections/gov-correction-rules';
import { CREDIT_NOTE_GST_BORNE } from '../invoicing/credit-note-rules';
import { dayBefore } from '../days/days';

/** The five kinds in Settings › Company, with each one's own chart template code. */
export const KIND_CHART_CODES: Record<BusinessKind, string> = {
	proprietorship: 'CH-PROP',
	partnership: 'CH-FIRM',
	llp: 'CH-LLP',
	private_limited_opc: 'CH-OPC',
	private_limited: 'CH-PVT',
};

const KIND_NAMES: Record<BusinessKind, string> = {
	proprietorship: "Proprietor's capital and drawings",
	partnership: "Partners' capital and current accounts",
	llp: "Partners' contribution and current accounts",
	private_limited_opc: 'Share capital and reserves (one person company)',
	private_limited: 'Share capital and reserves',
};

const groupSig = (g: ChartGroupSeed) =>
	JSON.stringify([g.systemKey, g.name, g.parentKey, g.nature, !!g.tradingAccount]);
const ledgerSig = (l: ChartLedgerSeed) => JSON.stringify([l.systemKey, l.name, l.groupKey, l.handPosting]);

const content = (groups: readonly ChartGroupSeed[], ledgers: readonly ChartLedgerSeed[]): ChartTemplateContent => ({
	kind: 'chart',
	groups: groups.map((g) => ({
		key: g.systemKey,
		name: g.name,
		parentKey: g.parentKey,
		nature: g.nature,
		tradingAccount: !!g.tradingAccount,
		roles: [g.systemKey],
	})),
	ledgers: ledgers.map((l) => ({
		key: l.systemKey,
		name: l.name,
		groupKey: l.groupKey,
		handPosting: l.handPosting,
		roles: [l.systemKey],
		ruleSetCode: null,
		source: '',
	})),
});

/** A ledger a later starter version adds (the expense ledgers the reverse-charge list posts to). */
const added = (key: string, name: string, groupKey: string) => ({
	key,
	name,
	groupKey,
	handPosting: true,
	roles: [key],
	ruleSetCode: null,
	source: '',
});

/** CH-COMMON v2: the expense ledgers the reverse-charge list (RS-RCM) posts to. */
const RCM_EXPENSE_LEDGERS = [
	added('legal_fees', 'Legal and professional fees', 'indirect_expenses'),
	added('security_services', 'Security services', 'indirect_expenses'),
	added('advertising', 'Advertising and sponsorship', 'indirect_expenses'),
	added('freight_inward', 'Freight inward', 'direct_expenses'),
];

/**
 * CH-COMMON v10 (brief 26 revision 10, H3 and H7): money paid to a supplier before their bill (a recharge held as an
 * advance), a recharge billed at once and used up month by month, and TDS customers deduct from what they pay us.
 */
export const SUPPLIER_ADVANCE_LEDGERS = [
	added('advances_to_suppliers', 'Advances to suppliers', 'loans_and_advances'),
	added('prepaid_expenses', 'Prepaid expenses', 'loans_and_advances'),
	added('tds_receivable', 'TDS receivable', 'loans_and_advances'),
];

/**
 * CH-COMMON v11 (orders, CA A2.10): the PayPal mark-up given back with a refund into the wallet when a cancel is our
 * fault or the courier's (₹600 on a £106, ₹10,000 order), our cost.
 */
export const MARKUP_REFUND_LEDGERS = [added('paypal_markup_refunded', 'PayPal mark-up refunded', 'indirect_expenses')];

/** CH-COMMON v15: the GST in a commercial credit note, which the shop gives back and still pays: its own cost. */
const GST_BORNE_LEDGERS = [
	added(CREDIT_NOTE_GST_BORNE.role, CREDIT_NOTE_GST_BORNE.name, CREDIT_NOTE_GST_BORNE.groupKey),
];

/** CH-PVT and CH-OPC v2: a company pays its directors (the reverse-charge list's director's services). */
const COMPANY_LEDGERS = [added('directors_remuneration', "Directors' remuneration", 'indirect_expenses')];

const COMPANIES: readonly BusinessKind[] = ['private_limited_opc', 'private_limited'];
/** The day the owner-lock rule data (12 Dec 2026) was published: a tax rule set's version date is its publish day (F-01). */
const PUBLISHED_ON = '2026-12-12';
const FIRMS_AND_COMPANIES: BusinessKind[] = ['partnership', 'llp', ...COMPANIES];
const RCM_SOURCE = 'Notification 13/2017-Central Tax (Rate), as amended';

const rcmEntry = (
	key: string,
	name: string,
	code: string,
	ratePercent: number,
	expenseRole: string | null,
	from: string,
	kinds: BusinessKind[] | null = null,
): TaxRuleEntry => ({
	key,
	name,
	code,
	ratePercent,
	due: null,
	expenseRole,
	kinds,
	from,
	to: null,
	source: RCM_SOURCE,
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
});

/** RS-RCM v1: services on which the buyer pays the GST. Codes and rates are to be confirmed by the CA. */
const RCM_ENTRIES: TaxRuleEntry[] = [
	rcmEntry('shop_rent', 'Rent of the shop (commercial property)', '997212', 18, 'rent', '2024-10-10'),
	rcmEntry('goods_transport', 'Goods transport agency', '996511', 5, 'freight_inward', '2017-07-01'),
	rcmEntry('advocate_fees', "Advocate's fees", '998212', 18, 'legal_fees', '2017-07-01'),
	rcmEntry(
		'security_services',
		'Security services by a non-company',
		'998525',
		18,
		'security_services',
		'2019-01-01',
	),
	rcmEntry('sponsorship', 'Sponsorship', '998397', 18, 'advertising', '2017-07-01', FIRMS_AND_COMPANIES),
	rcmEntry(
		'director_services',
		"A director's services to the company",
		'999799',
		18,
		'directors_remuneration',
		'2017-07-01',
		[...COMPANIES],
	),
];

/** The day the shop-rent entry stopped falling on a buyer under composition (Notification 07/2025-CT(Rate)). */
const RENT_NOT_ON_COMPOSITION = '2025-01-16';

/**
 * RS-RCM v2 (audit A-03): the same services, rates and dates, each saying whose supplies it is for and which registered
 * buyers it leaves out: shop rent only from a landlord with no GST registration, and not on a buyer under composition
 * from 16 January 2025; security services not on one either.
 */
const RCM_ENTRIES_V2: TaxRuleEntry[] = RCM_ENTRIES.flatMap((entry): TaxRuleEntry[] => {
	const covers = (
		supplier: 'unregistered' | 'any',
		exceptBuyers: NonNullable<TaxRuleEntry['reverseCharge']>['exceptBuyers'] = [],
		over: Partial<TaxRuleEntry> = {},
	): TaxRuleEntry => ({ ...entry, ...over, reverseCharge: { supplier, exceptBuyers } });
	if (entry.key === 'shop_rent')
		return [
			covers('unregistered', [], { to: dayBefore(RENT_NOT_ON_COMPOSITION) }),
			covers('unregistered', ['composition'], {
				from: RENT_NOT_ON_COMPOSITION,
				source: `${RCM_SOURCE}; composition buyers left out by Notification 07/2025-Central Tax (Rate)`,
			}),
		];
	return [covers('any', entry.key === 'security_services' ? ['composition'] : [])];
});

/** The day renting a house or flat to a registered buyer came under reverse charge (Notification 05/2022-CT(Rate)). */
const HOUSE_RENT_FROM = '2022-07-18';

/**
 * RS-RCM v3 (audit NB-09; CA round 4, Z1.7 and Z1.9): adds the rent of a house or flat taken for the business, whoever
 * the landlord is; and says which paper a registered supplier's supply takes (round 2, D6.4): a self-invoice, like every
 * other. If the CA answers that the supplier's own bill is enough, a later version says `supplier_bill`, and nothing
 * else changes. A transporter's bill is asked about on Courier charges as on Freight inward (audit R5-12), and a service
 * from a supplier outside India has its own entry, which a bill from abroad reads (audit R5-32). Which services are here,
 * from whom and at what rate waits for the CA.
 */
const RCM_ENTRIES_V3: TaxRuleEntry[] = [
	...RCM_ENTRIES_V2,
	{
		...rcmEntry('house_rent', 'Rent of a house or flat for the business', '997211', 18, 'rent', HOUSE_RENT_FROM),
		source: `${RCM_SOURCE}; added by Notification 05/2022-Central Tax (Rate)`,
		reverseCharge: { supplier: 'any' as const, exceptBuyers: [] },
	},
	{
		// Each service keeps its own code and rate, from its bill, whose voucher books it: none of them stands here.
		...rcmEntry(IMPORT_OF_SERVICES, 'Import of services (supplier outside India)', '', 0, null, '2017-07-01'),
		source: 'IGST Act s.5(3); Notification 10/2017-Integrated Tax (Rate), entry 1, at the rate of each service',
	},
]
	.map((entry) =>
		entry.reverseCharge?.supplier === 'any'
			? { ...entry, reverseCharge: { ...entry.reverseCharge, registeredPaper: 'self_invoice' as const } }
			: entry,
	)
	.map((entry) => (entry.key === 'goods_transport' ? { ...entry, alsoRoles: ['courier_charges'] } : entry));

/** The day a company's own sponsorship service went back under its own GST (Notification 07/2025-CT(Rate)). */
const SPONSOR_NOT_A_COMPANY = '2025-01-16';

/**
 * RS-RCM v4 (26 Dec 2026): v3's entries, with sponsorship split on 16 January 2025: from anyone until then, and since
 * then only from a supplier that is not a body corporate. A body corporate charges the GST on its own bill.
 */
const RCM_ENTRIES_V4: TaxRuleEntry[] = RCM_ENTRIES_V3.flatMap((entry) =>
	entry.key === 'sponsorship'
		? [
				{ ...entry, to: dayBefore(SPONSOR_NOT_A_COMPANY) },
				{
					...entry,
					name: 'Sponsorship by a non-company',
					from: SPONSOR_NOT_A_COMPANY,
					source: `${RCM_SOURCE}; entry 4, a supplier that is a body corporate left out by Notification 07/2025-Central Tax (Rate)`,
				},
			]
		: [entry],
);

/**
 * The starter templates (accounts templates T2, D4): the starting chart of every kind of business, split into what all
 * kinds share (CH-COMMON) and what is each kind's own, and the reverse-charge list (RS-RCM). Every version is marked for
 * CA review; the builder edits them from here (T4) and the five packs are authored in full in T8. A later starter
 * version (v2 here) reaches an existing library as an update, never by itself.
 */
export function starterTemplates(now: string): AccountsTemplate[] {
	const kinds = Object.keys(KIND_CHART_CODES) as BusinessKind[];
	const charts = kinds.map((kind) => ({ kind, chart: defaultChart(kind) }));
	const everywhere = <T>(sig: (x: T) => string, pick: (c: (typeof charts)[number]) => readonly T[]) => {
		const counts = new Map<string, number>();
		for (const c of charts) for (const s of new Set(pick(c).map(sig))) counts.set(s, (counts.get(s) ?? 0) + 1);
		return (x: T) => counts.get(sig(x)) === charts.length;
	};
	const sharedGroup = everywhere(groupSig, (c) => c.chart.groups);
	const sharedLedger = everywhere(ledgerSig, (c) => c.chart.ledgers);
	const version = (number: number, body: TemplateContent, source: string, validFrom = '2026-04-01') => ({
		version: number,
		validFrom,
		validTo: null,
		source,
		caReview: 'pending' as const,
		notes: '',
		content: body,
		publishedAt: now,
		publishedBy: null,
	});
	const start = 'The starting chart of accounts (general ledger F3); to be confirmed by the CA.';
	const expenses = 'Adds the expense ledgers the reverse-charge list (RS-RCM) posts to; to be confirmed by the CA.';
	const packs =
		"Adds the kind's own groups and ledgers from the accounts templates plan's matrix; to be confirmed by the CA.";
	const cash =
		'Adds the petty expense heads and the ledgers cash differences and staff claims post to (accounts brief O); to be confirmed by the CA.';
	const banks =
		"Adds where a bank's interest goes and the other side of opening balances typed in one by one (accounts brief BA2); to be confirmed by the CA.";
	const transfers =
		'Adds where a piece lost between locations goes: transit loss, or a claim on the carrier (accounts brief N6); to be confirmed by the CA.';
	const wallet =
		'Adds the shop wallet: what customers hold from refunds of PayPal payments, a current liability (owner, 29 Nov 2026); to be confirmed by the CA.';
	const disputes =
		'Adds what payment gateways hold back in disputes, what customers owe after a lost dispute, and bad debts written off (30 Nov 2026); to be confirmed by the CA.';
	const renamedWallet =
		'Names the wallet ledger Customer wallet balances: a wallet belongs to the customer account, a person or a business (30 Nov 2026). Books already set up keep their name until it is renamed on Accounts › Ledgers.';
	const moneyOnItsWay =
		"Adds the group Money on its way to the bank under current assets: each payment method's and each payment gateway's own clearing sits in it, made the first time it is used (brief 26 revision 9, 30 Nov 2026); to be confirmed by the CA.";
	const advances =
		'Adds Advances to suppliers, Prepaid expenses and TDS receivable under Loans and advances: recharges paid before a supplier bills, recharges billed at once and used up monthly, and TDS customers deduct from what they pay us (brief 26 revision 10, 30 Nov 2026); to be confirmed by the CA.';
	const markupRefunded =
		'Adds PayPal mark-up refunded under indirect expenses: the mark-up given back with a refund into the wallet when a cancel is our fault or the courier’s (30 Nov 2026, CA question A2.10); to be confirmed by the CA.';
	const govCorrections =
		'Adds the government corrections ledgers (E7, 19 Dec 2026): Prior-period items (Tax for earlier years, GST and TDS for earlier periods), Interest on taxes, Late fees on returns, Penalties and fines (not allowed for income tax), Tax paid under protest, Tax refunds due, Tax demands payable and Interest on tax refunds; to be confirmed by the CA.';
	const giftCards =
		'Adds Gift cards outstanding under current liabilities (money owed on gift cards sold, with no GST until a card is used) and Gift cards lapsed under indirect incomes (an unused lot on its last day), brief "Gift cards", 7 Dec 2026; to be confirmed by the CA (round 2 B4.1–B4.2, A1.8, A2.1–A2.2).';
	const commonExpenses =
		'Adds Electricity, Telephone and internet, Repairs and maintenance, Audit fees and Interest on loans under indirect expenses (24 Dec 2026); to be confirmed by the CA.';
	const gstBorne =
		'Adds GST borne on late credit notes under indirect expenses: the GST in a credit note made after its last day, given back to the buyer and still paid by the shop (26 Dec 2026); to be confirmed by the CA.';
	const loanInterest =
		"Adds the ledger for interest on loans from the owners' own people, beside those loans and apart from interest on capital (24 Dec 2026); to be confirmed by the CA.";
	const withLedgers = (body: ChartTemplateContent, more: ChartTemplateContent['ledgers']): ChartTemplateContent => ({
		...body,
		ledgers: [...body.ledgers, ...more],
	});
	const template = (
		code: string,
		kind: AccountsTemplate['kind'],
		name: string,
		appliesTo: AccountsTemplate['appliesTo'],
		versions: AccountsTemplate['versions'],
	) => ({
		id: `tpl_${code.toLowerCase().replace(/-/g, '_')}`,
		code,
		kind,
		name,
		description: '',
		appliesTo,
		versions,
		draft: null,
		createdAt: now,
		updatedAt: now,
	});
	const base = defaultChart('proprietorship');
	const common = content(base.groups.filter(sharedGroup), base.ledgers.filter(sharedLedger));
	return [
		template('CH-COMMON', 'chart', 'Shared chart', { all: true, kinds: [] }, [
			version(1, common, start),
			version(2, withLedgers(common, RCM_EXPENSE_LEDGERS), expenses),
			version(
				3,
				{
					...withLedgers(common, [...RCM_EXPENSE_LEDGERS, ...CASH_LEDGERS]),
					groups: [...common.groups, PETTY_GROUP],
				},
				cash,
				'2026-11-25',
			),
			version(
				4,
				{
					...withLedgers(common, [...RCM_EXPENSE_LEDGERS, ...CASH_LEDGERS, ...TRANSFER_LEDGERS]),
					groups: [...common.groups, PETTY_GROUP],
				},
				transfers,
				'2026-11-25',
			),
			version(
				5,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP],
				},
				banks,
				'2026-11-25',
			),
			version(
				6,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...WALLET_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP],
				},
				wallet,
				'2026-11-29',
			),
			version(
				7,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP],
				},
				disputes,
				'2026-11-30',
			),
			version(
				8,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP],
				},
				renamedWallet,
				'2026-11-30',
			),
			version(
				9,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP],
				},
				moneyOnItsWay,
				'2026-12-01',
			),
			version(
				10,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP],
				},
				advances,
				'2026-12-01',
			),
			version(
				11,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
						...MARKUP_REFUND_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP],
				},
				markupRefunded,
				'2026-12-01',
			),
			version(
				12,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
						...MARKUP_REFUND_LEDGERS,
						...GIFT_CARD_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP],
				},
				giftCards,
				'2026-12-07',
			),
			version(
				13,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
						...MARKUP_REFUND_LEDGERS,
						...GIFT_CARD_LEDGERS,
						...GOV_CORRECTION_CHART_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP, PRIOR_PERIOD_GROUP],
				},
				govCorrections,
				'2026-12-19',
			),
			version(
				14,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
						...MARKUP_REFUND_LEDGERS,
						...GIFT_CARD_LEDGERS,
						...GOV_CORRECTION_CHART_LEDGERS,
						...COMMON_EXPENSE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP, PRIOR_PERIOD_GROUP],
				},
				commonExpenses,
				'2026-12-24',
			),
			version(
				15,
				{
					...withLedgers(common, [
						...RCM_EXPENSE_LEDGERS,
						...CASH_LEDGERS,
						...TRANSFER_LEDGERS,
						...BANK_LEDGERS,
						...CUSTOMER_WALLET_LEDGERS,
						...DISPUTE_LEDGERS,
						...SUPPLIER_ADVANCE_LEDGERS,
						...MARKUP_REFUND_LEDGERS,
						...GIFT_CARD_LEDGERS,
						...GOV_CORRECTION_CHART_LEDGERS,
						...COMMON_EXPENSE_LEDGERS,
						...GST_BORNE_LEDGERS,
					]),
					groups: [...common.groups, PETTY_GROUP, MONEY_ON_ITS_WAY_GROUP, PRIOR_PERIOD_GROUP],
				},
				gstBorne,
				'2026-12-26',
			),
		]),
		...charts.map(({ kind, chart }) => {
			const own = content(
				chart.groups.filter((g) => !sharedGroup(g)),
				chart.ledgers.filter((l) => !sharedLedger(l)),
			);
			const before = COMPANIES.includes(kind) ? [version(2, withLedgers(own, COMPANY_LEDGERS), expenses)] : [];
			const latest = (before[0]?.content ?? own) as ChartTemplateContent;
			const pack = KIND_PACKS[kind];
			const t8: ChartTemplateContent = {
				...latest,
				groups: [...latest.groups, ...pack.groups],
				ledgers: [...latest.ledgers, ...pack.ledgers],
			};
			const firm = kind === 'partnership' || kind === 'llp';
			const shared = firm ? { ...t8, ledgers: [...t8.ledgers, ...FIRM_SHARE_LEDGERS] } : t8;
			return template(KIND_CHART_CODES[kind], 'chart', KIND_NAMES[kind], { all: false, kinds: [kind] }, [
				version(1, own, start),
				...before,
				// T8: the kind's own groups and ledgers from the plan's matrix.
				version(before.length + 2, t8, packs),
				// Brief 25 YC3: a firm's sharing ledgers.
				...(firm ? [version(before.length + 3, shared, FIRM_SHARE_SOURCE, '2026-11-25')] : []),
				version(
					before.length + (firm ? 4 : 3),
					{ ...shared, ledgers: [...shared.ledgers, OWNERS_LOAN_INTEREST[kind]] },
					loanInterest,
					'2026-12-24',
				),
			]);
		}),
		template('RS-RCM', 'taxRules', 'Reverse-charge list', { all: true, kinds: [] }, [
			version(
				1,
				{ kind: 'taxRules', list: 'reverseCharge', entries: RCM_ENTRIES },
				`${RCM_SOURCE}; to be confirmed by the CA.`,
				'2017-07-01',
			),
			version(
				2,
				{ kind: 'taxRules', list: 'reverseCharge', entries: RCM_ENTRIES_V2 },
				'Says whose supplies each entry is for and which registered buyers it leaves out (composition); no service, rate or first day changes. To be confirmed by the CA.',
				'2026-12-24',
			),
			version(
				3,
				{ kind: 'taxRules', list: 'reverseCharge', entries: RCM_ENTRIES_V3 },
				'Adds the rent of a house or flat for the business and services from a supplier outside India, asks about a transporter’s bill on Courier charges too, and says a registered supplier’s supply takes a self-invoice too. Waits for the CA: which services, from whom, at what rate (round 4, Z1.7 and Z1.9) and which papers (round 2, D6.4).',
				'2026-12-24',
			),
			version(
				4,
				{ kind: 'taxRules', list: 'reverseCharge', entries: RCM_ENTRIES_V4 },
				'Sponsorship from 16 January 2025 only by a supplier that is not a body corporate (Notification 07/2025-Central Tax (Rate)); nothing else changes. To be confirmed by the CA.',
				'2026-12-26',
			),
		]),
		template('RS-TDS', 'taxRules', 'TDS sections', { all: true, kinds: [] }, [
			version(1, TDS_SECTIONS, 'Income-tax Act 1961 and 2025; to be confirmed by the CA.', '2025-04-01'),
			version(
				2,
				TDS_SECTIONS_V2,
				"Each section's deductor classes and test (an individual deducts only above the preceding year's turnover), the years from 2021-22, 194A, 194-I on plant, 194M, 194-IB, and 206AA, 206AB, 206CCA and 206C(1H) with their end dates (audit MC-01, F-01); to be confirmed by the CA.",
				PUBLISHED_ON,
			),
			version(
				3,
				TDS_SECTIONS_V3,
				'Adds the section salary TDS is deducted under in each Act (TDS payable’s salary row and its challan), and the interest on TDS deducted or paid late (1961 s.201(1A) and its successor); to be confirmed by the CA.',
				'2026-12-24',
			),
			version(
				4,
				TDS_SECTIONS_V4,
				'Names the line of section 393 and section 397(2)(b) of the Income-tax Act 2025 each entry from 1 April 2026 was read on; no rate or limit changes; to be confirmed by the CA.',
				'2026-12-25',
			),
			version(
				5,
				TDS_SECTIONS_V5,
				'Adds the section an e-commerce operator deducts under from what it pays the company (1961 s.194-O and its line of section 393), offered only on a customer’s receipt or set-off; nothing else changes; to be confirmed by the CA.',
				'2027-01-02',
			),
		]),
		template('RS-LIMITS', 'taxRules', 'Limits', { all: true, kinds: [] }, [
			version(
				1,
				LIMITS,
				'Income-tax, LLP and GST rules named on each limit; to be confirmed by the CA.',
				'2009-04-01',
			),
			version(
				2,
				LIMITS_V2,
				'Adds the transporter cash limit and the cash receipt limit (s.269ST); to be confirmed by the CA.',
				'2026-11-25',
			),
			version(
				3,
				LIMITS_V3,
				"Adds the Income-tax Act 1961's rows to 31 March 2026 (s.40A(3), s.269ST, s.44AB) and the turnover limits TDS and TCS duties read (audit F-01, MC-01); to be confirmed by the CA.",
				PUBLISHED_ON,
			),
		]),
		// Owner lock 12 Dec 2026: the TDS and TAN dates are rule data like the GST ones.
		template('RS-TDS-DUE', 'taxRules', 'TDS and TAN due dates', { all: true, kinds: [] }, [
			version(
				1,
				TDS_DUE_DATES,
				'Income-tax Rules 1962 rules 30, 31A and 114A, and the Income-tax Rules 2026; to be confirmed by the CA.',
				'2010-04-01',
			),
			version(
				2,
				TDS_DUE_DATES_V2,
				'Thirty days from the end of the month for TDS on property and for rent, contract work, fees and commission paid by an individual (Income-tax Rules 2026 rule 218(3); 194-IA, 194-IB and 194M before), and for a TAN from 1 April 2026 (rule 216(4)); to be confirmed by the CA.',
				'2026-12-25',
			),
		]),
		template('RS-DUE', 'taxRules', 'GST return due dates', { all: true, kinds: [] }, [
			version(
				1,
				DUE_DATES,
				'CGST Act and Rules 2017 and the notifications named on each rule; to be confirmed by the CA.',
				'2017-07-01',
			),
			version(
				2,
				DUE_DATES_V2,
				'Adds IFF, PMT-06, CMP-08, GSTR-4 and GSTR-6; to be confirmed by the CA.',
				'2026-11-25',
			),
			version(
				3,
				DUE_DATES_V3,
				'GSTR-4 for 2024-25 and later years is due on 30 June, not 30 April (rule 62(1) proviso, Notification 12/2024-Central Tax); to be confirmed by the CA.',
				'2026-12-26',
			),
		]),
		// Owner lock 12 Dec 2026 (no law value in code): GST's law values, rates by HSN, stock-count defaults, CARO's
		// limits and the lines GST documents print, each entry dated and sourced.
		template('RS-GST', 'taxRules', 'GST law values', { all: true, kinds: [] }, [
			version(
				1,
				GST_LAW,
				'CGST Act and Rules 2017 and the notifications named on each entry; to be confirmed by the CA.',
				PUBLISHED_ON,
			),
			version(
				2,
				GST_LAW_V2,
				'Adds how old a document may be when its e-way bill is made: 180 days, from 1 January 2025 (GSTN advisory of 17 December 2024); to be confirmed by the CA.',
				'2026-12-26',
			),
			version(
				3,
				GST_LAW_V3,
				'Adds until when a sale left out of a filed return can still be reported, and its tax paid, in a later one: 30 November after its year, or the annual return if filed earlier (s.37(3), s.39(9)); to be confirmed by the CA.',
				'2026-12-26',
			),
		]),
		template('RS-HSN-RATES', 'taxRules', 'GST rates by HSN', { all: true, kinds: [] }, [
			version(
				1,
				HSN_RATES,
				'Notifications 1/2017 and 9/2025-Central Tax (Rate); to be confirmed by the CA.',
				PUBLISHED_ON,
			),
		]),
		template('RS-STOCK', 'taxRules', 'Stock count defaults', { all: true, kinds: [] }, [
			version(1, STOCK_COUNT_DEFAULTS, 'ICAI SA 501 and AS 2; to be confirmed by the CA.', PUBLISHED_ON),
		]),
		template('RS-CARO', 'taxRules', 'CARO limits', { all: false, kinds: [...COMPANIES] }, [
			version(
				1,
				CARO_LIMITS,
				'CARO 2020 and Companies Act 2013 s.2(85); to be confirmed by the CA.',
				PUBLISHED_ON,
			),
		]),
		// What a firm may deduct for its partners, by the year it is for.
		template(
			PARTNER_PAY_SET,
			'taxRules',
			'Partners’ interest and remuneration',
			{ all: false, kinds: ['partnership', 'llp'] },
			[
				version(
					1,
					PARTNER_PAY,
					'Income-tax Act 1961 s.40(b) and its successor in the 2025 Act; to be confirmed by the CA.',
					'2026-12-24',
				),
			],
		),
		// The expense heads whose input tax is usually blocked (audit A-71): petty cash asks before it claims.
		template(BLOCKED_CREDIT_SET, 'taxRules', 'Input tax credit usually blocked', { all: true, kinds: [] }, [
			version(
				1,
				BLOCKED_CREDIT,
				'CGST Act 2017 s.17(5): which expense heads carry the mark is to be confirmed by the CA.',
				'2026-12-24',
			),
		]),
		// What cash above the day's limit for one person may be paid under (audit A-70), as staff choose it.
		template(
			CASH_EXCEPTIONS_SET,
			'taxRules',
			'Cash payments above the limit that stay deductible',
			{ all: true, kinds: [] },
			[
				version(
					1,
					CASH_EXCEPTIONS,
					'Income-tax Rules 1962 rule 6DD and Income-tax Rules 2026 rule 26: the list, the words and the transporter limit are to be confirmed by the CA.',
					'2026-12-24',
				),
			],
		),
		// The time to pay a micro or small supplier, whom it covers, and the income-tax rule on what is paid late.
		template(SMALL_SUPPLIER_SET, 'taxRules', 'Paying small suppliers in time', { all: true, kinds: [] }, [
			version(
				1,
				SMALL_SUPPLIER_RULES,
				'MSMED Act 2006 s.2 and 15, the Ministry of MSME on traders, and Income-tax Act 1961 s.43B(h) with its successor in the 2025 Act; to be confirmed by the CA.',
				'2026-12-25',
			),
		]),
		template('RS-YEARS', 'taxRules', 'Law years and dates', { all: true, kinds: [] }, [
			version(
				1,
				LAW_YEARS,
				'Income-tax Acts 1961 and 2025, CGST Act 2017, Companies Act 2013 s.2(41), Code on Wages 2019; to be confirmed by the CA.',
				PUBLISHED_ON,
			),
			version(
				2,
				LAW_YEARS_V2,
				'Adds the days a request to reopen a closed year waits before it lapses (the company’s own rule; owner, 24 December 2026; audit C-10).',
				'2026-12-24',
			),
			version(
				3,
				LAW_YEARS_V3,
				'Adds how long a correction of a TDS return is taken: two years after the tax year in which the return was due (Income-tax Act 2025 s.397(3)(f)); to be confirmed by the CA.',
				'2026-12-26',
			),
		]),
		template('RS-LABOUR', 'taxRules', 'Labour law values', { all: true, kinds: [] }, [
			version(
				1,
				LABOUR_LAW,
				'Code on Wages 2019, Payment of Bonus Act 1965, Child and Adolescent Labour Act 1986; to be confirmed by the CA.',
				PUBLISHED_ON,
			),
			version(
				2,
				LABOUR_LAW_V2,
				'Adds the age the pension scheme ends at (Code on Social Security 2020 s.2(82), Employees’ Pension Scheme 2026 para 7) and how long somebody who puts the pension off may pay on (para 12(9)); to be confirmed by the CA.',
				'2026-12-26',
			),
		]),
		template('RS-DOC-FIELDS', 'taxRules', 'Document lines', { all: true, kinds: [] }, [
			version(1, DOCUMENT_FIELDS, 'CGST Rules 2017 rule 46; to be confirmed by the CA.', PUBLISHED_ON),
			version(
				2,
				DOCUMENT_FIELDS_V2,
				'Adds the former name a company prints beside its new one for two years on letters, bills and notices (Companies Act 2013 s.12(3)); to be confirmed by the CA.',
				'2027-01-02',
			),
		]),
		// Numbering review, 23 Dec 2026 (N5): which numbered paper GSTR-1 table 13 lists in which row.
		template(
			'RS-GSTR1-DOCS',
			'taxRules',
			'GSTR-1 documents issued: the row of each paper',
			{ all: true, kinds: [] },
			[
				version(
					1,
					GSTR1_DOCUMENT_ROWS,
					'FORM GSTR-1 table 13, CGST Rules 2017 rule 59; to be confirmed by the CA.',
					'2026-12-23',
				),
			],
		),
		// Audit C-16, C-15, C4-1.11: what the GST returns read of the form and the portal, each entry by return period.
		template('RS-GST-RETURNS', 'taxRules', 'GST return rules', { all: true, kinds: [] }, [
			version(
				1,
				GST_RETURN_RULES,
				'FORM GSTR-3B, CGST Rules 2017 and the portal advisories named on each entry; to be confirmed by the CA.',
				'2026-12-24',
			),
		]),
		// Which line of a TDS section a challan pays, as the tax portal takes it from the tax year 2026-27.
		template(TDS_CHALLAN_RULE_SET, 'taxRules', 'TDS challans: section codes and payees', { all: true, kinds: [] }, [
			version(
				1,
				TDS_CHALLAN_LINES,
				'Income-tax Act 2025 s.393, Forms 140 and 141, ITNS 281N; to be confirmed by the CA.',
				'2026-12-25',
			),
		]),
		// What each TDS statement is called, by the day the sum was paid or credited: Form 26Q, or Form 140 from the 2025 Act.
		template(TDS_FORM_SET, 'taxRules', 'TDS statements: the forms’ names', { all: true, kinds: [] }, [
			version(
				1,
				TDS_FORMS,
				'Income-tax Rules 1962 and 2026, and the income-tax portal’s Form Mapping Guide; to be confirmed by the CA.',
				'2027-01-02',
			),
		]),
		...STARTER_REPORTS.map((starter) =>
			template(starter.code, 'report', starter.name, { all: false, kinds: starter.kinds }, [
				version(1, starter.content, starter.source),
				...starter.later.map((next, i) => version(i + 2, next.content, next.source, next.validFrom)),
			]),
		),
	];
}
