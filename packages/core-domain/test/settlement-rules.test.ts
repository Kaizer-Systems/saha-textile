import { describe, expect, it } from 'vitest';

import {
	cardSalesDay,
	payoutExpectation,
	payoutProblem,
	payoutsOf,
	settlementRows,
} from '../src/settlements/settlement-rules';

/** Gateway payouts and courier COD remittances (accounts brief Q10). */

const row = (
	payoutReference: string,
	date: string,
	grossPaise: number,
	chargesPaise = 0,
	gstPaise = 0,
	keptBackPaise = 0,
) => ({
	payoutReference,
	date,
	reference: `${payoutReference}-${grossPaise}`,
	grossPaise,
	chargesPaise,
	gstPaise,
	salesDate: null,
	keptBackPaise,
});
const landing = {
	receivedByGateway: null,
	receivedByUpi: null,
	receivedByBank: null,
	cashOnDelivery: 'led_cod_shiprocket',
	paidByBank: null,
	paidInCash: null,
	updatedAt: null,
	updatedBy: null,
};

describe('a payout file’s payouts', () => {
	it('groups rows by payout, dated by the latest row, adds up the money, oldest first', () => {
		const payouts = payoutsOf([
			row('UTR22', '2026-11-22', 1_000_000, 17_500, 3_150),
			row('UTR18', '2026-11-18', 500_000, 9_000, 1_620),
			row('UTR22', '2026-11-23', 230_000, 4_000, 720),
		]);
		expect(payouts.map((p) => [p.payoutReference, p.date, p.rows.length, p.grossPaise, p.netPaise])).toEqual([
			['UTR18', '2026-11-18', 1, 500_000, 489_380],
			['UTR22', '2026-11-23', 2, 1_230_000, 1_204_630],
		]);
		expect(payoutsOf([row('A', '2026-11-22', 10), row('A', '2026-11-20', 10)])[0]?.date).toBe('2026-11-22');
		expect(
			payoutsOf([row('B', '2026-11-22', 10), row('A', '2026-11-22', 10)]).map((p) => p.payoutReference),
		).toEqual(['A', 'B']);
	});

	it('refuses an empty payout or one that takes off more than it held', () => {
		expect(payoutProblem({ grossPaise: 0, netPaise: 0 })).toBe('settlement_empty');
		expect(payoutProblem({ grossPaise: 100, netPaise: -1 })).toBe('settlement_net_negative');
		expect(payoutProblem({ grossPaise: 100, netPaise: 0 })).toBeNull();
	});
});

describe('a payout in the books', () => {
	it('posts Bank, charges and their input GST against what the gateway or courier held', () => {
		const payout = {
			grossPaise: 23_050_600,
			chargesPaise: 350_000,
			gstPaise: 63_000,
			keptBackPaise: 0,
			netPaise: 22_637_600,
		};
		expect(settlementRows('gateway', payout, { id: 'led_hdfc' }, landing)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 22_637_600 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 350_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 63_000 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 23_050_600 },
		]);
		expect(
			settlementRows(
				'cod',
				{ grossPaise: 500_000, chargesPaise: 0, gstPaise: 0, keptBackPaise: 0, netPaise: 500_000 },
				{ id: 'led_hdfc' },
				landing,
			),
		).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 500_000 },
			{ ledger: { id: 'led_cod_shiprocket' }, creditPaise: 500_000 },
		]);
		expect(
			settlementRows(
				'cod',
				{ grossPaise: 100, chargesPaise: 80, gstPaise: 20, keptBackPaise: 0, netPaise: 0 },
				{ id: 'b' },
				landing,
			)[0],
		).toEqual({ ledger: { role: 'courier_charges' }, debitPaise: 80 });
	});
});

describe('a payout the gateway kept some of back (revision 7, D2)', () => {
	it('pays the bank what is left after charges, GST and what was kept back, and clears the sales less it', () => {
		// The brief's 4 Dec payout: ₹5,000 of sales, ₹200 fee and ₹36 GST, ₹1,050 kept back for an earlier dispute.
		const [payout] = payoutsOf([
			row('PAYOUT-88', '2026-12-04', 300_000, 12_000, 2_160, 105_000),
			row('PAYOUT-88', '2026-12-04', 200_000, 8_000, 1_440),
		]);
		expect(payout).toMatchObject({ grossPaise: 500_000, keptBackPaise: 105_000, netPaise: 371_400 });
		expect(settlementRows('gateway', payout as never, { id: 'led_hdfc' }, landing)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 371_400 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 20_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 3_600 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 395_000 },
		]);
		expect(payoutProblem(payoutsOf([row('P', '2026-12-04', 1_000, 100, 18, 900)])[0] as never)).toBe(
			'settlement_net_negative',
		);
	});
});

