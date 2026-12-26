import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';

import { OrderStatusPopup } from './order-status-popup';

import type { AdminOrderDetail } from '@saha-textile/contracts';

const option = (to: string, patch: Record<string, unknown> = {}) => ({
	to,
	allowed: true,
	reason: null,
	needs: [],
	warning: null,
	tells: [],
	...patch,
});

describe('A save refused because the order changed meanwhile: what was typed', () => {
	const parcel = (patch: Record<string, unknown> = {}) => ({
		id: 'p1',
		number: 'ST-2611-688796/P1',
		status: 'shipped',
		courierName: 'DTDC',
		trackingNumber: 'D1',
		trackingUrl: null,
		deliveredOn: null,
		...patch,
	});
	const order = (
		patch: { revision?: number; status?: string; parcel?: Record<string, unknown>; allowedNext?: unknown[] } = {},
	) => {
		return {
			order: {
				id: 'ord_1',
				orderNumber: 'ST-2611-688796',
				status: patch.status ?? 'shipped',
				revision: patch.revision ?? 4,
				lines: [{ quantity: 1 }],
			},
			payments: [],
			shipments: [parcel(patch.parcel)],
			allowedNext: patch.allowedNext ?? [],
		} as unknown as AdminOrderDetail;
	};
	const refusal = (code: string, params: Record<string, string> = {}) => ({
		error: { error: { issues: [{ code, params }] } },
	});

	/** The pop-up over an order the server reads as `first`, whose first save is refused with `fail`. */
	async function refusedOnce(first: AdminOrderDetail, fail: unknown) {
		const move = vi.fn((..._args: unknown[]) => of({ id: 'ord_1' }));
		const change = vi.fn((..._args: unknown[]) => of({ id: 'ord_1' }));
		move.mockImplementationOnce(() => throwError(() => fail));
		change.mockImplementationOnce(() => throwError(() => fail));
		const read = vi.fn((): unknown => of(first));
		const close = vi.fn();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [OrderStatusPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
				{ provide: OrdersGateway, useValue: { detail: read, moveParcel: move, changeStatus: change } },
				{ provide: RefundVouchersGateway, useValue: {} },
				{ provide: LedgerGateway, useValue: {} },
				{ provide: AuthStore, useValue: { permissions: () => ['order.update', 'order.ship'] } },
			],
		});
		const popup = TestBed.createComponent(OrderStatusPopup).componentInstance;
		return { popup, read, move, change, close };
	}
	async function parcelPopup(fail: unknown, first = order()) {
		const made = await refusedOnce(first, fail);
		made.popup.startUpdateParcel(first, first.shipments[0] as never);
		await vi.waitFor(() => expect(made.popup.reading()).toBe(false));
		return made;
	}

	it('keeps the courier details typed and the step picked, and takes what nobody typed from the order', async () => {
		const { popup, read, move, close } = await parcelPopup(refusal('stale_revision'));
		popup.courierName.set('Delhivery');
		popup.trackingNumber.set('DL-77');
		popup.pickParcelTo({ value: 'delivered' } as never);
		popup.deliveredOn.set('2026-11-24');
		// Someone else saved the parcel's tracking link meanwhile; its status stayed.
		read.mockReturnValue(of(order({ revision: 5, parcel: { trackingUrl: 'https://t.example/D1' } })));
		await popup.save();
		expect(popup.error()).toBe('en.ships_from_changed');
		expect([popup.courierName(), popup.trackingNumber(), popup.trackingUrl(), popup.parcelTo()]).toEqual([
			'Delhivery',
			'DL-77',
			'https://t.example/D1',
			'delivered',
		]);
		await popup.save();
		expect(move).toHaveBeenLastCalledWith(
			'ord_1',
			'p1',
			expect.objectContaining({
				to: 'delivered',
				courier: {
					courierName: 'Delhivery',
					trackingNumber: 'DL-77',
					trackingUrl: 'https://t.example/D1',
				},
				revision: 5,
			}),
		);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it('clears a step the parcel no longer offers, and keeps the courier details while they can be saved', async () => {
		const { popup, read } = await parcelPopup(refusal('stale_revision'));
		popup.trackingNumber.set('D2');
		popup.pickParcelTo({ value: 'out_for_delivery' } as never);
		// Settings now leave Out for delivery to a connected courier.
		const courierOnly = option('out_for_delivery', { allowed: false, reason: 'onlyFromCourier' });
		read.mockReturnValue(of(order({ revision: 5, allowedNext: [courierOnly] })));
		await popup.save();
		expect([popup.parcelTo(), popup.trackingNumber()]).toEqual([null, 'D2']);
	});

	it('a parcel that moved on clears the step, never the courier details typed for it', async () => {
		const { popup, read } = await parcelPopup(refusal('parcel_status_changed', { status: 'out_for_delivery' }));
		popup.trackingNumber.set('D2');
		popup.pickParcelTo({ value: 'delivered' } as never);
		popup.deliveredOn.set('2026-11-24');
		read.mockReturnValue(of(order({ revision: 5, parcel: { status: 'out_for_delivery' } })));
		await popup.save();
		expect(popup.error()).toBe('en.ord_problem_parcel_status_changed');
		expect([popup.parcelTo(), popup.trackingNumber()]).toEqual([null, 'D2']);
	});

	it('a parcel delivered meanwhile takes no correction: its own details are shown', async () => {
		const { popup, read } = await parcelPopup(refusal('parcel_status_changed', { status: 'delivered' }));
		popup.trackingNumber.set('D2');
		read.mockReturnValue(of(order({ revision: 5, parcel: { status: 'delivered' } })));
		await popup.save();
		expect([popup.parcelTo(), popup.trackingNumber(), popup.canSave()]).toEqual([null, 'D1', false]);
	});

	it('says that the order could not be read again, and keeps everything as it was', async () => {
		for (const fail of [refusal('stale_revision'), refusal('parcel_status_changed', { status: 'delivered' })]) {
			const { popup, read } = await parcelPopup(fail);
			popup.trackingNumber.set('D2');
			popup.pickParcelTo({ value: 'delivered' } as never);
			popup.deliveredOn.set('2026-11-24');
			read.mockReturnValue(throwError(() => new Error('down')));
			await popup.save();
			expect(popup.error()).toBe('en.ord_changed_unread');
			expect([popup.parcelTo(), popup.trackingNumber(), popup.canSave()]).toEqual(['delivered', 'D2', true]);
			// The page behind reads the order again when the pop-up closes.
			expect(popup.moved()).toBe(true);
		}
	});

	it('the order’s own step goes when its status moved on, and stays when the order could not be read', async () => {
		const packed = () => order({ status: 'processing', allowedNext: [option('packed')] });
		const moved = refusal('order_status_changed', { status: 'packed' });
		const start = async () => {
			const made = await refusedOnce(packed(), moved);
			made.popup.start(packed());
			await vi.waitFor(() => expect(made.popup.reading()).toBe(false));
			made.popup.pickStatus({ value: 'packed' } as never);
			return made;
		};
		const down = await start();
		down.read.mockReturnValue(throwError(() => new Error('down')));
		await down.popup.save();
		expect([down.popup.to(), down.popup.error()]).toEqual(['packed', 'en.ord_changed_unread']);
		const read = await start();
		await read.popup.save();
		expect([read.popup.to(), read.popup.error()]).toEqual([null, 'en.ord_problem_order_status_changed']);
	});

	it('the order’s own step stays after someone else’s save while it is still allowed, and goes once it is not', async () => {
		const first = () => order({ status: 'processing', allowedNext: [option('packed')] });
		for (const [allowed, kept] of [
			[true, 'packed'],
			[false, null],
		] as const) {
			const { popup, read } = await refusedOnce(first(), refusal('stale_revision'));
			popup.start(first());
			await vi.waitFor(() => expect(popup.reading()).toBe(false));
			popup.pickStatus({ value: 'packed' } as never);
			read.mockReturnValue(
				of(order({ status: 'processing', revision: 5, allowedNext: [option('packed', { allowed })] })),
			);
			await popup.save();
			expect([popup.to(), popup.error()]).toEqual([kept, 'en.ships_from_changed']);
		}
	});
});
