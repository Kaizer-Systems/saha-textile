import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT, CASH_SHORT_SAID, refused, speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ownChoice } from '@core/accounts/refund-choice';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';

import { OrderStatusPopup } from './order-status-popup';

import type { AdminOrderDetail, SetOffView } from '@saha-textile/contracts';

/** Update status (st01–st05) and, for a paid order not yet invoiced, Cancel and refund (accounts brief C1). */

const option = (to: string, patch: Record<string, unknown> = {}) => ({
	to,
	allowed: true,
	reason: null,
	needs: [],
	warning: null,
	tells: [],
	...patch,
});
const gatewayPayment = {
	id: 'pay_1',
	method: 'gateway',
	state: 'received',
	amountINR: 2_600,
	receiptNumber: 'RC/26-27/000013',
	gateway: { id: 'ccavenue', attemptId: 'a', reference: '113000123', requestId: null },
};
/** Brief "Refunds, fees and draft entries" §1: one instruction per payment, its own way unless changed. */
const each = (...payments: [string, Record<string, unknown>][]) => ({
	how: 'each',
	payments: payments.map(([paymentId, way]) => ({ paymentId, way })),
});
const detail = (patch: { status?: string; payments?: unknown[]; lines?: number[]; allowedNext?: unknown[] } = {}) =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			status: patch.status ?? 'placed',
			revision: 4,
			lines: (patch.lines ?? [1]).map((quantity) => ({ quantity })),
		},
		payments: patch.payments ?? [],
		shipments: [],
		allowedNext: patch.allowedNext ?? [option('processing'), option('cancelled')],
	}) as unknown as AdminOrderDetail;

/** The pop-up reads the order again as it opens (owner, 23 Dec 2026), then what a cancel needs; all of it has come back. */
const settled = () => new Promise<void>((done) => setTimeout(done));
/** A step picked in the dropdown; nothing is picked when the pop-up opens. */
const pick = (popup: OrderStatusPopup, value: string | null) => popup.pickStatus({ value } as never);

/** W24: what the set-off read answers (nothing owed by default), or 'down' when it fails. */
function setup(fail: unknown = null, setOff: SetOffView | 'down' | null = null) {
	const close = vi.fn();
	const orders = {
		// The server still has the order as the page shows it.
		detail: vi.fn((_id: string) => of(popup.detail())),
		changeStatus: vi.fn((..._args: [string, { shipped?: { extraDeliveryINR?: number } }, ...unknown[]]) =>
			fail ? throwError(() => fail) : of({ id: 'ord_1' }),
		),
		addParcel: vi.fn((..._args: [string, { shipped?: { extraDeliveryINR?: number } }, ...unknown[]]) =>
			fail ? throwError(() => fail) : of({ id: 'ord_1' }),
		),
		moveParcel: vi.fn((..._args: [string, { shipped?: { extraDeliveryINR?: number } }, ...unknown[]]) =>
			fail ? throwError(() => fail) : of({ id: 'ord_1' }),
		),
	};
	const refunds = {
		cancelAndRefund: vi.fn(() => (fail ? throwError(() => fail) : of([{ id: 'rf_1', status: 'refunded' }]))),
		cancelWaitingPieces: vi.fn((..._args: [string, Record<string, unknown>]) =>
			fail ? throwError(() => fail) : of({ vouchers: [], creditNoteId: null }),
		),
		setOff: vi.fn(() =>
			setOff === 'down'
				? throwError(() => new Error('down'))
				: of(setOff ?? { buyerName: '', rows: [], owedINR: 0, paypal: false, blocked: null }),
		),
	};
	const chart = vi.fn(() =>
		of({
			groups: [
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
				{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
			],
			ledgers: [
				{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true },
				{ id: 'led_cash', name: 'Cash in hand', groupId: 'g_cash', active: true },
			],
		}),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [OrderStatusPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: RefundVouchersGateway, useValue: refunds },
			{ provide: LedgerGateway, useValue: { chart } },
			// The person holds every permission a step can ask (the pop-up greys a step they may not make).
			{
				provide: AuthStore,
				useValue: { permissions: () => ['order.update', 'order.ship', 'order.cancel', 'refund.action'] },
			},
		],
	});
	const popup: OrderStatusPopup = TestBed.createComponent(OrderStatusPopup).componentInstance;
	return { popup, orders, refunds, chart, close };
}

