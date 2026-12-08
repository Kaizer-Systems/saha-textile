import { Component, computed, effect, inject, input, signal } from '@angular/core';

import { CurrencySwitch, SHOP_CURRENCIES } from '@core/state/currency-switch';
import { SettingStore } from '@core/state/setting.store';
import { ICurrency } from '@data-access/interfaces/currency.interface';
import { injectCurrenciesQuery } from '@data-access/queries/currency.queries';
import { ClickOutsideDirective } from '@shared/directives/out-side-directive';
import { Button } from '@shared/ui/button/button';

/**
 * The top bar's currency picker. It reads the store's signals directly, so it shows as soon as the settings arrive:
 * on a first visit they can arrive after hydration, and a copy kept in a plain field was never drawn again, leaving
 * the top bar without its picker until the next page.
 */
@Component({
	selector: 'app-currency',
	templateUrl: './currency.html',
	styleUrls: ['./currency.scss'],
	imports: [ClickOutsideDirective, Button],
})
export class Currency {
	private readonly settingStore = inject(SettingStore);
	private readonly switcher = inject(CurrencySwitch);

	readonly style = input<string>('basic');
	readonly selectedCurrency = this.settingStore.selectedCurrency;
	readonly open = signal(false);

	private readonly currenciesQuery = injectCurrenciesQuery(() => ({ ...SHOP_CURRENCIES }));
	readonly currencies = computed<ICurrency[]>(() => this.currenciesQuery.data()?.data ?? []);

	constructor() {
		// The shop's own currencies (`GET /currency`): a saved choice takes today's rate, or falls back to ₹.
		effect(() => this.settingStore.useCurrencies(this.currencies()));
		this.switcher.watchReturns();
	}

	openDropDown(): void {
		this.open.update((open) => !open);
	}

	/** No tab reload (3A): the loader covers the page while today's rates arrive, then the prices change. */
	selectCurrency(currency: ICurrency): void {
		this.open.set(false);
		if (currency.code === this.selectedCurrency()?.code) return;
		void this.switcher.switchTo(currency.code);
	}

	hideDropdown(): void {
		this.open.set(false);
	}
}
