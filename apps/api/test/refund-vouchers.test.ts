import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { refundVoucherData } from '../src/documents/refund-voucher-print';
import { CancelAndRefundController, RefundVouchersController } from '../src/returns/refund-vouchers.controller';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';

/** Refund vouchers (accounts brief C1, C2, Rule 51) with in-memory stores. */

const NOW = new Date('2026-11-22T08:35:00.000Z');
const payment = (patch: Record<string, unknown> = {}) => ({
	id: 'pay_1',
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	amountINR: 2_600,
	currency: 'INR',
	amount: 2_600,
	reference: 'R2611688796',
	gateway: { id: 'ccavenue', attemptId: 'att_1', reference: '113000123', requestId: null },
	receivedOn: '2026-11-22',
	receiptNumber: 'RC/26-27/000013',
	...patch,
});

interface Options {
	payments?: ReturnType<typeof payment>[];
	invoices?: { id?: string; status: string; lines?: { lineId: string }[] }[];
	/** The order's lines (default: one line of 2 at ₹2,000). */
	lines?: { lineId: string; quantity: number; lineTotalINR: number; couponINR?: number }[];
	answer?: 'accepted' | 'duplicate' | 'refused' | 'throw';
	noGateways?: boolean;
	shipsFrom?: string | null;
	locations?: unknown[];
	noBuyer?: boolean;
	noOrder?: boolean;
	staleSave?: boolean;
	/** OD11 Q2: what the order shows as paid ahead after the pieces went (null: no balance). */
	paidAheadINR?: number | null;
	noCreditNotes?: boolean;
	/** The customer wallet (owner, 29 Nov): its moves, the buyer's customer id, the PayPal cancel charge setting. */
	wallet?: boolean;
	customerId?: string;
	/** A business order made in the admin (developer, 30 Nov): its own wallet. */
	businessId?: string;
	/** SC6: the payment links' cancel-beyond-due step; 'throw' when it fails (best effort), null when absent. */
	requests?: 'ok' | 'throw' | null;
	/** An order saved before it kept its rate and mark-up. */
	noRate?: boolean;
	/** Wallet brief W24: what the business account owes on unpaid invoices (no set-off service when left out). */
	setOff?: { owedINR: number; blocked?: boolean; none?: boolean };
}

function setup(options: Options = {}) {
	const payments = options.payments ?? [payment()];
	const vouchers: RefundVoucher[] = [];
	const saved: { id: string; state: string }[] = [];
	const posted: { lines: { ledger: unknown; debitPaise?: number; creditPaise?: number }[] }[] = [];
	const logged: { action: string; actor: string | null }[] = [];
	const changed: unknown[] = [];
	const asked: unknown[] = [];
	const beyondDue: unknown[] = [];
	const setOffs: unknown[][] = [];
	const settledOrders: unknown[][] = [];
	const logMeta: { action: string; metadata: unknown }[] = [];
	let n = 0;
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-688796',
		shipsFromLocationId: options.shipsFrom === undefined ? 'loc_bar' : options.shipsFrom,
		// Its £ price carried PayPal's 6% mark-up (owner, 30 Nov); orders saved before rates were kept have none.
		...(options.noRate ? {} : { currencyRecord: { markupPercent: 6 } }),
		...(options.noBuyer
			? {}
			: options.businessId
				? {
						buyer: {
							kind: 'business',
							name: 'Bose Boutique',
							customerId: null,
							businessId: options.businessId,
						},
					}
				: { buyer: { name: 'Priya Sharma', customerId: options.customerId ?? null } }),
		lines: options.lines ?? [{ lineId: 'a', quantity: 2, lineTotalINR: 2_000 }],
	};
	const credited: unknown[] = [];
	const walletMoves: unknown[] = [];
	const port = {
		gateway: 'ccavenue',
		refundPayment: async (input: unknown) => {
			asked.push(input);
			if (options.answer === 'throw') throw new Error('timeout');
			return {
				outcome: options.answer ?? 'accepted',
				refundReference: 'x',
				refusalReason: options.answer === 'refused' ? 'E31' : null,
			};
		},
	};
	const service = new RefundVouchersService(
		{
			changeStatus: async (...args: unknown[]) => void changed.push(args),
			// B7-RF3: each refund that went back asks the order to work its money out again.
			refundSettled: async (...args: unknown[]) => void settledOrders.push(args),
			cancelWaiting: async (...args: unknown[]) => (
				changed.push(args),
				{
					...order,
					balance:
						options.paidAheadINR === null ? undefined : { paidAheadINR: options.paidAheadINR ?? 1_000 },
				}
			),
		} as never,
		{ findById: async (id: string) => (options.noOrder || id !== 'ord_1' ? null : order) } as never,
		{
			listByOrder: async () => payments,
			findById: async (id: string) => payments.find((p) => p.id === id) ?? null,
			save: async (p: { id: string; state: string }) => (saved.push(p), p),
		} as never,
		{ listForOrder: async () => options.invoices ?? [] } as never,
		{
			insert: async (v: RefundVoucher) => void vouchers.push(v),
			get: async (id: string) => vouchers.find((v) => v.id === id) ?? null,
			listForOrder: async () => [...vouchers],
			list: async () => ({ items: vouchers, total: vouchers.length }),
			save: async (v: RefundVoucher, expected: string) => {
				const i = vouchers.findIndex((x) => x.id === v.id);
				if (options.staleSave || vouchers[i]?.updatedAt !== expected) throw new Error('refund_voucher_changed');
				vouchers[i] = v;
			},
		} as never,
		{ list: async () => options.locations ?? [] } as never,
		(options.noGateways ? { inr: null, paypal: null } : { inr: port, paypal: null }) as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{ issue: async () => `RF/26-27/00000${++n}` } as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: `jv_${posted.length}` }),
			ensureRoleLedger: async () => 'led_wallet',
			chart: async () => ({
				ledgers: [
					{ id: 'led_hdfc', groupId: 'g_bank' },
					{ id: 'led_rent', groupId: 'g_exp' },
				],
				groups: [
					{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
					{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
				],
			}),
		} as never,
		{
			append: async (actor: string | null, action: string, ...rest: unknown[]) => {
				logged.push({ action, actor });
				logMeta.push({ action, metadata: rest[3] });
			},
		} as never,
		(options.noCreditNotes
			? null
			: { priceAdjustment: async (...args: unknown[]) => (credited.push(args), { id: 'cn_1' }) }) as never,
		(options.wallet ? { move: async (input: unknown) => (walletMoves.push(input), input) } : null) as never,
		(options.requests === null
			? null
			: {
					cancelBeyondDue: async (...args: unknown[]) => {
						beyondDue.push(args);
						if (options.requests === 'throw') throw new Error('gateway down');
						return null;
					},
				}) as never,
		(options.setOff
			? {
					view: async () => ({
						owedINR: options.setOff?.owedINR,
						blocked: options.setOff?.blocked ? 'paypal_set_off_off' : null,
						rows: options.setOff?.none ? [] : [{ orderId: 'ord_9' }],
					}),
					apply: async (...args: unknown[]) => (setOffs.push(args), args[1]),
				}
			: null) as never,
	);
	return {
		service,
		vouchers,
		saved,
		posted,
		logged,
		changed,
		asked,
		credited,
		walletMoves,
		beyondDue,
		setOffs,
		settledOrders,
		logMeta,
	};
}