describe('a gateway payout clearing more than one account (brief 26 revision 8)', () => {
	it('credits each clearing what its rows hold, the rest as before', () => {
		const payout = {
			grossPaise: 150_000,
			chargesPaise: 3_000,
			gstPaise: 540,
			keptBackPaise: 10_000,
			netPaise: 136_460,
		};
		const clearing = [
			{ ledger: { id: 'led_shared' }, paise: 100_000 },
			{ ledger: { id: 'led_paypal' }, paise: 40_000 },
		];
		expect(settlementRows('gateway', payout, { id: 'led_hdfc' }, landing, clearing)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 136_460 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 3_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 540 },
			{ ledger: { id: 'led_shared' }, creditPaise: 100_000 },
			{ ledger: { id: 'led_paypal' }, creditPaise: 40_000 },
		]);
	});
});

describe('a card machine’s payout (revision 6, C2)', () => {
	it('clears the counter’s card takings, the bank’s charges with CGST and SGST split, the odd paisa to CGST', () => {
		// Hand-worked (the brief's 12 Nov batch): 18,500 gross; charges 277.50 and 18% GST 49.95; 18,172.55 to the bank.
		const payout = {
			grossPaise: 1_850_000,
			chargesPaise: 27_750,
			gstPaise: 4_995,
			keptBackPaise: 0,
			netPaise: 1_817_255,
		};
		expect(settlementRows('card_machine', payout, { id: 'led_hdfc' }, landing)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 1_817_255 },
			{ ledger: { role: 'bank_charges' }, debitPaise: 27_750 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 2_498 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 2_497 },
			{ ledger: { role: 'upi_card_clearing' }, creditPaise: 1_850_000 },
		]);
		// A machine that charges nothing posts the bank against the clearing alone.
		expect(
			settlementRows(
				'card_machine',
				{ grossPaise: 600_000, chargesPaise: 0, gstPaise: 0, keptBackPaise: 0, netPaise: 600_000 },
				{ id: 'b' },
				landing,
			).map((r) => r.ledger),
		).toEqual([{ id: 'b' }, { role: 'upi_card_clearing' }]);
		// Revision 9 (F5): machines matched by terminal ID clear each machine's own clearing.
		expect(
			settlementRows('card_machine', payout, { id: 'led_hdfc' }, landing, [
				{ ledger: { id: 'led_pine' }, paise: 1_200_000 },
				{ ledger: { id: 'led_hdfc_machine' }, paise: 650_000 },
			]).slice(4),
		).toEqual([
			{ ledger: { id: 'led_pine' }, creditPaise: 1_200_000 },
			{ ledger: { id: 'led_hdfc_machine' }, creditPaise: 650_000 },
		]);
	});

	it('pays the card sales of the batch’s own day, else of the day before the payout', () => {
		expect(cardSalesDay({ date: '2026-11-12', salesDate: '2026-11-10' })).toBe('2026-11-10');
		expect(cardSalesDay({ date: '2026-11-12', salesDate: null })).toBe('2026-11-11');
		expect(cardSalesDay({ date: '2026-12-01', salesDate: null })).toBe('2026-11-30');
	});
});

describe('a payout against what its payments should have brought (brief 26 revision 8, R8-D2, E4)', () => {
	const row = (
		grossPaise: number,
		chargesPaise: number,
		gstPaise: number,
		expectedChargesPaise: number | null,
		keptBackPaise = 0,
	) => ({
		grossPaise,
		chargesPaise,
		gstPaise,
		keptBackPaise,
		expectedChargesPaise,
	});

	it('expects each row less what its payment said it would cost, and names the payments that cost more', () => {
		// One payment cost ₹16 more than agreed (₹236 against ₹220); the other cost what was expected.
		expect(payoutExpectation([row(500_000, 20_000, 3_600, 22_000), row(340_000, 15_000, 3_400, 18_400)])).toEqual({
			expectedPaise: 799_600,
			differencePaise: -1_600,
			differingRows: 1,
		});
	});

	it('takes a row with nothing expected as it came, and what was kept back off both sides', () => {
		expect(
			payoutExpectation([row(300_000, 12_000, 2_160, 14_160, 105_000), row(200_000, 8_000, 1_440, null)]),
		).toEqual({
			expectedPaise: 371_400,
			differencePaise: 0,
			differingRows: 0,
		});
	});

	it('has nothing to say when no payment in it said what it would cost', () => {
		expect(payoutExpectation([row(100_000, 2_000, 360, null)])).toEqual({
			expectedPaise: null,
			differencePaise: 0,
			differingRows: 0,
		});
		expect(payoutExpectation([])).toEqual({ expectedPaise: null, differencePaise: 0, differingRows: 0 });
	});
});
