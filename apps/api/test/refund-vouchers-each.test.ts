import type { OrderPayment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { refundMethodWords } from '../src/documents/refund-voucher-print';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { cashPaymentsOver, person } from './cash-box-people';
import { refusalsInWords } from './refusals-in-words';
import { refundGateway, RefundMemory } from './selling-refund-memory';

refusalsInWords('rf_problem_');

/**
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026; R1–R4 approved 18 Dec): one refund instruction per
 * payment, each back its own way for its own share, in memory.
 */

const NOW = new Date('2026-12-19T08:35:00.000Z');
const online = {
	id: 'pay_on',
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	amountINR: 2_000,
	currency: 'INR',
	amount: 2_000,
	reference: 'R2612000027',
	gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '110000000027', requestId: null },
	receivedOn: '2026-12-18',
	receiptNumber: 'RC/26-27/000021',
};
const byHandPayment = (id: string, method: string, amountINR: number, patch: Record<string, unknown> = {}) => ({
	...online,
	id,
	method,
	amountINR,
	amount: amountINR,
	reference: `${method.toUpperCase()}-REF`,
	gateway: null,
	receiptNumber: `RC/${id}`,
	...patch,
});

interface Options {
	payments?: Record<string, unknown>[];
	/** Where a card machine payment's clearing is looked up: its method row's, or none (null: no service). */
	landing?: string | null | 'none';
	customerId?: string;
	wallet?: boolean;
	setOff?: { owedINR: number };
	/** `led_cash` is the ledger of this location's cash box; left out, it is plain Cash, which is no location's. */
	box?: string;
	/** The gateway answers each refund with a refusal. */
	refused?: boolean;
	/** One of the two pieces was left out by its stock-out note, and its money is held. */
	held?: boolean;
	/** The books refuse the first entry (its month is locked), so that refund stays to be sent. */
	stopped?: boolean;
	/** Where each person works, read each time. */
	worksAt?: Record<string, string[]>;
}