const cancel = { reason: 'customerAsked' as const, note: null };
const write = (refund: Record<string, unknown> = { how: 'gateway' }) =>
	({ comment: null, cancel, revision: 4, refund }) as never;
const actor = { id: 'adm_1', name: null };

describe('cancel a paid order and refund it (C1)', () => {
	it('cancels through the order’s own step, refunds through the gateway once and issues the voucher', async () => {
		const made = setup();
		const [voucher] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(made.changed[0]).toEqual([
			'ord_1',
			{ to: 'cancelled', comment: null, shipped: null, delivered: null, cancel, lineIds: [], revision: 4 },
			actor,
			NOW,
			{},
		]);
		expect(made.asked[0]).toEqual({
			gatewayReference: '113000123',
			refundReference: 'RFpay1',
			amountMinor: 260_000,
			currency: 'INR',
		});
		expect(voucher).toMatchObject({
			number: 'RF/26-27/000001',
			date: '2026-11-22',
			payee: 'Priya Sharma',
			receiptNumber: 'RC/26-27/000013',
			how: 'gateway',
			status: 'refunded',
			reason: 'order_cancelled',
			locationId: 'loc_bar',
			voucherId: 'jv_1',
		});
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_1', state: 'refunded' })]);
		expect(made.posted[0]?.lines).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 260_000, locationId: 'loc_bar' },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 260_000, locationId: 'loc_bar' },
		]);
		expect(made.logged.map((l) => [l.action, l.actor])).toEqual([
			['refundVoucher.issue', 'adm_1'],
			['refundVoucher.outcome', null],
		]);
	});

	it('pays by bank transfer from a cash or bank ledger, and refuses any other ledger', async () => {
		const made = setup({
			payments: [payment({ method: 'upi', gateway: null })],
			noBuyer: true,
			shipsFrom: null,
			locations: [{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' }],
		});
		const [voucher] = await made.service.cancelAndRefund(
			'ord_1',
			write({ how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'NEFT0001' }),
			actor,
			NOW,
		);
		expect(voucher).toMatchObject({
			how: 'bank_transfer',
			reference: 'NEFT0001',
			ledgerId: 'led_hdfc',
			status: 'refunded',
			payee: 'ST-2611-688796',
			locationId: 'loc_wh',
		});
		expect(made.posted[0]?.lines[1]).toMatchObject({ ledger: { id: 'led_hdfc' } });
		expect(made.asked).toEqual([]);
		for (const ledgerId of ['led_rent', 'led_x'])
			await expect(
				setup().service.cancelAndRefund(
					'ord_1',
					write({ how: 'bank_transfer', ledgerId, reference: 'NEFT0001' }),
					actor,
					NOW,
				),
			).rejects.toThrow('refund_needs_cash_or_bank');
	});

	it('refuses an unknown order, one already invoiced, one with nothing to give back, and the gateway for money that didn’t come by it', async () => {
		await expect(
			setup({ noOrder: true }).service.cancelAndRefund('ord_1', write(), actor, NOW),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			setup({ invoices: [{ status: 'cancelled' }, { status: 'issued' }] }).service.cancelAndRefund(
				'ord_1',
				write(),
				actor,
				NOW,
			),
		).rejects.toThrow('refund_after_invoice_needs_credit_note');
		await expect(
			setup({ payments: [payment({ state: 'refunded' })] }).service.cancelAndRefund('ord_1', write(), actor, NOW),
		).rejects.toThrow('nothing_to_refund');
		for (const other of [
			payment({ method: 'upi' }),
			payment({ gateway: { id: 'ccavenue', attemptId: 'a', reference: null } }),
		])
			await expect(
				setup({ payments: [other] }).service.cancelAndRefund('ord_1', write(), actor, NOW),
			).rejects.toBeInstanceOf(BadRequestException);
		const nowhere = setup({ shipsFrom: null });
		await expect(nowhere.service.cancelAndRefund('ord_1', write(), actor, NOW)).rejects.toThrow(
			'refund_needs_a_location',
		);
		// Refused before the order is cancelled, so it never stays cancelled with its money still held.
		expect(nowhere.changed).toEqual([]);
	});

	it('keeps a refused refund as Failed and an unanswered one as Waiting, moving nothing in the books', async () => {
		for (const [answer, status] of [
			['refused', 'failed'],
			['throw', 'waiting_for_gateway'],
			['duplicate', 'refunded'],
		] as const) {
			const made = setup({ answer });
			const [voucher] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
			expect(voucher?.status).toBe(status);
			expect(made.posted).toHaveLength(status === 'refunded' ? 1 : 0);
		}
		const none = setup({ noGateways: true });
		expect((await none.service.cancelAndRefund('ord_1', write(), actor, NOW))[0]?.status).toBe(
			'waiting_for_gateway',
		);
		expect(
			(await setup({ answer: 'refused' }).service.cancelAndRefund('ord_1', write(), actor, NOW))[0]?.refusal,
		).toBe('E31');
	});

	it('keeps the gateway’s words in the log and asks the order to work its money out again only once money went back (B7-RF3)', async () => {
		const refused = setup({ answer: 'refused' });
		const [failed] = await refused.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(refused.logMeta.find((entry) => entry.action === 'refundVoucher.outcome')?.metadata).toEqual({
			status: 'failed',
			how: 'gateway',
			number: 'RF/26-27/000001',
			refusal: 'E31',
		});
		expect(refused.settledOrders).toEqual([]);
		// Refused again: the retry's row keeps the new words too.
		await refused.service.retry(failed!.id, 'adm_1', NOW);
		expect(refused.logMeta.at(-1)).toEqual({ action: 'refundVoucher.retry', metadata: { refusal: 'E31' } });
		const accepted = setup();
		await accepted.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(accepted.logMeta.find((entry) => entry.action === 'refundVoucher.outcome')?.metadata).toEqual({
			status: 'refunded',
			how: 'gateway',
			number: 'RF/26-27/000001',
		});
		expect(accepted.settledOrders).toEqual([['ord_1', {}]]);
		// Paid by hand later: no words to keep, and the order's money is worked out again.
		await refused.service.byHand(failed!.id, { ledgerId: 'led_hdfc', reference: 'NEFT0001' }, 'adm_1', NOW);
		expect(refused.logMeta.at(-1)).toEqual({ action: 'refundVoucher.by_hand', metadata: undefined });
		expect(refused.settledOrders).toEqual([['ord_1', {}]]);
	});
});

