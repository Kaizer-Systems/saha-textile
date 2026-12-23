import { describe, expect, it } from 'vitest';

import {
	creditNoteTableOf,
	ownWords,
	paymentBacks,
	promoHappened,
	refundTableOf,
	rowChoice,
	tableWays,
} from './refund-table';

import type { CreditNoteRefundSplit, GiftCardDraw, GiftCardRefundLot, OrderPayment } from '@saha-textile/contracts';

/** Owner, 12 Dec 2026 (option B): every refund screen splits the refund the way the order was paid, as a table. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
const money = (value: number) => `₹${value}`;
const pay = (id: string, method: OrderPayment['method'], amountINR: number, gateway: string | null = null) =>
	({
		id,
		method,
		amountINR,
		gateway: gateway ? { id: gateway, attemptId: 'a', reference: 'R1', requestId: null } : null,
	}) as OrderPayment;
const lot = (last4: string, paidINR: number, backINR: number, until: string): GiftCardRefundLot => ({
	cardId: `gc_${last4}`,
	last4,
	paidINR,
	backINR,
	until,
	why: { rule: 'card_date', cardExpiresOn: until },
});
const table = (payments: OrderPayment[], more: Partial<Parameters<typeof refundTableOf>[0]> = {}) =>
	refundTableOf({
		payments,
		partINR: null,
		offINR: 0,
		lots: undefined,
		markup: { percent: 0, ours: false },
		t,
		money,
		...more,
	});

describe('what goes back of each payment', () => {
	const two = [pay('a', 'giftCard', 1_750), pay('b', 'gateway', 500, 'ccavenue')];

	it('gives back all of each payment, or its share of a part as the order was paid', () => {
		expect(paymentBacks(two, null, 0).map((p) => [p.id, p.backINR])).toEqual([
			['a', 1_750],
			['b', 500],
		]);
		expect(paymentBacks(two, 750, 0).map((p) => [p.id, p.backINR])).toEqual([
			['a', 583.33],
			['b', 166.67],
		]);
	});

	it('lets a set-off take its part first, payment by payment in order', () => {
		expect(paymentBacks(two, null, 2_000).map((p) => [p.id, p.backINR])).toEqual([
			['a', 0],
			['b', 250],
		]);
		expect(paymentBacks([pay('z', 'upi', 0)], 100, 0).map((p) => [p.id, p.backINR])).toEqual([['z', 0]]);
	});
});

describe('the refund table', () => {
	it('has a row per card with its date, one row per rupee payment, and the share line', () => {
		const view = table([pay('gc', 'giftCard', 1_750), pay('u', 'upi', 300), pay('g', 'gateway', 200, 'ccavenue')], {
			lots: { gc: [lot('BBBB', 750, 750, '2027-12-31'), lot('AAAA', 1_000, 1_000, '2027-06-30')] },
		});
		expect(view?.rows.map((r) => [r.kind, r.paymentId, r.by, r.sub, r.paidINR, r.backINR, r.own])).toEqual([
			['card', '', 'gc_split_by_card {"last4":"BBBB"}', '', 750, 750, null],
			['card', '', 'gc_split_by_card {"last4":"AAAA"}', '', 1_000, 1_000, null],
			['rupee', 'u', 'ord_method_upi', 'rf_sub_upi', 300, 300, 'upi'],
			['rupee', 'g', 'ord_method_gateway', '', 200, 200, 'gateway'],
		]);
		expect(view?.rows[0]?.until).toContain('gc_split_until');
		expect(view?.rows[0]?.why).toContain('gc_why_card_date');
		expect(view?.share).toBe('gc_split_share {"back":"₹2250","paid":"₹2250","percent":100}');
	});

	it('keeps a card with no dates from the server as one row, with why when given, and a part as its share', () => {
		const view = table([pay('gc', 'giftCard', 600), pay('u', 'upi', 400)], { partINR: 500, lots: {} });
		expect(view?.rows.map((r) => [r.kind, r.by, r.backINR, r.until, r.why])).toEqual([
			['card', 'ord_method_giftCard', 300, '', ''],
			['rupee', 'ord_method_upi', 200, '', ''],
		]);
		expect(view?.share).toContain('"percent":50');
		expect(table([pay('gc', 'giftCard', 600)], { undatedWhy: 'later' })?.rows[0]?.why).toBe('later');
		// A payment that names its cards: the row says which.
		const drawn = {
			...pay('gc', 'giftCard', 600),
			giftCardDraws: [{ last4: 'E7A4' }, { last4: 'K2P9' }, { last4: 'E7A4' }],
		};
		expect(table([drawn as OrderPayment])?.rows[0]?.by).toBe('gc_split_by_card {"last4":"E7A4, K2P9"}');
	});

	it('B10-PROMO: gives promotional money back as promotional balance; a promotion that ended gives none', () => {
		const draw = (last4: string, lotKind: string, amountINR: number, expiresOn = '2027-06-30') => ({
			lotId: `lot_${last4}`,
			cardId: `gc_${last4}`,
			last4,
			lotKind,
			amountINR,
			expiresOn,
			refundedINR: 0,
		});
		const gift = (draws: unknown[], amountINR = 1_750) =>
			({ ...pay('gc', 'giftCard', amountINR), giftCardDraws: draws }) as OrderPayment;
		const promoLot = { ...lot('CZQP', 750, 750, '2027-03-31'), why: { rule: 'promotional' as const } };
		const mixed = [draw('AB12', 'loaded', 1_000), draw('CZQP', 'promotional', 750, '2027-03-31')];
		// The server names both: the card's money with its date, the promotional share as promotional balance.
		const dated = table([gift(mixed)], { lots: { gc: [lot('AB12', 1_000, 1_000, '2027-06-30'), promoLot] } });
		expect(dated?.rows.map((r) => [r.by, r.backINR, r.until, r.kept])).toEqual([
			['gc_split_by_card {"last4":"AB12"}', 1_000, 'gc_split_until {"date":"30 Jun 2027"}', null],
			['gc_split_by_card {"last4":"CZQP"}', 750, 'gc_split_until_promo {"date":"31 Mar 2027"}', null],
		]);
		// ST-2612-000064 with its promotion ended (20 Dec): no lot, so its row gives back nothing and says when it ended.
		const ended = [draw('CZQP', 'promotional', 1_750, '2026-12-20')];
		const promo = table([gift(ended), pay('on', 'gateway', 3_250, 'ccavenue')], { lots: { gc: [] } });
		expect(promo?.rows.map((r) => [r.kind, r.by, r.paidINR, r.backINR, r.why, r.kept])).toEqual([
			[
				'card',
				'gc_split_by_card {"last4":"CZQP"}',
				1_750,
				0,
				'rf_gift_card_kept_why {"date":"20 Dec 2026"}',
				{ amountINR: 1_750, cards: 'CZQP' },
			],
			['rupee', 'ord_method_gateway', 3_250, 3_250, '', null],
		]);
		// No lots named for a card of its own beside the ended promotion: its money comes back, the rest is kept.
		const beside = [draw('AB12', 'loaded', 1_000), draw('CZQP', 'promotional', 750, '2026-12-20')];
		expect(table([gift(beside)], { lots: { gc: [] } })?.rows.map((r) => [r.by, r.paidINR, r.backINR])).toEqual([
			['gc_split_by_card {"last4":"AB12"}', 1_000, 1_000],
			['gc_split_by_card {"last4":"CZQP"}', 750, 0],
		]);
		// A card with no promotional money and nothing named: all of it, as before.
		expect(table([gift([draw('AB12', 'loaded', 1_750)])], { lots: { gc: [] } })?.rows[0]?.backINR).toBe(1_750);
		expect(promo?.share).toBe('gc_split_share {"back":"₹3250","paid":"₹5000","percent":65}');
		// Lots that take less than the share though every promotion made its lot: kept, with no date to name.
		const short = table([gift(mixed)], { lots: { gc: [{ ...promoLot, backINR: 500 }] } });
		expect(short?.rows.at(-1)).toMatchObject({
			backINR: 0,
			why: 'rf_gift_card_ended_why',
			kept: { amountINR: 1_250 },
		});
		// No lots named yet (Start a return): all of it comes back, named by every card it drew from.
		expect(table([gift(mixed)], { partINR: 500 })?.rows.map((r) => [r.by, r.paidINR, r.backINR, r.kept])).toEqual([
			['gc_split_by_card {"last4":"AB12, CZQP"}', 1_750, 500, null],
		]);
	});

	it("B10-PROMO screens: puts the order's promotional money first, back to its card until its date, or kept once ended", () => {
		const draw = (last4: string, amountINR: number, expiresOn: string, refundedINR = 0): GiftCardDraw => ({
			lotId: `gcl_${last4}`,
			cardId: `gc_${last4}`,
			last4,
			lotKind: 'promotional',
			amountINR,
			expiresOn,
			refundedINR,
		});
		const promo = {
			draws: [
				draw('PHMQ', 1_000, '2027-03-31'),
				draw('OLDX', 300, '2026-12-01'),
				draw('DONE', 200, '2027-01-01', 200),
			],
			today: '2026-12-23',
		};
		const view = table([pay('w', 'wallet', 1_500)], { promo });
		expect(
			view?.rows.map((r) => [r.kind, r.by, r.sub, r.paidINR, r.backINR, r.until, r.why, r.kept, r.promo]),
		).toEqual([
			[
				'card',
				'gc_split_by_card {"last4":"PHMQ"}',
				'rf_sub_promo',
				1_000,
				1_000,
				'gc_split_until_promo {"date":"31 Mar 2027"}',
				'gc_why_promotional',
				null,
				{ last4: 'PHMQ', until: '2027-03-31' },
			],
			[
				'card',
				'gc_split_by_card {"last4":"OLDX"}',
				'rf_sub_promo',
				300,
				0,
				'',
				'rf_gift_card_kept_why {"date":"1 Dec 2026"}',
				{ amountINR: 300, cards: 'OLDX' },
				{ last4: 'OLDX', until: '2026-12-01' },
			],
			['wallet', 'ord_method_wallet', '', 1_500, 1_500, '', '', null, null],
		]);
		// The share counts the promotional money with the money paid.
		expect(view?.share).toBe('gc_split_share {"back":"₹2500","paid":"₹2800","percent":89}');
		// Cancelling pieces leaves it to the server's own share; none to give back without draws.
		expect(table([pay('w', 'wallet', 1_500)], { promo, partINR: 500 })?.rows.map((r) => r.kind)).toEqual([
			'wallet',
		]);
		expect(table([pay('w', 'wallet', 1_500)], { promo: { draws: [], today: '2026-12-23' } })?.rows).toHaveLength(1);
		// "What happened" names each card's promotional balance given back, or not given back once ended.
		expect(promoHappened(view, t, money)).toEqual([
			{
				done: true,
				title: 'rf_how_gift_card',
				text: 'rf_res_gift_card_promo {"amount":"₹1000","cards":"PHMQ","date":"31 Mar 2027"}',
			},
			{
				done: true,
				title: 'rf_how_gift_card',
				text: 'rf_res_gift_card_kept {"amount":"₹300","cards":"OLDX","date":"1 Dec 2026"}',
			},
		]);
		expect(promoHappened(null, t, money)).toEqual([]);
	});

	it('leaves out a rupee payment a set-off took all of', () => {
		const view = table([pay('a', 'upi', 500), pay('b', 'cash', 500)], { offINR: 500 });
		expect(view?.rows.map((r) => r.paymentId)).toEqual(['b']);
	});

	it('sends PayPal money to the wallet with its mark-up when it goes back, and the wallet’s own share on its row', () => {
		const paypal = [pay('pp', 'gateway', 1_000, 'paypal')];
		expect(table(paypal, { markup: { percent: 6, ours: true }, paypalNotes: ['rate'] })?.rows).toEqual([
			{
				kind: 'paypal',
				paymentId: '',
				by: 'ord_gateway_paypal',
				sub: '',
				paidINR: 1_000,
				backINR: 1_060,
				until: '',
				why: '',
				own: null,
				label: 'rf_choose_wallet',
				help: '',
				openHelp: '',
				notes: ['rf_wallet_paypal_help', 'rate'],
				kept: null,
				promo: null,
			},
		]);
		expect(table(paypal, { markup: { percent: 6, ours: false } })?.rows[0]).toMatchObject({
			backINR: 1_000,
			notes: ['rf_wallet_paypal_help'],
		});
		expect(table([pay('w', 'wallet', 250), pay('w2', 'wallet', 50)])?.rows).toEqual([
			expect.objectContaining({
				kind: 'wallet',
				by: 'ord_method_wallet',
				paidINR: 300,
				backINR: 300,
				label: 'rf_back_to_wallet',
			}),
		]);
	});

	it('is none without money paid', () => {
		expect(table([])).toBeNull();
		expect(table([pay('z', 'upi', 0)])).toBeNull();
	});
});

describe('each payment’s own way in words (pictures a1–a4)', () => {
	const words = (patch: Partial<OrderPayment>) =>
		ownWords(
			{ method: 'upi', gateway: null, reference: null, receiptNumber: null, instrumentName: null, ...patch },
			t,
		);

	it('names the gateway refund and its reference, with its own help when Change is open', () => {
		expect(
			words({
				method: 'gateway',
				gateway: { id: 'ccavenue', attemptId: 'a', reference: '110000000004', requestId: null },
			}),
		).toEqual({
			own: 'gateway',
			label: 'rf_choose_original {"method":"rf_from_gateway","details":"ord_gateway_ccavenue, rf_from_ref {\\"ref\\":\\"110000000004\\"}"}',
			help: 'rf_original_help',
			openHelp: 'rf_own_gateway_open_help',
		});
	});

	it('names the card machine and its approval, UPI and its UTR, or says them plainly without', () => {
		expect(words({ method: 'card', instrumentName: 'Pine Labs › Plutus 2', reference: '004512' }).label).toBe(
			'rf_own_card_machine {"details":"Pine Labs › Plutus 2, rf_own_approval {\\"ref\\":\\"004512\\"}"}',
		);
		expect(words({ method: 'card', instrumentName: 'Plutus 2' }).label).toBe(
			'rf_own_card_machine {"details":"Plutus 2"}',
		);
		expect(words({ method: 'card', reference: '7781' }).label).toContain('rf_own_approval');
		expect(words({ method: 'card' })).toEqual({
			own: 'card_machine',
			label: 'rf_own_card_machine_plain',
			help: 'rf_own_card_machine_help',
			openHelp: 'rf_own_card_machine_help',
		});
		expect(words({ reference: '412345678901' }).label).toBe('rf_own_upi {"ref":"412345678901"}');
		expect(words({}).label).toBe('rf_own_upi_plain');
		expect(words({ method: 'cash' }).label).toBe('rf_own_cash');
		expect(words({ method: 'bankTransfer' })).toMatchObject({
			own: 'bank_transfer',
			label: 'rf_own_bank_transfer',
		});
	});
});

describe('a credit note’s refund table (picture a6)', () => {
	const split = (patch: Partial<CreditNoteRefundSplit> = {}): CreditNoteRefundSplit => ({
		walletINR: 600,
		restINR: 1_800,
		markupINR: 0,
		markupPercent: 0,
		markupWhy: null,
		paidFrom: [],
		walletAskable: true,
		giftCardINR: 1_200,
		giftCardLots: [lot('7Q4R', 3_000, 1_200, '2027-03-16')],
		paidINR: { giftCard: 3_000, wallet: 1_500, rest: 4_500 },
		rest: [
			{
				paymentId: 'pm_on',
				method: 'gateway',
				gateway: 'ccavenue',
				reference: '110000000052',
				instrumentName: null,
				paidINR: 4_500,
				backINR: 1_800,
			},
		],
		...patch,
	});

	it('has the card, each payment the rest goes back to, and the wallet, with the share line', () => {
		const view = creditNoteTableOf(split(), t, money);
		expect(view?.rows.map((r) => [r.kind, r.paymentId, r.by, r.paidINR, r.backINR, r.own])).toEqual([
			['card', '', 'gc_split_by_card {"last4":"7Q4R"}', 3_000, 1_200, null],
			['rupee', 'pm_on', 'ord_method_gateway', 4_500, 1_800, 'gateway'],
			['wallet', '', 'ord_method_wallet', 1_500, 600, null],
		]);
		expect(view?.share).toBe('gc_split_share {"back":"₹3600","paid":"₹9000","percent":40}');
	});

	it('names a PayPal share by its gateway with its mark-up, a card machine by its sub line, and skips none', () => {
		const view = creditNoteTableOf(
			split({
				giftCardINR: undefined,
				giftCardLots: undefined,
				markupINR: 36,
				markupPercent: 6,
				paidINR: { giftCard: 0, wallet: 600, rest: 1_000 },
				rest: [
					{
						paymentId: 'pm_card',
						method: 'card',
						gateway: null,
						reference: null,
						instrumentName: null,
						paidINR: 1_000,
						backINR: 1_000,
					},
				],
			}),
			t,
			money,
		);
		expect(view?.rows.map((r) => [r.by, r.sub, r.backINR])).toEqual([
			['ord_method_card', 'rf_sub_card_machine', 1_000],
			['ord_gateway_paypal', '', 636],
		]);
		const nothingYet = creditNoteTableOf(
			split({
				giftCardLots: undefined,
				giftCardINR: 0,
				rest: undefined,
				paidINR: { giftCard: 0, wallet: 0, rest: 0 },
			}),
			t,
			money,
		);
		expect(nothingYet).toBeNull();
		expect(creditNoteTableOf(null, t, money)).toBeNull();
		expect(creditNoteTableOf(split({ paidINR: undefined }), t, money)).toBeNull();
	});

	it('keeps a gift card share as one row when the server names no lots', () => {
		const view = creditNoteTableOf(split({ giftCardLots: undefined }), t, money);
		expect(view?.rows[0]).toMatchObject({
			kind: 'card',
			by: 'ord_method_giftCard',
			paidINR: 3_000,
			backINR: 1_200,
			kept: null,
		});
		expect(view?.share).toBe('gc_split_share {"back":"₹3600","paid":"₹9000","percent":40}');
	});

	it('gives back only the lots the server names: the rest of the gift card share is kept (round 10, B10-PROMO)', () => {
		// No lots at all: the gift card was promotional and its promotion had ended, so nothing goes back to it.
		const none = creditNoteTableOf(split({ giftCardLots: [] }), t, money);
		expect(none?.rows[0]).toMatchObject({
			kind: 'card',
			by: 'ord_method_giftCard',
			paidINR: 3_000,
			backINR: 0,
			why: 'rf_gift_card_ended_why',
			kept: { amountINR: 1_200, cards: '' },
		});
		// Promotional balance named by the server reads as such.
		const promo = creditNoteTableOf(
			split({ giftCardLots: [{ ...lot('CZQP', 1_200, 1_200, '2027-03-31'), why: { rule: 'promotional' } }] }),
			t,
			money,
		);
		expect(promo?.rows[0]?.until).toBe('gc_split_until_promo {"date":"31 Mar 2027"}');
		expect(none?.share).toBe('gc_split_share {"back":"₹2400","paid":"₹9000","percent":27}');
		// A lot for part of it: that part comes back, the rest is kept.
		const part = creditNoteTableOf(split({ giftCardLots: [lot('7Q4R', 2_000, 800, '2027-03-16')] }), t, money);
		expect(part?.rows.slice(0, 2).map((r) => [r.by, r.paidINR, r.backINR, r.kept?.amountINR ?? null])).toEqual([
			['gc_split_by_card {"last4":"7Q4R"}', 2_000, 800, null],
			['ord_method_giftCard', 1_000, 0, 400],
		]);
		// Lots that cover more than was paid by gift card never make a kept row's Paid negative.
		const over = creditNoteTableOf(
			split({ giftCardLots: [lot('7Q4R', 3_500, 800, '2027-03-16')], giftCardINR: 1_000 }),
			t,
			money,
		);
		expect(over?.rows[1]).toMatchObject({ paidINR: 0, backINR: 0, kept: { amountINR: 200, cards: '' } });
	});

	it('works out a share of nothing paid as none', () => {
		const zero = creditNoteTableOf(
			split({
				giftCardLots: [],
				giftCardINR: 0,
				walletINR: 0,
				restINR: 0,
				paidINR: { giftCard: 0, wallet: 0, rest: 0 },
				rest: [
					{
						paymentId: 'pm_on',
						method: 'upi',
						gateway: null,
						reference: null,
						instrumentName: null,
						paidINR: 0,
						backINR: 0,
					},
				],
			}),
			t,
			money,
		);
		expect(zero?.share).toContain('"percent":0');
	});
});

describe('each rupee row’s choice and instruction', () => {
	const view = table([pay('u', 'upi', 300), pay('c', 'card', 200)]);
	const ledgers = { cash: [{ id: 'led_cash' }], bank: [{ id: 'led_bank' }] };

	it('goes back its own way until a choice is made, and says when a row is not ready', () => {
		expect(tableWays(view, {}, ledgers).map((w) => [w.row.paymentId, w.choice.how, w.way])).toEqual([
			['u', 'upi', null],
			['c', 'card_machine', null],
		]);
		const choice = { ...rowChoice(view!.rows[0]!, {}), reference: 'UTR4123' };
		expect(rowChoice(view!.rows[0]!, { u: choice })).toBe(choice);
		expect(tableWays(view, { u: choice }, ledgers)[0]?.way).toEqual({
			how: 'upi',
			ledgerId: 'led_bank',
			reference: 'UTR4123',
		});
		expect(tableWays(null, {}, ledgers)).toEqual([]);
	});
});
