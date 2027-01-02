import { Component, inject, signal, viewChild, type WritableSignal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { DateBox } from '@shared/ui/date-box/date-box';

import type { DateFieldId } from '@saha-textile/contracts';

/** What the popup asks for (texts are translation keys; `params` fill them). */
export interface ReasonAsk {
	title: string;
	body?: string;
	params?: Record<string, unknown>;
	label: string;
	help?: string;
	/** The reason may be left empty (`act` is then handed ''); what is typed still has the shortest length. */
	optional?: boolean;
	/** The shortest reason this one takes, where the API asks for more than `MIN_REASON`. */
	least?: number;
	/** The body is a warning, in the pop-up's own yellow box. */
	warns?: boolean;
	confirm: string;
	/** `btn-danger` for a refusal or a write-off, `btn-theme` otherwise. */
	confirmClass?: string;
	/**
	 * Asks the day it is dated too, into the caller's own `value`: which date field it is, and of which record, says what
	 * the calendar offers. It starts on today. Left out, only the reason is asked.
	 */
	day?: { label: string; field: DateFieldId; record: string; row?: string; value: WritableSignal<string> };
	/** Run on confirm; a refusal keeps the popup open with its sentence. */
	act: (reason: string) => Promise<unknown>;
}

/** The shortest reason the API takes (close, cancel, void, reject, reverse). */
export const MIN_REASON = 3;

/**
 * A form popup that asks why (theme-modal): closing an order short, cancelling it, voiding an
 * entry, rejecting a write-off (i05b), reversing a payment. The reason is required, unless the
 * caller says it may be left out, and goes into the audit log word for word.
 */
@Component({
	selector: 'app-reason-popup',
	templateUrl: './reason-popup.html',
	imports: [DateBox, TranslocoModule],
})
export class ReasonPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);

	readonly ask = signal<ReasonAsk | null>(null);
	readonly reason = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** A day that can't be used keeps the step from being sent. */
	private readonly dayBox = viewChild(DateBox);

	start(ask: ReasonAsk): void {
		this.ask.set(ask);
	}

	canConfirm(): boolean {
		const ask = this.ask();
		if (!ask) return false;
		const typed = this.reason().trim().length;
		const { least = MIN_REASON, optional = false } = ask;
		return (
			(typed >= least || (typed === 0 && optional)) &&
			!this.busy() &&
			ask.day?.value() !== '' &&
			!this.dayBox()?.invalid()
		);
	}

	async confirm(): Promise<void> {
		const ask = this.ask();
		if (!ask || !this.canConfirm()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const result = await ask.act(this.reason().trim());
			this.modal.close(result ?? true);
		} catch (error) {
			this.error.set(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
