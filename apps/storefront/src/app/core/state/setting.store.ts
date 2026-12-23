import { isPlatformBrowser } from '@angular/common';
import { inject, PLATFORM_ID } from '@angular/core';

import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { rxMethod } from '@ngrx/signals/rxjs-interop';
import { pipe, switchMap, tap } from 'rxjs';

import { ICurrency } from '@data-access/interfaces/currency.interface';
import { IValues } from '@data-access/interfaces/setting.interface';
import { SettingService } from '@data-access/services/setting.service';

/**
 * App settings + selected currency (replaces NGXS SettingState + its
 * GetSettingOption/SelectedCurrency actions). Hybrid state moved to a SignalStore
 * in 5c-B:
 *  - `setting` is server data, (re)loaded via loadSettings() (rxMethod).
 *  - `selectedCurrency` is genuine local UI state; it defaults from the settings'
 *    default_currency and is persisted to localStorage so the currency survives
 *    the full-page reload the currency switcher triggers (NGXS persisted it via
 *    the storage plugin). SSR-guarded.
 *  - A currency the shopper picks is strictly necessary (owner, 1 Dec 2026): it is saved whatever the cookie
 *    choice, or "Necessary only" would leave the switch doing nothing.
 */
interface SettingStateModel {
	setting: IValues | null;
	selectedCurrency: ICurrency | null;
}

const CURRENCY_KEY = 'selectedCurrency';

/**
 * The currency saved on an earlier visit, or null. Storage the browser blocks, a value that is not JSON, or JSON that
 * is not a currency all read as nothing saved, so the shop falls back to the settings' default currency; the next
 * choice the shopper makes writes over the bad value.
 */
function savedCurrency(): ICurrency | null {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(CURRENCY_KEY) ?? 'null');
		return typeof saved === 'object' && saved !== null && typeof (saved as { code?: unknown }).code === 'string'
			? (saved as ICurrency)
			: null;
	} catch {
		return null;
	}
}

export const SettingStore = signalStore(
	{ providedIn: 'root' },
	withState<SettingStateModel>({ setting: null, selectedCurrency: null }),
	withMethods((store, settingService = inject(SettingService), platformId = inject(PLATFORM_ID)) => {
		const setCurrency = (currency: ICurrency): void => {
			patchState(store, { selectedCurrency: currency });
			if (isPlatformBrowser(platformId)) {
				try {
					localStorage.setItem(CURRENCY_KEY, JSON.stringify(currency));
				} catch {
					// Storage the browser blocks (or a full one) keeps the choice for this visit only.
				}
			}
		};
		return {
			loadSettings: rxMethod<void>(
				pipe(
					switchMap(() =>
						settingService.getSettingOption().pipe(
							tap((result) => {
								patchState(store, (state) => ({
									setting: result.values,
									selectedCurrency: state.selectedCurrency
										? state.selectedCurrency
										: (result?.values?.general?.default_currency ?? null),
								}));
							}),
						),
					),
				),
			),
			setCurrency,
			/**
			 * The shop's currencies have arrived (`GET /currency`): a saved choice takes today's rate and
			 * symbol, and one the shop no longer sells falls back to rupees. A choice saved before the
			 * list came from the API carried the theme's demo rate, so this also replaces it.
			 */
			useCurrencies(list: readonly ICurrency[]): void {
				const current = store.selectedCurrency();
				if (!current || !list.length) return;
				const same = list.find((row) => row.code === current.code);
				// The list is not empty here, so there is always a row to take.
				const next = same ?? list.find((row) => row.code === 'INR') ?? list[0];
				if (
					next.code !== current.code ||
					Number(next.exchange_rate) !== Number(current.exchange_rate) ||
					next.symbol !== current.symbol
				)
					setCurrency(next);
			},
		};
	}),
	withHooks({
		onInit(store) {
			// Restore the persisted currency before settings load, so it isn't
			// overwritten by the default_currency fallback.
			if (isPlatformBrowser(inject(PLATFORM_ID))) {
				const saved = savedCurrency();
				if (saved) patchState(store, { selectedCurrency: saved });
			}
		},
	}),
);
