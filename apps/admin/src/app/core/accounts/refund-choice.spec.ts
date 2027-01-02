import { describe, expect, it } from 'vitest';

import {
	BUYER_ASKED_HOWS,
	buyerAskedWrite,
	choiceFromPlan,
	choiceFromWay,
	giftCardBound,
	ledgerOf,
	originalChoice,
	ownChoice,
	ownWayOf,
	paidByHand,
	paidFromOf,
	rupeeChosen,
	walletBound,
	wayChoices,
	wayPlan,
	wayWrite,
} from './refund-choice';

/** Owner, 7 Dec 2026: the same refund choice in Cancel and refund, Start a return and Refund now. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('the refund choice for rupee money', () => {
	it('lists the four ways a buyer asks, in the select’s order', () => {
		expect(BUYER_ASKED_HOWS).toEqual(['whatsapp', 'email', 'phone', 'in_store']);
	});

	it('sends the buyer’s request only once both fields are filled, their words trimmed', () => {
		expect(buyerAskedWrite('', 'Keep it')).toBeNull();
		expect(buyerAskedWrite('phone', '   ')).toBeNull();
		expect(buyerAskedWrite('phone', ' Keep it ')).toEqual({ how: 'phone', words: 'Keep it' });
	});

	it('knows the money that goes to the wallet whatever is chosen: PayPal and the wallet’s own share', () => {
		expect(walletBound({ method: 'wallet', gateway: null })).toBe(true);
		expect(walletBound({ method: 'gateway', gateway: { id: 'paypal' } } as never)).toBe(true);
		expect(walletBound({ method: 'gateway', gateway: { id: 'ccavenue' } } as never)).toBe(false);
		expect(walletBound({ method: 'upi', gateway: null })).toBe(false);
	});

	it('knows gift card money goes back to its cards, and which payments are left to choose a way for', () => {
		expect(giftCardBound({ method: 'giftCard' })).toBe(true);
		expect(giftCardBound({ method: 'upi' })).toBe(false);
		expect(rupeeChosen({ method: 'giftCard', gateway: null })).toBe(false);
		expect(rupeeChosen({ method: 'wallet', gateway: null })).toBe(false);
		expect(rupeeChosen({ method: 'gateway', gateway: { id: 'ccavenue' } } as never)).toBe(true);
	});

	it('names a payment by its gateway reference, else the reference typed, else its receipt', () => {
		const base = { method: 'upi' as const, gateway: null, reference: null, receiptNumber: 'RC/26-27/000013' };
		expect(paidFromOf(base)).toEqual({ method: 'upi', gateway: null, reference: 'RC/26-27/000013' });
		expect(paidFromOf({ ...base, reference: 'UTR998877' }).reference).toBe('UTR998877');
		expect(
			paidFromOf({
				...base,
				method: 'gateway',
				gateway: { id: 'ccavenue', attemptId: 'a', reference: '113000123', requestId: null },
			}),
		).toEqual({ method: 'gateway', gateway: 'ccavenue', reference: '113000123' });
		expect(paidFromOf({ ...base, receiptNumber: null }).reference).toBeNull();
	});

	it('writes the first choice from the first payment’s method and each payment’s gateway and reference', () => {
		expect(
			originalChoice(
				[
					{ method: 'gateway', gateway: 'ccavenue', reference: '113000123' },
					{ method: 'upi', gateway: null, reference: 'UTR1' },
				],
				t,
			),
		).toBe(
			'rf_choose_original {"method":"rf_from_gateway","details":"ord_gateway_ccavenue, rf_from_ref {\\"ref\\":\\"113000123\\"}; rf_from_ref {\\"ref\\":\\"UTR1\\"}"}',
		);
		expect(originalChoice([{ method: 'cash', gateway: null, reference: null }], t)).toBe(
			'rf_choose_original_plain {"method":"rf_from_cash"}',
		);
		expect(originalChoice([], t)).toBe('rf_choose_original_plain {"method":"rf_from_gateway"}');
	});
});

/** Brief "Refunds, fees and draft entries" §1 (R1–R4, 18 Dec 2026): each payment back its own way, for its own share. */
describe('each payment’s own way back and the choices under Change', () => {
	const online = { method: 'gateway', gateway: { id: 'ccavenue', reference: '110' } } as never;

	it('knows each payment’s own way: gateway, card machine, UPI, cash, else a bank transfer', () => {
		expect(ownWayOf(online)).toBe('gateway');
		expect(ownWayOf({ method: 'gateway', gateway: { id: 'ccavenue', reference: null } } as never)).toBe(
			'bank_transfer',
		);
		expect(ownWayOf({ method: 'card', gateway: null })).toBe('card_machine');
		expect(ownWayOf({ method: 'upi', gateway: null })).toBe('upi');
		expect(ownWayOf({ method: 'cash', gateway: null })).toBe('cash');
		expect(ownWayOf({ method: 'cashOnDelivery', gateway: null })).toBe('cash');
		expect(ownWayOf({ method: 'bankTransfer', gateway: null })).toBe('bank_transfer');
	});

	it('offers its own way, then bank transfer, then cash, then the wallet if asked (R3), never twice', () => {
		expect(wayChoices('gateway', true)).toEqual(['gateway', 'bank_transfer', 'cash', 'wallet']);
		expect(wayChoices('cash', false)).toEqual(['cash', 'bank_transfer']);
		expect(wayChoices('bank_transfer', true)).toEqual(['bank_transfer', 'cash', 'wallet']);
		expect(paidByHand('upi') && paidByHand('cash') && paidByHand('bank_transfer')).toBe(true);
		expect(paidByHand('card_machine') || paidByHand('gateway') || paidByHand('wallet')).toBe(false);
	});

	it('pays by hand from the ledger picked, else the first of its kind', () => {
		const ledgers = { cash: [{ id: 'led_cash' }], bank: [{ id: 'led_hdfc' }, { id: 'led_sbi' }] };
		expect(ledgerOf({ how: 'cash', ledgerId: '' }, ledgers)).toBe('led_cash');
		expect(ledgerOf({ how: 'upi', ledgerId: '' }, ledgers)).toBe('led_hdfc');
		expect(ledgerOf({ how: 'bank_transfer', ledgerId: 'led_sbi' }, ledgers)).toBe('led_sbi');
		expect(ledgerOf({ how: 'cash', ledgerId: '' }, { cash: [], bank: [] })).toBe('');
	});

	it('never pays from a picked ledger that is not offered: another location’s cash box, a bank for cash (R4-18)', () => {
		const ledgers = { cash: [{ id: 'led_till' }], bank: [{ id: 'led_hdfc' }] };
		expect(ledgerOf({ how: 'cash', ledgerId: 'led_other_till' }, ledgers)).toBe('led_till');
		expect(ledgerOf({ how: 'cash', ledgerId: 'led_hdfc' }, ledgers)).toBe('led_till');
		expect(ledgerOf({ how: 'cash', ledgerId: 'led_other_till' }, { cash: [], bank: ledgers.bank })).toBe('');
	});

	it('sends each way with what it needs, or nothing while it is missing', () => {
		const ledgers = { cash: [{ id: 'led_cash' }], bank: [{ id: 'led_hdfc' }] };
		const write = (patch: object) => wayWrite({ ...ownChoice('gateway'), ...patch }, ledgers);
		expect(write({})).toEqual({ how: 'gateway' });
		expect(write({ how: 'card_machine', reference: 'RFD' })).toBeNull();
		expect(write({ how: 'card_machine', reference: ' RFD4512 ' })).toEqual({
			how: 'card_machine',
			reference: 'RFD4512',
		});
		expect(write({ how: 'cash', reference: 'Till 2' })).toEqual({
			how: 'cash',
			ledgerId: 'led_cash',
			reference: 'Till 2',
		});
		expect(wayWrite({ ...ownChoice('upi'), reference: 'UTR412' }, { cash: [], bank: [] })).toBeNull();
		expect(write({ how: 'wallet', askedHow: 'phone' })).toBeNull();
		expect(write({ how: 'wallet', askedHow: 'phone', askedWords: 'Keep it' })).toEqual({
			how: 'wallet',
			buyerAsked: { how: 'phone', words: 'Keep it' },
		});
	});

	it('keeps Start a return’s pick, and opens Refund now with it', () => {
		expect(wayPlan('pm_1', 'gateway', { how: 'gateway' })).toEqual({ paymentId: 'pm_1', how: 'own' });
		expect(wayPlan('pm_1', 'cash', { how: 'cash' })).toEqual({ paymentId: 'pm_1', how: 'own' });
		expect(wayPlan('pm_1', 'gateway', { how: 'cash' })).toEqual({ paymentId: 'pm_1', how: 'cash' });
		expect(wayPlan('pm_1', 'gateway', { how: 'upi' })).toEqual({ paymentId: 'pm_1', how: 'own' });
		expect(choiceFromPlan('gateway', undefined, null)).toEqual(ownChoice('gateway'));
		expect(choiceFromPlan('cash', 'cash', null)).toEqual(ownChoice('cash'));
		expect(choiceFromPlan('gateway', 'own', null)).toEqual(ownChoice('gateway'));
		expect(choiceFromPlan('gateway', 'bank_transfer', null)).toMatchObject({
			open: true,
			how: 'bank_transfer',
			askedHow: '',
		});
		expect(choiceFromPlan('upi', 'wallet', { how: 'email', words: 'Wallet please' })).toMatchObject({
			open: true,
			how: 'wallet',
			askedHow: 'email',
			askedWords: 'Wallet please',
		});
		expect(choiceFromPlan('upi', 'wallet', null)).toMatchObject({ how: 'wallet', askedHow: '', askedWords: '' });
	});
});

describe('a refund already asked for, opened again', () => {
	it('opens on its way with its account and reference, closed when that is the payment’s own way', () => {
		const byBank = { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR 77' } as never;
		expect(choiceFromWay('gateway', byBank)).toEqual({
			...ownChoice('gateway'),
			open: true,
			how: 'bank_transfer',
			ledgerId: 'led_hdfc',
			reference: 'UTR 77',
		});
		expect(choiceFromWay('gateway', { how: 'gateway' } as never)).toEqual(ownChoice('gateway'));
	});

	it('brings the buyer’s request with the shop wallet, when one was written', () => {
		const wallet = (buyerAsked: object | null) => choiceFromWay('upi', { how: 'wallet', buyerAsked } as never);
		expect(wallet({ how: 'whatsapp', words: 'Keep it for my next saree' })).toMatchObject({
			open: true,
			how: 'wallet',
			askedHow: 'whatsapp',
			askedWords: 'Keep it for my next saree',
		});
		expect(wallet(null)).toMatchObject({ how: 'wallet', askedHow: '', askedWords: '' });
	});
});
