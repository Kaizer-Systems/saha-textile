import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { DateBox } from '@shared/ui/date-box/date-box';

import { OrderStatusPopup } from './order-status-popup';
import en from '../../../../../public/assets/i18n/en.json';

import type { AdminOrderDetail, DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';

/**
 * Shipped on and Delivered on in the pop-ups (date rules, Part 9; Q0): each box starts on today by the API's clock,
 * takes only the days the API names, and Save waits while its day can't be.
 */

const option = (to: string) => ({ to, allowed: true, reason: null, needs: [], warning: null, tells: [] });
const parcel = {
	id: 'p1',
	number: 'ST-2611-688796/P1',
	status: 'shipped',
	courierName: 'DTDC',
	trackingNumber: 'D1',
	trackingUrl: null,
	deliveredOn: null,
};
const order = (status: string, next: string, shipments: unknown[] = []) =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-2611-688796',
			status,
			revision: 4,
			lines: [{ lineId: 'l1', quantity: 1, sku: 'S-1', title: { en: 'Silk saree' }, lineTotalINR: 2_600 }],
		},
		payments: [],
		requests: [],
		shipments,
		allowedNext: [option(next)],
	}) as unknown as AdminOrderDetail;

/** Friday 8 May 2026 in India; the parcel can't have left before Monday 4 May, nor after today. */
const limits = ({ field }: DateBoundsQuery): DateBoundsView => ({
	field,
	meaning: 'event',
	grain: 'day',
	first: { on: '2026-05-04', why: 'before_event', event: field === 'order.shippedOn' ? 'order' : 'shipped' },
	last: { on: '2026-05-08', why: 'after_today' },
	shut: [],
	posts: [],
	asOf: '2026-05-08T04:55:00.000Z',
	today: '2026-05-08',
	horizonMonths: 12,
	staffBackDays: null,
	opensOn: '2026-05-08',
});

/** The pop-up opened by `start`, with the step picked: Update status opens with none. */
async function open(
	detail: AdminOrderDetail,
	start: (popup: OrderStatusPopup) => void,
	{ pick, fail }: { pick?: string; fail?: unknown } = {},
) {
	const asked: DateBoundsQuery[] = [];
	const step = vi.fn((..._args: unknown[]) => (fail ? throwError(() => fail) : of({ id: 'ord_1' })));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderStatusPopup,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{
				provide: OrdersGateway,
				useValue: { detail: () => of(detail), changeStatus: step, moveParcel: step, addParcel: step },
			},
			{ provide: RefundVouchersGateway, useValue: {} },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: () => ['order.update', 'order.ship'] } },
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: DateBoundsQuery) => {
						asked.push(query);
						return of(limits(query));
					},
				},
			},
		],
	});
	const fixture = TestBed.createComponent(OrderStatusPopup);
	const popup = fixture.componentInstance;
	start(popup);
	await vi.waitFor(() => expect(popup.reading()).toBe(false));
	if (pick) popup.pickStatus({ value: pick } as never);
	const settle = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await settle();
	const boxes = () => fixture.debugElement.queryAll(By.directive(DateBox));
	const shown = () => (boxes()[0]?.nativeElement as HTMLElement).querySelector('input')?.value;
	return { popup, asked, step, settle, boxes, shown };
}

