import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, type NgbModal } from '@ng-bootstrap/ng-bootstrap';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { ShortDatePipe } from '@core/purchasing/purchasing-format';
import { MIN_REASON } from '@features/purchasing/shared/reason-popup';
import { PluralPipe } from '@shared/pipes/language.pipes';

import type { StockCount, StockCountPost } from '@saha-textile/contracts';

type CountYear = NonNullable<StockCountPost['differencesTo']>;

export interface CountYearAsk {
	near: NonNullable<StockCount['nearYearEnd']>;
	/** When the count was started, which is the day it was taken. */
	countedOn: string;
	/** Posts at once; someone without Approve write-offs sends it for approval with the same answer. */
	approves: boolean;
	/** Run on confirm; a refusal keeps the pop-up open with its sentence and what was typed. */
	act: (body: StockCountPost) => Promise<StockCount>;
}

/**
 * SB-05 (audit 2 A-27): where the differences of a count taken after an open year's end go. The closing year, as at its
 * last day, is offered first within the company's distance (Settings › Purchases and stock); beyond it, the new year. The
 * other one needs a reason. The API decides by the same year and distance, and refuses the same.
 */
@Component({
	selector: 'app-count-year-popup',
	templateUrl: './count-year-popup.html',
	imports: [PluralPipe, ShortDatePipe, TranslocoModule],
})
export class CountYearPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);

	readonly ask = signal<CountYearAsk | null>(null);
	readonly to = signal<CountYear>('closing_year');
	readonly reason = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly choices: readonly CountYear[] = ['closing_year', 'new_year'];
	/** What the differences do with no answer given, as the API has it. */
	readonly usual = computed<CountYear>(() => (this.ask()?.near.within ? 'closing_year' : 'new_year'));
	readonly canConfirm = computed(
		() => !this.busy() && (this.to() === this.usual() || this.reason().trim().length >= MIN_REASON),
	);

	start(ask: CountYearAsk): void {
		this.ask.set(ask);
		this.to.set(this.usual());
	}

	async confirm(): Promise<void> {
		const ask = this.ask();
		if (!ask || !this.canConfirm()) return;
		this.busy.set(true);
		this.error.set(null);
		const differencesTo = this.to();
		const why = differencesTo === this.usual() ? {} : { yearEndReason: this.reason().trim() };
		try {
			this.modal.close(await ask.act({ differencesTo, ...why }));
		} catch (error) {
			this.error.set(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}

/** Asks which year a count's differences go to, and posts it; null when it was closed. */
export async function askCountYear(modals: NgbModal, ask: CountYearAsk): Promise<StockCount | null> {
	const popup = modals.open(CountYearPopup, {
		centered: true,
		windowClass: 'theme-modal',
		ariaLabelledBy: 'count_year_title',
	});
	(popup.componentInstance as CountYearPopup).start(ask);
	return popup.result.catch(() => null) as Promise<StockCount | null>;
}
