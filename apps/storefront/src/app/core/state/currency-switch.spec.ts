import { DOCUMENT } from '@angular/common';
import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HOLD_BACK_MS, SHORTEST_COVER_MS } from '@core/navigation/delayed-cover';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { CurrencyService } from '@data-access/services/currency.service';
import { NotificationService } from '@data-access/services/notification.service';

import { CURRENCIES_KEY, CurrencySwitch, LONGEST_WAIT_MS, RATES_KEPT_MS } from './currency-switch';

const usd = { code: 'USD', symbol: 'US$', exchange_rate: 0.0118 };
const inr = { code: 'INR', symbol: '₹', exchange_rate: 1 };

const setup = (platform = 'browser', answer: () => unknown = () => of({ data: [inr, usd] })) => {
	const client = new QueryClient();
	const listeners: Array<() => void> = [];
	const page = {
		visibilityState: 'visible',
		addEventListener: vi.fn((_type: string, fn: () => void) => listeners.push(fn)),
	};
	const getCurrencies = vi.fn(answer);
	const settings = { setCurrency: vi.fn() };
	const cart = { getCartItems: vi.fn() };
	const notification = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: QueryClient, useValue: client },
			{ provide: CurrencyService, useValue: { getCurrencies } },
			{ provide: SettingStore, useValue: settings },
			{ provide: CartFacade, useValue: cart },
			{ provide: NotificationService, useValue: notification },
			{ provide: TranslocoService, useValue: { translate: (key: string) => `t:${key}` } },
			{ provide: DOCUMENT, useValue: page },
			{ provide: PLATFORM_ID, useValue: platform },
		],
	});
	return {
		switcher: TestBed.inject(CurrencySwitch),
		client,
		page,
		listeners,
		getCurrencies,
		settings,
		cart,
		notification,
	};
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('CurrencySwitch (3A)', () => {
	it('uses today’s rates and reads the cart again; a quick answer shows no cover at all (4A)', async () => {
		const { switcher, getCurrencies, settings, cart, client } = setup();
		const done = switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(0);
		await done;
		expect(getCurrencies).toHaveBeenCalledWith({ status: 1 });
		expect(settings.setCurrency).toHaveBeenCalledWith(usd);
		expect(cart.getCartItems).toHaveBeenCalledOnce();
		expect(client.getQueryData([...CURRENCIES_KEY])).toEqual({ data: [inr, usd] });
		await vi.advanceTimersByTimeAsync(HOLD_BACK_MS);
		expect(switcher.cover.mounted()).toBe(false);
	});

	it('covers the page after half a second when the rates are slow, and leaves once they are in (4A)', async () => {
		const answer = new Subject<{ data: unknown[] }>();
		const { switcher, settings } = setup('browser', () => answer);
		const done = switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(HOLD_BACK_MS);
		expect(switcher.cover.mounted()).toBe(true);
		answer.next({ data: [inr, usd] });
		answer.complete();
		await done;
		expect(settings.setCurrency).toHaveBeenCalledWith(usd);
		await vi.advanceTimersByTimeAsync(SHORTEST_COVER_MS + 200);
		expect(switcher.cover.mounted()).toBe(false);
	});

	it('takes no second change while one is running, and none on the server', async () => {
		const { switcher, getCurrencies } = setup();
		void switcher.switchTo('USD');
		await switcher.switchTo('INR');
		expect(getCurrencies).toHaveBeenCalledOnce();
		const server = setup('server');
		await server.switcher.switchTo('USD');
		expect(server.getCurrencies).not.toHaveBeenCalled();
		expect(server.switcher.cover.mounted()).toBe(false);
	});

	it('keeps the currency and says so when the server fails', async () => {
		const failing = setup('browser', () => throwError(() => new Error('down')));
		const one = failing.switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(0);
		await one;
		expect(failing.settings.setCurrency).not.toHaveBeenCalled();
		expect(failing.notification.showError).toHaveBeenCalledWith('t:currency_change_failed');
	});

	it('gives up after 10 seconds without an answer', async () => {
		const silent = setup('browser', () => NEVER);
		const two = silent.switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS - 1);
		expect(silent.notification.showError).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await two;
		expect(silent.notification.showError).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(SHORTEST_COVER_MS + 200);
		expect(silent.switcher.cover.mounted()).toBe(false);
	});

	it('keeps the currency when the shop no longer sells it, or the answer has no list', async () => {
		const gone = setup('browser', () => of({ data: [inr] }));
		const three = gone.switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(0);
		await three;
		expect(gone.settings.setCurrency).not.toHaveBeenCalled();
		expect(gone.notification.showError).toHaveBeenCalledOnce();

		const empty = setup('browser', () => of({}));
		const four = empty.switcher.switchTo('USD');
		await vi.advanceTimersByTimeAsync(0);
		await four;
		expect(empty.notification.showError).toHaveBeenCalledOnce();
	});

	it('fetches today’s rates quietly when the tab comes back after an hour, once per tab, never on the server', async () => {
		const { switcher, page, listeners, getCurrencies, client } = setup();
		switcher.watchReturns();
		switcher.watchReturns();
		expect(page.addEventListener).toHaveBeenCalledOnce();
		listeners[0]();
		await vi.advanceTimersByTimeAsync(0);
		expect(getCurrencies).toHaveBeenCalledOnce();
		listeners[0]();
		await vi.advanceTimersByTimeAsync(0);
		expect(getCurrencies).toHaveBeenCalledOnce();
		page.visibilityState = 'hidden';
		vi.setSystemTime(Date.now() + RATES_KEPT_MS);
		listeners[0]();
		expect(getCurrencies).toHaveBeenCalledOnce();
		page.visibilityState = 'visible';
		listeners[0]();
		await vi.advanceTimersByTimeAsync(0);
		expect(getCurrencies).toHaveBeenCalledTimes(2);
		expect(client.getQueryState([...CURRENCIES_KEY])?.status).toBe('success');

		const failing = setup('browser', () => throwError(() => new Error('down')));
		failing.switcher.watchReturns();
		failing.listeners[0]();
		await vi.advanceTimersByTimeAsync(0);
		expect(failing.getCurrencies).toHaveBeenCalledOnce();

		const server = setup('server');
		server.switcher.watchReturns();
		expect(server.page.addEventListener).not.toHaveBeenCalled();
	});
});
