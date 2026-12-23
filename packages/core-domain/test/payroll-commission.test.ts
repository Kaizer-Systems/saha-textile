import { describe, expect, it } from 'vitest';

import { DOCUMENT_SPECS, seedDocumentFormats } from '../src/documents/index';
import {
	PAYROLL_RULES_2026,
	PAYROLL_SCHEMES_2026,
	SALES_COMMISSION_COUNTS_2026,
	NO_EDITS,
	commissionGratuityPaise,
	grossFor,
	headsPaid,
	keptLinesOf,
	monthPay,
	payslipFromLines,
	wagesWithCommission,
	type PayInput,
} from '../src/payroll/index';
import { COMMISSION_LEDGERS, FIRST_USE_ROLES } from '../src/templates/first-use-roles';

/**
 * The Sales commission earning in payroll (Salesman and commission brief, d3; CA round 4 X1.2): inside the gross, and
 * counted for PF, ESI and professional tax as the dated rule data says, with the Codes' half-of-pay add-back.
 */

const rs = (rupees: number) => Math.round(rupees * 100);
const input = (over: Partial<PayInput> = {}): PayInput => ({
	structure: { basic: rs(9000), da: 0, hra: rs(4000), special: rs(2000), conveyance: 0, other: 0 },
	daysInMonth: 30,
	paidDays: 30,
	pfOn: true,
	esiOn: true,
	advanceDuePaise: 0,
	tdsPaise: 0,
	rules: PAYROLL_RULES_2026,
	...over,
});
const reading = SALES_COMMISSION_COUNTS_2026;

describe('Sales commission in a month’s pay', () => {
	it('the built-in reading is X1.2 (a): not wages for PF, ESI, bonus or gratuity but for the add-back; TDS and PT on it', () => {
		expect(reading).toMatchObject({
			pfWages: false,
			esi: false,
			bonusWages: false,
			gratuityWages: false,
			halfPayAddBack: true,
			tds: true,
			pt: true,
		});
		expect(reading.source).toContain('X1.2');
	});

	it('adds the earning to the gross; PF wages rise only through the half-of-pay add-back', () => {
		const without = monthPay(input());
		const small = monthPay(input({ commission: { paise: rs(1000), counts: reading } }));
		expect(small.grossPaise).toBe(without.grossPaise + rs(1000));
		expect(small.pfWagesPaise).toBe(without.pfWagesPaise);
		// ₹15,000 of pay and ₹9,000 of commission: half of ₹24,000 is ₹12,000, above basic's ₹9,000.
		const big = monthPay(input({ commission: { paise: rs(9000), counts: reading } }));
		expect(big.pfWagesPaise).toBe(rs(12_000));
		const asWages = monthPay(input({ commission: { paise: rs(1000), counts: { ...reading, pfWages: true } } }));
		expect(asWages.pfWagesPaise).toBe(without.pfWagesPaise + rs(1000));
		const noAddBack = monthPay(
			input({ commission: { paise: rs(9000), counts: { ...reading, halfPayAddBack: false } } }),
		);
		expect(noAddBack.pfWagesPaise).toBe(without.pfWagesPaise);
	});

	it('keeps commission out of ESI unless the rules count it, and never takes a person out of ESI', () => {
		const base = monthPay(input());
		const out = monthPay(input({ commission: { paise: rs(3000), counts: reading } }));
		expect(out.esiEmployeePaise).toBe(base.esiEmployeePaise);
		const counted = monthPay(input({ commission: { paise: rs(3000), counts: { ...reading, esi: true } } }));
		expect(counted.esiEmployeePaise).toBeGreaterThan(base.esiEmployeePaise);
		// ₹15,000 of pay and ₹10,000 of commission: still covered, worked on the add-back's half of ₹25,000.
		const high = monthPay(input({ commission: { paise: rs(10_000), counts: reading } }));
		expect(high.esiEmployeePaise).toBe(Math.ceil((rs(15_000) * 0.75) / 100 / 100) * 100);
	});

	it('works professional tax on the gross with commission, or without it when the rules say so', () => {
		const withPt = monthPay(input({ commission: { paise: rs(11_000), counts: reading } }));
		const noPt = monthPay(input({ commission: { paise: rs(11_000), counts: { ...reading, pt: false } } }));
		expect(withPt.ptPaise).toBe(rs(150));
		expect(noPt.ptPaise).toBe(rs(110));
		const nothing = monthPay(
			input({ paidDays: 0, commission: { paise: rs(500), counts: { ...reading, pt: false } } }),
		);
		expect(nothing.ptPaise).toBe(0);
	});

	it('wages and gratuity with commission', () => {
		expect(wagesWithCommission(100, 1000, 0, true, true)).toBe(100);
		expect(wagesWithCommission(100, 1000, 50, true, true)).toBe(150);
		expect(
			commissionGratuityPaise(rs(2600), { ...reading, gratuityWages: true }, true, PAYROLL_SCHEMES_2026),
		).toBeGreaterThan(0);
		expect(commissionGratuityPaise(rs(2600), reading, true, PAYROLL_SCHEMES_2026)).toBe(0);
		expect(
			commissionGratuityPaise(rs(2600), { ...reading, gratuityWages: true }, false, PAYROLL_SCHEMES_2026),
		).toBe(0);
		expect(commissionGratuityPaise(0, { ...reading, gratuityWages: true }, true, PAYROLL_SCHEMES_2026)).toBe(0);
	});
});

