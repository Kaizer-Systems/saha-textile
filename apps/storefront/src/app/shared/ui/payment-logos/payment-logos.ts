import { afterNextRender, Component, type ElementRef, inject, viewChildren } from '@angular/core';

import { injectPaymentLogos, MissingPaymentLogos } from '@core/brand/payment-logos';

/**
 * The logos of everything the shop accepts, side by side. The place that shows them sets how they line up. A logo
 * whose file is missing is left out, also when it failed on the server's page before the app started.
 */
@Component({
	selector: 'app-payment-logos',
	templateUrl: './payment-logos.html',
	host: { class: 'd-flex flex-wrap gap-2' },
})
export class PaymentLogos {
	readonly logos = injectPaymentLogos();
	readonly missing = inject(MissingPaymentLogos);
	private readonly pictures = viewChildren<ElementRef<HTMLImageElement>>('picture');

	constructor() {
		afterNextRender(() => {
			for (const { nativeElement: img } of this.pictures()) {
				if (img.complete && img.naturalWidth === 0) this.missing.add(img.getAttribute('src') as string);
			}
		});
	}
}
