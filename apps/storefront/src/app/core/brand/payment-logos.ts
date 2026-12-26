import { computed, inject, Injectable, signal, type Signal } from '@angular/core';

import { injectBrandQuery, type PaymentLogo } from '@data-access/queries/brand.queries';

/**
 * The payment logos whose file would not load, by address. One list for the whole shop: the first place that meets a
 * missing file takes the logo out everywhere, so no page shows a broken picture (an environment whose bucket was not
 * filled yet, for example).
 */
@Injectable({ providedIn: 'root' })
export class MissingPaymentLogos {
	private readonly list = signal<ReadonlySet<string>>(new Set());
	readonly urls = this.list.asReadonly();

	add(url: string): void {
		this.list.update((urls) => new Set(urls).add(url));
	}
}

/**
 * The logos of everything the shop accepts, the same for every shopper in every currency. None before the brand is read,
 * or from an answer kept by the browser since before the logos existed; and never one whose file is missing.
 */
export function injectPaymentLogos(): Signal<PaymentLogo[]> {
	const brand = injectBrandQuery();
	const missing = inject(MissingPaymentLogos);
	return computed(() => (brand.data()?.paymentLogos ?? []).filter((logo) => !missing.urls().has(logo.url)));
}