describe('Update status (st01–st05)', () => {
	it('opens with nothing picked, and says of each step what the customer will be told', async () => {
		const { popup, orders } = setup();
		expect(popup.toldLine()).toBeNull();
		popup.start(
			detail({
				allowedNext: [
					option('packed', { allowed: false, reason: 'addInvoiceAddressFirst' }),
					option('processing'),
					option('shipped'),
					option('delivered'),
					option('cancelled'),
				],
			}),
		);
		await settled();
		expect([popup.to(), orders.detail.mock.calls]).toEqual([null, [['ord_1']]]);
		expect(popup.toldLine()).toContain('ord_told_add_invoice_first');
		pick(popup, 'processing');
		expect(popup.toldLine()).toContain('ord_told_nothing_for');
		for (const [to, key] of [
			['shipped', 'ord_told_shipped'],
			['delivered', 'ord_told_delivered'],
		] as const) {
			pick(popup, to);
			expect(popup.toldLine()).toContain(key);
		}
		pick(popup, 'cancelled');
		expect(popup.toldLine()).toBeNull();
		const blocked = setup().popup;
		blocked.start(detail({ allowedNext: [option('packed', { allowed: false })] }));
		await settled();
		// A greyed step is never taken, and a step the order doesn't offer isn't either.
		pick(blocked, 'packed');
		expect([blocked.to(), blocked.toldLine(), blocked.canSave()]).toEqual([null, null, false]);
		pick(blocked, 'shipped');
		expect(blocked.to()).toBeNull();
	});

	it('hints until when an order can be cancelled, and what cancelling an unpaid order does', async () => {
		const { popup } = setup();
		expect(popup.cancelHint()).toBeNull();
		for (const status of ['placed', 'processing', 'packed']) {
			popup.start(detail({ status }));
			await settled();
			expect(!!popup.cancelHint()).toBe(status !== 'packed');
		}
		expect(popup.cancelView()).toBeNull();
		popup.to.set('cancelled');
		for (const [lines, key] of [
			[[1], 'ord_cancel_stock_one'],
			[[1, 1], 'ord_cancel_stock_two'],
			[[2, 3], 'ord_cancel_stock_other'],
		] as const) {
			popup.start(detail({ lines: [...lines] }));
			await settled();
			popup.to.set('cancelled');
			expect(popup.cancelView()).toMatchObject({ refund: null, stock: expect.stringContaining(key) });
		}
		popup.start(detail({ payments: [{ ...gatewayPayment, method: 'upi', gateway: null }] }));
		await settled();
		popup.to.set('cancelled');
		expect(popup.cancelView()?.refund).toContain('ord_cancel_refund_manual');
		popup.start(detail({ payments: [gatewayPayment] }));
		await settled();
		popup.to.set('cancelled');
		expect(popup.cancelView()?.refund).toContain('ord_cancel_refund_gateway');
	});

	it('asks for what each step needs before it can be saved', async () => {
		const { popup } = setup();
		expect(popup.canSave()).toBe(false);
		popup.start(detail({ allowedNext: [option('shipped', { needs: ['courier'] }), option('delivered')] }));
		await settled();
		pick(popup, 'shipped');
		expect(popup.needs('courier')).toBe(true);
		expect(popup.needs('proof')).toBe(false);
		expect(popup.canSave()).toBe(false);
		popup.courierName.set('DTDC');
		popup.trackingNumber.set('D475');
		// The day is picked: its box fills in today once it has asked for the days that work.
		expect(popup.canSave()).toBe(false);
		popup.shippedOn.set('2026-11-24');
		expect(popup.canSave()).toBe(true);
		pick(popup, 'delivered');
		expect(popup.canSave()).toBe(false);
		pick(popup, null);
		expect(popup.needs('courier')).toBe(false);
		pick(popup, 'delivered');
		popup.deliveredOn.set('2026-11-24');
		expect(popup.canSave()).toBe(true);
		popup.busy.set(true);
		expect(popup.canSave()).toBe(false);
	});

	it('saves each step with its fields', async () => {
		const shipped = setup();
		shipped.popup.start(detail({ allowedNext: [option('shipped')] }));
		await settled();
		pick(shipped.popup, 'shipped');
		await shipped.popup.save();
		expect(shipped.orders.changeStatus).not.toHaveBeenCalled();
		shipped.popup.courierName.set(' DTDC ');
		shipped.popup.trackingNumber.set('D475');
		shipped.popup.shippedOn.set('2026-11-24');
		await shipped.popup.save();
		expect(shipped.orders.changeStatus).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				to: 'shipped',
				// The status the pop-up showed: the server refuses the step once the order has moved on.
				from: 'placed',
				shipped: expect.objectContaining({ courierName: 'DTDC', trackingUrl: null }),
				delivered: null,
				cancel: null,
				revision: 4,
			}),
		);
		shipped.popup.trackingUrl.set('https://track.example/D475');
		shipped.popup.comment.set(' Sent ');
		await shipped.popup.save();
		expect(shipped.orders.changeStatus).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				comment: 'Sent',
				shipped: expect.objectContaining({ trackingUrl: 'https://track.example/D475' }),
			}),
		);
		const delivered = setup();
		delivered.popup.start(detail({ allowedNext: [option('delivered')] }));
		await settled();
		pick(delivered.popup, 'delivered');
		delivered.popup.deliveredOn.set('2026-11-24');
		delivered.popup.receivedBy.set('Ananya');
		await delivered.popup.save();
		expect(delivered.orders.changeStatus).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				delivered: expect.objectContaining({ receivedBy: 'Ananya', podReference: null }),
			}),
		);
		delivered.popup.receivedBy.set('');
		delivered.popup.podReference.set('POD-1');
		await delivered.popup.save();
		const cancelled = setup();
		cancelled.popup.start(detail({ allowedNext: [option('cancelled')] }));
		await settled();
		pick(cancelled.popup, 'cancelled');
		cancelled.popup.cancelNote.set('Asked by phone');
		await cancelled.popup.save();
		expect(cancelled.orders.changeStatus).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ cancel: { reason: 'customerAsked', note: 'Asked by phone' } }),
		);
		expect(cancelled.close).toHaveBeenCalledWith({ id: 'ord_1' });
		const none = setup();
		await none.popup.save();
		expect(none.orders.changeStatus).not.toHaveBeenCalled();
	});

	it('says why a step was refused, in words when it knows the refusal', async () => {
		for (const [message, shown] of [
			['invoice_problem:hsn_missing:BAN-3', 'BAN-3 has no HSN code.'],
			['refund_needs_cash_or_bank', 'Choose a cash or bank ledger to pay from.'],
			['Someone else changed the order', 'Someone else changed the order'],
		]) {
			const { popup } = setup({ error: { error: { message } } });
			// The admin's own words: a code is only known by the words it has.
			speak('en');
			popup.start(detail({ allowedNext: [option('processing')] }));
			await settled();
			pick(popup, 'processing');
			await popup.save();
			expect(popup.error()).toContain(shown);
			expect(popup.busy()).toBe(false);
		}
	});
});

