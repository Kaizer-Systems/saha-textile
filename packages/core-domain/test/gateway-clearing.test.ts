import { describe, expect, it } from 'vitest';

import {
	bankChanges,
	expectedSettlement,
	GATEWAY_CLEARING,
	gatewayBankOn,
	gatewayReady,
} from '../src/ledger/gateway-clearing';
import { FIRST_USE_ROLES } from '../src/templates/first-use-roles';

/** Brief 26 revision 8: each gateway's own clearing and bank, and what each payment should bring into a payout. */

const charge = (percent: number, flatINR = 0, gstPercent = 18) => ({ percent, flatINR, gstPercent });
const CCAVENUE = { card: charge(2), upi: charge(0), netBanking: charge(0, 15), wallet: charge(2) };
const paypalRecord = (receivableINR: number | null) => ({
	grossAmount: 60,
	grossCurrency: 'USD',
	paypalFee: 2.46,
	netAmount: 57.54,
	receivableINR,
	exchangeRate: null,
	source: 'capture' as const,
});
const gateway = (id: 'ccavenue' | 'paypal') => ({ id, attemptId: 'att_1', reference: 'ref_1', requestId: null });

describe('each gateway’s own clearing and bank (E1, E2)', () => {
	it('names one clearing per gateway, each a role a report may name before it is made', () => {
		expect(Object.values(GATEWAY_CLEARING).map((c) => c.name)).toEqual([
			'CCAvenue clearing',
			'Razorpay clearing',
			'PayPal clearing',
		]);
		for (const { role } of Object.values(GATEWAY_CLEARING)) expect(FIRST_USE_ROLES.has(role)).toBe(true);
	});

	it('pays into the bank chosen last on or before the day, and none before the first', () => {
		const banks = [
			{ bankAccountId: 'bank_1', from: '2026-11-01' },
			{ bankAccountId: 'bank_2', from: '2026-12-01' },
		];
		expect(gatewayBankOn(banks, '2026-10-31')).toBeNull();
		expect(gatewayBankOn(banks, '2026-11-01')).toBe('bank_1');
		expect(gatewayBankOn(banks, '2026-11-30')).toBe('bank_1');
		expect(gatewayBankOn(banks, '2026-12-04')).toBe('bank_2');
		expect(gatewayBankOn([], '2026-12-04')).toBeNull();
	});

	it('takes payments only with its keys set and a bank chosen', () => {
		const banks = [{ bankAccountId: 'bank_1', from: '2026-11-01' }];
		expect([gatewayReady(true, banks), gatewayReady(false, banks), gatewayReady(true, [])]).toEqual([
			true,
			false,
			false,
		]);
	});
});