describe('the day a parcel left or came, in the pop-ups', () => {
	it('starts Shipped on with the API’s today, and sends the day picked', async () => {
		const detail = order('packed', 'shipped');
		const { popup, asked, step, settle, boxes, shown } = await open(detail, (it) => it.start(detail), {
			pick: 'shipped',
		});
		expect(boxes()).toHaveLength(1);
		expect(asked[0]).toMatchObject({ field: 'order.shippedOn', record: 'ord_1' });
		expect([popup.shippedOn(), shown()]).toEqual(['2026-05-08', 'Fri, 8 May 2026']);
		popup.courierName.set('DTDC');
		popup.trackingNumber.set('D1');
		popup.shippedOn.set('2026-05-06');
		await settle();
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(step.mock.lastCall?.[1]).toMatchObject({ to: 'shipped', shipped: { shippedOn: '2026-05-06' } });
	});

	it('keeps Save off for a day the parcel can’t have left on, and says why under the box', async () => {
		const detail = order('packed', 'shipped');
		const { popup, step, settle, boxes } = await open(detail, (it) => it.start(detail), { pick: 'shipped' });
		popup.courierName.set('DTDC');
		popup.trackingNumber.set('D1');
		for (const [day, why] of [
			['2027-05-08', 'is after today'],
			['2026-05-01', 'is before this order was placed'],
		] as const) {
			popup.shippedOn.set(day);
			await settle();
			expect(popup.canSave()).toBe(false);
			expect((boxes()[0]?.nativeElement as HTMLElement).textContent).toContain(why);
		}
		popup.shippedOn.set('');
		await settle();
		expect(popup.canSave()).toBe(false);
		await popup.save();
		expect(step).not.toHaveBeenCalled();
	});

	it('lets another parcel go only with a day it can have left on', async () => {
		const detail = order('shipped', 'delivered');
		const { popup, step, settle, asked } = await open(detail, (it) => it.startParcel(detail));
		expect(asked[0]).toMatchObject({ field: 'order.shippedOn', record: 'ord_1' });
		popup.courierName.set('DTDC');
		popup.trackingNumber.set('D2');
		popup.shippedOn.set('2026-05-01');
		await settle();
		expect(popup.canSave()).toBe(false);
		popup.shippedOn.set('2026-05-07');
		await settle();
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(step.mock.lastCall?.[1]).toMatchObject({ shipped: { shippedOn: '2026-05-07' } });
	});

	it('asks for the parcel’s own limits when it is marked delivered, by the order or by the parcel', async () => {
		const whole = order('shipped', 'delivered', [parcel]);
		const byOrder = await open(whole, (it) => it.start(whole), { pick: 'delivered' });
		expect(byOrder.asked.at(-1)).toMatchObject({ field: 'order.deliveredOn', record: 'ord_1' });
		expect([byOrder.popup.deliveredOn(), byOrder.popup.canSave()]).toEqual(['2026-05-08', true]);

		const one = await open(whole, (it) => it.startUpdateParcel(whole, whole.shipments[0] as never));
		expect(one.boxes()).toHaveLength(0);
		one.popup.pickParcelTo({ value: 'delivered' } as never);
		await one.settle();
		expect(one.asked.at(-1)).toMatchObject({ field: 'order.deliveredOn', record: 'ord_1', row: 'p1' });
		expect(one.popup.canSave()).toBe(true);
		one.popup.deliveredOn.set('2026-05-02');
		await one.settle();
		expect(one.popup.canSave()).toBe(false);
		one.popup.deliveredOn.set('2026-05-07');
		await one.settle();
		await one.popup.save();
		expect(one.step.mock.lastCall?.[2]).toMatchObject({ to: 'delivered', deliveredOn: '2026-05-07' });
	});

	it('says a day the API refused with the day sent, why, and the days that work', async () => {
		const detail = order('packed', 'shipped');
		const params = {
			field: 'order.shippedOn',
			sent: '2026-05-08',
			why: 'before_event',
			event: 'order',
			boundary: '2026-05-09',
			first: '2026-05-09',
			last: '2026-05-10',
			today: '2026-05-10',
		};
		const fail = {
			error: { error: { issues: [{ code: 'shipped_on_before_order', path: 'shipped.shippedOn', params }] } },
		};
		const { popup } = await open(detail, (it) => it.start(detail), { pick: 'shipped', fail });
		popup.courierName.set('DTDC');
		popup.trackingNumber.set('D1');
		await popup.save();
		expect(popup.error()).toContain('8 May 2026');
		expect(popup.error()).toContain('9 May 2026');
		expect(popup.busy()).toBe(false);
	});
});
