import { describe, expect, it } from 'vitest';

import { openingGstCredit } from './opening-gst-credit';

describe('openingGstCredit (audit V-01)', () => {
	const ledgers = [
		{ id: 'led_cgst', systemKey: 'input_cgst' },
		{ id: 'led_sgst', systemKey: null, roles: ['input_sgst'] },
		{ id: 'led_sgst_old', systemKey: 'input_sgst', active: false },
		{ id: 'led_igst', systemKey: 'input_igst' },
		{ id: 'led_igst_branch', systemKey: null, roles: ['input_igst'] },
		{ id: 'led_sales', systemKey: 'sales' },
	];

	it('adds each head’s debit balances, skipping switched-off ledgers and other roles', () => {
		expect(
			openingGstCredit(ledgers, {
				led_cgst: 1_200_000,
				led_sgst: 1_200_000,
				led_sgst_old: 500,
				led_igst: 30_000,
				led_igst_branch: 20_000,
				led_sales: -9_999_999,
			}),
		).toEqual({ igst: 50_000, cgst: 1_200_000, sgst: 1_200_000 });
	});

	it('reads a head with no balance, or one standing in credit, as no credit', () => {
		expect(openingGstCredit(ledgers, { led_cgst: -100 })).toEqual({ igst: 0, cgst: 0, sgst: 0 });
	});
});
