import { CurrencyPipe } from '@angular/common';
import { inject, Pipe, PipeTransform } from '@angular/core';

import { SettingStore } from '@core/state/setting.store';

@Pipe({
	name: 'currencySymbol',
	standalone: true,
})
export class CurrencySymbolPipe implements PipeTransform {
	private currencyPipe = inject(CurrencyPipe);
	private settingStore = inject(SettingStore);

	public symbol: string = '₹';

	transform(value: number, position: 'before_price' | 'after_price' | string = 'before_price'): string {
		// Read the (persisted/hydrated) settings signal synchronously — a pure pipe's transform must not
		// depend on an async subscription, or the first (sync) pass runs before settings load and yields NaN.
		const setting = this.settingStore.setting();
		const currency = setting?.general?.default_currency;

		// A price not there yet (still loading) shows as zero; zero itself formats like any other amount (₹0.00).
		const amount = Number(value ?? 0);
		// A rate of zero (or none) is ignored rather than turning every price into nothing.
		const converted = currency?.exchange_rate ? amount * currency.exchange_rate : amount;

		this.symbol = currency?.symbol || this.symbol;
		position = currency?.symbol_position || position;

		// Anything that is not a real amount (text, NaN, infinity) shows nothing, never "₹NaN".
		if (!Number.isFinite(converted)) return '';
		const formatted = this.currencyPipe.transform(converted.toFixed(2), this.symbol);
		if (formatted === null) return '';
		const formattedValue = formatted.replace(this.symbol, '');

		if (position === 'before_price') {
			return `${this.symbol}${formattedValue}`;
		} else {
			return `${formattedValue}${this.symbol}`;
		}
	}
}