describe('Cancel and refund a paid order (C1)', () => {
	it('refunds through the gateway when every payment came that way', async () => {
		const { popup, refunds, close, chart } = setup();
		popup.start(detail({ payments: [gatewayPayment, { ...gatewayPayment, id: 'pay_x', receiptNumber: null }] }));
		await settled();
		popup.to.set('cancelled');
		expect(popup.refunding()).toEqual({ paidINR: 2_600, amount: '₹2,600', receipts: 'RC/26-27/000013' });
		expect([popup.refundsOnCancel(), popup.canSave(), popup.paymentLines()]).toEqual([
			true,
			true,
			['rf_change_payment_gateway'],
		]);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith('ord_1', {
			from: 'placed',
			comment: null,
			cancel: { reason: 'customerAsked', note: null },
			revision: 4,
			refund: each(['pay_1', { how: 'gateway' }]),
		});
		// Every refund went through: it closes as before, for the green toast (B7-RF3).
		expect(close).toHaveBeenCalledWith([{ id: 'rf_1', status: 'refunded' }]);
		expect(chart).toHaveBeenCalledTimes(1);
	});

	it('sends UPI money back by UPI from our bank with its UTR, or in cash when Change picks it', async () => {
		const { popup, refunds } = setup();
		popup.start(detail({ payments: [{ ...gatewayPayment, method: 'upi', gateway: null }] }));
		await settled();
		await vi.waitFor(() => expect(popup.bankLedgers().map((l) => l.id)).toEqual(['led_hdfc']));
		expect(popup.cashLedgers().map((l) => l.id)).toEqual(['led_cash']);
		popup.to.set('cancelled');
		// Its own way needs its UTR before Save.
		expect(popup.canSave()).toBe(false);
		popup.rowChoices.set({ pay_1: { ...ownChoice('upi'), reference: ' UTR0001 ' } });
		expect([popup.canSave(), popup.paymentLines()]).toEqual([true, ['rf_change_payment_by_hand']]);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({
				refund: each(['pay_1', { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR0001' }]),
			}),
		);
		popup.rowChoices.set({ pay_1: { ...ownChoice('upi'), open: true, how: 'cash', reference: 'Till 2 slip' } });
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				refund: each(['pay_1', { how: 'cash', ledgerId: 'led_cash', reference: 'Till 2 slip' }]),
			}),
		);
		const unpaid = setup().popup;
		expect(unpaid.refunding()).toMatchObject({ paidINR: 0 });
		unpaid.start(detail({ payments: [{ ...gatewayPayment, amountINR: 0 }] }));
		await settled();
		expect(unpaid.refundsOnCancel()).toBe(false);
	});

	it('offers no cash out of a box of a location the person doesn’t work at, and waits for another way (R4-18)', async () => {
		const { popup, chart } = setup();
		const books = {
			groups: [
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
				{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
			],
			ledgers: [
				{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true },
				{ id: 'led_cash', name: 'Gariahat till', groupId: 'g_cash', active: true },
			],
			othersCashBoxes: ['led_cash'],
		};
		chart.mockReturnValueOnce(of(books));
		popup.start(detail({ payments: [{ ...gatewayPayment, method: 'cash', gateway: null }] }));
		await settled();
		popup.to.set('cancelled');
		await vi.waitFor(() => expect(popup.noCash()).toBe('none_here'));
		expect([popup.cashLedgers(), popup.noLedgers()]).toEqual([[], 'none']);
		popup.rowChoices.set({ pay_1: { ...ownChoice('cash'), reference: 'Till 2 slip' } });
		expect(popup.canSave()).toBe(false);
		popup.rowChoices.set({
			pay_1: { ...ownChoice('cash'), open: true, how: 'bank_transfer', reference: 'UTR0001' },
		});
		expect(popup.canSave()).toBe(true);
	});

	it('pays nothing by hand when the books can’t be read: the row waits for a ledger', async () => {
		const { popup, chart } = setup();
		chart.mockReturnValueOnce(throwError(() => new Error('down')));
		popup.start(detail({ payments: [{ ...gatewayPayment, method: 'upi', gateway: null }] }));
		await settled();
		popup.to.set('cancelled');
		await vi.waitFor(() => expect(chart).toHaveBeenCalled());
		popup.rowChoices.set({ pay_1: { ...ownChoice('upi'), reference: 'UTR0001' } });
		expect([popup.bankLedgers(), popup.canSave()]).toEqual([[], false]);
	});

	describe('split shipments (OD11, brief approved 28 Nov)', () => {
		const line = (lineId: string | undefined, quantity: number, patch: Record<string, unknown> = {}) => ({
			lineId,
			quantity,
			title: { en: `Saree ${lineId}` },
			sku: `SKU-${lineId}`,
			lineTotalINR: 1_000 * quantity,
			...patch,
		});
		const parcel = (id: string, patch: Record<string, unknown> = {}) => ({
			id,
			number: `ST-2611-482190/${id.toUpperCase()}`,
			status: 'shipped',
			deliveredOn: null,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			trackingUrl: null,
			extraDeliveryINR: 0,
			extraBilledBy: null,
			...patch,
		});
		const parcelDetail = (
			patch: { status?: string; shipments?: unknown[]; parcels?: unknown; allowedNext?: unknown[] } = {},
		) =>
			({
				order: {
					id: 'ord_1',
					orderNumber: 'ST-2611-482190',
					status: patch.status ?? 'packed',
					revision: 4,
					lines: [
						line('a', 2),
						line('b', 1, { title: {} }),
						line('set', 1, { role: 'bundle' }),
						line(undefined, 1),
					],
				},
				payments: [gatewayPayment],
				requests: [],
				shipments: patch.shipments ?? [],
				parcels: 'parcels' in patch ? patch.parcels : { leftByLine: { a: 2, b: 1 }, itemsByShipment: {} },
				allowedNext: patch.allowedNext ?? [option('shipped')],
			}) as unknown as AdminOrderDetail;
		const afterP1 = {
			shipments: [parcel('p1')],
			status: 'shipped',
			parcels: {
				leftByLine: { a: 1 },
				itemsByShipment: { p1: 2 },
				shippedItems: 2,
				deliveredItems: 0,
				orderItems: 3,
			},
		};
		const typed = (popup: OrderStatusPopup) => {
			popup.courierName.set('DTDC');
			popup.trackingNumber.set('D475');
			popup.shippedOn.set('2026-11-24');
		};

		it('fills in every piece still here, so one parcel is the default (A1)', async () => {
			const { popup, orders } = setup();
			popup.start(parcelDetail());
			await settled();
			pick(popup, 'shipped');
			expect(popup.pieceRows()).toEqual([
				expect.objectContaining({
					lineId: 'a',
					title: 'Saree a',
					onOrder: 2,
					earlier: 0,
					left: 2,
					unitINR: 1_000,
				}),
				expect.objectContaining({ lineId: 'b', title: 'SKU-b', onOrder: 1, earlier: 0, left: 1 }),
			]);
			expect([popup.shipping(), popup.split(), popup.parcelItems()]).toEqual([true, false, 3]);
			expect(popup.toldLine()).toContain('ord_told_shipped');
			typed(popup);
			await popup.save();
			const shipped = orders.changeStatus.mock.lastCall?.[1].shipped;
			expect(shipped).toMatchObject({ extraDeliveryINR: 0 });
			expect(shipped).not.toHaveProperty('pieces');
		});

		it('has no row for a line its stock-out note left out whole, and counts the others without what was left out', async () => {
			const { popup, orders } = setup();
			const order = parcelDetail({ parcels: { leftByLine: { a: 1, c: 1 }, itemsByShipment: {} } });
			const leftOut = [{ quantity: 1, reason: 'damaged' }];
			order.order.lines = [
				line('a', 2, { leftOut }),
				line('b', 1, { leftOut }),
				line('c', 1),
			] as unknown as AdminOrderDetail['order']['lines'];
			popup.start(order);
			await settled();
			pick(popup, 'shipped');
			expect(popup.pieceRows().map((row) => [row.lineId, row.onOrder, row.earlier, row.left])).toEqual([
				['a', 1, 0, 1],
				['c', 1, 0, 1],
			]);
			expect([popup.split(), popup.parcelItems()]).toEqual([false, 2]);
			// One of them waits for a second parcel: only the other good one is named in this one.
			popup.setCount('c', 0);
			typed(popup);
			await popup.save();
			expect(orders.changeStatus.mock.lastCall?.[1].shipped).toMatchObject({
				pieces: [{ lineId: 'a', quantity: 1 }],
			});
		});

		it('splits by lowering a number, with the extra charge prefilled ₹0 (A2)', async () => {
			const { popup, orders } = setup();
			popup.start(parcelDetail());
			await settled();
			pick(popup, 'shipped');
			typed(popup);
			popup.setCount('a', 1);
			popup.setCount('b', 'x');
			expect([popup.split(), popup.pieces()]).toEqual([true, [{ lineId: 'a', quantity: 1 }]]);
			expect(popup.toldLine()).toContain('ord_told_parcel_first');
			popup.extraINR.set(-5);
			await popup.save();
			expect(orders.changeStatus.mock.lastCall?.[1].shipped).toMatchObject({
				pieces: [{ lineId: 'a', quantity: 1 }],
				extraDeliveryINR: 0,
			});
			popup.extraINR.set('150' as never);
			await popup.save();
			expect(orders.changeStatus.mock.lastCall?.[1].shipped.extraDeliveryINR).toBe(150);
			popup.extraINR.set('x' as never);
			await popup.save();
			expect(orders.changeStatus.mock.lastCall?.[1].shipped.extraDeliveryINR).toBe(0);
			// A number above what is left is kept to it; nothing at all can't leave.
			popup.setCount('a', 9);
			expect(popup.pieces()[0]).toEqual({ lineId: 'a', quantity: 2 });
			popup.setCount('a', -1);
			expect(popup.canSave()).toBe(false);
		});

		it('ships an order whose lines carry no ids whole', async () => {
			const { popup } = setup();
			popup.start(detail({ allowedNext: [option('shipped')] }));
			await settled();
			pick(popup, 'shipped');
			typed(popup);
			expect([popup.pieceRows(), popup.canSave()]).toEqual([[], true]);
		});

		it('reads lines the order page sent no counts for: none left once a parcel has gone', async () => {
			const { popup } = setup();
			popup.start(parcelDetail({ parcels: undefined }));
			await settled();
			expect(popup.pieceRows().map((row) => row.left)).toEqual([2, 1]);
			popup.start(parcelDetail({ ...afterP1, parcels: undefined }));
			await settled();
			pick(popup, 'shipped');
			expect(popup.pieceRows().map((row) => row.left)).toEqual([0, 0]);
			expect(popup.toldLine()).toContain('ord_told_shipped');
			popup.detail.set(null);
			expect([popup.pieceRows(), popup.nextParcel(), popup.deliversParcel()]).toEqual([[], 'P1', null]);
		});

		it('sends another parcel with the rest filled in (A3)', async () => {
			const { popup, orders, close } = setup();
			popup.startParcel(parcelDetail(afterP1));
			await settled();
			expect([popup.mode(), popup.nextParcel(), popup.parcelItems()]).toEqual(['parcel', 'P2', 1]);
			expect(popup.toldLine()).toContain('ord_told_parcel_more_one');
			expect(popup.canSave()).toBe(false);
			typed(popup);
			popup.comment.set(' second box ');
			await popup.save();
			expect(orders.addParcel).toHaveBeenCalledWith('ord_1', {
				shipped: expect.objectContaining({ courierName: 'DTDC', pieces: [{ lineId: 'a', quantity: 1 }] }),
				comment: 'second box',
				revision: 4,
			});
			expect(close).toHaveBeenCalledWith({ id: 'ord_1' });
			popup.startParcel(
				parcelDetail({ ...afterP1, parcels: { ...afterP1.parcels, leftByLine: { a: 1, b: 1 } } }),
			);
			await settled();
			expect(popup.toldLine()).toContain('ord_told_parcel_more');
			expect(popup.toldLine()).not.toContain('_one');
		});

		it('updates one parcel: its next steps, its courier and the button (A4)', async () => {
			const { popup, orders } = setup();
			const blocked = [option('out_for_delivery', { allowed: false, reason: 'onlyFromCourier' })];
			const p1 = parcel('p1', { trackingUrl: 'https://t.example/D1' });
			popup.startUpdateParcel(parcelDetail({ ...afterP1, shipments: [p1], allowedNext: blocked }), p1 as never);
			await settled();
			expect(popup.parcelOptions()).toEqual([
				{ to: 'out_for_delivery', allowed: false },
				{ to: 'delivered', allowed: true },
			]);
			expect([popup.parcelTo(), popup.courierName(), popup.trackingUrl(), popup.parcelItemsOf()]).toEqual([
				null,
				'DTDC',
				'https://t.example/D1',
				2,
			]);
			// Nothing picked and nothing corrected: there is nothing to save yet.
			expect([popup.canSave(), popup.parcelButton()]).toEqual([false, expect.stringContaining('save')]);
			popup.pickParcelTo({ value: 'out_for_delivery' } as never);
			expect(popup.parcelTo()).toBeNull();
			popup.pickParcelTo({ value: 'delivered' } as never);
			expect([popup.delivering(), popup.parcelButton(), popup.toldLine()]).toEqual([
				true,
				expect.stringContaining('ord_parcel_mark_delivered'),
				expect.stringContaining('ord_told_parcel_delivered'),
			]);
			popup.deliveredOn.set('');
			expect(popup.canSave()).toBe(false);
			popup.deliveredOn.set('2026-11-24');
			popup.receivedBy.set(' R. Das ');
			await popup.save();
			expect(orders.moveParcel).toHaveBeenLastCalledWith('ord_1', 'p1', {
				to: 'delivered',
				courier: { courierName: 'DTDC', trackingNumber: 'D1', trackingUrl: 'https://t.example/D1' },
				deliveredOn: '2026-11-24',
				receivedBy: 'R. Das',
				podReference: null,
				comment: null,
				revision: 4,
				from: 'shipped',
			});
			// The dropdown cleared keeps the status: a correction only, telling no one.
			popup.pickParcelTo({ value: null } as never);
			popup.trackingNumber.set('D2');
			popup.trackingUrl.set('');
			popup.receivedBy.set('');
			expect([popup.parcelTo(), popup.toldLine(), popup.parcelButton()]).toEqual([
				null,
				null,
				expect.stringContaining('save'),
			]);
			await popup.save();
			expect(orders.moveParcel.mock.lastCall?.[2]).toMatchObject({
				to: null,
				deliveredOn: null,
				receivedBy: null,
				courier: { trackingNumber: 'D2', trackingUrl: null },
			});
			popup.trackingNumber.set(' ');
			expect(popup.canSave()).toBe(false);
		});

		it('offers a parcel only its forward steps, and Out for delivery when staff may set it', async () => {
			const { popup } = setup();
			const page = parcelDetail({ ...afterP1, allowedNext: [] });
			popup.startUpdateParcel(page, parcel('p1') as never);
			await settled();
			expect(popup.parcelOptions()).toEqual([
				{ to: 'out_for_delivery', allowed: true },
				{ to: 'delivered', allowed: true },
			]);
			popup.pickParcelTo({ value: 'out_for_delivery' } as never);
			expect(popup.parcelButton()).toContain('ord_parcel_mark_out_for_delivery');
			popup.parcel.set(parcel('p1', { status: 'out_for_delivery' }) as never);
			expect(popup.parcelOptions()).toEqual([{ to: 'delivered', allowed: true }]);
			popup.parcel.set(parcel('p1', { status: null, deliveredOn: '2026-11-22' }) as never);
			expect(popup.parcelOptions()).toEqual([]);
			popup.parcel.set(parcel('p1', { status: null }) as never);
			expect(popup.parcelOptions()).toHaveLength(2);
			popup.parcel.set(null);
			expect([popup.parcelOptions(), popup.parcelItemsOf()]).toEqual([[], 0]);
			// A parcel found delivered when it was read again: no step, and no correction to save.
			const delivered = parcel('p1', { status: 'delivered' });
			popup.startUpdateParcel(parcelDetail({ ...afterP1, shipments: [delivered] }), parcel('p1') as never);
			await settled();
			popup.courierName.set('Blue Dart');
			expect([popup.parcelOptions(), popup.parcelTo(), popup.canSave()]).toEqual([[], null, false]);
			// One item in the parcel, delivered with no proof typed.
			const one = setup();
			one.popup.startUpdateParcel(
				parcelDetail({ ...afterP1, parcels: { ...afterP1.parcels, itemsByShipment: { p1: 1 } } }),
				parcel('p1') as never,
			);
			await settled();
			one.popup.pickParcelTo({ value: 'delivered' } as never);
			one.popup.deliveredOn.set('2026-11-24');
			expect(one.popup.toldLine()).toContain('ord_told_parcel_delivered_one');
			await one.popup.save();
			expect(one.orders.moveParcel.mock.lastCall?.[2]).toMatchObject({ to: 'delivered', receivedBy: null });
			// A parcel the page has no count for, and a page with no parcel facts.
			popup.startUpdateParcel(parcelDetail({ ...afterP1, parcels: undefined }), parcel('p9') as never);
			await settled();
			popup.pickParcelTo({ value: 'delivered' } as never);
			expect([popup.parcelItemsOf(), popup.toldLine()]).toEqual([0, expect.stringContaining('_delivered')]);
		});

		it('delivers the whole order with one parcel out, and says why Delivered waits (A5–A7)', async () => {
			const { popup } = setup();
			popup.start(parcelDetail({ ...afterP1, allowedNext: [option('delivered')] }));
			await settled();
			pick(popup, 'delivered');
			expect([popup.deliversParcel(), popup.toldLine()]).toEqual([
				'P1',
				expect.stringContaining('ord_told_delivered_all'),
			]);
			popup.start(
				parcelDetail({
					shipments: [
						parcel('p1'),
						parcel('p2', { status: null, deliveredOn: null }),
						parcel('p3', { status: null, deliveredOn: '2026-11-22' }),
					],
					allowedNext: [option('delivered', { allowed: false, reason: 'parcelsNotDelivered' })],
				}),
			);
			await settled();
			expect([popup.deliversParcel(), popup.toldLine()]).toEqual([
				null,
				expect.stringContaining('ord_told_parcels_each'),
			]);
			popup.start(
				parcelDetail({ allowedNext: [option('delivered', { allowed: false, reason: 'piecesNotShipped' })] }),
			);
			await settled();
			expect(popup.toldLine()).toContain('ord_told_pieces_waiting');
			popup.start(parcelDetail({ allowedNext: [option('delivered', { allowed: false, reason: 'notYet' })] }));
			await settled();
			expect(popup.toldLine()).toBeNull();
		});

		it('cancels pieces still at the shop with their money back (A11, Q2 B)', async () => {
			const { popup, refunds, close } = setup();
			popup.startCancelPieces(parcelDetail(afterP1));
			await settled();
			expect([popup.mode(), popup.choosingPieces(), popup.cancelling(), popup.shipping()]).toEqual([
				'cancelPieces',
				true,
				true,
				false,
			]);
			expect([popup.piecesValue(), popup.refundsOnCancel(), popup.canSave()]).toEqual([1_000, true, true]);
			expect(popup.toldLine()).toBeNull();
			popup.cancelNote.set(' changed her mind ');
			await popup.save();
			expect(refunds.cancelWaitingPieces).toHaveBeenCalledWith('ord_1', {
				comment: null,
				cancel: { reason: 'customerAsked', note: 'changed her mind' },
				revision: 4,
				refund: each(['pay_1', { how: 'gateway' }]),
				pieces: [{ lineId: 'a', quantity: 1 }],
			});
			expect(close).toHaveBeenCalledWith({ vouchers: [], creditNoteId: null });
			popup.rowChoices.set({ pay_1: { ...ownChoice('gateway'), open: true, how: 'bank_transfer' } });
			expect(popup.canSave()).toBe(false);
			popup.rowChoices.update((all) => ({ pay_1: { ...all['pay_1']!, reference: 'UTR123456' } }));
			popup.cancelNote.set('');
			await vi.waitFor(() => expect(popup.canSave()).toBe(true));
			await popup.save();
			expect(refunds.cancelWaitingPieces.mock.lastCall?.[1]).toMatchObject({
				cancel: { note: null },
				refund: each(['pay_1', { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR123456' }]),
			});
			popup.setCount('a', 0);
			expect(popup.canSave()).toBe(false);
		});

		it('drops a split’s extra charge with the last waiting pieces, and gives back what was paid of it (SC6)', async () => {
			const { popup } = setup();
			const charged = parcelDetail({
				...afterP1,
				parcels: { ...afterP1.parcels, leftByLine: { a: 1, b: 1 } },
				shipments: [
					parcel('p1', { extraDeliveryINR: 150, extraBilledBy: null }),
					parcel('p2', { extraDeliveryINR: 90, extraBilledBy: { kind: 'taxInvoice', id: 'ti_1' } }),
				],
			});
			popup.startCancelPieces(charged);
			await settled();
			// P1's charge is for parcel 2; P2's was billed already, so it stays.
			expect(popup.droppedExtra()).toEqual([{ parcel: 2, amountINR: 150 }]);
			// Nothing due: all of it was paid, so it comes back with the pieces.
			expect(popup.backValue()).toBe(2_150);
			popup.detail.set({ ...charged, order: { ...charged.order, balance: { dueINR: 100 } } } as AdminOrderDetail);
			expect(popup.backValue()).toBe(2_050);
			// A piece still left to send: parcel 2 still goes, and so does its charge.
			popup.setCount('b', 0);
			expect([popup.droppedExtra(), popup.backValue()]).toEqual([[], 1_000]);
			popup.setCount('a', 0);
			expect(popup.droppedExtra()).toEqual([]);
			popup.startParcel(charged);
			await settled();
			expect(popup.droppedExtra()).toEqual([]);
			popup.mode.set('cancelPieces');
			popup.detail.set(null);
			expect(popup.droppedExtra()).toEqual([]);
			// An order page that sent no parcel counts: nothing has left, so there is no charge to drop.
			popup.startCancelPieces(parcelDetail({ parcels: undefined }));
			await settled();
			expect(popup.droppedExtra()).toEqual([]);
		});

		it('asks for one tick to send the parcel whose extra charge isn’t paid yet (SC5)', async () => {
			const { popup } = setup();
			const base = parcelDetail({
				...afterP1,
				shipments: [parcel('p1', { extraDeliveryINR: 150, extraBilledBy: null })],
			});
			const due = {
				...base,
				order: { ...base.order, balance: { dueINR: 900 } },
				requests: [
					{ status: 'paid', createdAt: '2026-11-29T05:00:00.000Z' },
					{ status: 'active', createdAt: '2026-11-30T05:00:00.000Z' },
				],
			} as unknown as AdminOrderDetail;
			popup.startParcel(due);
			await settled();
			expect(popup.unpaidExtra()).toEqual({ amountINR: 150, linkOn: shortDate('2026-11-30T05:00:00.000Z') });
			typed(popup);
			expect(popup.canSave()).toBe(false);
			popup.sendAnyway.set(true);
			expect(popup.canSave()).toBe(true);
			popup.startParcel({ ...due, requests: [] } as AdminOrderDetail);
			await settled();
			expect(popup.unpaidExtra()).toEqual({ amountINR: 150, linkOn: null });
			// Paid, billed already, nothing owed on record, or not a parcel being sent: no warning.
			popup.startParcel({ ...due, order: { ...due.order, balance: { dueINR: 0 } } } as AdminOrderDetail);
			await settled();
			expect(popup.unpaidExtra()).toBeNull();
			popup.startParcel({ ...base, requests: [] } as unknown as AdminOrderDetail);
			await settled();
			expect(popup.unpaidExtra()).toBeNull();
			popup.startParcel({
				...due,
				shipments: [parcel('p1', { extraDeliveryINR: 150, extraBilledBy: { kind: 'debitNote', id: 'dn_1' } })],
			} as AdminOrderDetail);
			await settled();
			expect(popup.unpaidExtra()).toBeNull();
			popup.startCancelPieces(due);
			await settled();
			expect(popup.unpaidExtra()).toBeNull();
			popup.mode.set('parcel');
			popup.detail.set(null);
			expect(popup.unpaidExtra()).toBeNull();
		});

		it('sends waiting pieces of a PayPal order back to the wallet, their share less the PayPal charge (W9)', async () => {
			const { popup, refunds } = setup();
			const base = parcelDetail(afterP1);
			const paypal = {
				...gatewayPayment,
				currency: 'GBP',
				amount: 26,
				gateway: { ...gatewayPayment.gateway, id: 'paypal' },
			};
			popup.startCancelPieces({
				...base,
				order: { ...base.order, currencyRecord: { markupPercent: 6 } },
				payments: [paypal],
			} as AdminOrderDetail);
			await settled();
			// Wallet brief version 4: the customer asked, so the pieces' rupee value goes back and the mark-up stays.
			expect(popup.walletRefund()).toEqual({
				percent: 6,
				ours: false,
				paidINR: 1_000,
				markupINR: 0,
				backINR: 1_000,
				only: true,
				paypal: { currency: 'GBP', paid: 26, amount: 10, rate: 100 },
			});
			await popup.save();
			expect(refunds.cancelWaitingPieces.mock.lastCall?.[1]).toMatchObject({ refund: { how: 'wallet' } });
		});

		it('gives a gift card its share of waiting pieces, over its lots as the server would (brief "Gift cards" A3)', async () => {
			const { popup } = setup();
			const base = parcelDetail(afterP1);
			const card = {
				...gatewayPayment,
				id: 'pay_gc',
				method: 'giftCard',
				amountINR: 1_300,
				gateway: null,
				reference: 'AAAA, BBBB',
			};
			const lot = (last4: string, backINR: number, until: string) => ({
				cardId: `gc_${last4}`,
				last4,
				paidINR: backINR,
				backINR,
				until,
				why: { rule: 'card_date', cardExpiresOn: until },
			});
			popup.startCancelPieces({
				...base,
				payments: [card, { ...gatewayPayment, amountINR: 1_300 }],
				giftCardRefunds: { pay_gc: [lot('BBBB', 300, '2027-12-31'), lot('AAAA', 1_000, '2027-06-30')] },
			} as unknown as AdminOrderDetail);
			await settled();
			// ₹1,000 of pieces, half paid by the card: ₹500, the latest expiry first.
			expect(popup.giftCardRefund()?.backINR).toBe(500);
			// Option B (owner, 12 Dec 2026): one row per card, the latest expiry first, then the rupee money.
			expect(popup.refundTable()?.rows.map((r) => [r.kind, r.paidINR, r.backINR, r.until])).toEqual([
				['card', 300, 300, 'en.gc_split_until'],
				['card', 1_000, 200, 'en.gc_split_until'],
				['rupee', 1_300, 500, ''],
			]);
			expect([popup.rupeeShown(), popup.paymentLines()]).toEqual([true, ['rf_change_payment_gateway']]);
		});

		it('leaves out pieces of a set and lines with pieces under them, and counts each piece after its coupon', async () => {
			const { popup } = setup();
			const detail = parcelDetail(afterP1);
			const withSet = {
				...detail,
				order: {
					...detail.order,
					lines: [
						{ ...detail.order.lines[0], couponINR: 200 },
						{ ...detail.order.lines[1], lineId: 'parent' },
						{ ...detail.order.lines[1], lineId: 'child', parentLineId: 'parent' },
					],
				},
			} as AdminOrderDetail;
			popup.startCancelPieces(withSet);
			await settled();
			expect(popup.pieceRows().map((row) => [row.lineId, row.unitINR])).toEqual([['a', 900]]);
		});

		it('asks for the UTR when the money came by UPI to our account', async () => {
			const { popup } = setup();
			const upi = { ...gatewayPayment, method: 'upi', gateway: null };
			popup.startCancelPieces({ ...parcelDetail(afterP1), payments: [upi] } as AdminOrderDetail);
			await settled();
			expect([popup.refundsOnCancel(), popup.canSave()]).toEqual([true, false]);
			// With no rupee money there is no way to choose, so nothing is asked.
			const none = setup().popup;
			none.startCancelPieces({ ...parcelDetail(afterP1), payments: [] } as AdminOrderDetail);
			await settled();
			expect([none.refundsOnCancel(), none.canSave()]).toEqual([false, true]);
		});

		it('says why a parcel was refused, in words', async () => {
			const { popup } = setup({ error: { issues: [{ code: 'parcel_lineAlreadyShipped' }] } });
			popup.startParcel(parcelDetail(afterP1));
			await settled();
			typed(popup);
			await popup.save();
			expect(popup.error()).toContain('ord_problem_parcel_lineAlreadyShipped');
			const none = setup({ status: 0 });
			none.popup.startParcel(parcelDetail(afterP1));
			await settled();
			typed(none.popup);
			await none.popup.save();
			expect(none.popup.error()).toContain('ord_action_failed');
		});
	});
});

describe('Cancel and refund a PayPal order: to the customer’s wallet (wallet brief W9)', () => {
	const paypal = {
		...gatewayPayment,
		amountINR: 10_000,
		currency: 'GBP',
		amount: 106,
		gateway: { ...gatewayPayment.gateway, id: 'paypal' },
	};

	it('fixes the refund to the wallet, gives the mark-up back by reason, and says so in the button (version 4)', async () => {
		const { popup, refunds } = setup();
		const order = detail({ payments: [paypal] });
		popup.start({ ...order, order: { ...order.order, currencyRecord: { markupPercent: 6 } } } as AdminOrderDetail);
		await settled();
		popup.to.set('cancelled');
		// The customer asked: the rupee value of the £106 goes back and the 6% mark-up stays with us.
		expect(popup.walletRefund()).toEqual({
			percent: 6,
			ours: false,
			paidINR: 10_000,
			markupINR: 0,
			backINR: 10_000,
			only: true,
			paypal: { currency: 'GBP', paid: 106, amount: 106, rate: 94.34 },
		});
		expect(popup.cancelView()?.button).toContain('ord_cancel_and_refund_wallet');
		expect([popup.unitOf('GBP'), popup.moneyIn(106, 'GBP')]).toEqual(['£1', '£106.00']);
		// The shop stopping the sale gives the mark-up back too (owner, 30 Nov; CA A2.10).
		popup.cancelReason.set('outOfStock');
		expect(popup.walletRefund()).toMatchObject({ ours: true, markupINR: 600, backINR: 10_600 });
		// Option B: one row, PayPal's, its mark-up in what goes back to the wallet.
		expect(popup.refundTable()?.rows.map((r) => [r.kind, r.by, r.paidINR, r.backINR, r.notes.length])).toEqual([
			['paypal', 'en.ord_gateway_paypal', 10_000, 10_600, 3],
		]);
		expect([popup.toWalletLine(), popup.allToWallet(), popup.toWalletAskedINR()]).toEqual([true, true, 10_600]);
		popup.cancelReason.set('customerAsked');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ refund: { how: 'wallet', buyerAsked: null } }),
		);
	});

	it('with a rupee part too, shows the wallet’s share and still asks how the rest goes back', async () => {
		const { popup, refunds } = setup();
		const wallet = { ...gatewayPayment, id: 'pay_w', method: 'wallet', amountINR: 3_000, gateway: null };
		const upi = { ...gatewayPayment, id: 'pay_u', method: 'upi', amountINR: 7_000, gateway: null };
		popup.start(detail({ payments: [wallet, upi] }));
		await settled();
		popup.to.set('cancelled');
		// The wallet's own share never carried a mark-up; an order with no rate on record has none to give back.
		expect(popup.walletRefund()).toEqual({
			percent: 0,
			ours: false,
			paidINR: 3_000,
			markupINR: 0,
			backINR: 3_000,
			only: false,
			paypal: null,
		});
		popup.cancelReason.set('fraudSuspected');
		expect(popup.walletRefund()).toMatchObject({ ours: true, markupINR: 0, backINR: 3_000 });
		popup.cancelReason.set('customerAsked');
		expect(popup.cancelView()?.button).toContain('ord_cancel_and_refund');
		expect(popup.canSave()).toBe(false);
		popup.rowChoices.set({
			pay_u: { ...ownChoice('upi'), open: true, how: 'bank_transfer', reference: 'NEFT0002' },
		});
		await vi.waitFor(() => expect(popup.canSave()).toBe(true));
		expect([popup.toWalletLine(), popup.allToWallet()]).toEqual([true, false]);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({
				refund: each(['pay_u', { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'NEFT0002' }]),
			}),
		);
	});

	describe('set off against what a business owes (wallet brief W24)', () => {
		const row = (invoiceNumber: string, dueINR: number) => ({
			orderId: `ord_${invoiceNumber}`,
			orderNumber: 'ST-X',
			invoiceNumber,
			invoiceDate: '2026-11-02',
			dueOn: null,
			dueINR,
		});
		const owes = (rows = [row('INV/26-27/000041', 4_200), row('INV/26-27/000057', 3_000)], patch = {}) =>
			({
				buyerName: 'Bose Boutique',
				rows,
				owedINR: 7_200,
				paypal: false,
				blocked: null,
				...patch,
			}) as SetOffView;
		const business = (payments: unknown[] = [gatewayPayment]) => {
			const order = detail({ payments });
			return {
				...order,
				order: { ...order.order, buyer: { name: 'Bose Boutique', businessId: 'biz_1' } },
			} as unknown as AdminOrderDetail;
		};

		it('sets all of the paid money off, preselected, and cancels with no refund route', async () => {
			const { popup, refunds } = setup(null, owes());
			popup.start(business());
			await settled();
			await vi.waitFor(() => expect(popup.setOffView()).not.toBeNull());
			expect(refunds.setOff).toHaveBeenCalledWith('ord_1');
			expect(popup.setOffShown()).toBe(false);
			popup.to.set('cancelled');
			expect([popup.setOffShown(), popup.settingOff(), popup.payoutShown(), popup.canSave()]).toEqual([
				true,
				true,
				false,
				true,
			]);
			expect(popup.setOffPlan()).toMatchObject({ offINR: 2_600, restINR: 0 });
			expect(popup.setOffInvoices()).toBe('en.so_invoice_left.');
			expect(popup.cancelView()?.button).toContain('so_cancel_button');
			await popup.save();
			expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
				'ord_1',
				expect.objectContaining({ refund: { how: 'set_off', rest: null } }),
			);
		});

		it('sets off what is owed and sends the rest back the way picked, or all of it when Refund it is picked', async () => {
			const { popup, refunds } = setup(null, owes([row('INV/26-27/000041', 1_000)], { owedINR: 1_000 }));
			popup.start(business());
			await settled();
			await vi.waitFor(() => expect(popup.setOffView()).not.toBeNull());
			popup.to.set('cancelled');
			expect(popup.setOffPlan()).toMatchObject({ offINR: 1_000, restINR: 1_600 });
			expect([popup.payoutShown(), popup.cancelView()?.button]).toEqual([true, 'en.so_cancel_button_rest']);
			// Option B: the row gives back only what the set-off leaves.
			expect(popup.refundTable()?.rows.map((r) => [r.kind, r.paidINR, r.backINR])).toEqual([
				['rupee', 2_600, 1_600],
			]);
			await popup.save();
			expect(refunds.cancelAndRefund).toHaveBeenLastCalledWith(
				'ord_1',
				expect.objectContaining({ refund: { how: 'set_off', rest: each(['pay_1', { how: 'gateway' }]) } }),
			);
			popup.setOffPick.set(false);
			await popup.save();
			expect(refunds.cancelAndRefund).toHaveBeenLastCalledWith(
				'ord_1',
				expect.objectContaining({ refund: each(['pay_1', { how: 'gateway' }]) }),
			);
		});

		it('greys set-off for PayPal money while its switch is off, and offers none to a shopper, an unpaid order, pieces or a failed read', async () => {
			const blocked = setup(null, owes(undefined, { paypal: true, blocked: 'paypal_set_off_off' }));
			blocked.popup.start(business());
			await settled();
			await vi.waitFor(() => expect(blocked.popup.setOffView()).not.toBeNull());
			blocked.popup.to.set('cancelled');
			expect([blocked.popup.setOffShown(), blocked.popup.settingOff(), blocked.popup.payoutShown()]).toEqual([
				true,
				false,
				true,
			]);
			blocked.popup.mode.set('cancelPieces');
			expect(blocked.popup.setOffShown()).toBe(false);

			const shopper = setup(null, owes());
			shopper.popup.start(detail({ payments: [gatewayPayment] }));
			await settled();
			const unpaid = setup(null, owes());
			unpaid.popup.start(business([]));
			await settled();
			expect([shopper.refunds.setOff, unpaid.refunds.setOff].map((read) => read.mock.calls.length)).toEqual([
				0, 0,
			]);
			expect(shopper.popup.setOffPlan()).toEqual({ offINR: 0, restINR: 0, shares: [] });

			const down = setup(null, 'down');
			down.popup.start(business());
			await settled();
			await vi.waitFor(() => expect(down.refunds.setOff).toHaveBeenCalled());
			down.popup.to.set('cancelled');
			expect([down.popup.setOffView(), down.popup.setOffShown()]).toEqual([null, false]);
		});
	});

	it('has no wallet part for a rupee order, nor before the order is read', async () => {
		const { popup } = setup();
		expect(popup.walletRefund()).toBeNull();
		popup.start(detail({ payments: [gatewayPayment] }));
		await settled();
		expect(popup.walletRefund()).toBeNull();
	});
});

