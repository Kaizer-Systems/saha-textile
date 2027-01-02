import { Component, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, Select2OptionDirective } from 'ng-select2-component';

import { BUYER_ASKED_HOWS } from '@core/accounts/refund-choice';

import type { BuyerAskedHow } from '@saha-textile/contracts';

/**
 * Owner, 7 Dec 2026 (brief §4, picture "new-refund-choice"): under "To the buyer’s shop wallet, because the buyer asked",
 * the two required fields: how the buyer asked, and their words. Shared by Cancel and refund, Start a return and a
 * credit note's Refund now, which each keep the values and send them with the refund.
 */
@Component({
	selector: 'app-buyer-asked-fields',
	imports: [FormsModule, Select2, Select2OptionDirective, TranslocoModule],
	templateUrl: './buyer-asked-fields.html',
})
export class BuyerAskedFields {
	/** Keeps the fields' ids apart when more than one popup is on the page. */
	readonly prefix = input('rf');
	readonly how = model<BuyerAskedHow | ''>('');
	readonly words = model('');
	readonly hows = BUYER_ASKED_HOWS;
}
