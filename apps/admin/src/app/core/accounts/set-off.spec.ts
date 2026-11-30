import { describe, expect, it } from 'vitest';

import { invoicesAfter, planSetOff, setOffSentence, type Say } from './set-off';

import type { SetOffView } from '@saha-textile/contracts';

/** Wallet brief W24: what a refund set off against unpaid invoices does to each, oldest first. */

const view: SetOffView = {
	buyerName: 'Bose Boutique',
	rows: [
		{
			orderId: 'ord_b',
			orderNumber: 'ST-B',
			invoiceNumber: 'INV/26-27/000041',
			invoiceDate: '2026-11-02',
			dueOn: '2026-12-02',
			dueINR: 4_200,
		},
		{
			orderId: 'ord_a',
			orderNumber: 'ST-A',
			invoiceNumber: 'INV/26-27/000057',
			invoiceDate: '2026-11-18',
			dueOn: null,
			dueINR: 3_000,
		},
	],
	owedINR: 7_200,
	paypal: false,
	blocked: null,
};
const words: Record<string, string> = {
	so_and: ' and ',
	so_oldest_first: 'Oldest first: {{shares}}.',
	so_share_full: '{{invoice}} is paid in full ({{amount}})',
	so_share_part: '{{amount}} goes to {{invoice}}, which then has {{left}} left',
	so_nothing_paid_out: 'Nothing is paid out.',
	so_rest_back: 'The other {{rest}} goes back as you choose below.',
	so_invoice_paid: '{{invoice}} paid',
	so_invoice_left: '{{invoice}} has {{left}} left',
};
const say: Say = (key, params = {}) =>
	(words[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name]));
const money = (rupees: number) => `₹${rupees.toLocaleString('en-IN')}`;

describe('setting a refund off against unpaid invoices (W24)', () => {
	it('pays the oldest invoice first, in full or in part, and says so', () => {
		const plan = planSetOff(view, 6_000);
		expect(plan).toEqual({
			offINR: 6_000,
			restINR: 0,
			shares: [
				{ invoiceNumber: 'INV/26-27/000041', amountINR: 4_200, leftINR: 0 },
				{ invoiceNumber: 'INV/26-27/000057', amountINR: 1_800, leftINR: 1_200 },
			],
		});
		expect(setOffSentence(plan, say, money)).toBe(
			'Oldest first: INV/26-27/000041 is paid in full (₹4,200) and ₹1,800 goes to INV/26-27/000057, which then has ₹1,200 left. Nothing is paid out.',
		);
		expect(invoicesAfter(plan, say, money)).toBe('INV/26-27/000041 paid; INV/26-27/000057 has ₹1,200 left.');
	});

	it('stops at the first invoice when it takes all of it', () => {
		const plan = planSetOff(view, 2_000.5);
		expect(plan.shares).toEqual([{ invoiceNumber: 'INV/26-27/000041', amountINR: 2_000.5, leftINR: 2_199.5 }]);
		expect(setOffSentence(plan, say, money)).toBe(
			'Oldest first: ₹2,000.5 goes to INV/26-27/000041, which then has ₹2,199.5 left. Nothing is paid out.',
		);
	});

	it('sets off no more than is owed and names the rest that goes back', () => {
		const plan = planSetOff(view, 10_000);
		expect([plan.offINR, plan.restINR]).toEqual([7_200, 2_800]);
		expect(setOffSentence(plan, say, money)).toContain('The other ₹2,800 goes back as you choose below.');
		expect(invoicesAfter(plan, say, money)).toBe('INV/26-27/000041 paid; INV/26-27/000057 paid.');
	});

	it('has nothing to say when no invoice is owed on', () => {
		const plan = planSetOff({ ...view, rows: [], owedINR: 0 }, 500);
		expect(plan).toEqual({ offINR: 0, restINR: 500, shares: [] });
		expect(setOffSentence(plan, say, money)).toBe('Oldest first: . The other ₹500 goes back as you choose below.');
	});
});
