import { describe, expect, it } from 'vitest';

import { bankInvoicePosting, type BankChargesBooked } from '../src/settlements/settlement-rules';

/** A bank's monthly invoice beside what the account paid: only the split between charge and GST can move. */
const CHARGES = { id: 'led_charges' };
type Tax = BankChargesBooked['tax'];
type Row = [
	what: string,
	booked: [number, Tax],
	invoice: [number, number, boolean],
	posts: Record<string, number> | null,
];
const halves = (cgst: number, sgst: number): Tax => ({ igst: 0, cgst, sgst });

describe('matching a bank’s invoice', () => {
	it.each<Row>([
		['the same split posts nothing', [100_00, halves(9_00, 9_00)], [100_00, 18_00, false], {}],
		['an odd paisa in either half posts nothing', [100_05, halves(9_00, 9_01)], [100_05, 18_01, false], {}],
		[
			'a charge booked without its GST',
			[118_00, halves(0, 0)],
			[100_00, 18_00, false],
			{ led_charges: -18_00, input_cgst: 9_00, input_sgst: 9_00 },
		],
		[
			'GST booked on a charge the bank bills without it',
			[100_00, halves(9_00, 9_00)],
			[118_00, 0, false],
			{ led_charges: 18_00, input_cgst: -9_00, input_sgst: -9_00 },
		],
		[
			'IGST where the books took both halves',
			[100_00, halves(9_00, 9_00)],
			[100_00, 18_00, true],
			{ input_igst: 18_00, input_cgst: -9_00, input_sgst: -9_00 },
		],
		['a charge not in the books yet', [100_00, halves(9_00, 9_00)], [200_00, 36_00, false], null],
		['more in the books than on the invoice', [200_00, halves(18_00, 18_00)], [100_00, 18_00, false], null],
	])('%s', (_what, [chargesPaise, tax], [invoiced, gstPaise, interState], posts) => {
		const rows = bankInvoicePosting(
			{ chargesPaise, tax },
			{ chargesPaise: invoiced, gstPaise, interState },
			CHARGES,
		);
		if (!rows || !posts) return expect([rows, posts]).toEqual([null, null]);
		const moved = rows.map(({ ledger, debitPaise = 0, creditPaise = 0 }) => [
			'id' in ledger ? ledger.id : ledger.role,
			debitPaise - creditPaise,
		]);
		expect(Object.fromEntries(moved)).toEqual(posts);
		// Every debit has its credit: no money leaves the bank.
		expect(rows.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0)).toBe(0);
	});
});
