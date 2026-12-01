import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OrderDetails, dueSentences, shortMoney } from './details';

const order = signal<unknown>(undefined);
vi.mock('@data-access/queries/order.queries', () => ({
	injectMyOrderQuery: (number: () => unknown) => (number(), { data: order, isError: () => false }),
}));

const line = (over: Record<string, unknown>) => ({
	parentLineId: null,
	role: 'product',
	title: 'Piece',
	details: [],
	quantity: 1,
	unitPrice: 0,
	lineTotal: 0,
	mrp: null,
	imageUrl: null,
	set: null,
	...over,
});

describe('one of my orders (bundle builder brief E05)', () => {
	it('draws the tree and the steps reached', () => {
		order.set({
			orderNumber: 'ST-1',
			status: 'shipped',
			coupon: 500,
			parcels: [],
			orderItems: 0,
			shippedItems: 0,
			deliveredItems: 0,
			lines: [
				line({ lineId: 's', role: 'bundle', set: { heading: 'components', saved: 3500 } }),
				line({ lineId: 's~a', role: 'piece', parentLineId: 's' }),
				line({ lineId: 's~a>f', role: 'free', parentLineId: 's~a', mrp: 799 }),
				line({ lineId: 's~b', role: 'piece', parentLineId: 's' }),
				line({ lineId: 's~x', role: 'extra', parentLineId: 's' }),
				line({ lineId: 'p' }),
			],
		});
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'ST-1' }) } }],
		});
		TestBed.overrideComponent(OrderDetails, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(OrderDetails).componentInstance;
		const lines = page.order()!.lines;
		expect(lines.map((row) => page.depthOf(row))).toEqual([0, 1, 2, 1, 1, 0]);
		expect(page.pieceNumber(lines[3]!)).toBe(2);
		expect(page.childCounts(lines[0]!)).toEqual({ pieces: 2, extras: 1, free: 0 });
		expect(page.itemCount()).toBe(2);
		expect(['placed', 'shipped', 'delivered'].map((s) => page.reached(s as never))).toEqual([true, true, false]);
		expect(page.hasTree()).toBe(true);
		expect(page.saved()).toBe(4799);
		expect(page.telOf('+91 98300 12345')).toBe('+919830012345');
		// OD11: an order in one parcel or none shows no split; a split one has its blocks, places and chip.
		expect([page.blocks(), page.split(), page.where(), page.splitFact()]).toEqual([[], false, {}, null]);
		order.set({
			...(order() as object),
			parcels: [
				{
					number: 'ST-1/P1',
					status: 'shipped',
					courierName: 'DTDC',
					trackingNumber: 'D1',
					trackingUrl: null,
					shippedOn: '2026-11-20',
					deliveredOn: null,
					items: 1,
					pieces: [{ lineId: 'p', quantity: 1 }],
				},
			],
			orderItems: 3,
			shippedItems: 1,
			deliveredItems: 0,
		});
		expect([page.blocks().length, page.split(), page.where()['p'], page.splitFact()?.key]).toEqual([
			2,
			true,
			[{ key: 'my_order_where_in', params: { n: 1 } }],
			'my_order_split_shipped',
		]);
		expect(page.parcelSteps.map((step) => step.status)).toEqual(['shipped', 'out_for_delivery', 'delivered']);
		order.set(undefined);
		expect([page.blocks(), page.split(), page.where(), page.splitFact()]).toEqual([[], false, {}, null]);
	});
});

