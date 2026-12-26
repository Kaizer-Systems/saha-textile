import { Component } from '@angular/core';

import { injectPaymentLogos } from '@core/brand/payment-logos';

/** The logos of the ways this shopper can pay, side by side. The place that shows them sets how they line up. */
@Component({
	selector: 'app-payment-logos',
	templateUrl: './payment-logos.html',
	host: { class: 'd-flex flex-wrap gap-2' },
})
export class PaymentLogos {
	readonly logos = injectPaymentLogos();
}
