import { Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoService } from '@jsverse/transloco';

import { weekdayText } from '@core/date-rules/date-text';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/** What would be done before the day: the pieces checked for their tax invoice, the order packed, or a parcel sent. */
export type EarlyStep = 'check' | 'pack' | 'ship';

/**
 * Date rules QD (approved picture "When shipping"): the customer asked to have the order shipped on or after a day still
 * to come, said where somebody is about to check, pack or ship it sooner. It warns and refuses nothing. The day and
 * whether it is ahead come from the API, by India's day.
 */
@Component({
	selector: 'app-order-ship-early',
	template: `
		@if (words(); as text) {
			<div
				class="alert alert-warning d-flex align-items-start gap-2"
				role="alert"
			>
				<i class="ri-error-warning-line mt-1"></i>
				<div>
					{{ text.before }}
					<b>{{ text.day }}</b>
					{{ text.after }}
				</div>
			</div>
		}
	`,
})
export class OrderShipEarly {
	private readonly transloco = inject(TranslocoService);
	private readonly language = toSignal(this.transloco.selectTranslation());

	readonly detail = input.required<AdminOrderDetail | null>();
	readonly step = input.required<EarlyStep>();

	readonly words = computed(() => {
		this.language();
		const detail = this.detail();
		if (!detail?.shipAfter?.ahead || !detail.shipAfter.day) return null;
		const mark = '\u0000';
		const [before, after] = this.transloco.translate('ord_ship_after_asked', { date: mark }).split(mark);
		// "The order's comment says why" only where somebody wrote one.
		const why = detail.order.history.some(({ kind }) => kind === 'comment') ? '_why' : '';
		const rest = this.transloco.translate(`ord_ship_after_${this.step()}${why}`);
		// The full stop right after the day goes with it, or the page would draw a space between the two.
		const stop = after.search(/\s|$/);
		return {
			before,
			day: weekdayText(detail.shipAfter.day) + after.slice(0, stop),
			after: `${after.slice(stop)} ${rest}`,
		};
	});
}