describe('my order’s Summary: extra delivery, Paid, Still to pay and Pay (delivery charges brief SC4, Q2)', () => {
	const view = (over: Record<string, unknown> = {}) => ({
		orderNumber: 'ST-2611-482190',
		status: 'shipped',
		currency: 'INR',
		total: 10_180,
		lines: [],
		parcels: [{ number: 'ST-2611-482190/P1' }],
		orderItems: 2,
		shippedItems: 1,
		deliveredItems: 0,
		extraDelivery: [{ parcel: 2, amount: 150 }],
		paid: 10_180,
		stillToPay: 150,
		payRequest: { url: 'https://sahatextile.com/pay/abc12', amount: 150, currency: 'INR' },
		...over,
	});
	const render = () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'ST-2611-482190' }) } },
			],
		});
		TestBed.overrideComponent(OrderDetails, { set: { imports: [], template: '' } });
		return TestBed.createComponent(OrderDetails).componentInstance;
	};

	it('writes a sentence’s amount short: whole rupees bare, paise and pounds with two places', () => {
		expect(shortMoney(150, 'INR')).toBe('₹150');
		expect(shortMoney(10_180, 'INR')).toBe('₹10,180');
		expect(shortMoney(150.5, 'INR')).toBe('₹150.50');
		expect(shortMoney(1.42, 'GBP')).toBe('£1.42');
		expect(shortMoney(2, 'GBP')).toBe('£2');
		expect(shortMoney(1.5, 'NOT-A-CODE')).toBe('NOT-A-CODE 1.50');
	});

	it('says the second parcel carries the charge, as drawn, then that the link went by email and SMS', () => {
		expect(dueSentences(view() as never)).toEqual([
			{ key: 'my_order_extra_due_second', params: { amount: '₹150' } },
			{ key: 'my_order_link_sent', params: {} },
		]);
	});

	it('says a £ or $ link went by email only: PayPal sends no SMS (owner, 1 Dec)', () => {
		const dollars = { url: 'https://sahatextile.com/pay/abc12', amount: 13.25, currency: 'USD' };
		expect(dueSentences(view({ extraDelivery: [], payRequest: dollars }) as never)).toEqual([
			{ key: 'my_order_link_sent_email', params: {} },
		]);
	});

	it('speaks of the later parcels for a third parcel, two charges or a third parcel sent, and names no link without one', () => {
		const later = { key: 'my_order_extra_due_later', params: { amount: '₹150' } };
		expect(dueSentences(view({ extraDelivery: [{ parcel: 3, amount: 150 }], payRequest: null }) as never)).toEqual([
			later,
		]);
		expect(
			dueSentences(
				view({
					extraDelivery: [
						{ parcel: 2, amount: 100 },
						{ parcel: 3, amount: 50 },
					],
					payRequest: null,
				}) as never,
			),
		).toEqual([later]);
		expect(dueSentences(view({ parcels: [{}, {}, {}], payRequest: null }) as never)).toEqual([later]);
		expect(dueSentences(view({ extraDelivery: [] }) as never)).toEqual([{ key: 'my_order_link_sent', params: {} }]);
		expect(dueSentences(view({ extraDelivery: [], payRequest: null }) as never)).toEqual([]);
	});

	it('adds the extra delivery to the total, shows Paid and Still to pay while due, and the Pay button’s amount', () => {
		order.set(view());
		const page = render();
		expect(page.total()).toBe(10_330);
		expect(page.balance()).toEqual({ paid: 10_180, due: 150 });
		expect(page.dueNote().map((row) => row.key)).toEqual(['my_order_extra_due_second', 'my_order_link_sent']);
		expect(page.payAmount()).toBe('₹150');
		// Paid up: the line stays in the total; Paid, Still to pay, the sentence and the button go.
		order.set(view({ stillToPay: 0, payRequest: null }));
		expect([page.total(), page.balance(), page.dueNote(), page.payAmount()]).toEqual([10_330, null, [], null]);
		// Nothing paid yet (an order waiting for its first payment): no Paid / Still to pay rows.
		order.set(view({ paid: 0, extraDelivery: [] }));
		expect([page.total(), page.balance(), page.dueNote()]).toEqual([10_180, null, []]);
		order.set(view({ paid: null }));
		expect(page.balance()).toBeNull();
		order.set(undefined);
		expect([page.total(), page.balance(), page.dueNote(), page.payAmount()]).toEqual([0, null, [], null]);
	});

	it('reads an order not loaded yet as empty everywhere, and a line whose parent is missing as one level down', () => {
		order.set(undefined);
		const page = render();
		const orphan = line({ lineId: 'x', role: 'piece', parentLineId: 'gone' }) as never;
		expect([page.reached('placed'), page.hasTree(), page.saved(), page.itemCount(), page.missing()]).toEqual([
			true,
			false,
			0,
			0,
			false,
		]);
		expect([page.depthOf(orphan), page.pieceNumber(orphan), page.childCounts(orphan)]).toEqual([
			1,
			0,
			{ pieces: 0, extras: 0, free: 0 },
		]);
	});
});
