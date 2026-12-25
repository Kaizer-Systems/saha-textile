import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { RupeesPipe, ShortDatePipe } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { PluralPipe } from '@shared/pipes/language.pipes';

import type { PayByLaw } from '@saha-textile/contracts';

const LOOKS: Record<PayByLaw['state'], { box: string; icon: string }> = {
	open: { box: 'alert-info', icon: 'ri-information-line' },
	near: { box: 'alert-warning', icon: 'ri-error-warning-line' },
	late: { box: 'alert-danger', icon: 'ri-error-warning-line' },
};

/**
 * The last day the law gives to pay a micro or small supplier (MSMED Act 2006, section 15), above what is still unpaid:
 * one bill's on its own page and in the payment pop-up (`paperId`), or all of a supplier's on its page. It says the day
 * before it comes, warns when it is near and says how late a bill is after it. With nobody having asked a supplier that
 * is owed money about its registration, its page says so. The day comes from the API (`RS-MSME`), so nothing is shown
 * when it can't be read, for a supplier the time limit does not cover, or once the bill is paid.
 */
@Component({
	selector: 'app-pay-by-law',
	imports: [PluralPipe, RupeesPipe, ShortDatePipe, TranslocoModule],
	template: `
		@if (shown(); as paper) {
			<div
				[class]="'alert d-flex align-items-start gap-2 ' + looks[paper.state].box"
				id="pay_by_law"
			>
				<i [class]="looks[paper.state].icon + ' mt-1'"></i>
				<div>
					@if (paperId()) {
						{{ 'pay_by_law_' + paper.state | transloco: { day: (paper.on | shortDate) } }}
					} @else if (late().length) {
						{{
							'pay_by_law_some_late'
								| plural
									: late().length
									: { amount: (query.data()?.lateINR ?? 0 | rupees), day: (paper.on | shortDate) }
						}}
					} @else {
						{{
							'pay_by_law_next'
								| transloco
									: {
											number: paper.billNumber || paper.number,
											amount: (paper.leftINR | rupees),
											day: (paper.on | shortDate),
									  }
						}}
					}
					<small class="d-block">
						{{
							'pay_by_law_why'
								| transloco
									: {
											days: paper.days,
											from: (paper.acceptedOn | shortDate),
											basis: ('pay_by_law_' + paper.basis | transloco),
									  }
						}}
						@if (paper.state === 'late') {
							{{ 'pay_by_law_late_tax' | transloco }}
						}
					</small>
				</div>
			</div>
		} @else if (askThem()) {
			<div
				class="alert alert-info d-flex align-items-start gap-2"
				id="pay_by_law_ask"
			>
				<i class="ri-information-line mt-1"></i>
				<div>{{ 'pay_by_law_ask' | transloco }}</div>
			</div>
		}
	`,
})
export class PayByLawNotice {
	private readonly gateway = inject(PurchasingGateway);

	readonly supplierId = input.required<string | null>();
	/** One bill's own day; left out, the supplier's bills together. */
	readonly paperId = input<string | null>(null);
	/** Whether the supplier is owed anything, for the question nobody has asked yet. */
	readonly owed = input(false);
	readonly looks = LOOKS;

	readonly query = injectQuery(() => {
		const id = this.supplierId();
		return {
			queryKey: [...PURCHASING_KEYS.suppliers, 'pay-by-law', id],
			queryFn: () => firstValueFrom(this.gateway.payByLaw(String(id))),
			enabled: !!id,
			retry: false,
		};
	});
	private readonly papers = computed(() => this.query.data()?.papers ?? []);
	readonly late = computed(() => this.papers().filter((paper) => paper.state === 'late'));
	/** The bill asked about, or the supplier's first due: the API sends them in the order of their last days. */
	readonly shown = computed(() => {
		const id = this.paperId();
		return (id ? this.papers().find((paper) => paper.id === id) : this.papers()[0]) ?? null;
	});
	readonly askThem = computed(() => !this.paperId() && this.owed() && this.query.data()?.cover === 'not_asked');
}