describe('a refund voucher afterwards (C2)', () => {
	it('tries a refused refund again with the same reference, and records what the gateway says', async () => {
		const made = setup({ answer: 'refused' });
		const [failed] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		const again = await made.service.retry(failed!.id, 'adm_1', new Date('2026-11-23T05:00:00.000Z'));
		expect([again.status, made.asked.length]).toEqual(['failed', 2]);
		expect((made.asked[1] as { refundReference: string }).refundReference).toBe('RFpay1');
		const ok = setup({ answer: 'throw' });
		const [waiting] = await ok.service.cancelAndRefund('ord_1', write(), actor, NOW);
		const port = setup();
		port.vouchers.push(waiting!);
		const done = await port.service.retry(waiting!.id, null, new Date('2026-11-23T05:00:00.000Z'));
		expect(done).toMatchObject({ status: 'refunded', date: '2026-11-23', voucherId: 'jv_1' });
		expect(port.logged.at(-1)).toEqual({ action: 'refundVoucher.retry', actor: null });
		await expect(port.service.retry(waiting!.id, null)).rejects.toThrow('refund_voucher_already_refunded');
	});

	it('pays a refused refund by bank transfer instead, and refuses a bank-transfer voucher a gateway retry', async () => {
		const made = setup({ answer: 'refused' });
		const [failed] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		await expect(
			made.service.byHand(failed!.id, { ledgerId: 'led_rent', reference: 'NEFT0001' }, 'adm_1'),
		).rejects.toThrow('refund_needs_cash_or_bank');
		const paid = await made.service.byHand(
			failed!.id,
			{ ledgerId: 'led_hdfc', reference: 'NEFT0001' },
			'adm_1',
			NOW,
		);
		expect(paid).toMatchObject({ how: 'bank_transfer', status: 'refunded', ledgerId: 'led_hdfc', refusal: null });
		expect(made.posted[0]?.lines[1]).toMatchObject({ ledger: { id: 'led_hdfc' } });
		const byBank = setup({ answer: 'refused' });
		const [stored] = await byBank.service.cancelAndRefund('ord_1', write(), actor, NOW);
		byBank.vouchers[0] = { ...stored!, how: 'bank_transfer', status: 'failed', receiptNumber: null };
		await expect(byBank.service.retry(stored!.id, null)).rejects.toThrow('refund_voucher_not_by_gateway');
		expect(
			(await byBank.service.byHand(stored!.id, { ledgerId: 'led_hdfc', reference: 'NEFT0002' }, null, NOW))
				.status,
		).toBe('refunded');
	});

	it('says when the voucher, its payment or the copy read is gone, and asks no gateway for a payment without one', async () => {
		const made = setup({ answer: 'refused' });
		await expect(made.service.get('rf_x')).rejects.toBeInstanceOf(NotFoundException);
		await expect(made.service.retry('rf_x', null)).rejects.toBeInstanceOf(NotFoundException);
		const [failed] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(await made.service.listForOrder('ord_1')).toHaveLength(1);
		made.vouchers[0] = { ...failed!, paymentId: 'pay_gone' };
		await expect(made.service.retry(failed!.id, null)).rejects.toThrow('payment_not_found');
		const lost = setup({ payments: [payment({ gateway: null })] });
		lost.vouchers.push({ ...failed! });
		expect((await lost.service.retry(failed!.id, null, NOW)).status).toBe('waiting_for_gateway');
		const raced = setup({ staleSave: true });
		raced.vouchers.push({ ...failed! });
		await expect(raced.service.retry(failed!.id, null, NOW)).rejects.toBeInstanceOf(ConflictException);
		await made.service.printed(failed!.id, 'adm_1');
		expect(made.logged.at(-1)?.action).toBe('refundVoucher.print');
	});
});

describe('refund voucher routes and print', () => {
	const voucher = RefundVoucher.parse({
		id: 'rf_1',
		number: 'RF/26-27/000003',
		date: '2026-11-22',
		orderId: 'ord_1',
		orderNumber: 'ST-2611-688796',
		paymentId: 'pay_1',
		receiptNumber: 'RC/26-27/000013',
		receiptDate: '2026-11-22',
		payee: 'Priya Sharma',
		amountINR: 2_600,
		currency: 'INR',
		amount: 2_600,
		how: 'gateway',
		reference: 'RFpay1',
		reason: 'order_cancelled',
		status: 'refunded',
		locationId: 'loc_bar',
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	});

	it('prints the receipt it gives back, how, to whom and why, with no GST on an advance', () => {
		const data = refundVoucherData(voucher, { name: 'K.R. Marketing', lines: [] });
		expect(data.values).toMatchObject({
			voucherNo: 'RF/26-27/000003',
			receiptNo: 'RC/26-27/000013',
			amount: '₹2,600.00',
			method: 'Gateway refund',
			reason: 'Order cancelled before dispatch',
			taxReversed: 'None: an advance for goods carries no GST',
		});
		expect(data.parties?.['payee']?.lines).toEqual(['Priya Sharma']);
		const byHand = refundVoucherData(
			{ ...voucher, how: 'bank_transfer', receiptNumber: null, reason: 'paid_after_cancel' },
			{ name: 'K', lines: [] },
		);
		expect([byHand.values['method'], byHand.values['receiptNo']]).toEqual(['Bank transfer', '—']);
	});

	it('passes each route to the service with who is acting, prints and logs the print', async () => {
		const calls: unknown[][] = [];
		const service = new Proxy(
			{ get: async () => voucher },
			{
				get: (target, name) =>
					(target as Record<string | symbol, unknown>)[name] ??
					((...args: unknown[]) => (calls.push([name, ...args]), Promise.resolve(name))),
			},
		);
		const rendered: string[] = [];
		const formats = {
			sellerOf: vi.fn(async () => ({ name: 'K', lines: [] })),
			renderActive: async (doc: string) => (rendered.push(doc), new Uint8Array([37])),
		};
		const editLog = { entries: async (type: string, id: string) => [type, id] };
		const routes = new RefundVouchersController(service as never, formats as never, editLog as never);
		const setOff = { view: async (id: string) => ({ viewed: id }) };
		const cancel = new CancelAndRefundController(service as never, setOff as never);
		const principal = { userId: 'adm_1' } as never;
		// Wallet brief W24: what a refund of the order could be set off against.
		expect(await cancel.setOffView('ord_1')).toEqual({ viewed: 'ord_1' });
		await cancel.cancelAndRefund('ord_1', write(), principal);
		await cancel.cancelAndRefund('ord_1', write());
		await cancel.cancelWaitingPieces('ord_1', write(), principal);
		// Order to Invoice brief: money held for left-out pieces goes back.
		await cancel.giveBackLeft('ord_1', { revision: 0, refund: { how: 'gateway' } } as never, principal);
		expect(await routes.get('rf_1')).toBe(voucher);
		expect(await routes.log('rf_1')).toEqual(['refundVoucher', 'rf_1']);
		const headers: Record<string, string> = {};
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: () => undefined,
		};
		await routes.pdf('rf_1', reply as never, principal);
		await routes.pdf('rf_1', reply as never);
		expect(headers['Content-Disposition']).toBe('inline; filename="RF-26-27-000003.pdf"');
		// Locations brief §9b: the voucher's own location, as on its day.
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'refundVoucher',
			id: 'rf_1',
			locationId: 'loc_bar',
			issuedAt: voucher.createdAt,
		});
		const { locationId: _here, ...nowhere } = voucher;
		const own = {
			sellerOf: vi.fn(async () => ({ name: 'K', lines: [] })),
			renderActive: async () => new Uint8Array(),
		};
		await new RefundVouchersController(
			{ get: async () => nowhere, printed: async () => undefined } as never,
			own as never,
			editLog as never,
		).pdf('rf_1', reply as never);
		expect(own.sellerOf).toHaveBeenLastCalledWith(expect.objectContaining({ locationId: null }));
		await routes.retry('rf_1', principal);
		await routes.retry('rf_1');
		await routes.byHand('rf_1', { ledgerId: 'led_hdfc', reference: 'NEFT0001' }, principal);
		await routes.byHand('rf_1', { ledgerId: 'led_hdfc', reference: 'NEFT0001' });
		expect(calls.map((c) => [c[0], c.at(-1)])).toEqual([
			['cancelAndRefund', { id: 'adm_1', name: null }],
			['cancelAndRefund', { id: null, name: null }],
			['cancelWaitingPieces', { id: 'adm_1', name: null }],
			['giveBackLeft', { id: 'adm_1', name: null }],
			['printed', 'adm_1'],
			['printed', null],
			['retry', 'adm_1'],
			['retry', null],
			['byHand', 'adm_1'],
			['byHand', null],
		]);
		expect(rendered).toEqual(['refundVoucher', 'refundVoucher']);
	});
});

