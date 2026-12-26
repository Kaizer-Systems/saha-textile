import type { ExpenseBillLine, TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { reverseChargeTaxDay, selfInvoiceProblems } from '../src/invoicing/self-invoice-rules';
import { defaultChart } from '../src/ledger/chart';
import {
	advanceDaysOf,
	expenseBillPosting,
	expenseBillTotals,
	reverseChargePosting,
	reverseChargeRulesFor,
	reverseChargeUnanswered,
	underReverseCharge,
	type ExpensePostingLine,
} from '../src/ledger/expense-bills';
import { GST_RETURN_RULES } from '../src/templates/law-packs';
import {
	expenseRolesOf,
	IMPORT_OF_SERVICES,
	importChoiceOf,
	ledgersOfRule,
	rcmChoiceOf,
	reverseChargeCovers,
	reverseChargeFallsOn,
	selfInvoiceName,
	supplierBillStandsIn,
} from '../src/templates/reverse-charge-rules';
import { entriesInForce, entryInForce } from '../src/templates/rule-lookup';
import { ruleSetProblems } from '../src/templates/rules';
import { starterTemplates } from '../src/templates/starter';

/**
 * Money truth table (audit NB-09): a bill from a supplier registered for GST for a service on which the buyer pays the
 * GST whoever supplies it. The rates are read from the reverse-charge list on the bill's day, as the API reads them.
 */
const GSTIN = '19AAACK1234F1Z5';
const DAY = '2026-06-10';
const LIBRARY = starterTemplates('2026-12-24T00:00:00.000Z');
const CONTENT = (() => {
	const latest = LIBRARY.find((template) => template.code === 'RS-RCM')?.versions.at(-1)?.content;
	if (latest?.kind !== 'taxRules') throw new Error('no reverse-charge list');
	return latest;
})();
const LIST = CONTENT.entries;
const LEDGERS: Record<string, string> = { freight_inward: 'led_freight', legal_fees: 'led_legal', rent: 'led_rent' };
const choicesOn = (day: string, entries: readonly TaxRuleEntry[] = LIST) =>
	entriesInForce(entries, day)
		.filter((entry) => reverseChargeFallsOn(entry, 'regular'))
		.flatMap((entry) => rcmChoiceOf(entry, { code: 'RS-RCM', version: 3 }) ?? []);
const rulesFor = (gstin: string | null, day = DAY) =>
	choicesOn(day)
		.filter((choice) => reverseChargeCovers(choice, gstin))
		.map((choice) => ({ ...choice, ledgerIds: [LEDGERS[choice.expenseRole] ?? choice.expenseRole] }));

const line = (over: Partial<ExpenseBillLine>): ExpenseBillLine => ({
	expenseLedgerId: 'led_freight',
	what: 'Freight Surat to Kolkata',
	sac: '',
	taxableINR: 10_000,
	gstRatePct: 0,
	credit: 'claim',
	blockedClause: '',
	...over,
});
const FEE = line({ expenseLedgerId: 'led_legal', what: 'Drafting a deed', taxableINR: 25_000 });
const SPONSORED = line({ expenseLedgerId: 'advertising', what: 'Durga Puja pandal, our name', taxableINR: 100_000 });
const under = (ruleKey: string) => ({ ruleKey, reason: '' });
const sum = (rows: ExpensePostingLine[], side: 'debitPaise' | 'creditPaise') =>
	rows.reduce((total, row) => total + (row[side] ?? 0), 0);
const on = (rows: ExpensePostingLine[], ledger: string) =>
	rows
		.filter((row) => ('id' in row.ledger ? row.ledger.id : row.ledger.role) === ledger)
		.reduce((total, row) => total + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

describe('the money of a registered supplier’s bill under reverse charge', () => {
	// [what, line, rule, inter-State, rate, supplier owed, input tax, tax payable, expense], money in paise
	it.each([
		['a transporter in our State', line({}), 'goods_transport', false, 5, 1_000_000, 50_000, 50_000, 1_000_000],
		['a transporter of another', line({}), 'goods_transport', true, 5, 1_000_000, 50_000, 50_000, 1_000_000],
		[
			'a transporter, the credit blocked',
			line({ credit: 'blocked' }),
			'goods_transport',
			false,
			5,
			1_000_000,
			0,
			50_000,
			1_050_000,
		],
		// ₹333.33 at 5% is ₹16.6665: ₹16.67 as IGST; in our State each half rounds to the same paisa.
		[
			'a transporter, to the paisa',
			line({ taxableINR: 333.33 }),
			'goods_transport',
			true,
			5,
			33_333,
			1_667,
			1_667,
			33_333,
		],
		['an advocate in our State', FEE, 'advocate_fees', false, 18, 2_500_000, 450_000, 450_000, 2_500_000],
		['an advocate of another', FEE, 'advocate_fees', true, 18, 2_500_000, 450_000, 450_000, 2_500_000],
		// 1,00,000 sponsored: the 18,000 is ours to pay, 9,000 a head.
		['a club we sponsor', SPONSORED, 'sponsorship', false, 18, 10_000_000, 1_800_000, 1_800_000, 10_000_000],
	] as const)('%s', (_what, billed, key, interState, rate, owed, input, payable, expense) => {
		const rules = rulesFor(GSTIN);
		// It shows no GST, so it is asked about before the bill posts.
		expect(reverseChargeUnanswered([billed], rules)?.what).toBe(billed.what);
		const worked = underReverseCharge([{ ...billed, reverseCharge: under(key) }], rules, true);
		if (typeof worked === 'string') throw new Error(worked);
		expect(worked.lines[0]?.gstRatePct).toBe(rate);
		const bill = { lines: worked.lines, locationId: 'loc', billNumber: 'T/1', interState, reverseCharge: true };
		const totals = expenseBillTotals(worked.lines, interState, true);
		const booked = expenseBillPosting({ ...bill, taxOnSelfInvoice: true });
		const tax = reverseChargePosting(bill);
		for (const rows of [booked, tax]) expect(sum(rows, 'debitPaise')).toBe(sum(rows, 'creditPaise'));
		// The supplier is owed the bill without tax; the tax is owed to the Government, and claimed.
		expect(-on(booked, 'creditors_control')).toBe(owed);
		expect(Math.round(totals.totalINR * 100)).toBe(owed);
		expect(on(tax, 'input_gst_rcm')).toBe(input);
		expect(-on(tax, 'rcm_payable')).toBe(payable);
		expect(on([...booked, ...tax], billed.expenseLedgerId)).toBe(expense);
		expect(on([...booked, ...tax], 'input_cgst') + on([...booked, ...tax], 'input_igst')).toBe(0);
	});
});

/*
 * R5-12: a rule names every ledger its service is booked to, so a transporter's bill on Courier charges is asked about as
 * on Freight inward. The ledgers are those of a new company's books.
 */
describe('the ledgers a rule’s service is booked to', () => {
	const chart = defaultChart('proprietorship').ledgers.map((ledger) => ({
		...ledger,
		id: `led_${ledger.systemKey}`,
		roles: [],
	}));
	const books = [...chart, { id: 'led_freight', systemKey: 'freight_inward', name: 'Freight inward', roles: [] }];
	const rules = (gstin: string | null) =>
		entriesInForce(LIST, DAY).flatMap((entry) => {
			const choice = rcmChoiceOf(entry, { code: 'RS-RCM', version: 3 });
			return choice && reverseChargeCovers(choice, gstin)
				? [{ ...choice, ledgerIds: ledgersOfRule(entry, books).map((ledger) => ledger.id) }]
				: [];
		});
	const COURIER = { expenseLedgerId: 'led_courier_charges', what: 'Lorry, Surat to Kolkata' };

	it.each([
		// [what, line, asked of a registered supplier, asked of one with no GSTIN]
		['on Freight inward', {}, ['goods_transport'], ['goods_transport']],
		['on Courier charges, no code', COURIER, ['goods_transport'], ['goods_transport']],
		[
			'on Courier charges, transport’s own code',
			{ ...COURIER, sac: '9965' },
			['goods_transport'],
			['goods_transport'],
		],
		['on Courier charges, a courier’s code', { ...COURIER, sac: '996812' }, [], []],
		['a courier who charged GST', { ...COURIER, gstRatePct: 18 }, [], []],
		['on Bank charges', { expenseLedgerId: 'led_bank_charges' }, [], []],
	] as const)('%s', (_what, over, registered, unregistered) => {
		for (const [gstin, asked] of [
			[GSTIN, registered],
			[null, unregistered],
		] as const) {
			const open = reverseChargeUnanswered([line(over)], rules(gstin));
			expect(!!open).toBe(asked.length > 0);
			if (open) expect(reverseChargeRulesFor(open, rules(gstin)).map((rule) => rule.key)).toEqual(asked);
		}
	});

	it('is one ledger each for the other entries, and none for an entry with no role', () => {
		const entry = (key: string) => LIST.find((each) => each.key === key) as TaxRuleEntry;
		expect(expenseRolesOf(entry('goods_transport'))).toEqual(['freight_inward', 'courier_charges']);
		expect(expenseRolesOf(entry('advocate_fees'))).toEqual(['legal_fees']);
		expect(expenseRolesOf({ expenseRole: null })).toEqual([]);
		expect(ledgersOfRule({ expenseRole: null }, books)).toEqual([]);
	});
});

/*
 * Entry 4 of Notification 13/2017-Central Tax (Rate): the sponsor pays the GST whoever is sponsored, and since
 * 16 January 2025 (Notification 07/2025) only when that supplier is not a body corporate.
 */
describe('sponsorship on both sides of 16 January 2025', () => {
	const sponsorship = (day: string) => entriesInForce(LIST, day).filter((entry) => entry.key === 'sponsorship');

	it('has one entry on every day, named for who supplies it, with the same code, rate, ledger and buyers', () => {
		const days = ['2017-07-01', '2025-01-15', '2025-01-16', '2026-12-26'];
		expect(days.map((day) => sponsorship(day).map((entry) => [entry.name, entry.from, entry.to]))).toEqual([
			[['Sponsorship', '2017-07-01', '2025-01-15']],
			[['Sponsorship', '2017-07-01', '2025-01-15']],
			[['Sponsorship by a non-company', '2025-01-16', null]],
			[['Sponsorship by a non-company', '2025-01-16', null]],
		]);
		const [before, since] = [sponsorship('2025-01-15')[0], sponsorship('2025-01-16')[0]];
		const kept = ({ code, ratePercent, expenseRole, kinds, reverseCharge }: TaxRuleEntry) => ({
			code,
			ratePercent,
			expenseRole,
			kinds,
			reverseCharge,
		});
		expect(before && since && kept(since)).toEqual(before && kept(before));
		expect(since?.source).toContain('07/2025');
		expect(sponsorship('2017-06-30')).toEqual([]);
	});

	it('is asked about on a bill that shows no GST, and not on a company’s bill with its own GST', () => {
		expect(reverseChargeUnanswered([SPONSORED], rulesFor(GSTIN))?.what).toBe(SPONSORED.what);
		expect(reverseChargeUnanswered([{ ...SPONSORED, gstRatePct: 18 }], rulesFor(GSTIN))).toBeNull();
	});
});

describe('a service from a supplier outside India (R5-32)', () => {
	const entryOn = (day: string) => entryInForce(LIST, IMPORT_OF_SERVICES, day);
	const row = (code: string, ratePercent: number) => ({ code, ratePercent, taxableINR: 100, taxINR: ratePercent });

	it('is an entry of the list from the first day of GST, and no form offers it', () => {
		expect(entryOn('2017-06-30')).toBeNull();
		expect(entryOn('2017-07-01')?.source).toContain('IGST Act s.5(3)');
		expect(choicesOn(DAY).map((choice) => choice.key)).not.toContain(IMPORT_OF_SERVICES);
		expect(ruleSetProblems({ code: 'RS-RCM', appliesTo: { all: true, kinds: [] } }, CONTENT, LIBRARY)).toEqual([]);
	});

	it('is kept with the bill’s codes, and its rate when there is one', () => {
		const entry = entryOn(DAY) as TaxRuleEntry;
		const kept = (...lines: ReturnType<typeof row>[]) =>
			importChoiceOf(entry, { code: 'RS-RCM', version: 3 }, lines);
		expect(kept(row('998315', 18))).toMatchObject({
			templateCode: 'RS-RCM',
			templateVersion: 3,
			key: IMPORT_OF_SERVICES,
			code: '998315',
			ratePercent: 18,
		});
		expect(kept(row('998315', 18), row('998315', 5))).toMatchObject({ code: '998315', ratePercent: 0 });
		expect(kept(row('998315', 18), row('998431', 18), row('', 18))).toMatchObject({
			code: '998315, 998431',
			ratePercent: 18,
		});
		expect(kept()).toMatchObject({ code: '', ratePercent: 0 });
	});
});

describe('what is asked of a registered supplier’s bill', () => {
	const rules = rulesFor(GSTIN);
	it('only a line with no GST on it, for a service we pay on from anyone', () => {
		// The transporter charges the GST themselves: forward charge, nothing to ask.
		expect(reverseChargeUnanswered([line({ gstRatePct: 12 })], rules)).toBeNull();
		// A registered landlord of a shop charges GST: shop rent is on us only from one with no GSTIN.
		const shop = line({ expenseLedgerId: 'led_rent', sac: '997212', what: 'Shop rent' });
		expect(reverseChargeUnanswered([shop], rules)).toBeNull();
		expect(reverseChargeUnanswered([shop], rulesFor(null))).toMatchObject({ what: 'Shop rent' });
		// A house is on us from anyone, since its own first day on the list.
		const house = line({ expenseLedgerId: 'led_rent', sac: '997211', what: 'Rent of a flat' });
		expect(reverseChargeUnanswered([house], rules)).toMatchObject({ what: 'Rent of a flat' });
		expect(reverseChargeUnanswered([house], rulesFor(GSTIN, '2022-07-17'))).toBeNull();
		expect(reverseChargeUnanswered([house], rulesFor(GSTIN, '2022-07-18'))).toMatchObject({
			what: 'Rent of a flat',
		});
	});

	it('never GST to the supplier and to the Government on one bill, and GST as billed under no rule', () => {
		const ours = line({ reverseCharge: under('goods_transport') });
		const theirs = line({ what: 'Packing', gstRatePct: 18 });
		expect(underReverseCharge([ours, theirs], rules, true)).toBe('expense_bill_reverse_charge_mixed');
		expect(underReverseCharge([theirs], rules, true)).toMatchObject({ rule: null, lines: [{ gstRatePct: 18 }] });
		expect(underReverseCharge([theirs], rulesFor(null))).toBe('use_self_invoice');
	});
});

describe('the paper it takes (CA round 2, D6.4), by the rule data alone', () => {
	const transport = LIST.find((entry) => entry.key === 'goods_transport') as TaxRuleEntry;
	const billIsEnough = {
		...transport,
		reverseCharge: { supplier: 'any' as const, exceptBuyers: [], registeredPaper: 'supplier_bill' as const },
	};
	const problems = (entry: TaxRuleEntry, supplierGstin: string | null) =>
		selfInvoiceProblems({
			supplierGstin,
			choice: rcmChoiceOf(entry, { code: 'RS-RCM', version: 3 }),
		});
	it('a self-invoice as the list stands, the supplier’s own bill once it says so, always ours with no GSTIN', () => {
		expect(supplierBillStandsIn(transport.reverseCharge ?? {}, GSTIN)).toBe(false);
		expect(problems(transport, GSTIN)).toEqual([]);
		expect(supplierBillStandsIn(billIsEnough.reverseCharge, GSTIN)).toBe(true);
		expect(problems(billIsEnough, GSTIN)).toEqual(['supplier_has_gstin']);
		expect(supplierBillStandsIn(billIsEnough.reverseCharge, null)).toBe(false);
		expect(problems(billIsEnough, null)).toEqual([]);
		// Shop rent from a landlord with a GSTIN: never a self-invoice.
		expect(problems(LIST.filter((entry) => entry.key === 'shop_rent').at(-1) as TaxRuleEntry, GSTIN)).toEqual([
			'supplier_has_gstin',
		]);
		expect(selfInvoiceName({ number: 'SI/1' })).toBe('SI/1');
		expect(selfInvoiceName({ number: null, supplierBillNumber: 'T/1' })).toBe('T/1');
		expect(selfInvoiceName({ number: null })).toBeNull();
	});
});

/**
 * The month its tax falls in. A bill of 10 June, entered and its self-invoice made on 10 July; what paid it, and which
 * return is filed already. Under both answers the CA can give (CA round 4, Z1.6).
 */
describe('the return its tax falls in, by when the bill was paid', () => {
	const ISSUED = '2026-07-10';
	const TODAY = GST_RETURN_RULES.entries;
	const EARLIEST = TODAY.map((entry) => (entry.key === 'rcm_tax_period' ? { ...entry, code: 'earliest' } : entry));
	const advances = [
		{ date: '2026-06-02', amountINR: 6_000 },
		{ date: '2026-06-20', amountINR: 6_000 },
	];
	it.each([
		// [what, days paid, filed, month as the rule stands, month at the earlier of the two]
		['not paid yet', [], [], '2026-07', '2026-07'],
		['paid after the self-invoice', ['2026-07-25'], [], '2026-07', '2026-07'],
		['paid before it', ['2026-06-25'], [], '2026-07', '2026-06'],
		['paid before it, June’s return filed', ['2026-06-25'], ['2026-06'], '2026-07', '2026-07'],
		['an advance paid before the bill', ['2026-06-02'], [], '2026-07', '2026-06'],
		['an advance before the bill, June’s return filed', ['2026-06-02'], ['2026-06'], '2026-07', '2026-07'],
	] as const)('%s', (_what, paidOn, filed, asItStands, earlier) => {
		const monthOf = (rules: readonly TaxRuleEntry[]) =>
			reverseChargeTaxDay({
				issuedOn: ISSUED,
				paidOn: [...paidOn],
				current: ISSUED,
				rules,
				filed: (month) => (filed as readonly string[]).includes(month),
			}).slice(0, 7);
		expect(monthOf(TODAY)).toBe(asItStands);
		expect(monthOf(EARLIEST)).toBe(earlier);
	});

	it('a bill is paid on the days of the advances its set-offs used, the oldest money first', () => {
		const setOffs = [
			{ billId: 'eb_first', date: '2026-06-12', amountINR: 5_000 },
			{ billId: 'eb_bill', date: '2026-07-11', amountINR: 4_000 },
		];
		expect(advanceDaysOf('eb_first', advances, setOffs)).toEqual(['2026-06-02']);
		// ₹1,000 is left of the first advance; the rest is the second's.
		expect(advanceDaysOf('eb_bill', advances, setOffs)).toEqual(['2026-06-02', '2026-06-20']);
		expect(advanceDaysOf('eb_other', advances, setOffs)).toEqual([]);
	});
});
