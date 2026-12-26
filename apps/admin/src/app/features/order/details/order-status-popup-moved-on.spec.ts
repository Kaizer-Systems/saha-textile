import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';

import { OrderStatusPopup, parcelPill } from './order-status-popup';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/**
 * Update status when the order is no longer as the page had it (owner, 23 Dec 2026): the pop-up reads it again as it
 * opens and after a refusal that says it moved on, and greys each step that can't be taken with its reason beneath.
 */

const words = {
	ord_status_packed: 'Packed',
	ord_status_shipped: 'Shipped',
	ord_status_out_for_delivery: 'Out for delivery',
	ord_problem_order_status_changed: 'This order moved to {{status}} in the meantime.',
	ord_problem_parcel_status_changed: 'This parcel moved to {{status}} in the meantime.',
	ord_problem_status_step_not_allowed: 'You don’t have the permission for this step.',
	ord_block_taxInvoicesOff: 'Switch on Tax invoices in Settings › Features',
	ord_block_taxInvoicesOff_ask: 'Ask an Administrator to switch them on',
	ord_block_cancelNeedsCreditNote: 'The tax invoice is made',
	ord_block_ewayBillMissing: 'No e-way bill yet',
	ord_cancel_credit_note_button: 'Cancel with a credit note',
	ships_from_changed: 'The order changed meanwhile, so it was read again.',
	save: 'Save',
};
const step = (to: string, patch: Record<string, unknown> = {}) => ({
	to,
	allowed: true,
	reason: null,
	needs: [],
	warning: null,
	tells: [],
	...patch,
});
const order = (allowedNext: unknown[], patch: { status?: string; revision?: number; shipments?: unknown[] } = {}) =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-2612-000071',
			status: patch.status ?? 'processing',
			revision: patch.revision ?? 4,
			lines: [{ quantity: 1 }],
		},
		payments: [],
		requests: [],
		shipments: patch.shipments ?? [],
		allowedNext,
	}) as unknown as AdminOrderDetail;
const refusal = (code: string, params?: Record<string, unknown>) => ({ error: { issues: [{ code, params }] } });
const settled = () => new Promise<void>((done) => setTimeout(done));

/** The pop-up; `reads` answers each reading of the order in turn, the last one for good; 'down' is no answer at all. */
function setup(
	reads: ReadonlyArray<AdminOrderDetail | 'down'>,
	{ fail, held = ['order.update', 'order.ship', 'refund.action'] }: { fail?: unknown; held?: string[] } = {},
) {
	let read = 0;
	const answer = () => (fail ? throwError(() => fail) : of({ id: 'ord_1' }));
	const orders = {
		detail: vi.fn((_id: string) => {
			const now = reads[Math.min(read++, reads.length - 1)];
			return now === 'down' ? throwError(() => new Error('offline')) : of(now);
		}),
		changeStatus: vi.fn((..._args: unknown[]) => answer()),
		moveParcel: vi.fn((..._args: unknown[]) => answer()),
	};
	const cancelAndRefund = vi.fn((..._args: unknown[]) => of([]));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: RefundVouchersGateway, useValue: { cancelAndRefund } },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: () => held } },
		],
	});
	TestBed.overrideComponent(OrderStatusPopup, { set: { imports: [], template: '' } });
	const popup = TestBed.createComponent(OrderStatusPopup).componentInstance;
	return { popup, orders, cancelAndRefund };
}
const pick = (popup: OrderStatusPopup, value: string) => popup.pickStatus({ value } as never);
/** The dropdown's rows: the step, whether it is greyed, and its small second line. */
const rows = (popup: OrderStatusPopup) =>
	popup.statusData().map((row) => {
		const { value, disabled, data } = row as { value: string; disabled: boolean; data: { note: string | null } };
		return [value, disabled, data.note];
	});

describe('The order read again as Update status opens', () => {
	it('shows the steps it has now, and notes that it moved on since the page read it', async () => {
		const { popup, orders } = setup([order([step('delivered')], { status: 'shipped', revision: 6 })]);
		popup.start(order([step('packed')]));
		expect([popup.reading(), rows(popup).map(([to]) => to)]).toEqual([true, ['packed']]);
		await settled();
		expect(orders.detail).toHaveBeenCalledWith('ord_1');
		expect([popup.reading(), popup.moved(), rows(popup).map(([to]) => to)]).toEqual([false, true, ['delivered']]);
	});

	it('keeps the page’s own steps when it can’t be read, and nothing is noted as changed', async () => {
		const { popup } = setup(['down']);
		popup.start(order([step('packed')]));
		await settled();
		pick(popup, 'packed');
		expect([popup.reading(), popup.moved(), popup.canSave()]).toEqual([false, false, true]);
	});
});

