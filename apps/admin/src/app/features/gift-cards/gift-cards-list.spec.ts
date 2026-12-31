import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_KEYS, GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { FILTERS, GiftCardsList } from './gift-cards-list';

import type { AdminGiftCardList, AdminGiftCardRow } from '@saha-textile/contracts';

/** Customers › Gift cards (brief A1): the tiles, the chips, Issue a promotional card and the masked rows. */

const row = (more: Partial<AdminGiftCardRow> = {}): AdminGiftCardRow =>
	({
		id: 'gc1',
		last4: '7Q4R',
		kind: 'sold',
		status: 'active',
		amountINR: 5000,
		leftINR: 2000,
		expiresOn: '2027-01-10',
		nextExpiresOn: null,
		boughtBy: { customerId: 'c1', name: 'Ananya Das' },
		heldBy: { customerId: 'c2', name: 'Priya Sharma' },
		promo: null,
		orderNumber: 'SO/25-26/000077',
		expiringSoon: true,
		...more,
	}) as AdminGiftCardRow;

const list = (more: Partial<AdminGiftCardList['tiles']> = {}): AdminGiftCardList => ({
	tiles: {
		outstandingINR: 482500,
		outstandingCards: 214,
		ledgerINR: 482500,
		expiringINR: 38000,
		expiringCards: 19,
		lapsedThisYearINR: 12400,
		soldThisMonthINR: 126000,
		soldThisMonthCards: 31,
		promotionalThisMonth: 4,
		...more,
	},
	counts: { all: 214, not_added: 27, active: 151, expiring_soon: 19, used_up: 30, expired: 6, blocked: 0 },
	rows: [
		row(),
		row({ id: 'gc2', last4: 'K9TM', heldBy: null, status: 'not_added', expiringSoon: false }),
		row({
			id: 'gc3',
			last4: 'PJ7D',
			kind: 'promotional',
			boughtBy: null,
			promo: { issuedBy: 'u1', issuedByName: 'Owner', reason: 'Puja offer' },
			nextExpiresOn: '2026-12-31',
		} as never),
		row({ id: 'gc4', boughtBy: null }),
	],
	total: 4,
	page: 1,
	pageSize: 25,
});

