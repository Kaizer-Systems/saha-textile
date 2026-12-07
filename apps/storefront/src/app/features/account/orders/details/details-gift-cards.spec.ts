import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';

import { OrderDetails } from './details';

const order = signal<unknown>(undefined);
vi.mock('@data-access/queries/order.queries', () => ({
	injectMyOrderQuery: () => ({ data: order, isError: () => false }),
}));

describe('one of my orders: its gift cards (brief "Gift cards")', () => {
	it('lists what the gift card balance paid, what came back and the cards bought', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'ST-1' }) } },
				{ provide: ACTIVE_LOCALE, useValue: 'en' },
			],
		});
		TestBed.overrideComponent(OrderDetails, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(OrderDetails).componentInstance;
		expect(page.gift()).toEqual({ paid: [], back: [], bought: [] });
		order.set({
			currency: 'INR',
			lines: [],
			parcels: [],
			giftCardPaid: [{ amountINR: 3000, last4s: ['7Q4R'] }],
			giftCardBack: [{ amountINR: 1200, until: '2027-04-05' }],
			giftCards: [
				{
					designName: 'Durga Puja',
					amount: 5000,
					recipientName: 'Riya',
					delivery: 'send',
					sendAt: '2026-10-21T02:30:00.000Z',
					refunded: false,
				},
			],
		});
		expect(page.gift()).toEqual({
			paid: [{ amount: '₹3,000', cards: '7Q4R' }],
			back: [{ amount: '₹1,200', day: '5 Apr 2027' }],
			bought: [
				{
					key: 'gc_bag_line_date',
					params: { amount: '₹5,000', name: 'Riya', when: '21 Oct', design: 'Durga Puja' },
					refunded: false,
				},
			],
		});
	});
});