describe('what a payment should bring into a payout (R8-D2, E3)', () => {
	it('keeps PayPal’s fee and its exchange result apart, and the figures always add up', () => {
		// $60.00 taken, PayPal's fee $2.46, $57.54 converted. The order is worth ₹5,040.00 in our books.
		const expected = (receivableINR: number) =>
			expectedSettlement(
				{ amountINR: 5_040, gateway: gateway('paypal'), paypal: paypalRecord(receivableINR) },
				{},
				'card',
				18,
			);
		// ₹4,833.60 credited: PayPal's rate is 4833.60 ÷ 57.54 = ₹84.0042, so its fee is 2.46 × 84.0042 = ₹206.65,
		// and the rate brought ₹0.25 more than the order's rupees (4833.60 + 206.65 − 5040.00).
		expect(expected(4_833.6)).toEqual({
			chargesPaise: 20_665,
			gstPaise: 0,
			netPaise: 483_360,
			exchangePaise: 25,
			source: 'gateway',
		});
		// ₹5,100.00 credited, more than the order's rupees: the fee is still a fee (2.46 × 88.6340 = ₹218.04) and the
		// rest is an exchange gain of ₹278.04. Nothing is floored and nothing is hidden inside the fee.
		expect(expected(5_100)).toEqual({
			chargesPaise: 21_804,
			gstPaise: 0,
			netPaise: 510_000,
			exchangePaise: 27_804,
			source: 'gateway',
		});
		// ₹4,700.00 credited: fee 2.46 × 81.6823 = ₹200.94, and an exchange loss of ₹139.06.
		expect(expected(4_700)).toEqual({
			chargesPaise: 20_094,
			gstPaise: 0,
			netPaise: 470_000,
			exchangePaise: -13_906,
			source: 'gateway',
		});
		// Whatever is credited: net = the payment's rupees − fee − GST + exchange, to the paisa.
		for (const credited of [4_000, 4_833.6, 5_039.99, 5_040, 5_040.01, 5_100, 9_999.99]) {
			const row = expected(credited);
			expect(row).not.toBeNull();
			if (!row) continue;
			expect(row.netPaise).toBe(504_000 - row.chargesPaise - row.gstPaise + row.exchangePaise);
			expect(row.chargesPaise).toBeGreaterThanOrEqual(0);
		}
	});

	it('reads a PayPal record with no fee figure whole: a shortfall as its charges, a credit above as a gain', () => {
		const noFee = (receivableINR: number) => ({ ...paypalRecord(receivableINR), paypalFee: null });
		const expected = (receivableINR: number) =>
			expectedSettlement(
				{ amountINR: 5_040, gateway: gateway('paypal'), paypal: noFee(receivableINR) },
				{},
				'card',
				18,
			);
		expect(expected(4_833.6)).toEqual({
			chargesPaise: 20_640,
			gstPaise: 0,
			netPaise: 483_360,
			exchangePaise: 0,
			source: 'gateway',
		});
		expect(expected(5_100)).toEqual({
			chargesPaise: 0,
			gstPaise: 0,
			netPaise: 510_000,
			exchangePaise: 6_000,
			source: 'gateway',
		});
		// The same when the net it converted is missing or nothing.
		expect(
			expectedSettlement(
				{
					amountINR: 5_040,
					gateway: gateway('paypal'),
					paypal: { ...paypalRecord(5_100), netAmount: 0 },
				},
				{},
				'card',
				18,
			),
		).toMatchObject({ chargesPaise: 0, exchangePaise: 6_000 });
	});

	it('works the agreed charge for the way of paying, card when it isn’t known, with GST on the charge', () => {
		const payment = { amountINR: 1_180, gateway: gateway('ccavenue'), paypal: null };
		expect(expectedSettlement(payment, { ccavenue: CCAVENUE }, 'card', null)).toEqual({
			chargesPaise: 2_360,
			gstPaise: 425,
			netPaise: 115_215,
			exchangePaise: 0,
			source: 'agreed',
		});
		expect(expectedSettlement(payment, { ccavenue: CCAVENUE }, 'netBanking', null)).toMatchObject({
			chargesPaise: 1_500,
			gstPaise: 270,
			netPaise: 116_230,
		});
		expect(expectedSettlement(payment, { ccavenue: CCAVENUE }, 'upi', null)?.netPaise).toBe(118_000);
	});

	it('takes the GST on a charge with no agreed rate from the law’s rate for the fee on the day, else none (owner lock)', () => {
		const payment = { amountINR: 1_180, gateway: gateway('ccavenue'), paypal: null };
		const unset = { ...CCAVENUE, card: { ...CCAVENUE.card, gstPercent: null } };
		// RS-HSN-RATES gives SAC 997158 18%: ₹23.60 of charges carry ₹4.25.
		expect(expectedSettlement(payment, { ccavenue: unset }, 'card', 18)?.gstPaise).toBe(425);
		expect(expectedSettlement(payment, { ccavenue: unset }, 'card', null)?.gstPaise).toBe(0);
	});

	it('tells the banks a save takes out of a gateway’s list from those it adds', () => {
		const [a, b, c] = [
			{ bankAccountId: 'bank_a', from: '2026-04-01' },
			{ bankAccountId: 'bank_b', from: '2026-05-01' },
			{ bankAccountId: 'bank_c', from: '2026-06-01' },
		] as const;
		expect(bankChanges([a, b], [a, b])).toEqual({ gone: [], added: [] });
		expect(bankChanges([], [a])).toEqual({ gone: [], added: [a] });
		expect(bankChanges([a], [a, b, c])).toEqual({ gone: [], added: [b, c] });
		// The last one put right on its own day, a day changed, one left out.
		const right = { ...b, bankAccountId: 'bank_c' };
		expect(bankChanges([a, b], [a, right])).toEqual({ gone: [b], added: [right] });
		const later = { ...a, from: '2026-04-02' };
		expect(bankChanges([a, b], [later, b])).toEqual({ gone: [a, b], added: [later, b] });
		expect(bankChanges([a, b], [a])).toEqual({ gone: [b], added: [] });
	});

	it('has nothing to expect without a gateway, or without agreed charges where the record gives none', () => {
		expect(
			expectedSettlement({ amountINR: 500, gateway: null, paypal: null }, { ccavenue: CCAVENUE }, 'card', null),
		).toBeNull();
		expect(
			expectedSettlement(
				{ amountINR: 500, gateway: gateway('paypal'), paypal: paypalRecord(null) },
				{},
				'card',
				null,
			),
		).toBeNull();
		expect(
			expectedSettlement({ amountINR: 500, gateway: gateway('paypal'), paypal: null }, {}, 'card', null),
		).toBeNull();
		expect(
			expectedSettlement({ amountINR: 500, gateway: gateway('ccavenue'), paypal: null }, {}, 'card', null),
		).toBeNull();
	});
});
