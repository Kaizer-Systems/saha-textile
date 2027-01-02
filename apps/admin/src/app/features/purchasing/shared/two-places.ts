import { Component, inject, input } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { shortDate } from '@core/purchasing/purchasing-format';
import { monthLabel } from '@features/payroll/payroll-format';

import type { PurchaseTwoPlaces } from '@saha-textile/contracts';

/**
 * Where a supplier's bill goes, in two small lines: its day in the books, and the return its GST credit is claimed in.
 * Under the days while the bill is entered, and on the bill afterwards.
 */
@Component({
	selector: 'app-two-places',
	imports: [TranslocoModule],
	template: `
		@if (places().booksOn; as on) {
			<p class="help-text mb-1">
				<i class="ri-information-line"></i>
				{{
					(places().booksOpen ? 'pe_books_on' : 'pe_books_on_shut')
						| transloco: { day: day(on), month: month(on.slice(0, 7)) }
				}}
			</p>
		}
		@if (places().creditIn; as credit) {
			<p class="help-text mb-0">
				<i class="ri-information-line"></i>
				{{
					(places().filedMonth ? 'pe_credit_in_later' : 'pe_credit_in')
						| transloco: { month: month(credit), filed: month(places().filedMonth ?? credit) }
				}}
			</p>
		}
	`,
})
export class TwoPlaces {
	readonly places = input.required<PurchaseTwoPlaces>();
	private readonly transloco = inject(TranslocoService);
	readonly day = shortDate;
	readonly month = (month: string) => monthLabel(month, this.transloco.getActiveLang());
}
