import type { ExpenseBillLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	expenseBillPosting,
	expenseBillTotals,
	reverseChargePosting,
	reverseChargeRulesFor,
	reverseChargeUnanswered,
	underReverseCharge,
	type ExpensePostingLine,
} from '../src/ledger/expense-bills';
import { entriesInForce } from '../src/templates/rule-lookup';
import { reverseChargeFallsOn } from '../src/templates/reverse-charge-rules';
import { starterTemplates } from '../src/templates/starter';

/** Audit A-03: a bill from a supplier with no GSTIN for a service on the reverse-charge list. */

const line = (over: Partial<ExpenseBillLine> = {}): ExpenseBillLine => ({
	expenseLedgerId: 'led_rent',
	what: 'Shop rent',
	sac: '',
	taxableINR: 20_000,
	gstRatePct: 0,
	credit: 'claim',
	blockedClause: '',
	...over,
});
const RENT = { key: 'shop_rent', code: '997212', ratePercent: 18, ledgerIds: ['led_rent'] };
const ADVOCATE = { key: 'advocate_fees', code: '998212', ratePercent: 18, ledgerIds: ['led_legal'] };
const under = (ruleKey: string) => ({ ruleKey, reason: '' });
const sum = (rows: ExpensePostingLine[], side: 'debitPaise' | 'creditPaise') =>
	rows.reduce((total, row) => total + (row[side] ?? 0), 0);