describe('the shop’s own refunds (OD1)', () => {
	const shopOrder = (shipsFrom: string | null = 'loc_bar') =>
		({
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			shipsFromLocationId: shipsFrom,
			buyer: { name: 'Priya Sharma' },
		}) as never;
	const refund = (outcome: 'accepted' | 'duplicate' | 'refused' | 'unknown') =>
		({ reference: 'Ratt1', outcome, reason: 'sold_out_before_payment' }) as const;

	it('gives a refund the shop already asked for its voucher, posted by the system, once per payment', async () => {
		const made = setup();
		const voucher = await made.service.automatic(shopOrder(), payment() as never, refund('accepted'), NOW);
		expect(voucher).toMatchObject({
			number: 'RF/26-27/000001',
			reference: 'Ratt1',
			reason: 'sold_out_before_payment',
			how: 'gateway',
			status: 'refunded',
			createdBy: null,
			locationId: 'loc_bar',
			voucherId: 'jv_1',
		});
		expect(made.asked).toEqual([]);
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_1', state: 'refunded' })]);
		expect(made.logged.map((row) => row.actor)).toEqual([null, null]);
		const again = await made.service.automatic(shopOrder(), payment() as never, refund('duplicate'), NOW);
		expect(again?.id).toBe(voucher?.id);
		expect(made.vouchers).toHaveLength(1);
		expect(made.posted).toHaveLength(1);
		// Every voucher made: the default is "now".
		expect((await setup().service.automatic(shopOrder(), payment() as never, refund('accepted')))?.status).toBe(
			'refunded',
		);
	});

	it('keeps an unanswered refund Waiting and a refused one Failed, posting nothing', async () => {
		const waiting = setup();
		expect((await waiting.service.automatic(shopOrder(), payment() as never, refund('unknown'), NOW))?.status).toBe(
			'waiting_for_gateway',
		);
		const refused = setup();
		expect((await refused.service.automatic(shopOrder(), payment() as never, refund('refused'), NOW))?.status).toBe(
			'failed',
		);
		expect([...waiting.posted, ...refused.posted]).toEqual([]);
	});

	it('keeps it at the warehouse when the order names no location, and makes none with no location at all', async () => {
		const warehouse = setup({
			locations: [{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' }],
		});
		expect(
			(await warehouse.service.automatic(shopOrder(null), payment() as never, refund('accepted'), NOW))
				?.locationId,
		).toBe('loc_wh');
		const nowhere = setup();
		expect(
			await nowhere.service.automatic(shopOrder(null), payment() as never, refund('accepted'), NOW),
		).toBeNull();
		expect(nowhere.vouchers).toEqual([]);
	});
});

describe('cancelling pieces still waiting for a parcel (OD11 Q2)', () => {
	const waiting = (refund: Record<string, unknown> = { how: 'gateway' }, pieces = [{ lineId: 'a', quantity: 1 }]) =>
		({ comment: null, cancel, revision: 4, refund, pieces }) as never;

	it('gives back what was paid for them, leaves the payment open, and later refunds only the rest', async () => {
		const made = setup();
		const result = await made.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW);
		expect(result.creditNoteId).toBeNull();
		expect(result.vouchers).toEqual([
			expect.objectContaining({ amountINR: 1_000, amount: 1_000, reason: 'line_cancelled', status: 'refunded' }),
		]);
		expect(made.asked[0]).toMatchObject({ refundReference: 'RFpay1', amountMinor: 100_000 });
		// The payment stays open and records what went back, so the order's balance stops counting it (review A1).
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_1', state: 'received', refundedINR: 1_000 })]);
		const [rest] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(rest).toMatchObject({ amountINR: 1_600, amount: 1_600 });
		expect(made.asked[1]).toMatchObject({ refundReference: 'RF2pay1', amountMinor: 160_000 });
		expect(made.saved.at(-1)).toEqual(expect.objectContaining({ id: 'pay_1', state: 'refunded' }));
		await expect(made.service.cancelAndRefund('ord_1', write(), actor, NOW)).rejects.toThrow('nothing_to_refund');
	});

	it('refuses with no location to keep a voucher at before any piece is cancelled, and needs none when nothing was paid', async () => {
		const nowhere = setup({ shipsFrom: null });
		await expect(nowhere.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).rejects.toThrow(
			'refund_needs_a_location',
		);
		expect(nowhere.changed).toEqual([]);
		const unpaid = setup({ shipsFrom: null, payments: [] });
		expect((await unpaid.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).vouchers).toEqual([]);
	});

	it('refuses a set-off: only Cancel and refund sets the whole order’s money off (W24)', async () => {
		const made = setup();
		await expect(
			made.service.cancelWaitingPieces('ord_1', waiting({ how: 'set_off', rest: null }), actor, NOW),
		).rejects.toThrow('set_off_not_for_pieces');
		expect(made.saved).toEqual([]);
	});

	it('gives a foreign payment back the same share in its own currency (FX8)', async () => {
		const made = setup({ payments: [payment({ currency: 'USD', amount: 31.2, amountINR: 2_600 })] });
		const [voucher] = (await made.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).vouchers;
		expect(voucher).toMatchObject({ amountINR: 1_000, currency: 'USD', amount: 12 });
	});

	it('drafts a credit note for invoiced pieces and refunds only what is left over from vouchers', async () => {
		const made = setup({
			invoices: [{ id: 'inv_1', status: 'issued', lines: [{ lineId: 'a' }, { lineId: 'zz' }] }],
			paidAheadINR: 1_500,
		});
		const result = await made.service.cancelWaitingPieces(
			'ord_1',
			waiting({ how: 'gateway' }, [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'zz', quantity: 1 },
			]),
			actor,
			NOW,
		);
		expect(result.creditNoteId).toBe('cn_1');
		expect(made.credited[0]).toEqual([
			'ord_1',
			{
				lines: [{ lineId: 'a', lowerByINR: 1_000 }],
				reason: 'Pieces cancelled before they left',
				refundTo: 'original_payment',
			},
			'adm_1',
			NOW,
		]);
		expect(result.vouchers.map((v) => v.amountINR)).toEqual([500]);
		const silent = setup({
			invoices: [{ id: 'inv_1', status: 'issued', lines: [{ lineId: 'a' }] }],
			noCreditNotes: true,
		});
		expect(await silent.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).toEqual({
			vouchers: [],
			creditNoteId: null,
			creditNoteIds: [],
		});
	});

	it('then stops a payment link asking more than is now due, and a failing gateway doesn’t undo the cancel (SC6)', async () => {
		const made = setup();
		await made.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW);
		expect(made.beyondDue).toEqual([['ord_1', actor, NOW]]);
		const down = setup({ requests: 'throw' });
		expect((await down.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).vouchers).toHaveLength(1);
		expect(down.beyondDue).toHaveLength(1);
	});

	it('credits invoiced pieces at what was paid for them (after the coupon), one note per invoice', async () => {
		const made = setup({
			lines: [
				{ lineId: 'a', quantity: 2, lineTotalINR: 2_000, couponINR: 200 },
				{ lineId: 'b', quantity: 1, lineTotalINR: 1_500 },
			],
			invoices: [
				{ id: 'inv_1', status: 'issued', lines: [{ lineId: 'a' }] },
				{ id: 'inv_2', status: 'issued', lines: [{ lineId: 'b' }] },
			],
			paidAheadINR: 2_400,
		});
		const result = await made.service.cancelWaitingPieces(
			'ord_1',
			waiting({ how: 'gateway' }, [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'b', quantity: 1 },
			]),
			actor,
			NOW,
		);
		expect(made.credited.map((call) => (call as unknown[])[1])).toEqual([
			expect.objectContaining({ lines: [{ lineId: 'a', lowerByINR: 900 }] }),
			expect.objectContaining({ lines: [{ lineId: 'b', lowerByINR: 1_500 }] }),
		]);
		expect(result.creditNoteIds).toHaveLength(2);
		expect(result.vouchers).toEqual([]);
	});

	it('credits a piece at its paid share to the paisa, half up (owner money rule, 19 Dec 2026)', async () => {
		const made = setup({
			lines: [{ lineId: 'a', quantity: 2, lineTotalINR: 20_000.01 }],
			invoices: [{ id: 'inv_1', status: 'issued', lines: [{ lineId: 'a' }] }],
			paidAheadINR: 0,
		});
		await made.service.cancelWaitingPieces(
			'ord_1',
			waiting({ how: 'gateway' }, [{ lineId: 'a', quantity: 1 }]),
			actor,
			NOW,
		);
		// One of two pieces for ₹20,000.01 is ₹10,000.005: ₹10,000.01 (the old rounding gave ₹10,000.00).
		expect(made.credited.map((call) => (call as unknown[])[1])).toEqual([
			expect.objectContaining({ lines: [{ lineId: 'a', lowerByINR: 10_000.01 }] }),
		]);
	});

	it('shares the money between payments in the proportion they paid (wallet brief Q5 A), and gives nothing back when nothing was paid ahead', async () => {
		const two = setup({
			payments: [
				payment({ amountINR: 600, amount: 600 }),
				payment({ id: 'pay_2', amountINR: 2_000, amount: 2_000 }),
			],
			paidAheadINR: 1_000,
		});
		const back = await two.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW);
		// ₹1,000 back of ₹2,600 paid: ₹230.76 to the ₹600 payment, ₹769.24 to the ₹2,000 one (its rounding paisa).
		expect(back.vouchers.map((v) => [v.paymentId, v.amountINR])).toEqual([
			['pay_1', 230.76],
			['pay_2', 769.24],
		]);
		const third = setup({
			payments: [payment(), payment({ id: 'pay_2' })],
			paidAheadINR: 200,
		});
		expect(
			(await third.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).vouchers.map((v) => v.amountINR),
		).toEqual([100, 100]);
		const none = setup({ paidAheadINR: null });
		expect((await none.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).vouchers).toEqual([]);
	});

	it('refuses a gateway refund for money that came another way, and a bank transfer from a ledger that isn’t one', async () => {
		const upi = setup({ payments: [payment({ method: 'upi', gateway: null })] });
		await expect(upi.service.cancelWaitingPieces('ord_1', waiting(), actor, NOW)).rejects.toThrow(
			'refund_payment_not_by_gateway',
		);
		await expect(
			upi.service.cancelWaitingPieces(
				'ord_1',
				waiting({ how: 'bank_transfer', ledgerId: 'led_rent', reference: 'UTR123456' }),
				actor,
				NOW,
			),
		).rejects.toThrow('refund_needs_cash_or_bank');
		const byHand = await upi.service.cancelWaitingPieces(
			'ord_1',
			waiting({ how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR123456' }),
			actor,
			NOW,
		);
		expect(byHand.vouchers[0]).toMatchObject({ how: 'bank_transfer', reference: 'UTR123456', amountINR: 1_000 });
	});
});

