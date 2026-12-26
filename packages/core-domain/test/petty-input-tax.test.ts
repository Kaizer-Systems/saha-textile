import type { PettyExpense } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { gstInside, pettyPosting } from '../src/cash/cash-rules';
import { BLOCKED_CREDIT, pettyClaimProblem, usuallyBlocked } from '../src/templates/blocked-credit';

/** Audit A-71: what a petty cash GST bill puts in the books, by whether its tax may be claimed. */

const entries = BLOCKED_CREDIT.entries;
const gst = (interState: boolean, credit?: 'claim' | 'blocked'): PettyExpense['gst'] => ({
	supplierGstin: '19AAAAA0000A1Z5',
	supplierName: 'Paper House',
	billNumber: 'PH/88',
	billDate: '2026-11-23',
	ratePercent: 5,
	...gstInside(10_501, 5, interState),
	...(credit ? { credit } : {}),
});

describe('a petty cash GST bill in the books (audit A-71)', () => {
	it('claims the tax only on a bill whose credit is claimed; blocked tax stays in the expense, to the paisa', () => {
		// ₹105.01 with 5% inside: ₹100.01 and ₹5.00 of tax. [bill, head, CGST, SGST, IGST]
		const table: [string, PettyExpense['gst'], number, number, number, number][] = [
			['no GST bill', null, 10_501, 0, 0, 0],
			['claimed, our State', gst(false, 'claim'), 10_001, 250, 250, 0],
			['claimed, another State', gst(true, 'claim'), 10_001, 0, 0, 500],
			['blocked, our State', gst(false, 'blocked'), 10_501, 0, 0, 0],
			['blocked, another State', gst(true, 'blocked'), 10_501, 0, 0, 0],
			['paid before the question was asked', gst(false), 10_001, 250, 250, 0],
		];
		for (const [what, bill, head, cgst, sgst, igst] of table) {
			const lines = pettyPosting({ headLedgerId: 'led_head', amountPaise: 10_501, gst: bill }, 'led_box');
			const debit = (ledger: object) =>
				lines.find((line) => JSON.stringify(line.ledger) === JSON.stringify(ledger))?.debitPaise ?? 0;
			expect(
				[
					debit({ id: 'led_head' }),
					debit({ role: 'input_cgst' }),
					debit({ role: 'input_sgst' }),
					debit({ role: 'input_igst' }),
				],
				what,
			).toEqual([head, cgst, sgst, igst]);
			const sum = (side: 'debitPaise' | 'creditPaise') => lines.reduce((total, line) => total + line[side], 0);
			expect([sum('debitPaise'), sum('creditPaise')], what).toEqual([10_501, 10_501]);
		}
	});

	it('lets a claim through only with our GSTIN on the bill, and with a reason on a head usually blocked', () => {
		const food = usuallyBlocked(entries, 'refreshments', '2026-11-23');
		expect(food).toEqual({ name: 'Food and drink for staff', clause: 'CGST Act 2017 s.17(5)(b)(i)' });
		expect(usuallyBlocked(entries, 'stationery', '2026-11-23')).toBeNull();
		expect(usuallyBlocked(entries, null, '2026-11-23')).toBeNull();
		expect(usuallyBlocked(entries, 'refreshments', '2017-06-30')).toBeNull();
		const ask = (showsOurGstin: boolean, credit: 'claim' | 'blocked', creditReason = '') => ({
			showsOurGstin,
			credit,
			creditReason,
		});
		expect(pettyClaimProblem(ask(false, 'claim'), null)).toBe('petty_claim_needs_our_gstin_on_bill');
		expect(pettyClaimProblem(ask(true, 'claim'), null)).toBeNull();
		expect(pettyClaimProblem(ask(true, 'claim', ' '), food)).toBe('petty_claim_needs_reason');
		expect(pettyClaimProblem(ask(true, 'claim', 'Sold on by us'), food)).toBeNull();
		expect(pettyClaimProblem(ask(false, 'blocked'), food)).toBeNull();
	});
});