describe('Sales commission in the books and on the bill', () => {
	it('makes its expense and on-hold ledgers at first use (S9)', () => {
		expect(COMMISSION_LEDGERS).toEqual({
			expense: { role: 'sales_commission', name: 'Sales commission', group: 'indirect_expenses' },
			onHold: { role: 'commission_on_hold', name: 'Commission payable — on hold', group: 'provisions' },
		});
		expect(FIRST_USE_ROLES.has('sales_commission') && FIRST_USE_ROLES.has('commission_on_hold')).toBe(true);
	});

	it('offers a Salesman line in the tax invoice’s document details, ticked on our three formats (R3-3)', () => {
		const facts = DOCUMENT_SPECS.taxInvoice.blocks.find((b) => b.type === 'facts');
		expect(facts?.fields.slice(3, 5)).toEqual(['orderDate', 'salesman']);
		expect(facts?.lockedFields).not.toContain('salesman');
		const ours = seedDocumentFormats().filter((f) => f.doc === 'taxInvoice');
		expect(ours.map((f) => f.id).sort()).toEqual([
			'dfm_taxInvoice_compact',
			'dfm_taxInvoice_counter',
			'dfm_taxInvoice_standard',
		]);
		for (const format of ours) expect(format.blocks.find((b) => b.type === 'facts')?.fields).toContain('salesman');
	});
});

describe('Sales commission on an edited payslip (PE2 with d3)', () => {
	// The run's row: ₹18,000 of heads (basic 9,000, special 9,000), ₹45.71 commission in the gross, ₹22.85 taken back
	// from the salary. With the half-of-pay add-back the PF wages are ₹9,023 (₹23 of them from the commission).
	const structure = { basic: rs(9000), da: 0, hra: 0, special: rs(9000), conveyance: 0, other: 0 };
	const commission = { paise: 4571, counts: reading };
	const run = monthPay(input({ structure, commission }));
	const row = {
		...run,
		commission: { earnedPaise: 4571, deductionPaise: 2285, counts: reading, pfWagesPaise: 2300 },
	};
	const lines = (edits = NO_EDITS, pfWagesPaise: number | undefined = run.pfWagesPaise) =>
		payslipFromLines({
			rulesHeads: structure,
			edits,
			pfOn: true,
			esiOn: true,
			rules: PAYROLL_RULES_2026,
			ptFor: (gross) => (gross === run.grossPaise ? run.ptPaise : -1),
			tdsPaise: 0,
			advancePaise: 0,
			kept: keptLinesOf(row, pfWagesPaise),
		});

	it('keeps the commission in the gross and the take-back off the net when nothing is typed over', () => {
		const slip = lines();
		expect(slip.grossPaise).toBe(run.grossPaise);
		expect([slip.pfWagesPaise, slip.pfEmployeePaise, slip.esiEmployeePaise, slip.ptPaise]).toEqual([
			run.pfWagesPaise,
			run.pfEmployeePaise,
			run.esiEmployeePaise,
			run.ptPaise,
		]);
		// The run's net, less the ₹22.85 taken back from the salary.
		expect(slip.netPaise).toBe(run.netPaise - 2285);
	});

	it('works a typed head out with the commission still counted as the rules count it', () => {
		// Basic typed up to ₹10,000: heads ₹19,000, gross ₹19,045.71; basic is now over half the pay, so PF wages are
		// the ₹10,000 of basic and the commission adds nothing to them; ESI is on the ₹19,000, never on the commission.
		const slip = lines({ ...NO_EDITS, heads: { basic: rs(10_000) } });
		expect(slip.grossPaise).toBe(rs(19_000) + 4571);
		expect(slip.pfWagesPaise).toBe(rs(10_000));
		expect(slip.pfEmployeePaise).toBe(rs(1_200));
		expect(slip.esiEmployeePaise).toBe(
			Math.ceil((rs(19_000) * PAYROLL_RULES_2026.esiEmployeePct) / 100 / 100) * 100,
		);
		expect(slip.ptGrossPaise).toBe(slip.grossPaise);
		expect(slip.netPaise).toBe(
			slip.grossPaise - slip.pfEmployeePaise - slip.esiEmployeePaise - slip.ptPaise - 2285,
		);
	});

	it('reads what the salary heads paid without the commission or its share of the PF wages', () => {
		expect(headsPaid(row)).toEqual({ paise: rs(18_000), pfWagesPaise: rs(9_000) });
	});
});

describe('a payroll row’s gross as each scheme reads it', () => {
	const row = (counts = reading) => ({ grossPaise: rs(18_000) + 4571, commission: { earnedPaise: 4571, counts } });

	it('is salary for TDS and in the professional tax gross, and outside the ESI wages, by the built-in reading', () => {
		expect(grossFor('tds', row())).toBe(rs(18_000) + 4571);
		expect(grossFor('pt', row())).toBe(rs(18_000) + 4571);
		expect(grossFor('esi', row())).toBe(rs(18_000));
	});

	it('follows the rules’ flags, and keeps ESI wages at half of all the pay or more', () => {
		const other = { ...reading, tds: false, pt: false, esi: true };
		expect([grossFor('tds', row(other)), grossFor('pt', row(other)), grossFor('esi', row(other))]).toEqual([
			rs(18_000),
			rs(18_000),
			rs(18_000) + 4571,
		]);
		// ₹1,000 of pay and ₹3,000 of commission: wages are never under half of the ₹4,000.
		expect(
			grossFor('esi', { grossPaise: rs(4_000), commission: { earnedPaise: rs(3_000), counts: reading } }),
		).toBe(rs(2_000));
		// No commission on the row: the gross as it is.
		expect(grossFor('esi', { grossPaise: rs(18_000) })).toBe(rs(18_000));
	});
});
