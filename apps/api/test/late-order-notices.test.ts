import { Order, type OrderPayment, type PaymentAttempt, type RefundVoucher, Shipment } from '@saha-textile/contracts';
import { type NotificationMessage, refundEvent } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it } from 'vitest';

import { LateOrderNotices } from '../src/admin-orders/late-order-notices';
import { OrderNoticesService, type OrderNoticeNames } from '../src/admin-orders/order-notices.service';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

const at = '2026-12-31T06:00:00.000Z';
const line = (lineId: string) => ({
	lineId,
	productId: 'p1',
	title: { en: 'Red Saree' },
	sku: 'SAR-1',
	quantity: 1,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000,
	lineTotalPaid: 1_000,
});
const order = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		lines: [line('l1'), line('l2')],
		subtotalINR: 2_000,
		subtotalPaid: 2_000,
		totalINR: 2_000,
		totalPaid: 2_000,
		status: 'placed',
		paymentStatus: 'paid',
		statusTimeline: [{ status: 'placed', at }],
		buyer: { kind: 'person', name: 'Rina Das', email: 'rina@example.com' },
		...over,
	});
const parcel = (over: Record<string, unknown> = {}) =>
	Shipment.parse({
		id: 'shp_1',
		orderId: 'ord_1',
		number: 'ST-2611-482190/P1',
		lineIds: ['l1'],
		pieces: [{ lineId: 'l1', quantity: 1 }],
		mode: 'manual',
		courierName: 'DTDC',
		trackingNumber: 'D475',
		shippedOn: '2026-12-31',
		status: 'shipped',
		createdBy: null,
		createdAt: at,
		...over,
	});
const voucher = (over: Partial<RefundVoucher>) =>
	({
		id: 'rf_1',
		status: 'refunded',
		how: 'gateway',
		amountINR: 1_500,
		eventKey: 'auto:R1',
		...over,
	}) as RefundVoucher;
const attempt = (over: Partial<PaymentAttempt>) =>
	({ id: 'ST1-1', createdAt: at, refund: null, ...over }) as PaymentAttempt;

