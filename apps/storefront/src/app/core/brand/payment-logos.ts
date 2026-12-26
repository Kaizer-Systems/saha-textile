import { computed, inject, type Signal } from '@angular/core';

import { SettingStore } from '@core/state/setting.store';
import { injectBrandQuery, type PaymentLogo } from '@data-access/queries/brand.queries';

/**
 * The logos of the ways this shopper can pay: the rupee gateway's brands in rupees, PayPal in any other currency.
 * None before the brand is read, or from an answer kept by the browser since before the logos existed.
 */
export function injectPaymentLogos(): Signal<PaymentLogo[]> {
	const brand = injectBrandQuery();
	const settings = inject(SettingStore);
	return computed(() => {
		const logos = brand.data()?.paymentLogos;
		if (!logos) return [];
		return (settings.selectedCurrency()?.code ?? 'INR') === 'INR' ? logos.rupees : logos.otherCurrencies;
	});
}
