import { CurrencyPipe } from '@angular/common';
import { NO_ERRORS_SCHEMA, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffersGateway } from '@core/consent/offers.gateway';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { SettingStore } from '@core/state/setting.store';

import { AccountGiftCards, entriesIn } from './gift-cards/account-gift-cards';
import { Notification } from './notification/notification';
import { OrderDetails } from './orders/details/details';
import { OrderCard } from './orders/order-card/order-card';
import { Orders } from './orders/orders';
import { Point } from './point/point';
import { Refund } from './refund/refund';

import type { GiftCardEntry } from '@saha-textile/contracts';

/**
 * An account page writes the day in India, whatever zone the buyer's computer (or the server that draws the page) is
 * set to: an order placed at 01:30 on 1 April is that day's order, though the clock of the world (UTC) still says
 * 31 March. Every case holds in any zone; CI's computers stand in UTC.
 */
const NIGHT = '2027-03-31T20:00:00.000Z';

const answers = vi.hoisted(() => ({
	orders: null as unknown,
	order: null as unknown,
	rows: null as unknown,
	cards: null as unknown,
}));
vi.mock('@data-access/queries/order.queries', () => ({
	injectMyOrdersQuery: () => ({ data: () => answers.orders }),
	injectMyOrderQuery: () => ({ data: () => answers.order, isError: () => false }),
}));
vi.mock('@data-access/queries/point.queries', () => ({
	injectPointTransactionsQuery: () => ({ data: () => answers.rows }),
}));
vi.mock('@data-access/queries/refund.queries', () => ({ injectRefundsQuery: () => ({ data: () => answers.rows }) }));
vi.mock('@data-access/queries/notification.queries', () => ({
	injectNotificationsQuery: () => ({ data: () => answers.rows }),
}));
vi.mock('@core/gift-cards/gift-cards.gateway', async (original) => ({
	...(await original<typeof import('@core/gift-cards/gift-cards.gateway')>()),
	injectMyGiftCardsQuery: () => ({ data: () => answers.cards, isError: () => false }),
	injectGiftCardStatementQuery: () => ({ data: () => answers.rows, isPending: () => false }),
}));

afterEach(() => vi.restoreAllMocks());

const WORDS = {
	my_order_placed_on: 'Placed {{date}}',
	my_orders_since: 'since {{date}}',
	my_order_left_went_on: 'went on {{date}}',
	my_order_left_back_wallet: 'back on {{date}}',
};

/** The page's own template with the date pipe and the words; the pieces it is made of are left out. */
function text<T>(
	page: Type<T>,
	prepare: (component: T) => void = () => undefined,
	inputs: Record<string, unknown> = {},
) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			CurrencyPipe,
			{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'ST-1' }) } },
			{ provide: ACTIVE_LOCALE, useValue: 'en' },
			{ provide: GiftCardsGateway, useValue: {} },
			{ provide: OffersGateway, useValue: {} },
			{ provide: QueryClient, useValue: {} },
			{ provide: SettingStore, useValue: { setting: signal(null), selectedCurrency: signal(null) } },
		],
	});
	TestBed.overrideComponent(page, { set: { schemas: [NO_ERRORS_SCHEMA] } });
	const fixture = TestBed.createComponent(page);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	prepare(fixture.componentInstance);
	fixture.detectChanges();
	return (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
}

const summary = {
	orderNumber: 'ST-1',
	placedAt: NIGHT,
	statusAt: NIGHT,
	status: 'processing',
	currency: 'INR',
	total: 100,
	sets: 0,
	products: 1,
	pieces: 1,
	freeItems: 0,
	firstTitle: 'Saree',
	firstImageUrl: null,
	thumbs: [],
	split: null,
	replacedByOrder: null,
	remadeInRupees: false,
};

describe('the day an account page writes', () => {
	it('is India’s on the list of orders, the phone’s order card and an order’s own page', () => {
		answers.orders = { items: [summary], total: 1, page: 1, pageSize: 10 };
		expect(text(Orders)).toContain('1 Apr 2027');
		const card = text(OrderCard, undefined, { order: summary });
		expect(card).toContain('1 Apr 2027');
		expect(card).toContain('since 1 Apr');
		answers.order = {
			...summary,
			lines: [],
			parcels: [],
			orderItems: 0,
			shippedItems: 0,
			deliveredItems: 0,
			extraDelivery: [],
			goods: 100,
			shipping: 0,
			paid: 100,
			stillToPay: 0,
			notSent: {
				amount: 50,
				held: 0,
				replacedBy: [],
				usedOn: [{ orderNumber: 'ST-2', amount: 20, at: NIGHT }],
				givenBack: [{ how: 'wallet', amount: 30, at: NIGHT }],
			},
			invoicedINR: 50,
		};
		const order = text(OrderDetails);
		for (const words of ['Placed 1 Apr 2027', 'went on 1 Apr', 'back on 1 Apr']) expect(order).toContain(words);
	});

	it('is India’s on the gift card statement, whose year turns at midnight there', () => {
		const at = (time: string) =>
			({ id: time, kind: 'added', party: null, amountINR: 1, at: time }) as GiftCardEntry;
		answers.rows = { entries: [at(NIGHT)] };
		answers.cards = { balanceINR: 1, nextExpiry: null, lots: [], cards: [], walletINR: 0 };
		expect(text(AccountGiftCards, (page) => (page.tab.set('statement'), page.period.set('all')))).toContain(
			'1 Apr 2027',
		);
		const [before, after] = [at('2026-12-31T18:29:59.000Z'), at('2026-12-31T18:30:00.000Z')];
		expect(entriesIn([before, after], 'year', new Date('2026-12-31T20:00:00.000Z'))).toEqual([after]);
		expect(entriesIn([before, after], 'year', new Date('2026-12-31T18:00:00.000Z'))).toEqual([before]);
	});

	it('is India’s on points, refunds and notifications', () => {
		answers.rows = {
			transactions: { data: [{ created_at: NIGHT }] },
			data: [{ created_at: NIGHT, order: { order_number: 1 } }],
		};
		expect(text(Point)).toContain('01 Apr 2027');
		expect(text(Refund)).toContain('01 Apr 2027');
		answers.rows = [{ created_at: NIGHT, data: { message: 'Hello' } }];
		expect(text(Notification)).toContain('01 Apr 2027');
	});
});