/** What a server that stopped before sending left behind, sent by another copy's round from the records as they are. */
describe('an order’s message left by a stopped copy', () => {
	let kept: {
		order: Order | null;
		parcels: Shipment[];
		payment: OrderPayment | null;
		attempts: PaymentAttempt[];
		vouchers: RefundVoucher[];
	};
	let sent: NotificationMessage[];
	let fault: boolean;
	let made: ReturnType<typeof waitingMessagesInMemory>;
	let notices: OrderNoticesService;

	beforeEach(() => {
		kept = { order: order(), parcels: [], payment: null, attempts: [], vouchers: [] };
		[sent, fault] = [[], false];
		made = waitingMessagesInMemory();
		notices = new OrderNoticesService(
			{
				send: async (message: NotificationMessage) => {
					if (fault) throw new Error('the database is away');
					sent.push(message);
					return { status: 'sent', providerMessageId: 'm1', outboxEntryId: 'o1' };
				},
				isChannelEnabled: async () => true,
			},
			{ media: { shopOrigin: 'https://shop.example' } } as never,
			made.service,
		);
		new LateOrderNotices(
			made.service,
			notices,
			{ findById: async () => kept.order },
			{ listByOrder: async () => kept.parcels },
			{ findById: async (id) => (id === kept.payment?.id ? kept.payment : null) },
			{ listByOrder: async () => kept.attempts },
			{ listForOrder: async () => kept.vouchers },
		).onModuleInit();
	});

	/** Written down in its step, and then the copy stops; another one's round finds it. Answers what was sent. */
	const late = async (template: string, names: OrderNoticeNames = {}, place?: string) => {
		sent = [];
		made.rows.clear();
		await notices.wait(kept.order ?? order(), [template], names, {} as never, place);
		expect(made.rows.size).toBe(1);
		for (const row of made.rows.values()) row.heldUntil = 0;
		await made.service.round(wholeRound);
		return sent.map(({ templateKey, variables }) => ({ templateKey, ...variables }));
	};

	it('says what it would have said, under the same key', async () => {
		expect(await late('order_confirmed')).toMatchObject([
			{ templateKey: 'order_confirmed', order_number: 'ST-2611-482190', total: '₹2,000' },
		]);
		expect(sent[0]?.idempotencyKey).toBe('order:ord_1:order_confirmed:email:1');
		expect(made.rows.size).toBe(0);
	});

	it('is left out once the order is gone or no longer stands that way', async () => {
		kept.order = order({ status: 'cancelled' });
		expect(await late('order_confirmed')).toEqual([]);
		kept.order = null;
		expect(await late('order_confirmed')).toEqual([]);
		expect(made.rows.size).toBe(0);
	});

	it('names its parcel with the courier, while that parcel is on its way', async () => {
		kept.parcels = [parcel()];
		const names = { shipmentId: 'shp_1' };
		expect(await late('order_shipped', names, 'parcel:1')).toMatchObject([
			{ courier_name: 'DTDC', tracking_number: 'D475' },
		]);
		kept.parcels = [parcel({ status: 'delivered', deliveredOn: '2026-12-31' })];
		expect(await late('order_shipped', names, 'parcel:1')).toEqual([]);
		expect(await late('order_delivered', names, 'parcel:shp_1:delivered')).toHaveLength(1);
		kept.parcels = [];
		expect(await late('order_delivered', names, 'parcel:shp_1:delivered')).toEqual([]);
	});

	it('names what is given back on a cancel: less what was set off, and to the wallet when the buyer asked', async () => {
		const balance = { goodsINR: 2_000, couponINR: 0, shippingINR: 0, totalINR: 2_000, dueINR: 0, paidAheadINR: 0 };
		kept.order = order({ status: 'cancelled', balance: { ...balance, paidINR: 2_000 } });
		expect(await late('order_cancelled')).toMatchObject([{ refund_line: '₹2,000 goes back to the way you paid.' }]);
		kept.vouchers = [
			voucher({ eventKey: refundEvent.cancelSetOff('ord_1'), how: 'set_off', amountINR: 500 }),
			voucher({
				id: 'rf_2',
				eventKey: refundEvent.cancel('ord_1'),
				how: 'wallet',
				buyerAsked: { how: 'phone' } as never,
			}),
		];
		expect(await late('order_cancelled')).toMatchObject([
			{ refund_line: '₹1,500 refunded to your shop wallet at your request.' },
		]);
	});

	it('names its payment while that payment stands', async () => {
		const names = { paymentId: 'pay_1' };
		kept.payment = { id: 'pay_1', state: 'received', method: 'upi', amountINR: 900, reference: 'U1' } as never;
		expect(await late('payment_receipt', names, 'pay_1')).toMatchObject([{ amount: '₹900' }]);
		kept.payment = { id: 'pay_1', state: 'void' } as never;
		expect(await late('payment_receipt', names, 'pay_1')).toEqual([]);
		kept.payment = null;
		expect(await late('payment_receipt', names, 'pay_1')).toEqual([]);
	});

	it('names a refund with what sold out, once the money has gone back', async () => {
		const names = { refundVoucherId: 'rf_1', attemptId: 'ST1-1' };
		kept.vouchers = [voucher({ status: 'waiting_for_gateway' })];
		kept.attempts = [attempt({ refund: { soldOutLineIds: ['l2'] } as never })];
		expect(await late('order_refunded_sold_out', names, 'refund:ST1-1')).toEqual([]);
		// Not answered yet: looked at again in five minutes.
		const [waits] = made.rows.values();
		expect((waits?.heldUntil ?? 0) - Date.now()).toBeGreaterThan(4 * 60_000);
		kept.vouchers = [voucher({})];
		expect(await late('order_refunded_sold_out', names, 'refund:ST1-1')).toMatchObject([
			{ amount: '₹1,500', sold_out_items: [{ name: 'Red Saree' }] },
		]);
		expect(await late('refund_processed', { refundVoucherId: 'rf_1' }, 'refund:pay_1')).toMatchObject([
			{ amount: '₹1,500' },
		]);
		kept.attempts = [];
		expect(await late('order_refunded_sold_out', names, 'refund:ST1-1')).toMatchObject([{ sold_out_items: [] }]);
		kept.vouchers = [];
		expect(await late('refund_processed', { refundVoucherId: 'rf_1' }, 'refund:pay_1')).toEqual([]);
	});

	it('says a payment did not go through while nobody has started another', async () => {
		const names = { attemptId: 'ST1-1' };
		kept.order = order({ status: 'awaiting_payment', paymentStatus: 'unpaid' });
		kept.attempts = [attempt({})];
		expect(await late('payment_not_completed', names, 'failed:ST1-1')).toHaveLength(1);
		kept.attempts = [attempt({}), attempt({ id: 'ST1-2', createdAt: '2026-12-31T06:01:00.000Z' })];
		expect(await late('payment_not_completed', names, 'failed:ST1-1')).toEqual([]);
		kept.attempts = [];
		expect(await late('payment_not_completed', names, 'failed:ST1-1')).toEqual([]);
	});

	it('stays on the list when our own side fails, counted', async () => {
		fault = true;
		expect(await late('order_confirmed')).toEqual([]);
		expect([...made.rows.values()]).toMatchObject([{ id: 'order:ord_1:order_confirmed:1', stops: 1 }]);
	});
});
