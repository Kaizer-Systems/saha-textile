import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OrdersGateway, type WalletOwnerRef } from '@core/orders/orders.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';

import { CustomerMoneyHeld } from './customer-money-held';

import type { MoneyHeldRow } from '@saha-textile/contracts';

/** Order to Invoice round 4 (pictures 29, 31): "Held: ₹…" on the customer's and a business account's page. */

const h = vi.hoisted(() => ({ opened: [] as unknown[], result: true as boolean | Error }));
const data = signal<MoneyHeldRow[] | undefined>(undefined);
const asked: Array<() => WalletOwnerRef | null> = [];
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectMoneyHeldQuery: (owner: () => WalletOwnerRef | null) => (asked.push(owner), { data }),
}));
vi.mock('@features/order/details/order-money-held', () => ({
	openGiveBack: vi.fn(async (_modals: unknown, detail: unknown, way: unknown) => {
		h.opened.push([detail, way]);
		if (h.result instanceof Error) throw h.result;
		return h.result;
	}),
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const row = (over: Partial<MoneyHeldRow> = {}): MoneyHeldRow => ({
	orderId: 'ord_1',
	orderNumber: 'ST-2612-257560',
	buyerName: 'Ananya Sen',
	amountINR: 2_100,
	since: '2026-12-22T00:52:00.000Z',
	usedOn: [],
	pieces: [{ title: 'Cream Kalamkari Print Saree', quantity: 1, reason: 'damaged', comment: 'Tear near border' }],
	via: 'upi',
	...over,
});

function card(permissions: string[] = ['order.index', 'refund.action']) {
	const navigate = vi.fn(() => Promise.resolve(true));
	const invalidate = vi.fn(() => Promise.resolve());
	const detail = vi.fn((id: string) => of({ order: { id } }));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbModal, useValue: {} },
			{ provide: Router, useValue: { navigate } },
			{ provide: OrdersGateway, useValue: { detail } },
			{ provide: QueryClient, useValue: { invalidateQueries: invalidate } },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	TestBed.overrideComponent(CustomerMoneyHeld, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CustomerMoneyHeld);
	return { fixture, c: fixture.componentInstance, navigate, invalidate, detail };
}

describe('"Held: ₹…" on a customer’s or business account’s page (round 4)', () => {
	it('reads the owner’s rows, totals them, and names the customer by first name or the business by its name', () => {
		const { fixture, c } = card();
		fixture.componentRef.setInput('owner', { kind: 'customer', id: 'cus_1' });
		expect(asked.at(-1)?.()).toEqual({ kind: 'customer', id: 'cus_1' });
		data.set(undefined);
		expect([c.rows(), c.total(), c.who()]).toEqual([[], 0, '']);
		data.set([row(), row({ orderId: 'ord_2', amountINR: 300.1 })]);
		expect([c.rows().length, c.total(), c.who()]).toEqual([2, 2_400.1, 'Ananya']);
		fixture.componentRef.setInput('name', 'Nandini Boutique');
		expect(c.who()).toBe('Nandini Boutique');
		expect([c.inr(2_100), c.day('2026-12-22T00:52:00.000Z')]).toEqual([
			'₹2,100',
			shortDate('2026-12-22T00:52:00.000Z'),
		]);
	});

	it('words what was used on another order around its number, which becomes a link', () => {
		const { c } = card();
		const used = {
			orderId: 'ord_2',
			orderNumber: 'ST-2612-204417',
			amountINR: 1_800,
			at: '2026-12-11T10:00:00.000Z',
		};
		// The test words: the key and its values in order (amount, order number, day).
		expect(c.usedWords(used)).toEqual({
			before: 'mhc_used(₹1,800|',
			after: `|${shortDate('2026-12-11T10:00:00.000Z')})`,
		});
		const t2 = TestBed.inject(TranslocoService) as unknown as { translate: (k: string) => string };
		t2.translate = () => 'no number here';
		expect(c.usedWords(used)).toEqual({ before: 'no number here ', after: '' });
	});

	it('names the refund by how the buyer paid', () => {
		const { c } = card();
		expect(c.refundName(row())).toBe('mh_refund_own(ord_via_upi)');
		expect(c.refundName(row({ via: null }))).toBe('mh_refund_own(mi_how_they_paid)');
	});

	it('shows the icons to those who may give money back, and + only to those who may also make orders (Q1)', () => {
		expect([card().c.canGiveBack(), card().c.canUseForAnother()]).toEqual([true, false]);
		const all = card(['order.index', 'refund.action', 'order.create']).c;
		expect([all.canGiveBack(), all.canUseForAnother()]).toEqual([true, true]);
		const view = card(['order.create']).c;
		expect([view.canGiveBack(), view.canUseForAnother()]).toEqual([false, false]);
	});

	it('opens the order’s "Give back" pop-up on the way pressed, then reads the pages again', async () => {
		const { c, invalidate, detail } = card();
		h.opened.length = 0;
		h.result = true;
		const going = c.giveBack(row(), 'wallet');
		expect(c.busy()).toBe('ord_1');
		await going;
		expect(detail).toHaveBeenCalledWith('ord_1');
		expect(h.opened).toEqual([[{ order: { id: 'ord_1' } }, 'wallet']]);
		expect(invalidate).toHaveBeenCalledTimes(2);
		expect(c.busy()).toBe('');
		// Closed without giving anything back: nothing to read again.
		h.result = false;
		await c.giveBack(row(), 'own');
		expect(invalidate).toHaveBeenCalledTimes(2);
		// A failure still frees the icons.
		h.result = new Error('offline');
		await expect(c.giveBack(row(), 'bank_transfer')).rejects.toThrow('offline');
		expect(c.busy()).toBe('');
	});

	it('+ opens Create order for the same buyer with the held money counted (picture 4)', () => {
		const { c, navigate } = card();
		c.useForAnother(row());
		expect(navigate).toHaveBeenCalledWith(['/order/create'], { queryParams: { heldFrom: 'ord_1' } });
	});
});