describe('PayPal payments go back to the customer’s wallet (owner, 29 Nov)', () => {
	const paypal = (patch: Record<string, unknown> = {}) =>
		payment({
			id: 'pay_pp',
			currency: 'GBP',
			amount: 100,
			amountINR: 10_600,
			gateway: { id: 'paypal', attemptId: 'att_pp', reference: 'CAP-77', requestId: null },
			...patch,
		});

	it('refunds a PayPal order in full when the shop stops the sale, keeping 6% only when the buyer asked (owner, 30 Nov)', async () => {
		for (const reason of ['outOfStock', 'fraudSuspected', 'other'] as const) {
			const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
			const base = write() as unknown as { cancel: Record<string, unknown> };
			const [voucher] = await made.service.cancelAndRefund(
				'ord_1',
				{ ...base, cancel: { ...base.cancel, reason } } as never,
				actor,
				NOW,
			);
			// The rupee value plus the 6% mark-up (CA A2.10): ₹10,600 + ₹636, the ₹636 a cost we bear.
			expect(voucher).toMatchObject({ how: 'wallet', amountINR: 10_600, chargeINR: 0, markupINR: 636 });
			expect(made.posted[0]?.lines).toEqual([
				expect.objectContaining({ ledger: { role: 'customer_advances' }, debitPaise: 1_060_000 }),
				expect.objectContaining({ debitPaise: 63_600 }),
				expect.objectContaining({ creditPaise: 1_123_600 }),
			]);
			expect(made.walletMoves).toEqual([
				expect.objectContaining({ amountINR: 11_236, note: 'PayPal mark-up refunded: ₹636' }),
			]);
		}
		// An order with no rate on record has no mark-up to give back.
		const old = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1', noRate: true });
		const base = write() as unknown as { cancel: Record<string, unknown> };
		const [voucher] = await old.service.cancelAndRefund(
			'ord_1',
			{ ...base, cancel: { ...base.cancel, reason: 'outOfStock' } } as never,
			actor,
			NOW,
		);
		expect(voucher).toMatchObject({ amountINR: 10_600, markupINR: 0 });
	});

	it('gives the PayPal mark-up back to the paisa, half up (owner money rule, 19 Dec 2026)', async () => {
		const made = setup({ payments: [paypal({ amountINR: 10_000.75 })], wallet: true, customerId: 'cus_1' });
		const base = write() as unknown as { cancel: Record<string, unknown> };
		const [voucher] = await made.service.cancelAndRefund(
			'ord_1',
			{ ...base, cancel: { ...base.cancel, reason: 'outOfStock' } } as never,
			actor,
			NOW,
		);
		// 6% of ₹10,000.75 is ₹600.045: ₹600.05 (the old rounding gave ₹600.04).
		expect(voucher).toMatchObject({ amountINR: 10_000.75, markupINR: 600.05 });
	});

	it('cancels a PayPal order the buyer asked to cancel to the wallet at its rupee value, the mark-up kept, never asking PayPal', async () => {
		const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
		const [voucher] = await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(made.asked).toEqual([]);
		expect(voucher).toMatchObject({
			how: 'wallet',
			status: 'refunded',
			amountINR: 10_600,
			chargeINR: 0,
			markupINR: 0,
			currency: 'GBP',
			amount: 100,
			reference: expect.stringMatching(/^WRF/),
		});
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_pp', state: 'refunded' })]);
		expect(made.posted[0]?.lines).toEqual([
			expect.objectContaining({ ledger: { role: 'customer_advances' }, debitPaise: 1_060_000 }),
			expect.objectContaining({ ledger: { id: 'led_wallet' }, creditPaise: 1_060_000 }),
		]);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({
				customerId: 'cus_1',
				kind: 'refund',
				amountINR: 10_600,
				note: '',
				document: expect.objectContaining({ type: 'refundVoucher' }),
			}),
		]);
	});

	it('refunds a business order’s PayPal payment to the business account’s own wallet (developer, 30 Nov)', async () => {
		const made = setup({ payments: [paypal()], wallet: true, businessId: 'biz_1' });
		await made.service.cancelAndRefund('ord_1', write(), actor, NOW);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({ customerId: 'biz_1', kind: 'refund', amountINR: 10_600 }),
		]);
	});

	it('sends a PayPal payment to the wallet even when the gateway or a bank transfer was asked, and keeps nothing when the setting is unread', async () => {
		const asked = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1', requests: null });
		const [voucher] = await asked.service.cancelAndRefund(
			'ord_1',
			write({ how: 'bank_transfer', ledgerId: 'led_none', reference: 'UTR00001' }),
			actor,
			NOW,
		);
		expect(voucher).toMatchObject({ how: 'wallet', amountINR: 10_600, chargeINR: 0 });
		expect(asked.walletMoves).toEqual([expect.objectContaining({ note: '' })]);
	});

	it('gives the wallet’s own share back to the wallet in full, and refuses the wallet for rupee money nobody asked for', async () => {
		const share = setup({
			payments: [payment({ id: 'pay_w', method: 'wallet', gateway: null })],
			wallet: true,
			customerId: 'cus_1',
		});
		const [voucher] = await share.service.cancelAndRefund('ord_1', write({ how: 'wallet' }), actor, NOW);
		expect(voucher).toMatchObject({ how: 'wallet', amountINR: 2_600, chargeINR: 0, buyerAsked: null });
		const rupees = setup({ wallet: true, customerId: 'cus_1' });
		await expect(rupees.service.cancelAndRefund('ord_1', write({ how: 'wallet' }), actor, NOW)).rejects.toThrow(
			'refund_wallet_needs_buyer_request',
		);
		// Refused before anything is cancelled.
		expect(rupees.changed).toEqual([]);
	});

	describe('a rupee payment to the wallet because the buyer asked (owner, 7 Dec 2026)', () => {
		const asked = { how: 'whatsapp', words: '  Please keep it in my wallet, I will buy the blue one  ' };
		const kept = {
			how: 'whatsapp',
			words: 'Please keep it in my wallet, I will buy the blue one',
			recordedBy: 'adm_1',
			recordedAt: NOW.toISOString(),
		};

		it('pays it into the wallet with the request kept on the voucher and in its log, and tells the buyer so', async () => {
			const made = setup({ wallet: true, customerId: 'cus_1' });
			const [voucher] = await made.service.cancelAndRefund(
				'ord_1',
				write({ how: 'wallet', buyerAsked: asked }),
				actor,
				NOW,
			);
			expect(voucher).toMatchObject({
				how: 'wallet',
				status: 'refunded',
				amountINR: 2_600,
				markupINR: 0,
				buyerAsked: kept,
			});
			expect(voucher?.reference).toMatch(/^WRF/);
			// Nothing asked of the gateway; the wallet gets the rupees.
			expect(made.asked).toEqual([]);
			expect(made.walletMoves).toEqual([
				expect.objectContaining({ customerId: 'cus_1', kind: 'refund', amountINR: 2_600 }),
			]);
			expect(made.logged.map((l) => l.action)).toContain('refundVoucher.buyer_asked');
			expect((made.changed[0] as unknown[])[4]).toEqual({ toWalletAtRequest: true });
		});

		it('keeps an order paid partly by PayPal split: the PayPal share to the wallet as before, the rupees as asked', async () => {
			const paypal = payment({
				id: 'pay_pp',
				currency: 'GBP',
				amount: 100,
				amountINR: 10_600,
				gateway: { id: 'paypal', attemptId: 'att_pp', reference: 'CAP-77', requestId: null },
			});
			const both = setup({ payments: [paypal, payment()], wallet: true, customerId: 'cus_1' });
			const vouchers = await both.service.cancelAndRefund(
				'ord_1',
				write({ how: 'wallet', buyerAsked: asked }),
				actor,
				NOW,
			);
			expect(vouchers.map((v) => [v.paymentId, v.how, v.buyerAsked?.how ?? null])).toEqual([
				['pay_pp', 'wallet', null],
				['pay_1', 'wallet', 'whatsapp'],
			]);
			// Asked the usual way, the PayPal share still goes to the wallet and the rupees through the gateway.
			const usual = setup({ payments: [paypal, payment()], wallet: true, customerId: 'cus_1' });
			const back = await usual.service.cancelAndRefund('ord_1', write(), actor, NOW);
			expect(back.map((v) => [v.paymentId, v.how])).toEqual([
				['pay_pp', 'wallet'],
				['pay_1', 'gateway'],
			]);
			expect((usual.changed[0] as unknown[])[4]).toEqual({});
		});

		it('refuses it for an order with no customer account, before anything is cancelled', async () => {
			const made = setup({ wallet: true });
			await expect(
				made.service.cancelAndRefund('ord_1', write({ how: 'wallet', buyerAsked: asked }), actor, NOW),
			).rejects.toThrow('refund_wallet_needs_customer');
			expect(made.changed).toEqual([]);
		});

		it('gives cancelled pieces back to the wallet when the buyer asked, and refuses it when they did not', async () => {
			const made = setup({ wallet: true, customerId: 'cus_1', paidAheadINR: 1_000 });
			const result = await made.service.cancelWaitingPieces(
				'ord_1',
				{
					...(write({ how: 'wallet', buyerAsked: asked }) as object),
					pieces: [{ lineId: 'a', quantity: 1 }],
				} as never,
				actor,
				NOW,
			);
			expect(result.vouchers).toEqual([
				expect.objectContaining({
					how: 'wallet',
					reason: 'line_cancelled',
					amountINR: 1_000,
					buyerAsked: kept,
				}),
			]);
			const unasked = setup({ wallet: true, customerId: 'cus_1' });
			await expect(
				unasked.service.cancelWaitingPieces(
					'ord_1',
					{ ...(write({ how: 'wallet' }) as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
					actor,
					NOW,
				),
			).rejects.toThrow('refund_wallet_needs_buyer_request');
			expect(unasked.changed).toEqual([]);
		});

		it('sends what is left after a set-off to the wallet when the buyer asked', async () => {
			const made = setup({ setOff: { owedINR: 1_000 }, wallet: true, customerId: 'cus_1' });
			const vouchers = await made.service.cancelAndRefund(
				'ord_1',
				{
					comment: null,
					cancel,
					revision: 4,
					refund: { how: 'set_off', rest: { how: 'wallet', buyerAsked: asked } },
				} as never,
				actor,
				NOW,
			);
			expect(vouchers.map((v) => [v.how, v.amountINR, v.buyerAsked?.how ?? null])).toEqual([
				['set_off', 1_000, null],
				['wallet', 1_600, 'whatsapp'],
			]);
			expect((made.changed[0] as unknown[])[4]).toEqual({ setOffINR: 1_000, toWalletAtRequest: true });
		});

		it('prints the owner’s words on the voucher, and names a PayPal wallet refund and a set-off in words', () => {
			const base = RefundVoucher.parse({
				id: 'rf_1',
				number: 'RF/26-27/000009',
				date: '2026-12-07',
				orderId: 'ord_1',
				orderNumber: 'ST-2612-000142',
				paymentId: 'pay_1',
				receiptNumber: 'RC/26-27/000013',
				receiptDate: '2026-12-01',
				payee: 'Priya Sharma',
				amountINR: 4_725,
				currency: 'INR',
				amount: 4_725,
				how: 'wallet',
				reference: 'WRFpay1',
				reason: 'order_cancelled',
				status: 'refunded',
				buyerAsked: kept,
				locationId: 'loc_bar',
				createdAt: NOW.toISOString(),
				updatedAt: NOW.toISOString(),
			});
			const method = (patch: Partial<RefundVoucher>) =>
				refundVoucherData({ ...base, ...patch }, { name: 'K', lines: [] }).values['method'];
			expect(method({})).toBe('Refunded to your shop wallet at your request');
			expect(method({ buyerAsked: null })).toBe('To your shop wallet');
			expect(method({ how: 'set_off', buyerAsked: null })).toBe('Set off against your unpaid invoices');
			// Brief "Gift cards" (7 Dec 2026): a gift card payment's share comes back to the gift card balance.
			expect(method({ how: 'gift_card', buyerAsked: null })).toBe('To your gift card balance');
			expect(
				refundVoucherData({ ...base, reason: 'gift_card_refunded' }, { name: 'K', lines: [] }).values['reason'],
			).toBe('Gift card refunded to its buyer');
		});
	});

	it('refuses the wallet with no customer to hold it, or no wallet to put it in', async () => {
		await expect(
			setup({ payments: [paypal()], wallet: true }).service.cancelAndRefund('ord_1', write(), actor, NOW),
		).rejects.toThrow('refund_wallet_needs_customer');
		await expect(
			setup({ payments: [paypal()], customerId: 'cus_1' }).service.cancelAndRefund('ord_1', write(), actor, NOW),
		).rejects.toThrow('refund_wallet_needs_customer');
		await expect(
			setup({ payments: [paypal()], wallet: true, noBuyer: true }).service.cancelAndRefund(
				'ord_1',
				write(),
				actor,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_customer');
	});

	it('gives the cancelled pieces of a PayPal order their rupee value back in the wallet when the buyer asked', async () => {
		const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1', paidAheadINR: 5_300 });
		const result = await made.service.cancelWaitingPieces(
			'ord_1',
			{ ...(write() as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
			actor,
			NOW,
		);
		expect(result.vouchers[0]).toMatchObject({
			how: 'wallet',
			amountINR: 5_300,
			chargeINR: 0,
			reason: 'line_cancelled',
		});
		// What went back plus the 6% kept: both settled, so neither counts as paid ahead again.
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_pp', refundedINR: 5_300 })]);
	});

	it('gives back only what is left after a part refund, and keeps the voucher it made on a retry', async () => {
		const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
		const first = await made.service.cancelWaitingPieces(
			'ord_1',
			{ ...(write() as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
			actor,
			NOW,
		);
		const order = {
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			shipsFromLocationId: 'loc_bar',
			buyer: { name: 'Priya Sharma', customerId: 'cus_1' },
		};
		const refund = { reference: 'Ratt_pp', outcome: 'accepted', reason: 'paid_after_cancel' } as const;
		const rest = await made.service.automatic(order as never, paypal() as never, refund, NOW);
		const [part] = first.vouchers;
		expect(rest).toMatchObject({
			amountINR: 10_600 - (part?.amountINR ?? 0) - (part?.chargeINR ?? 0),
			chargeINR: 0,
		});
		expect(await made.service.automatic(order as never, paypal() as never, refund, NOW)).toBe(rest);
	});

	it('refuses PayPal money with no customer account before anything is cancelled (a business order)', async () => {
		for (const options of [{ wallet: true }, { customerId: 'cus_1' }]) {
			const made = setup({ payments: [paypal()], ...options });
			await expect(made.service.cancelAndRefund('ord_1', write(), actor, NOW)).rejects.toThrow(
				'refund_wallet_needs_customer',
			);
			expect(made.changed).toEqual([]);
		}
	});

	it('makes the shop’s own voucher inside the caller’s transaction when given one, and refuses one with no customer', async () => {
		const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
		const order = {
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			shipsFromLocationId: 'loc_bar',
			buyer: { name: 'Priya Sharma', customerId: 'cus_1' },
		};
		const refund = { reference: 'Ratt_pp', outcome: 'accepted', reason: 'sold_out_before_payment' } as const;
		const voucher = await made.service.automatic(order as never, paypal() as never, refund, NOW, {
			session: 1,
		} as never);
		expect(voucher).toMatchObject({ how: 'wallet', status: 'refunded' });
		const nobody = setup({ payments: [paypal()], wallet: true });
		await expect(
			nobody.service.automatic(
				{ ...order, buyer: { name: 'Rang Mahal' } } as never,
				paypal() as never,
				refund,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_customer');
	});

	it('puts the shop’s own refund of a PayPal payment in the wallet in full, its mark-up too (CA A2.10)', async () => {
		const made = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
		const order = {
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			shipsFromLocationId: 'loc_bar',
			buyer: { name: 'Priya Sharma', customerId: 'cus_1' },
			currencyRecord: { markupPercent: 6 },
		};
		const voucher = await made.service.automatic(
			order as never,
			paypal() as never,
			{ reference: 'Ratt_pp', outcome: 'accepted', reason: 'sold_out_before_payment' },
			NOW,
		);
		expect(voucher).toMatchObject({
			how: 'wallet',
			amountINR: 10_600,
			chargeINR: 0,
			markupINR: 636,
			status: 'refunded',
		});
		expect(made.walletMoves).toEqual([expect.objectContaining({ amountINR: 11_236 })]);
		// What is left after a part refund carries its own share of the mark-up.
		const part = setup({ payments: [paypal()], wallet: true, customerId: 'cus_1' });
		await part.service.cancelWaitingPieces(
			'ord_1',
			{ ...(write() as object), pieces: [{ lineId: 'a', quantity: 1 }] } as never,
			actor,
			NOW,
		);
		const rest = await part.service.automatic(
			order as never,
			paypal() as never,
			{ reference: 'Ratt_pp', outcome: 'accepted', reason: 'paid_after_cancel' },
			NOW,
		);
		expect(rest).toMatchObject({ amountINR: 9_600, markupINR: 576 });
	});
});

describe('cancel and set the money off against what the business owes (wallet brief W24)', () => {
	const setOffWrite = (rest: unknown = null) =>
		({ comment: null, cancel, revision: 4, refund: { how: 'set_off', rest } }) as never;

	it('sets all of it off on a kept voucher posted Dr Customer advances, Cr Sundry debtors', async () => {
		const made = setup({ setOff: { owedINR: 50_000 } });
		const [voucher] = await made.service.cancelAndRefund('ord_1', setOffWrite(), actor, NOW);
		expect(voucher).toMatchObject({ how: 'set_off', status: 'kept', amountINR: 2_600 });
		expect(made.asked).toEqual([]);
		expect(made.setOffs).toEqual([['ord_1', 2_600, 'ST-2611-688796', actor, expect.anything(), NOW]]);
		expect(made.posted.at(-1)?.lines).toEqual([
			expect.objectContaining({ ledger: { role: 'customer_advances' }, debitPaise: 260_000 }),
			expect.objectContaining({ ledger: { role: 'debtors_control' }, creditPaise: 260_000 }),
		]);
		expect(made.saved).toEqual([expect.objectContaining({ id: 'pay_1', state: 'refunded' })]);
		// The cancel email tells only what goes back: here nothing, all of it is set off.
		expect((made.changed[0] as unknown[])[4]).toEqual({ setOffINR: 2_600 });
	});

	it('sets off what is owed and sends the rest back the usual way', async () => {
		const made = setup({ setOff: { owedINR: 1_000 } });
		const vouchers = await made.service.cancelAndRefund('ord_1', setOffWrite({ how: 'gateway' }), actor, NOW);
		expect(vouchers.map((v) => [v.how, v.status, v.amountINR])).toEqual([
			['set_off', 'kept', 1_000],
			['gateway', 'refunded', 1_600],
		]);
		expect((made.changed[0] as unknown[])[4]).toEqual({ setOffINR: 1_000 });
	});

	it('sends a later payment back in full once what was owed is set off from the first', async () => {
		const made = setup({
			setOff: { owedINR: 1_000 },
			payments: [
				payment(),
				payment({ id: 'pay_2', amountINR: 500, amount: 500, receiptNumber: 'RC/26-27/000014' }),
			],
		});
		const vouchers = await made.service.cancelAndRefund('ord_1', setOffWrite({ how: 'gateway' }), actor, NOW);
		expect(vouchers.map((v) => [v.paymentId, v.how, v.amountINR])).toEqual([
			['pay_1', 'set_off', 1_000],
			['pay_1', 'gateway', 1_600],
			['pay_2', 'gateway', 500],
		]);
	});

	it('refuses before anything is cancelled: no rest given, PayPal money while its switch is off, nothing owed, no service', async () => {
		for (const [options, code] of [
			[{ setOff: { owedINR: 1_000 } }, 'set_off_rest_needed'],
			[{ setOff: { owedINR: 50_000, blocked: true } }, 'set_off_paypal_off'],
			[{ setOff: { owedINR: 0, none: true } }, 'set_off_nothing_owed'],
			[{}, 'set_off_unavailable'],
		] as const) {
			const made = setup(options as Options);
			await expect(made.service.cancelAndRefund('ord_1', setOffWrite(), actor, NOW)).rejects.toThrow(code);
			expect(made.changed).toEqual([]);
		}
	});
});