describe('Cancel and refund a rupee order: to the wallet only when the buyer asked (owner, 7 Dec 2026)', () => {
	const withBuyer = (
		payments: unknown[],
		buyer: unknown = { kind: 'person', customerId: 'cus_1', businessId: null },
	) => {
		const order = detail({ payments });
		return { ...order, order: { ...order.order, buyer } } as unknown as AdminOrderDetail;
	};

	it('offers the way it was paid first, then the wallet with the buyer’s words, and sends their request', async () => {
		const { popup, refunds } = setup();
		popup.start(withBuyer([gatewayPayment]));
		await settled();
		popup.to.set('cancelled');
		expect(popup.refundAmount()).toBe('₹2,600');
		expect(popup.refundTable()?.rows[0]?.label).toContain('rf_choose_original');
		expect([popup.walletAskable(), popup.toWalletAsked()]).toEqual([true, false]);
		const wallet = { ...ownChoice('gateway'), open: true, how: 'wallet' as const };
		popup.rowChoices.set({ pay_1: wallet });
		expect(popup.toWalletAsked()).toBe(true);
		// Both fields are required before Save.
		expect(popup.canSave()).toBe(false);
		popup.rowChoices.set({ pay_1: { ...wallet, askedHow: 'whatsapp' } });
		expect(popup.canSave()).toBe(false);
		popup.rowChoices.set({
			pay_1: { ...wallet, askedHow: 'whatsapp', askedWords: '  Please keep it in my wallet  ' },
		});
		expect([popup.canSave(), popup.paymentLines(), popup.allToWallet()]).toEqual([true, [], true]);
		expect(popup.toWalletAskedINR()).toBe(2_600);
		expect(popup.cancelView()?.button).toContain('ord_cancel_and_refund_wallet');
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({
				refund: each([
					'pay_1',
					{ how: 'wallet', buyerAsked: { how: 'whatsapp', words: 'Please keep it in my wallet' } },
				]),
			}),
		);
	});

	it('adds a PayPal share to what reaches the wallet, and names the pieces’ value when cancelling pieces', async () => {
		const { popup } = setup();
		const paypal = {
			...gatewayPayment,
			id: 'pay_pp',
			amountINR: 1_000,
			currency: 'GBP',
			amount: 10,
			gateway: { ...gatewayPayment.gateway, id: 'paypal' },
		};
		popup.start(withBuyer([paypal, gatewayPayment]));
		await settled();
		popup.to.set('cancelled');
		popup.rowChoices.set({ pay_1: { ...ownChoice('gateway'), open: true, how: 'wallet' } });
		expect(popup.toWalletAskedINR()).toBe(3_600);
		popup.mode.set('cancelPieces');
		// Cancelling pieces: their value (none picked here), less the PayPal share, plus what reaches the wallet from it.
		expect([popup.refundAmount(), popup.toWalletAskedINR()]).toEqual(['₹0', 0]);
	});

	it('doesn’t offer the wallet to an order with no customer account, and names a business account’s', async () => {
		const { popup } = setup();
		popup.start(withBuyer([gatewayPayment], null));
		await settled();
		expect(popup.walletAskable()).toBe(false);
		popup.start(withBuyer([gatewayPayment], { kind: 'business', customerId: null, businessId: 'biz_1' }));
		await settled();
		expect(popup.walletAskable()).toBe(true);
		popup.start(withBuyer([gatewayPayment], { kind: 'business', customerId: 'cus_1', businessId: null }));
		await settled();
		expect(popup.walletAskable()).toBe(false);
		popup.detail.set(null);
		expect(popup.walletAskable()).toBe(false);
	});
});

