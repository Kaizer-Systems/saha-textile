import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_KEYS, GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';

import { GIFT_CARD_TABS, GiftCardTabs } from './gift-card-tabs';

import type { AdminGiftCardDesigns } from '@saha-textile/contracts';

/**
 * Products › Gift card with real tabs (gift card face brief, owner's choice 11 Dec 2026): each tab at its own address
 * inside the page, the tabs a person may not open hidden, and the bare address on the first they may.
 */

@Component({ selector: 'app-tab-body', template: 'tab body' })
class TabBody {}

const designs = {
	occasions: [{ id: 'o1' }, { id: 'o2' }],
	designs: [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }],
	sold: {},
} as unknown as AdminGiftCardDesigns;

async function open(url: string, granted: string[], withData = true, answers = true) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (withData) queries.setQueryData(GIFT_CARD_KEYS.designs, designs);
	TestBed.configureTestingModule({
		imports: [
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
			provideRouter([
				{
					path: 'product/gift-card',
					component: GiftCardTabs,
					children: [
						{ path: 'occasions', component: TabBody },
						{ path: 'amounts', component: TabBody },
						{ path: 'sold', component: TabBody },
					],
				},
			]),
			{ provide: AuthStore, useValue: { permissions: signal(granted) } },
			{ provide: GiftCardsGateway, useValue: { listDesigns: vi.fn(() => (answers ? of(designs) : NEVER)) } },
		],
	});
	const harness = await RouterTestingHarness.create();
	const tabs = await harness.navigateByUrl(url, GiftCardTabs);
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		harness.detectChanges();
	}
	return { harness, tabs, router: TestBed.inject(Router), el: harness.routeNativeElement as HTMLElement };
}

describe('Products › Gift card’s real tabs', () => {
	it('lists the three tabs in order, each with the permission that opens it', () => {
		expect(GIFT_CARD_TABS.map((tab) => [tab.path, tab.permission])).toEqual([
			['occasions', 'product.index'],
			['amounts', 'setting.index'],
			['sold', 'customer.index'],
		]);
	});

	it('shows every tab to someone who may open them all, the first with its counts, and stays on the tab opened', async () => {
		const { tabs, router, el } = await open('/product/gift-card/sold', [
			'product.index',
			'setting.index',
			'customer.index',
		]);
		expect(tabs.tabs().map((tab) => tab.path)).toEqual(['occasions', 'amounts', 'sold']);
		expect([tabs.occasionCount(), tabs.designCount()]).toEqual([2, 3]);
		expect(router.url).toBe('/product/gift-card/sold');
		expect(el.querySelector('#gh_tab_sold')?.classList.contains('active')).toBe(true);
		expect(el.textContent).toContain('tab body');
	});

	it('hides the tabs a person may not open and sends them from one of those to the first they may', async () => {
		const { tabs, router } = await open('/product/gift-card/sold', ['setting.index']);
		expect(tabs.tabs().map((tab) => tab.path)).toEqual(['amounts']);
		expect(router.url).toBe('/product/gift-card/amounts');
	});

	it('opens the bare address on the first tab, and counts the designs once read', async () => {
		const { tabs, router } = await open('/product/gift-card', ['product.index', 'customer.index'], false);
		expect(router.url).toBe('/product/gift-card/occasions');
		expect(tabs.tabs().map((tab) => tab.path)).toEqual(['occasions', 'sold']);
		expect(tabs.designCount()).toBe(3);
	});

	it('leaves the address alone for someone who may open none of the tabs, counting nothing unread', async () => {
		const { tabs, router } = await open('/product/gift-card/amounts', [], false, false);
		expect(tabs.tabs()).toEqual([]);
		expect([tabs.occasionCount(), tabs.designCount()]).toEqual(['—', '—']);
		expect(router.url).toBe('/product/gift-card/amounts');
	});
});