function setup(options: Options = {}) {
	const posted: { lines: { ledger: unknown; debitPaise?: number; creditPaise?: number }[] }[] = [];
	const landings: unknown[][] = [];
	let n = 0;
	const memory = new RefundMemory(
		{
			id: 'ord_1',
			orderNumber: 'ST-2612-000027',
			shipsFromLocationId: 'loc_bar',
			currencyRecord: { markupPercent: 6 },
			buyer: { name: 'Priya Sharma', customerId: options.customerId ?? null },
			lines: [
				{
					lineId: 'a',
					quantity: 2,
					lineTotalINR: 3_000,
					...(options.held ? { leftOut: [{ quantity: 1 }] } : {}),
				},
			],
			...(options.held ? { moneyLeft: { amountINR: 1_500, since: NOW.toISOString(), settledAt: null } } : {}),
		},
		[...(options.payments ?? [online, byHandPayment('pay_upi', 'upi', 1_000)])] as unknown as OrderPayment[],
	);
	const gateway = refundGateway(options.refused ? { answer: 'refused' } : {});
	let locked = !!options.stopped;
	const service = new RefundVouchersService(
		memory.adminOrders as never,
		{ findById: async () => memory.order } as never,
		memory.paymentStore as never,
		{ listForOrder: async () => [] } as never,
		memory.voucherStore as never,
		{ list: async () => [] } as never,
		{ inr: gateway.port, paypal: null } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00000${++n}`, refundRegistration: async () => null } as never,
		{
			post: async (request: (typeof posted)[number]) => {
				if (locked) {
					locked = false;
					throw new Error('The month is locked');
				}
				return (posted.push(request), { id: `jv_${posted.length}` });
			},
			ensureRoleLedger: async () => 'led_wallet',
			chart: async () => ({
				ledgers: [
					{ id: 'led_hdfc', groupId: 'g_bank' },
					{ id: 'led_cash', groupId: 'g_cash' },
					{ id: 'led_rent', groupId: 'g_exp' },
				],
				groups: [
					{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
					{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
				],
			}),
		} as never,
		{ append: async () => undefined } as never,
		null as never,
		(options.wallet ? { move: async (input: unknown) => input } : null) as never,
		null as never,
		(options.setOff
			? {
					view: async () => ({
						owedINR: options.setOff?.owedINR,
						blocked: null,
						rows: [{ orderId: 'ord_9' }],
					}),
					apply: async (...args: unknown[]) => args[1],
				}
			: null) as never,
		null as never,
		(options.landing === null
			? null
			: {
					landingFor: async (...args: unknown[]) => (
						landings.push(args),
						options.landing === 'none' || options.landing === undefined ? null : { id: options.landing }
					),
				}) as never,
		null,
		cashPaymentsOver(
			async () => (options.box ? [{ ledgerId: 'led_cash', locationId: options.box }] : []),
			'led_cash',
			options.worksAt,
		),
	);
	return {
		service,
		posted,
		landings,
		asked: gateway.asked,
		/** The order steps asked for, each with its arguments. */
		get changed() {
			return memory.steps.map((step) => step.args);
		},
	};
}

const cancel = { reason: 'customerAsked' as const, note: null };
const each = (payments: unknown[]) =>
	({ comment: null, cancel, revision: 4, refund: { how: 'each', payments } }) as never;
const actor = { id: 'adm_1', name: null };
const credited = (made: ReturnType<typeof setup>, i: number) => made.posted[i]?.lines.at(-1);

describe('one refund instruction per payment (brief "Refunds, fees and draft entries" §1)', () => {
	it('takes a gateway’s refund out of that gateway’s own clearing (A-10)', async () => {
		const made = setup({ payments: [online] });
		const gatewayMoney = vi.fn(async () => ({ id: 'led_ccavenue' }));
		Object.assign(made.service, { books: { gatewayMoney } });
		await made.service.cancelAndRefund(
			'ord_1',
			each([{ paymentId: 'pay_on', way: { how: 'gateway' } }]),
			actor,
			NOW,
		);
		expect(credited(made, 0)).toMatchObject({ ledger: { id: 'led_ccavenue' }, creditPaise: 200_000 });
		expect(gatewayMoney).toHaveBeenCalledWith('ccavenue', 'adm_1');
	});

	it('refunds an order paid online and by UPI each its own way, the gateway for its share only', async () => {
		const made = setup();
		const vouchers = await made.service.cancelAndRefund(
			'ord_1',
			each([
				{ paymentId: 'pay_on', way: { how: 'gateway' } },
				{ paymentId: 'pay_upi', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR412345678901' } },
			]),
			actor,
			NOW,
		);
		expect(vouchers.map((v) => [v.paymentId, v.how, v.amountINR, v.reference, v.ledgerId, v.status])).toEqual([
			['pay_on', 'gateway', 2_000, vouchers[0]?.reference, null, 'refunded'],
			['pay_upi', 'upi', 1_000, 'UTR412345678901', 'led_hdfc', 'refunded'],
		]);
		expect(made.asked).toEqual([
			{
				gatewayReference: '110000000027',
				refundReference: vouchers[0]?.reference,
				amountMinor: 200_000,
				currency: 'INR',
			},
		]);
		expect(credited(made, 0)).toEqual(expect.objectContaining({ ledger: { role: 'gateway_clearing' } }));
		expect(credited(made, 1)).toEqual(
			expect.objectContaining({ ledger: { id: 'led_hdfc' }, creditPaise: 100_000 }),
		);
		expect(made.changed[0]?.[4]).toEqual({});
	});

	it('refunds a card machine payment on its machine against its clearing, with the machine’s refund reference', async () => {
		const card = byHandPayment('pay_card', 'card', 3_000, { methodId: 'pm_pine', instrumentId: 'pm_plutus2' });
		const cash = byHandPayment('pay_cash', 'cash', 1_000);
		for (const [landing, ledgerId, ledger] of [
			['led_plutus2', 'led_plutus2', { id: 'led_plutus2' }],
			['none', null, { role: 'upi_card_clearing' }],
			[null, null, { role: 'upi_card_clearing' }],
		] as const) {
			const made = setup({ payments: [card, cash], landing });
			const vouchers = await made.service.cancelAndRefund(
				'ord_1',
				each([
					{ paymentId: 'pay_card', way: { how: 'card_machine', reference: 'RFD004512' } },
					{ paymentId: 'pay_cash', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 2 slip' } },
				]),
				actor,
				NOW,
			);
			expect(vouchers.map((v) => [v.how, v.reference, v.ledgerId])).toEqual([
				['card_machine', 'RFD004512', ledgerId],
				['cash', 'Till 2 slip', 'led_cash'],
			]);
			expect(made.asked).toEqual([]);
			expect(credited(made, 0)).toEqual(expect.objectContaining({ ledger, creditPaise: 300_000 }));
			expect(credited(made, 1)).toEqual(expect.objectContaining({ ledger: { id: 'led_cash' } }));
			if (landing !== null) expect(made.landings[0]).toEqual(['pm_pine', 'pm_plutus2', 'adm_1']);
		}
	});

	it('takes the clearing a card payment was fixed to when it was taken', async () => {
		const made = setup({ payments: [byHandPayment('pay_card', 'card', 500, { ledgerId: 'led_counter' })] });
		const [voucher] = await made.service.cancelAndRefund(
			'ord_1',
			each([{ paymentId: 'pay_card', way: { how: 'card_machine', reference: 'RFD7781' } }]),
			actor,
			NOW,
		);
		expect(voucher?.ledgerId).toBe('led_counter');
		expect(made.landings).toEqual([]);
	});

	it('lets a rupee payment fall back to a bank transfer, cash or the wallet the buyer asked for', async () => {
		const made = setup({ customerId: 'cus_1', wallet: true });
		const vouchers = await made.service.cancelAndRefund(
			'ord_1',
			each([
				{
					paymentId: 'pay_on',
					way: { how: 'wallet', buyerAsked: { how: 'whatsapp', words: 'Keep it please' } },
				},
				{ paymentId: 'pay_upi', way: { how: 'bank_transfer', ledgerId: 'led_cash', reference: 'NEFT 0091' } },
			]),
			actor,
			NOW,
		);
		expect(vouchers.map((v) => [v.how, v.buyerAsked?.words ?? null])).toEqual([
			['wallet', 'Keep it please'],
			['bank_transfer', null],
		]);
		expect(made.changed[0]?.[4]).toEqual({ toWalletAtRequest: true });
	});

	it('refuses before anything is cancelled: a way missing, one not of the payment’s kind, a wrong ledger', async () => {
		const card = byHandPayment('pay_card', 'card', 500);
		for (const [payments, ways, code] of [
			[undefined, [{ paymentId: 'pay_on', way: { how: 'gateway' } }], 'refund_payment_way_missing'],
			[[card], [{ paymentId: 'pay_card', way: { how: 'gateway' } }], 'refund_payment_not_by_gateway'],
			[
				[online],
				[{ paymentId: 'pay_on', way: { how: 'card_machine', reference: 'RFD1' } }],
				'refund_card_machine_not_card',
			],
			[
				[card],
				[{ paymentId: 'pay_card', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR1' } }],
				'refund_upi_not_upi',
			],
			[
				[byHandPayment('pay_upi', 'upi', 1_000)],
				[{ paymentId: 'pay_upi', way: { how: 'upi', ledgerId: 'led_cash', reference: 'UTR1' } }],
				'refund_upi_needs_bank',
			],
			[
				[card],
				[{ paymentId: 'pay_card', way: { how: 'cash', ledgerId: 'led_hdfc', reference: 'slip' } }],
				'refund_cash_needs_cash_ledger',
			],
			[
				[card],
				[{ paymentId: 'pay_card', way: { how: 'cash', ledgerId: 'led_gone', reference: 'slip' } }],
				'refund_needs_cash_or_bank',
			],
			[
				[card],
				[{ paymentId: 'pay_card', way: { how: 'wallet', buyerAsked: null } }],
				'refund_wallet_needs_buyer_request',
			],
		] as const) {
			const made = setup({ payments: payments as never });
			await expect(made.service.cancelAndRefund('ord_1', each(ways as never), actor, NOW)).rejects.toThrow(code);
			expect(made.changed).toEqual([]);
		}
	});

	it('names only the payments a set-off leaves something on', async () => {
		const made = setup({ setOff: { owedINR: 2_000 } });
		const vouchers = await made.service.cancelAndRefund(
			'ord_1',
			{
				comment: null,
				cancel,
				revision: 4,
				refund: {
					how: 'set_off',
					rest: {
						how: 'each',
						payments: [
							{ paymentId: 'pay_upi', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR9' } },
						],
					},
				},
			} as never,
			actor,
			NOW,
		);
		expect(vouchers.map((v) => [v.paymentId, v.how, v.amountINR])).toEqual([
			['pay_on', 'set_off', 2_000],
			['pay_upi', 'upi', 1_000],
		]);
	});

	it('gives cancelled pieces back each its own way, in the proportion paid', async () => {
		const made = setup();
		const result = await made.service.cancelWaitingPieces(
			'ord_1',
			{
				comment: null,
				cancel,
				revision: 4,
				pieces: [{ lineId: 'a', quantity: 1 }],
				refund: {
					how: 'each',
					payments: [
						{ paymentId: 'pay_on', way: { how: 'gateway' } },
						{ paymentId: 'pay_upi', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 1' } },
					],
				},
			} as never,
			actor,
			NOW,
		);
		expect(result.vouchers.map((v) => [v.how, v.amountINR])).toEqual([
			['gateway', 1_000],
			['cash', 500],
		]);
	});

	describe('out of a cash box (R4-18)', () => {
		const cash = byHandPayment('pay_cash', 'cash', 3_000);
		const slip = { ledgerId: 'led_cash', reference: 'Till 2 slip' };
		type Made = ReturnType<typeof setup>;
		type Refund = (made: Made, by: string | null, rights?: ReturnType<typeof person>) => Promise<unknown>;
		const step = (refund: unknown) => ({ comment: null, cancel, revision: 4, refund }) as never;
		const inCash = { how: 'each', payments: [{ paymentId: 'pay_cash', way: { how: 'cash', ...slip } }] };
		// A bank transfer may name a cash ledger too: the box is judged by its ledger, not by the refund's name.
		const asTransfer = { how: 'bank_transfer', ...slip };
		const steps: [string, Refund][] = [
			...[inCash, asTransfer].map((refund): [string, Refund] => [
				`Cancel and refund (${refund.how})`,
				({ service }, by, rights) =>
					service.cancelAndRefund('ord_1', step(refund), { id: by, name: null }, NOW, rights),
			]),
			[
				'cancelling a waiting piece',
				({ service }, by, rights) =>
					service.cancelWaitingPieces(
						'ord_1',
						{ ...(step(inCash) as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
						{ id: by, name: null },
						NOW,
						rights,
					),
			],
			[
				'giving held money back',
				({ service }, by, rights) =>
					service.giveBackLeft('ord_1', step(inCash), { id: by, name: null }, NOW, rights),
			],
		];

		it.each(steps)(
			'%s: only by somebody of the box’s own location, and by the system itself',
			async (name, refund) => {
				const held = name === 'giving held money back';
				const atBaranagar = () => setup({ payments: [cash], box: 'loc_bar', held });
				// Somebody of another location, and a person whose rights were not handed on: nothing has happened.
				for (const rights of [person('adm_gar'), undefined]) {
					const made = atBaranagar();
					await expect(refund(made, 'adm_gar', rights)).rejects.toThrow('location_out_of_scope');
					expect([made.changed, made.posted]).toEqual([[], []]);
				}
				for (const [by, rights] of [
					['adm_bar', person('adm_bar')],
					['adm_owner', person('adm_owner', true)],
					[null, undefined],
				] as const) {
					const made = atBaranagar();
					await refund(made, by, rights);
					expect(made.posted).toHaveLength(1);
					expect(credited(made, 0)).toMatchObject({ ledger: { id: 'led_cash' } });
				}
			},
		);

		it('paying a refused gateway refund by hand keeps to the same rule', async () => {
			const made = setup({ payments: [online], box: 'loc_bar', refused: true });
			const [voucher] = await made.service.cancelAndRefund('ord_1', step({ how: 'gateway' }), actor, NOW);
			const pay = (userId: string) => made.service.byHand(voucher!.id, slip, userId, NOW, person(userId));
			await expect(pay('adm_gar')).rejects.toThrow('location_out_of_scope');
			expect(made.posted).toEqual([]);
			expect(await made.service.get(voucher!.id)).toMatchObject({ how: 'gateway', status: 'failed' });
			expect(await pay('adm_bar')).toMatchObject({
				how: 'bank_transfer',
				status: 'refunded',
				ledgerId: 'led_cash',
			});
			expect(made.posted).toHaveLength(1);
		});

		it('a cash refund still to send leaves the box only when one of its own people sends it', async () => {
			const made = setup({ payments: [cash], box: 'loc_bar', stopped: true });
			const by = { id: 'adm_bar', name: null };
			const [voucher] = await made.service.cancelAndRefund('ord_1', step(inCash), by, NOW, person('adm_bar'));
			expect(voucher).toMatchObject({ how: 'cash', ledgerId: 'led_cash', status: 'to_send' });
			const send = (userId: string, rights?: ReturnType<typeof person>) =>
				made.service.retry(voucher!.id, userId, NOW, rights);
			for (const rights of [person('adm_gar'), undefined])
				await expect(send('adm_gar', rights)).rejects.toThrow('location_out_of_scope');
			expect(made.posted).toEqual([]);
			expect((await made.service.get(voucher!.id)).status).toBe('to_send');
			expect(await send('adm_bar', person('adm_bar'))).toMatchObject({ status: 'refunded' });
			expect(made.posted).toHaveLength(1);
			// Once it is paid, everybody is told so, whoever's box it is.
			await expect(send('adm_gar', person('adm_gar'))).rejects.toThrow('refund_voucher_already_refunded');
		});

		it.each([
			['an Administrator', 'adm_owner', person('adm_owner', true)],
			['the system itself', null, undefined],
		] as const)('a cash refund still to send is sent by %s', async (_who, userId, rights) => {
			const made = setup({ payments: [cash], box: 'loc_bar', stopped: true });
			const by = { id: 'adm_bar', name: null };
			const [voucher] = await made.service.cancelAndRefund('ord_1', step(inCash), by, NOW, person('adm_bar'));
			expect(await made.service.retry(voucher!.id, userId, NOW, rights)).toMatchObject({ status: 'refunded' });
		});

		it.each(steps)('%s: refused when the person was moved while their pop-up was open', async (name, refund) => {
			const worksAt = { adm_bar: ['loc_bar'] };
			const held = name === 'giving held money back';
			const made = setup({ payments: [cash], box: 'loc_bar', held, worksAt });
			worksAt.adm_bar = ['loc_gar'];
			await expect(refund(made, 'adm_bar', person('adm_bar'))).rejects.toThrow('location_out_of_scope');
			expect([made.changed, made.posted]).toEqual([[], []]);
			worksAt.adm_bar = ['loc_gar', 'loc_bar'];
			await refund(made, 'adm_bar', person('adm_bar'));
			expect(made.posted).toHaveLength(1);
		});

		it('refuses cash where the service was built without the cash payments, never skips the check', async () => {
			const made = setup({ payments: [cash], box: 'loc_bar' });
			Object.assign(made.service, { cash: null });
			await expect(
				made.service.cancelAndRefund(
					'ord_1',
					step(inCash),
					{ id: 'adm_bar', name: null },
					NOW,
					person('adm_bar'),
				),
			).rejects.toThrow('cash_payments_unavailable');
			expect(made.changed).toEqual([]);
		});
	});

	it('prints how each one went back', () => {
		expect(
			(['card_machine', 'upi', 'cash', 'bank_transfer', 'gateway'] as const).map((how) =>
				refundMethodWords({ how, buyerAsked: null }),
			),
		).toEqual(['Refunded on the card machine', 'UPI', 'Cash', 'Bank transfer', 'Gateway refund']);
	});

	it('B10-PROMO: prints promotional money given back as promotional balance until the promotion’s own date', () => {
		const lot = { cardId: 'gc_1', paidINR: 1_750, backINR: 1_750, until: '2027-03-31' };
		expect(refundMethodWords({ how: 'gift_card', buyerAsked: null })).toBe('To your gift card balance');
		expect(
			refundMethodWords({
				how: 'gift_card',
				buyerAsked: null,
				giftCardLots: [
					{ ...lot, last4: '7Q4R', why: { rule: 'once', lotExpiresOn: '2027-03-31' } },
					{ ...lot, last4: 'CZQP', why: { rule: 'promotional' } },
				],
			}),
		).toBe(
			'To your gift card balance; ₹1,750.00 as promotional balance on the card ending CZQP, usable until 31 Mar 2027',
		);
	});
});