describe('Cancel and refund an order paid with gift card balance (brief "Gift cards" A3)', () => {
	const card = {
		...gatewayPayment,
		id: 'pay_gc',
		method: 'giftCard',
		amountINR: 750,
		gateway: null,
		reference: 'BCX4',
		receiptNumber: 'RC/26-27/000004',
	};
	const lots = {
		pay_gc: [
			{
				cardId: 'gc_1',
				last4: 'BCX4',
				paidINR: 750,
				backINR: 750,
				until: '2027-12-12',
				why: { rule: 'card_date', cardExpiresOn: '2027-12-12' },
			},
		],
	};
	const paid = (payments: unknown[], giftCardRefunds: unknown = lots) =>
		({ ...detail({ payments }), giftCardRefunds }) as unknown as AdminOrderDetail;

	it('sends all of it back to the card, chosen, with its date and why, and never asks for a bank', async () => {
		const { popup, refunds, chart } = setup();
		expect(popup.giftCardRefund()).toBeNull();
		// B10-PROMO screens: before it starts there is no table, so nothing to say about promotional money.
		expect(popup.promoChanges()).toEqual([]);
		popup.start(paid([card]));
		await settled();
		popup.to.set('cancelled');
		expect(popup.giftCardRefund()).toEqual({ backINR: 750, keptINR: 0, cards: '' });
		// Option B (owner, 12 Dec 2026): a one-row table, the card's row with its date and why.
		expect(popup.refundTable()).toEqual({
			rows: [
				{
					kind: 'card',
					paymentId: '',
					by: 'en.gc_split_by_card',
					sub: '',
					paidINR: 750,
					backINR: 750,
					until: 'en.gc_split_until',
					why: 'en.gc_why_card_date',
					own: null,
					label: '',
					help: '',
					openHelp: '',
					notes: [],
					kept: null,
					promo: null,
				},
			],
			share: 'en.gc_split_share',
		});
		expect(popup.paidText()).toBe('en.rf_paid_gift_card');
		expect([popup.rupeeShown(), popup.toWalletLine(), popup.canSave()]).toEqual([false, false, true]);
		expect(popup.cancelView()?.button).toBe('en.ord_cancel_and_refund');
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ refund: { how: 'gift_card' } }),
		);
		expect(chart).not.toHaveBeenCalled();
	});

	it('with rupee money too, sends the card its share and asks how the rest goes back', async () => {
		const { popup, refunds } = setup();
		popup.start(paid([card, gatewayPayment]));
		await settled();
		popup.to.set('cancelled');
		expect(popup.paidText()).toBe('en.rf_paid_gift_card + ₹2,600 · en.ord_method_gateway');
		// The way it was paid names the online payment only, never the gift card it was also paid with.
		const translate = vi.spyOn(TestBed.inject(TranslocoService), 'translate');
		popup.detail.set({ ...popup.detail()! });
		expect(popup.refundTable()?.rows.at(-1)?.label).toContain('rf_choose_original');
		expect(translate).toHaveBeenCalledWith('rf_from_gateway', undefined);
		expect(translate).not.toHaveBeenCalledWith('rf_from_giftCard', undefined);
		expect(translate).not.toHaveBeenCalledWith('rf_from_ref', { ref: 'BCX4' });
		expect([popup.rupeeShown(), popup.paymentLines()]).toEqual([true, ['rf_change_payment_gateway']]);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ refund: each(['pay_1', { how: 'gateway' }]) }),
		);
		// At the buyer's request the rupee money goes to the wallet; the card's share still goes to the card.
		popup.rowChoices.set({ pay_1: { ...ownChoice('gateway'), open: true, how: 'wallet' } });
		expect([popup.toWalletAsked(), popup.toWalletLine(), popup.toWalletAskedINR()]).toEqual([true, true, 2_600]);
		const byHand = setup().popup;
		byHand.start(paid([card, { ...gatewayPayment, method: 'upi', gateway: null }]));
		await settled();
		expect([byHand.paidText(), byHand.refundTable()?.rows.at(-1)?.own]).toEqual([
			'en.rf_paid_gift_card + ₹2,600 · en.ord_method_upi',
			'upi',
		]);
	});

	it('with only the wallet’s share beside it, names the card and the wallet, nothing to choose', async () => {
		const { popup, refunds } = setup();
		const wallet = { ...gatewayPayment, id: 'pay_w', method: 'wallet', amountINR: 250, gateway: null };
		popup.start(detail({ payments: [card, wallet] }));
		await settled();
		popup.to.set('cancelled');
		expect(popup.giftCardRefund()).toEqual({ backINR: 750, keptINR: 0, cards: '' });
		// No dates from the server: the card's row without one, and the wallet's own row.
		expect(popup.refundTable()?.rows.map((r) => [r.kind, r.by, r.backINR, r.until])).toEqual([
			['card', 'en.ord_method_giftCard', 750, ''],
			['wallet', 'en.ord_method_wallet', 250, ''],
		]);
		expect([popup.rupeeShown(), popup.toWalletLine(), popup.canSave()]).toEqual([false, true, true]);
		await popup.save();
		expect(refunds.cancelAndRefund).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ refund: { how: 'gift_card' } }),
		);
	});

	it('names a PayPal share by PayPal beside the card', async () => {
		const { popup } = setup();
		const paypal = {
			...gatewayPayment,
			id: 'pay_pp',
			amountINR: 1_000,
			currency: 'GBP',
			amount: 10,
			gateway: { ...gatewayPayment.gateway, id: 'paypal' },
		};
		popup.start(paid([card, paypal]));
		await settled();
		expect(popup.paidText()).toBe('en.rf_paid_gift_card + en.rf_paid_paypal');
		popup.start(detail({ payments: [paypal] }));
		await settled();
		expect(popup.paidText()).toBe('en.rf_paid_paypal');
	});
});

describe('Cancel and refund refused because the cash box is short', () => {
	afterEach(() => setDateLanguage('en'));

	it.each(CASH_SHORT_SAID)('names the box, the day and the amount (%s)', async (lang, said) => {
		for (const [refusal, shown] of [
			[CASH_SHORT, () => said],
			// Another refusal reads as before.
			[
				refused('refund_needs_cash_or_bank'),
				(words: Record<string, string>) => words['rf_problem_refund_needs_cash_or_bank'],
			],
		] as const) {
			const { popup, orders, refunds, close } = setup(refusal);
			const words = speak(lang);
			const paid = detail({ payments: [gatewayPayment] });
			// The pop-up reads the order again as it opens.
			Object.assign(orders, { detail: () => of(paid) });
			popup.start(paid);
			await vi.waitFor(() => expect(popup.reading()).toBe(false));
			popup.to.set('cancelled');
			await popup.save();
			expect(refunds.cancelAndRefund).toHaveBeenCalledTimes(1);
			expect(popup.error()).toContain(shown(words));
			expect(close).not.toHaveBeenCalled();
		}
	});
});
