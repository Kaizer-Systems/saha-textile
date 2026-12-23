import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { LoaderStore } from '@core/state/loader.store';

import { Account, accountTitleKey } from './account';

const WORDS: Record<string, string> = { dashboard: 'Dashboard', my_wallet: 'My Wallet', my_orders: 'My Orders' };

const render = (startUrl: string) => {
	const events = new Subject<unknown>();
	const router = { url: startUrl, events };
	const titles: string[] = [];
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: router },
			{ provide: TranslocoService, useValue: { selectTranslate: (key: string) => of(WORDS[key] ?? key) } },
			{ provide: Title, useValue: { setTitle: (value: string) => void titles.push(value) } },
			{ provide: LoaderStore, useValue: { status: () => false } },
		],
	});
	TestBed.overrideComponent(Account, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Account);
	fixture.detectChanges();
	return { page: fixture.componentInstance, router, events, titles };
};

describe('My account: the tab names the page you are on', () => {
	it('finds each page’s sidebar entry, with or without a query, and Dashboard otherwise', () => {
		expect(accountTitleKey('/account/wallet')).toBe('my_wallet');
		expect(accountTitleKey('/account/order/details/st-2611-100001?x=1')).toBe('my_orders');
		expect(accountTitleKey('/account/addresses#new')).toBe('saved_address');
		expect(accountTitleKey('/account/dashboard')).toBe('dashboard');
		expect(accountTitleKey('/account/wallets')).toBe('dashboard');
	});

	it('names the tab on arrival and after each navigation, keeping the breadcrumb at Dashboard', () => {
		const { page, router, events, titles } = render('/account/wallet');
		expect(titles).toEqual(['My Wallet | Saha Textile']);
		expect(page.breadcrumb()?.title).toBe('Dashboard');
		router.url = '/account/order/details/st-2611-100001';
		events.next(new NavigationEnd(1, router.url, router.url));
		events.next({ type: 'not a navigation end' });
		events.next(new NavigationEnd(2, router.url, router.url));
		expect(titles).toEqual(['My Wallet | Saha Textile', 'My Orders | Saha Textile']);
		page.openMenu(true);
		expect(page.open).toBe(true);
	});
});