async function render(
	granted: string[] = ['customer.index', 'gift_card.promo'],
	data: AdminGiftCardList | null = list(),
) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (data) queries.setQueryData(GIFT_CARD_KEYS.list({ filter: 'all', page: 1, pageSize: 25 }), data);
	const result = { result: Promise.resolve<unknown>(null) };
	const modals = { open: vi.fn(() => result) };
	TestBed.configureTestingModule({
		imports: [
			GiftCardsList,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: AuthStore, useValue: { permissions: signal(granted) } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(GiftCardsList);
	fixture.detectChanges();
	await fixture.whenStable();
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		el: fixture.nativeElement as HTMLElement,
		modals,
		result,
		queries,
	};
}

describe('Customers › Gift cards', () => {
	it('shows the four tiles, the chips with counts and the masked rows', async () => {
		const { el, page } = await render();
		expect(FILTERS).toEqual(['all', 'not_added', 'active', 'expiring_soon', 'used_up', 'expired', 'blocked']);
		expect(page.tile(482500)).toBe('₹4,82,500');
		expect(page.money(5000)).toBe('5,000.00');
		expect(page.day('2027-01-10')).toContain('2027');
		expect(page.ledgerLine()).toBe('gc_tile_outstanding_sub');
		expect(el.querySelector('#gc_filter_not_added')?.textContent?.trim()).toBe('gc_filter_not_added 27');
		expect(el.querySelectorAll('#gc_table tbody tr')).toHaveLength(4);
		expect(el.querySelector('#gc_table tbody')?.textContent).toContain('•••• 7Q4R');
		expect(el.querySelector('#gc_issue_promo')).not.toBeNull();
	});

	it('shows both figures when the ledger and the cards are apart, and neither before the list reads', async () => {
		const { page } = await render(undefined, list({ ledgerINR: 480000 }));
		expect(page.ledgerLine()).toBe('gc_tile_outstanding_apart');
		const unread = await render(undefined, list({ ledgerINR: null }));
		expect(unread.page.ledgerLine()).toBe('gc_tile_outstanding_sub');
		const empty = await render(undefined, null);
		expect(empty.page.ledgerLine()).toBe('');
	});

	it('names who bought each card, a promotional one by its reason', async () => {
		const { page } = await render();
		const [sold, , promo, unknown] = list().rows;
		expect(page.boughtBy(sold as AdminGiftCardRow)).toBe('Ananya Das');
		expect(page.boughtBy(promo as AdminGiftCardRow)).toBe('gc_bought_promo');
		expect(page.boughtBy(unknown as AdminGiftCardRow)).toBe('—');
		expect(page.status(sold as AdminGiftCardRow)).toEqual({
			key: 'gc_status_expiring_soon',
			css: 'status-pending',
		});
	});

	it('filters from the first page, and opens a card', async () => {
		const { page } = await render();
		page.page.set(3);
		page.setFilter('blocked');
		expect([page.filter(), page.page()]).toEqual(['blocked', 1]);
		const router = TestBed.inject(Router);
		const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
		page.open(list().rows[0] as AdminGiftCardRow);
		expect(navigate).toHaveBeenCalledWith(['/gift-cards', 'gc1']);
	});

	it('issues a promotional card only with the permission, and reads the list again once one is issued', async () => {
		expect((await render(['customer.index'])).el.querySelector('#gc_issue_promo')).toBeNull();
		const { page, modals, result, queries } = await render();
		const invalidate = vi.spyOn(queries, 'invalidateQueries').mockResolvedValue(undefined);
		await page.issue();
		expect(modals.open).toHaveBeenCalled();
		expect(invalidate).not.toHaveBeenCalled();
		result.result = Promise.reject(new Error('dismissed'));
		await page.issue();
		expect(invalidate).not.toHaveBeenCalled();
		result.result = Promise.resolve({ card: { last4: 'X' } });
		await page.issue();
		expect(invalidate).toHaveBeenCalledWith({ queryKey: GIFT_CARD_KEYS.all });
	});

	it('exports every card of the filter, not only the page in view, codes masked', async () => {
		const { page } = await render();
		const all = [...list().rows, ...Array.from({ length: 136 }, (_, i) => row({ id: `more${i}` }))];
		const read = vi
			.spyOn(TestBed.inject(GiftCardsGateway), 'list')
			.mockImplementation(({ page: n = 1, pageSize = 25 }) =>
				of({ ...list(), rows: all.slice((n - 1) * pageSize, n * pageSize), total: all.length }),
			);
		const source = await page.exportSource();
		expect(read.mock.calls).toEqual([
			[{ filter: 'all', page: 1, pageSize: 100 }],
			[{ filter: 'all', page: 2, pageSize: 100 }],
		]);
		expect(source.rows).toHaveLength(140);
		expect([source.fileName, source.narrowedBy]).toEqual(['gift-cards_all', 'filters']);
		expect(source.header).toHaveLength(8);
		expect(source.rows[0]).toEqual([
			'•••• 7Q4R',
			'gc_kind_sold',
			'Ananya Das',
			'Priya Sharma',
			5000,
			2000,
			'2027-01-10',
			'gc_status_expiring_soon',
		]);
		expect(source.rows[1]?.[3]).toBe('gc_not_added_yet');
		expect(source.rows[2]?.[6]).toBe('2026-12-31');
	});

	it('waits out too many calls', async () => {
		const { page } = await render();
		const read = vi.spyOn(TestBed.inject(GiftCardsGateway), 'list').mockImplementation(
			refusedOnce(
				({ page: n }) => n === 2,
				({ page: n }) => of({ ...list(), rows: [row({ id: `gc_${n}` })], total: 2 }),
			),
		);
		expect((await page.exportSource()).rows).toHaveLength(2);
		expect(read.mock.calls.map(([query]) => query.page)).toEqual([1, 2, 2]);
	});
});