describe('A step refused because the order moved on', () => {
	it('names the status it has now, shows its steps anew and drops the pick', async () => {
		const { popup, orders } = setup(
			[order([step('packed')]), order([step('packed'), step('shipped')], { status: 'packed', revision: 5 })],
			{ fail: refusal('order_status_changed', { status: 'packed' }) },
		);
		popup.start(order([step('packed')]));
		await settled();
		pick(popup, 'packed');
		await popup.save();
		expect(orders.changeStatus.mock.calls[0]?.[1]).toMatchObject({ to: 'packed', from: 'processing', revision: 4 });
		expect(popup.error()).toBe('This order moved to Packed in the meantime.');
		// Even a step still offered is picked afresh.
		expect([popup.to(), popup.moved(), popup.busy()]).toEqual([null, true, false]);
		expect(rows(popup).map(([to]) => to)).toEqual(['packed', 'shipped']);
	});

	it('keeps the pick when only something else on the order was saved, and drops one no longer to be had', async () => {
		const first = order([step('packed')]);
		for (const [now, kept] of [
			[order([step('packed')], { revision: 5 }), 'packed'],
			[order([step('packed', { allowed: false, reason: 'addInvoiceAddressFirst' })], { revision: 5 }), null],
			[order([step('shipped')], { revision: 5 }), null],
		] as const) {
			const { popup } = setup([first, now], { fail: refusal('stale_revision') });
			popup.start(first);
			await settled();
			pick(popup, 'packed');
			await popup.save();
			expect(popup.error()).toBe('The order changed meanwhile, so it was read again.');
			expect([popup.to(), popup.detail()?.order.revision]).toEqual([kept, 5]);
		}
	});

	it('names the status a parcel has now and shows that parcel’s own next steps', async () => {
		const parcel = (status: string) => ({
			id: 'p1',
			number: 'ST-2612-000071/P1',
			status,
			deliveredOn: null,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			trackingUrl: null,
		});
		const { popup, orders } = setup(
			[
				order([], { shipments: [parcel('shipped')] }),
				order([], { shipments: [parcel('out_for_delivery')], revision: 5 }),
			],
			{ fail: refusal('parcel_status_changed', { status: 'out_for_delivery' }) },
		);
		popup.startUpdateParcel(order([], { shipments: [parcel('shipped')] }), parcel('shipped') as never);
		await settled();
		popup.pickParcelTo({ value: 'out_for_delivery' } as never);
		await popup.save();
		expect(orders.moveParcel.mock.calls[0]?.[2]).toMatchObject({ to: 'out_for_delivery', from: 'shipped' });
		expect(popup.error()).toBe('This parcel moved to Out for delivery in the meantime.');
		expect([popup.parcelTo(), popup.parcelOptions().map((o) => o.to)]).toEqual([null, ['delivered']]);
	});
});

describe('Why a step is greyed', () => {
	it('says the person lacks the permission it asks, and never takes it', async () => {
		const own = order([
			step('shipped', { permission: 'order.ship' }),
			step('packed', { permission: 'order.update' }),
		]);
		const { popup } = setup([own], { held: ['order.update'] });
		popup.start(own);
		await settled();
		expect(rows(popup)).toEqual([
			['shipped', true, 'You don’t have the permission for this step.'],
			['packed', false, null],
		]);
		pick(popup, 'shipped');
		expect(popup.to()).toBeNull();
	});

	it('sends whoever may change Features there when tax invoices are off, and anyone else to an Administrator', async () => {
		const off = order([step('shipped', { allowed: false, reason: 'taxInvoicesOff' })]);
		for (const [held, note] of [
			[['order.ship', 'setting.index', 'company.edit'], 'Switch on Tax invoices in Settings › Features'],
			[['order.ship', 'setting.index'], 'Ask an Administrator to switch them on'],
		] as const) {
			const { popup } = setup([off], { held: [...held] });
			popup.start(off);
			await settled();
			expect(rows(popup)).toEqual([['shipped', true, note]]);
		}
	});

	it('leaves a step with only a warning open, with the warning beneath it', async () => {
		const warned = order([step('shipped', { warning: 'ewayBillMissing' })]);
		const { popup } = setup([warned]);
		popup.start(warned);
		await settled();
		expect(rows(popup)).toEqual([['shipped', false, 'No e-way bill yet']]);
		pick(popup, 'shipped');
		expect(popup.to()).toBe('shipped');
	});
});

describe('Cancelling an order whose tax invoice is made (OS-04)', () => {
	const invoiced = order([step('cancelled', { allowed: false, reason: 'cancelNeedsCreditNote' })]);

	it('goes through Cancel and refund, which makes the credit note, even with nothing paid', async () => {
		const { popup, orders, cancelAndRefund } = setup([invoiced]);
		popup.start(invoiced);
		await settled();
		expect(rows(popup)).toEqual([['cancelled', false, 'The tax invoice is made']]);
		pick(popup, 'cancelled');
		expect([popup.viaCreditNote(), popup.cancelView()?.button]).toEqual([true, 'Cancel with a credit note']);
		await popup.save();
		expect(cancelAndRefund.mock.calls[0]?.[1]).toMatchObject({ from: 'processing', revision: 4 });
		expect(orders.changeStatus).not.toHaveBeenCalled();
	});

	it('is greyed for a person who may not give money back', async () => {
		const { popup } = setup([invoiced], { held: ['order.update', 'order.cancel'] });
		popup.start(invoiced);
		await settled();
		expect(rows(popup)).toEqual([['cancelled', true, 'You don’t have the permission for this step.']]);
	});
});

describe('A parcel’s words', () => {
	it('wears Delivered’s pill once delivered, Cancelled’s when it came back or was lost, and Shipped’s on its way', () => {
		const pill = (status: string | null, deliveredOn: string | null = null) =>
			parcelPill({ status, deliveredOn } as never);
		expect([
			pill('delivered'),
			pill(null, '2026-12-20'),
			pill('returned'),
			pill('lost'),
			pill('shipped'),
			pill('out_for_delivery'),
			pill(null),
		]).toEqual(['delivered', 'delivered', 'cancelled', 'cancelled', 'completed', 'completed', 'completed']);
	});

	it('reads Save before a parcel is shown', () => {
		expect(setup([]).popup.parcelButton()).toBe('Save');
	});
});
