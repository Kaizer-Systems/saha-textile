import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderSend } from './order-send';
import { OrderSending } from './order-sending';

import type { PurchaseOrder } from '@saha-textile/contracts';

/** The window an order is sent from: one order from its page, or several that go out again with new details. */
const order = (id: string) => ({ id, number: `PO/${id}`, supplierId: `sup_${id}` }) as PurchaseOrder;
const gateway = { order: vi.fn(), supplier: vi.fn() };
const window = { start: vi.fn() };
const modals = { open: vi.fn() };
const notifier = { showError: vi.fn() };
const queries = { invalidateQueries: vi.fn() };
let sending: OrderSending;

beforeEach(() => {
	vi.clearAllMocks();
	gateway.order.mockImplementation((id: string) => of(order(id)));
	gateway.supplier.mockImplementation((id: string) => of({ email: `${id}@tant.test` }));
	modals.open.mockImplementation(() => ({ componentInstance: window, result: Promise.resolve(order('sent')) }));
	TestBed.configureTestingModule({
		providers: [
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: QueryClient, useValue: queries },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		],
	});
	sending = TestBed.inject(OrderSending);
});

describe('sending an order', () => {
	it('opens with the supplier’s address, and gives back the order as sent', async () => {
		expect(await sending.send(order('1'))).toEqual(order('sent'));
		expect(modals.open).toHaveBeenCalledWith(OrderSend, expect.objectContaining({ size: 'lg' }));
		expect(window.start).toHaveBeenCalledWith(order('1'), 'sup_1@tant.test');
	});

	it('leaves the address to be typed when the supplier can’t be read, and gives nothing back when it is left', async () => {
		gateway.supplier.mockReturnValueOnce(throwError(() => new Error('offline')));
		modals.open.mockReturnValueOnce({ componentInstance: window, result: Promise.reject('left') });
		expect(await sending.send(order('1'))).toBeNull();
		expect(window.start).toHaveBeenCalledWith(order('1'), null);
	});
});

describe('orders that go out again', () => {
	it('opens one window after the other, and goes on past an order it can’t read', async () => {
		gateway.order.mockReturnValueOnce(throwError(() => new Error('offline')));
		await sending.again(['1', '2', '3']);
		expect(window.start.mock.calls.map(([sent]) => (sent as PurchaseOrder).id)).toEqual(['2', '3']);
		expect(notifier.showError).toHaveBeenCalledTimes(1);
		expect(queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: PURCHASING_KEYS.orders });
	});

	it('does nothing when none was ticked', async () => {
		await sending.again([]);
		expect([modals.open.mock.calls.length, queries.invalidateQueries.mock.calls.length]).toEqual([0, 0]);
	});
});
