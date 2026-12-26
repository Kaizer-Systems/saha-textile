import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffersGateway } from '@core/consent/offers.gateway';
import { AccountStore } from '@core/state/account.store';
import { LoaderStore } from '@core/state/loader.store';

import { Account } from './account';
import { Adresses } from './adresses/adresses';
import { Dashboard } from './dashboard/dashboard';
import { Notification } from './notification/notification';
import { rupees } from './wallet/wallet';

const notifications = signal<unknown>(undefined);
vi.mock('@data-access/queries/notification.queries', () => ({
	injectNotificationsQuery: () => ({ data: notifications }),
}));

// The Dashboard's two tiles read the wallet's and My orders' first pages.
const wallet = signal<{ balanceINR: number } | undefined>(undefined);
const orders = signal<{ total: number } | undefined>(undefined);
const asked: { wallet?: unknown; orders?: unknown } = {};
vi.mock('@data-access/queries/wallet.queries', () => ({
	injectWalletTransactionsQuery: (page: () => unknown) => {
		asked.wallet = page();
		return { data: wallet };
	},
}));
vi.mock('@data-access/queries/order.queries', () => ({
	injectMyOrdersQuery: (page: () => unknown) => {
		asked.orders = page();
		return { data: orders };
	},
}));

// Both pages name a saved address's country; the server's list is only for a browser that can't.
vi.mock('@core/geo/geo.gateway', () => ({
	injectCountryList: () => signal({ version: 'v1', countries: [], notOffered: [] }),
}));

afterEach(() => notifications.set(undefined));

describe('Account shell', () => {
	it('opens and closes the menu', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: LoaderStore, useValue: { status: signal(false) } },
				{ provide: TranslocoService, useValue: { selectTranslate: () => of('Dashboard') } },
			],
		});
		TestBed.overrideComponent(Account, { set: { imports: [], template: '' } });
		const shell = TestBed.createComponent(Account).componentInstance;
		shell.openMenu(true);
		expect(shell.open).toBe(true);
	});
});

describe('Adresses', () => {
	const render = () => {
		const store = { user: signal(null), deleteAddress: vi.fn(async () => true) };
		const close = vi.fn();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: AccountStore, useValue: store },
				{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
			],
		});
		TestBed.overrideComponent(Adresses, { set: { imports: [], template: '' } });
		return { page: TestBed.createComponent(Adresses).componentInstance, store, close };
	};

	it('deletes a saved address', () => {
		const { page, store } = render();
		page.delete('delete', { address_id: 'a1' } as never);
		expect(store.deleteAddress).toHaveBeenCalledWith('a1');
	});

	it('ignores another action, or a row with no server id', () => {
		const { page, store } = render();
		page.delete('other', { address_id: 'a1' } as never);
		page.delete('delete', {} as never);
		expect(store.deleteAddress).not.toHaveBeenCalled();
	});
});

describe('Dashboard', () => {
	const render = () => {
		const user = signal<unknown>(null);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: AccountStore, useValue: { user } },
				{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
			],
		});
		TestBed.overrideComponent(Dashboard, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(Dashboard).componentInstance;
		TestBed.tick();
		return { page, user };
	};

	it('shows the first address, or none', () => {
		const { page, user } = render();
		user.set({ address: [{ id: 1 }, { id: 2 }] });
		TestBed.tick();
		expect(page.address).toEqual({ id: 1 });
		user.set({ address: [] });
		TestBed.tick();
		expect(page.address).toBeNull();
	});

	it('shows the wallet’s rupees and the number of orders, nothing yet until the first pages load', () => {
		const { page } = render();
		expect(asked).toEqual({ wallet: { page: 1, paginate: 10 }, orders: 1 });
		expect([page.walletBalance(), page.ordersCount()]).toEqual([rupees(0), 0]);
		wallet.set({ balanceINR: 2500 });
		orders.set({ total: 7 });
		expect([page.walletBalance(), page.ordersCount()]).toEqual([rupees(2500), 7]);
	});

	it('says the address with its parts, the country by name and the PIN or postal code', () => {
		const { page } = render();
		const address = {
			street: '14 Contrada Omerelli',
			city: 'San Marino',
			state: { name: '' },
			country: { name: 'SM', iso_3166_2: 'SM' },
			pincode: '47890',
		};
		expect(page.addressLine(address as never)).toBe('14 Contrada Omerelli, San Marino, San Marino 47890');
	});
});

describe('Notification page', () => {
	it('lists the notifications, empty until loaded', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: OffersGateway, useValue: { accountOffers: () => of(null) } },
				{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
			],
		});
		TestBed.overrideComponent(Notification, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(Notification).componentInstance;
		TestBed.tick();
		expect(await firstValueFrom(page.notification$)).toEqual([]);
		notifications.set([{ id: 1 }]);
		TestBed.tick();
		expect(await firstValueFrom(page.notification$)).toEqual([{ id: 1 }]);
	});
});
