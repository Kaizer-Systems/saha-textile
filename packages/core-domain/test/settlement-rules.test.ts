import { describe, expect, it } from 'vitest';

import { ROLE_REGISTRY } from '../src/ledger/roles';
import {
	cardSalesDay,
	payoutExpectation,
	payoutProblem,
	PAYOUTS_NOT_MATCHED,
	payoutsOf,
	settlementRows,
	stillWaitingPaise,
	waitingClearedPosting,
	waitingPaise,
} from '../src/settlements/settlement-rules';
import { FIRST_USE_ROLES } from '../src/templates/first-use-roles';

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

describe('refunds a gateway or card machine took out of a payout (F1, 19 Dec 2026)', () => {
	// The brief's picture: two CCAvenue payments and a ₹480 refund taken back with a ₹2.80 fee and ₹0.50 GST.
	const refund = { ...row('UTR-AX', '2026-12-18', 0, 280, 50), reference: 'ST-2612-000044', refundPaise: 48_000 };
	const rows = [row('UTR-AX', '2026-12-18', 450_000, 8_100, 1_458), row('UTR-AX', '2026-12-18', 250_000, 4_500, 810)];

	it('takes the refunds off what reaches the bank, with their fee and its GST among the charges', () => {
		const [payout] = payoutsOf([...rows, refund]);
		expect(payout).toMatchObject({
			grossPaise: 700_000,
			refundPaise: 48_000,
			chargesPaise: 12_880,
			gstPaise: 2_318,
			netPaise: 636_802,
		});
		expect(payoutsOf(rows)[0]?.refundPaise).toBe(0);
		// Only refunds and nothing paid: nothing to post.
		expect(payoutProblem(payoutsOf([refund])[0] as never)).toBe('settlement_empty');
		expect(
			payoutProblem(payoutsOf([row('P', '2026-12-18', 1_000), { ...refund, payoutReference: 'P' }])[0] as never),
		).toBe('settlement_net_negative');
	});

	it('clears the payments less the refunds, never crediting the clearing for a refund again, and balances', () => {
		const [payout] = payoutsOf([...rows, refund]);
		const lines = settlementRows('gateway', payout as never, { id: 'led_hdfc' }, landing);
		expect(lines).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 636_802 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 12_880 },
			{ ledger: { role: 'input_igst' }, debitPaise: 2_318 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 652_000 },
		]);
		const total = (side: 'debitPaise' | 'creditPaise') => lines.reduce((sum, l) => sum + (l[side] ?? 0), 0);
		expect(total('debitPaise')).toBe(total('creditPaise'));
		// Each clearing as the service works it out: a ledger left below nothing by its refund is debited.
		expect(
			settlementRows('gateway', payout as never, { id: 'led_hdfc' }, landing, [
				{ ledger: { id: 'led_ccav' }, paise: 700_000 },
				{ ledger: { id: 'led_shared' }, paise: -48_000 },
			]).slice(3),
		).toEqual([
			{ ledger: { id: 'led_ccav' }, creditPaise: 700_000 },
			{ ledger: { id: 'led_shared' }, debitPaise: 48_000 },
		]);
		// A card machine's refund comes off the UPI and card clearing it was paid from.
		const machine = settlementRows('card_machine', payout as never, { id: 'led_hdfc' }, landing);
		expect(machine.at(-1)).toEqual({ ledger: { role: 'upi_card_clearing' }, creditPaise: 652_000 });
		expect(
			settlementRows('card_machine', payout as never, { id: 'b' }, landing, [
				{ ledger: { id: 'clr_plutus' }, paise: 652_000 },
			]).at(-1),
		).toEqual({ ledger: { id: 'clr_plutus' }, creditPaise: 652_000 });
	});

	it('takes refunds off both what was expected and what reached the bank, so only the charges differ', () => {
		const matched = [
			{ ...rows[0], expectedChargesPaise: 9_558, cardSalesPaise: null } as never,
			{ ...refund, expectedChargesPaise: null } as never,
		];
		expect(payoutExpectation(matched)).toEqual({ expectedPaise: 392_112, differencePaise: 0, differingRows: 0 });
		const dearer = [
			{ ...rows[0], expectedChargesPaise: 9_000 } as never,
			{ ...refund, expectedChargesPaise: null } as never,
		];
		expect(payoutExpectation(dearer)).toEqual({ expectedPaise: 392_670, differencePaise: -558, differingRows: 1 });
	});
});

describe('a payout row that matches no payment (A-11)', () => {
	const unmatched = { grossPaise: 50_000, keptBackPaise: 5_000, paymentId: null };

	it('waits in Suspense for what it paid, less what was kept back', () => {
		expect([waitingPaise('gateway', unmatched), waitingPaise('cod', unmatched)]).toEqual([45_000, 45_000]);
		expect(waitingPaise('gateway', { ...unmatched, keptBackPaise: 60_000 })).toBe(0);
	});

	it('is nothing for a matched row, a refund row or a card machine’s batch', () => {
		expect([
			waitingPaise('gateway', { ...unmatched, paymentId: 'pay_1' }),
			waitingPaise('gateway', { ...unmatched, refundPaise: 1 }),
			waitingPaise('card_machine', unmatched),
		]).toEqual([0, 0, 0]);
	});

	it('is added up until it is cleared', () => {
		const cleared = { on: '2026-11-28', at: '2026-11-28T06:00:00.000Z', voucherId: 'jv_1' };
		expect(
			stillWaitingPaise([
				{ waiting: { paise: 100, cleared: null } },
				{ waiting: { paise: 40, cleared } },
				{},
				{ waiting: { paise: 7, cleared: null } },
			]),
		).toBe(107);
	});

	it('is cleared off the ledger its payment waited in', () => {
		expect(waitingClearedPosting(45_000, { id: 'led_cc' })).toEqual([
			{ ledger: { role: 'payouts_not_matched' }, debitPaise: 45_000 },
			{ ledger: { id: 'led_cc' }, creditPaise: 45_000 },
		]);
	});

	it('has a ledger made at first use, which no other document waits for', () => {
		expect(PAYOUTS_NOT_MATCHED.group).toBe('suspense_account');
		expect(FIRST_USE_ROLES.has(PAYOUTS_NOT_MATCHED.role)).toBe(true);
		expect(ROLE_REGISTRY.find((role) => role.key === PAYOUTS_NOT_MATCHED.role)?.neededBy).toEqual([
			'settlementMatch',
		]);
	});
});
