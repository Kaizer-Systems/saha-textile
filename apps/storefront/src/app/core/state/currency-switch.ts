import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID, signal } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { ICurrency } from '@data-access/interfaces/currency.interface';
import { CurrencyService } from '@data-access/services/currency.service';
import { NotificationService } from '@data-access/services/notification.service';

/** The header's currency list: the same request, so a fresh answer here is the list's answer too. */
export const SHOP_CURRENCIES = { status: 1 } as const;
export const CURRENCIES_KEY = ['currencies', SHOP_CURRENCIES] as const;

/** The loader stays at least this long once shown, so it never flickers. */
export const SHORTEST_COVER_MS = 500;
/** No answer by then: the currency stays as it was. */
export const LONGEST_WAIT_MS = 10_000;
/** A tab back in view after this long takes today's rates quietly (3A). */
export const RATES_KEPT_MS = 60 * 60 * 1000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Changing the currency without reloading the tab (currency brief version 2, option 3A, owner 1 Dec 2026). The loader
 * covers the page while the server gives today's rates; the cart is read again for its prices; then the page shows the
 * new currency with the scroll position kept. Prices are converted in the browser, so nothing else needs a reload.
 */
@Injectable({ providedIn: 'root' })
export class CurrencySwitch {
	private readonly queryClient = inject(QueryClient);
	private readonly currencies = inject(CurrencyService);
	private readonly settings = inject(SettingStore);
	private readonly cart = inject(CartFacade);
	private readonly notification = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly page = inject(DOCUMENT);
	private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private watching = false;

	/** True while the loader covers the page. */
	readonly busy = signal(false);

	/** Today's rates from the server. */
	private freshRates(): Promise<ICurrency[]> {
		return this.queryClient
			.fetchQuery({
				queryKey: [...CURRENCIES_KEY],
				queryFn: () => firstValueFrom(this.currencies.getCurrencies({ ...SHOP_CURRENCIES })),
				staleTime: 0,
			})
			.then((answer) => answer.data ?? []);
	}

	async switchTo(code: string): Promise<void> {
		if (!this.isBrowser || this.busy()) return;
		this.busy.set(true);
		const started = Date.now();
		try {
			const rows = await Promise.race([
				this.freshRates(),
				pause(LONGEST_WAIT_MS).then(() => Promise.reject(new Error('no answer'))),
			]);
			const row = rows.find((currency) => currency.code === code);
			if (!row) throw new Error(`${code} is not sold`);
			this.settings.setCurrency(row);
			this.cart.getCartItems();
		} catch {
			this.notification.showError(this.transloco.translate('currency_change_failed'));
		} finally {
			await pause(Math.max(0, SHORTEST_COVER_MS - (Date.now() - started)));
			this.busy.set(false);
		}
	}

	/** Once per tab: a shopper coming back after an hour or more gets today's rates without the loader (3A). */
	watchReturns(): void {
		if (!this.isBrowser || this.watching) return;
		this.watching = true;
		this.page.addEventListener('visibilitychange', () => {
			if (this.page.visibilityState !== 'visible') return;
			const fetched = this.queryClient.getQueryState([...CURRENCIES_KEY])?.dataUpdatedAt ?? 0;
			if (Date.now() - fetched >= RATES_KEPT_MS) void this.freshRates().catch(() => undefined);
		});
	}
}