const on = (rows: ExpensePostingLine[], ledger: string) =>
	rows
		.filter((row) => ('id' in row.ledger ? row.ledger.id : row.ledger.role) === ledger)
		.reduce((total, row) => total + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

describe('the money of a bill under reverse charge (audit A-03)', () => {
	it('owes the supplier the value alone, books the tax with the self-invoice, and both vouchers balance', () => {
		const plain = line({ what: 'Electricity share', expenseLedgerId: 'led_power', taxableINR: 1_234.56 });
		// [what, lines, inter-State, supplier owed, input tax under reverse charge, tax payable, rent after both], in paise
		const table: [string, ExpenseBillLine[], boolean, number, number, number, number][] = [
			['our State', [line()], false, 2_000_000, 360_000, 360_000, 2_000_000],
			['another State', [line()], true, 2_000_000, 360_000, 360_000, 2_000_000],
			['credit blocked', [line({ credit: 'blocked' })], false, 2_000_000, 0, 360_000, 2_360_000],
			// ₹100.05 at 18% is ₹18.009: each half ₹9.00 in our State, ₹18.01 as IGST.
			['halves to the paisa', [line({ taxableINR: 100.05 })], false, 10_005, 1_800, 1_800, 10_005],
			['the same as IGST', [line({ taxableINR: 100.05 })], true, 10_005, 1_801, 1_801, 10_005],
			['beside a line under no rule', [line(), plain], false, 2_123_456, 360_000, 360_000, 2_000_000],
		];
		for (const [what, lines, interState, owed, input, payable, rent] of table) {
			const answered = lines.map((each) =>
				each.expenseLedgerId === 'led_rent' ? { ...each, reverseCharge: under('shop_rent') } : each,
			);
			const worked = underReverseCharge(answered, [RENT, ADVOCATE]);
			if (typeof worked === 'string') throw new Error(worked);
			expect(worked.rule?.key, what).toBe('shop_rent');
			const bill = { lines: worked.lines, locationId: 'loc', billNumber: 'R/1', interState, reverseCharge: true };
			const totals = expenseBillTotals(worked.lines, interState, true);
			const booked = expenseBillPosting({ ...bill, taxOnSelfInvoice: true });
			const tax = reverseChargePosting(bill);
			for (const rows of [booked, tax]) expect(sum(rows, 'debitPaise'), what).toBe(sum(rows, 'creditPaise'));
			expect(-on(booked, 'creditors_control'), what).toBe(owed);
			expect(Math.round(totals.totalINR * 100), what).toBe(owed);
			expect(on(tax, 'input_gst_rcm'), what).toBe(input);
			expect(-on(tax, 'rcm_payable'), what).toBe(payable);
			expect(on([...booked, ...tax], 'led_rent'), what).toBe(rent);
			// What the bill says is what the books hold.
			const said = totals.cgstINR + totals.sgstINR + totals.igstINR + totals.blockedTaxINR;
			expect(Math.round(said * 100), what).toBe(payable);
			if (!interState) expect(totals.cgstINR, what).toBe(totals.sgstINR);
		}
	});

	it('asks by the SAC when the line has one, else by its ledger, and never about equipment', () => {
		const keys = (over: Partial<ExpenseBillLine>) =>
			reverseChargeRulesFor(line(over), [RENT, ADVOCATE]).map((rule) => rule.key);
		expect(keys({})).toEqual(['shop_rent']);
		expect(keys({ sac: '9972' })).toEqual(['shop_rent']);
		expect(keys({ sac: '99721200' })).toEqual(['shop_rent']);
		// Hire of machines on the rent ledger is no rent of a shop.
		expect(keys({ sac: '997319' })).toEqual([]);
		expect(keys({ sac: '998212' })).toEqual(['advocate_fees']);
		expect(keys({ expenseLedgerId: 'led_misc' })).toEqual([]);
		expect(keys({ asset: { categoryKey: 'computers', putToUseOn: '2026-11-20', locationId: null } })).toEqual([]);
		const not = { ruleKey: null, reason: 'Hire of machines' };
		expect(reverseChargeUnanswered([line({ reverseCharge: not }), line()], [RENT])).toMatchObject({
			what: 'Shop rent',
		});
		expect(reverseChargeUnanswered([line({ reverseCharge: not })], [RENT])).toBeNull();
		expect(reverseChargeUnanswered([line({ taxableINR: 0 })], [RENT])).toBeNull();
	});

	it('refuses two rules on one bill, a rule not on the list that day, and GST from such a supplier otherwise', () => {
		const rules = [RENT, ADVOCATE];
		const two = [line({ reverseCharge: under('shop_rent') }), line({ reverseCharge: under('advocate_fees') })];
		expect(underReverseCharge(two, rules)).toBe('expense_bill_reverse_charge_two_rules');
		expect(underReverseCharge([line({ reverseCharge: under('gone') })], rules)).toBe(
			'expense_bill_reverse_charge_rule_unknown',
		);
		expect(underReverseCharge([line({ gstRatePct: 18 })], rules)).toBe('use_self_invoice');
		expect(underReverseCharge([line()], rules)).toMatchObject({ rule: null, lines: [{ gstRatePct: 0 }] });
	});

	it('reads the list by the bill’s own date, and leaves a buyer under composition out where the law does', () => {
		const set = starterTemplates('2026-12-24T00:00:00.000Z').find((t) => t.code === 'RS-RCM');
		const latest = set?.versions.at(-1)?.content;
		if (latest?.kind !== 'taxRules') throw new Error('no reverse-charge list');
		const falls = (key: string, day: string, buyer: 'regular' | 'composition' | null) =>
			entriesInForce(latest.entries, day)
				.filter((entry) => entry.key === key)
				.map((entry) => reverseChargeFallsOn(entry, buyer));
		expect(falls('shop_rent', '2024-10-09', 'regular')).toEqual([]);
		expect(falls('shop_rent', '2024-10-10', 'composition')).toEqual([true]);
		expect(falls('shop_rent', '2025-01-15', 'composition')).toEqual([true]);
		expect(falls('shop_rent', '2025-01-16', 'composition')).toEqual([false]);
		expect(falls('shop_rent', '2026-11-20', 'regular')).toEqual([true]);
		expect(falls('shop_rent', '2026-11-20', null)).toEqual([false]);
		expect(falls('advocate_fees', '2026-11-20', 'composition')).toEqual([true]);
	});
});
