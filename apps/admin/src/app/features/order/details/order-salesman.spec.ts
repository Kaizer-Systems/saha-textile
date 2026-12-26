import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { COMMISSION_KEY, CommissionGateway } from '@core/commission/commission.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ORDERS_KEY } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderSalesmanCard } from './order-salesman';

import type { CounterSalesman, Order } from '@saha-textile/contracts';

/** The order page's Salesman card (Salesman and commission brief, S13): who sold a counter bill, and changing it. */

const mita = { employeeId: 'emp_2', name: 'Mita Pal', code: 'E015', designation: 'Sales' } as CounterSalesman;
const bill = (patch: Record<string, unknown> = {}) =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-000001',
		channel: 'counter',
		shipsFromLocationId: 'loc_shop',
		salesman: { employeeId: 'emp_1', name: 'Ratan Das', code: 'E009', commissionOn: true },
		...patch,
	}) as unknown as Order;

function card(order: Order = bill(), permissions: string[] = ['order.edit']) {
	const close = vi.fn();
	const open = vi.fn(() => ({ close }));
	const changeSalesman = vi.fn((..._args: [string, unknown]) => of({ ok: true }) as unknown);
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queryClient = new QueryClient();
	const invalidated = vi.spyOn(queryClient, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderSalesmanCard,
			TranslocoTestingModule.forRoot({
				langs: { en: { ord_salesman_changed: 'Sold by {{name}} now' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideTanStackQuery(queryClient),
			{ provide: NgbModal, useValue: { open } },
			{ provide: CommissionGateway, useValue: { changeSalesman } },
			{ provide: CounterGateway, useValue: { salesmen: () => of([mita]), commission: () => of(null) } },
			{
				provide: LocationsGateway,
				useValue: { chip: () => of({ current: null, choices: [], lookOnly: [], maySeeAll: true }) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	const fixture = TestBed.createComponent(OrderSalesmanCard);
	fixture.componentRef.setInput('order', order);
	fixture.detectChanges();
	const host = fixture.nativeElement as HTMLElement;
	return {
		c: fixture.componentInstance,
		fixture,
		open,
		close,
		changeSalesman,
		notifier,
		invalidated,
		text: () => (host.textContent ?? '').replace(/\s+/g, ' ').trim(),
		change: () => host.querySelector<HTMLButtonElement>('#order_salesman_change'),
	};
}

describe('the Salesman card', () => {
	it('names who sold a counter bill and whether commission was worked out, and is not there for other orders', () => {
		const { text, change } = card();
		expect(text()).toContain('Ratan Das · E009');
		expect(text()).toContain('ord_salesman_commission_on');
		expect(change()).not.toBeNull();
		expect(card(bill({ salesman: null })).text()).toContain('ord_salesman_not_kept');
		expect(card(bill({ channel: 'web' })).text()).toBe('');
	});

	it('offers Change to a person who may edit orders, on a bill whose shop is known', () => {
		expect(card(bill(), ['order.index']).change()).toBeNull();
		expect(card(bill({ shipsFromLocationId: null })).change()).toBeNull();
	});

	it('opens empty, and waits for another person and a reason of three letters', () => {
		const { c, change, open } = card();
		c.picked.set(mita);
		c.reason.set('left over');
		change()?.click();
		expect(open).toHaveBeenCalledWith(expect.anything(), { centered: true });
		expect([c.picked(), c.reason(), c.ready()]).toEqual([null, '', false]);
		c.picked.set({ ...mita, employeeId: 'emp_1' });
		c.reason.set('Wrong name');
		expect(c.ready()).toBe(false);
		c.picked.set(mita);
		c.reason.set(' ab ');
		expect(c.ready()).toBe(false);
		c.reason.set('abc');
		expect(c.ready()).toBe(true);
	});

	it('saves the change with its reason, reads the order and the commission again, and closes', async () => {
		const { c, change, changeSalesman, notifier, close, invalidated } = card();
		change()?.click();
		c.picked.set(mita);
		await c.change();
		expect(changeSalesman).not.toHaveBeenCalled();
		c.reason.set(' Mita made this sale ');
		await c.change();
		expect(changeSalesman).toHaveBeenCalledExactlyOnceWith('ord_1', {
			employeeId: 'emp_2',
			reason: 'Mita made this sale',
		});
		expect(invalidated.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([ORDERS_KEY, COMMISSION_KEY]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('Sold by Mita Pal now');
		expect(close).toHaveBeenCalledTimes(1);
		expect(c.saving()).toBe(false);
	});

	it('keeps the pop-up open and says why when the change is refused', async () => {
		const { c, changeSalesman, notifier, close } = card();
		c.picked.set(mita);
		c.reason.set('Wrong name');
		changeSalesman.mockReturnValueOnce(throwError(() => new Error('down')));
		await c.change();
		expect(notifier.showError).toHaveBeenCalledTimes(1);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect([close.mock.calls.length, c.saving()]).toEqual([0, false]);
	});
});
