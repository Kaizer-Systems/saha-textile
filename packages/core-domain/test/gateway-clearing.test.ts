import { describe, expect, it } from 'vitest';

import { GATEWAY_CLEARING, expectedSettlement, gatewayBankOn, gatewayReady } from '../src/ledger/gateway-clearing';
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
	it('takes PayPal’s own rupees from its record, the rest being its charges', () => {
		// The brief's E3: ₹5,040.00 paid, PayPal credits ₹4,833.60.
		expect(
			expectedSettlement(
				{ amountINR: 5_040, gateway: gateway('paypal'), paypal: paypalRecord(4_833.6) },
				{},
				'card',
				18,
			),
		).toEqual({ chargesPaise: 20_640, gstPaise: 0, netPaise: 483_360, source: 'gateway' });
	});

	it('takes no charges, never charges below zero, when PayPal credits more rupees than were paid', () => {
		// The 6% markup or a better rate on the day: ₹5,040.00 paid, PayPal credits ₹5,100.00; the ₹60.00 is a gain.
		expect(
			expectedSettlement(
				{ amountINR: 5_040, gateway: gateway('paypal'), paypal: paypalRecord(5_100) },
				{},
				'card',
				18,
			),
		).toEqual({ chargesPaise: 0, gstPaise: 0, netPaise: 510_000, source: 'gateway' });
	});

	it('works the agreed charge for the way of paying, card when it isn’t known, with GST on the charge', () => {
		const payment = { amountINR: 1_180, gateway: gateway('ccavenue'), paypal: null };
		expect(expectedSettlement(payment, { ccavenue: CCAVENUE }, 'card', null)).toEqual({
			chargesPaise: 2_360,
			gstPaise: 425,
			netPaise: 115_215,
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
