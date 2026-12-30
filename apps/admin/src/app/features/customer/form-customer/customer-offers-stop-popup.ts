import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { CustomerOffersGateway } from '@core/admin-customers/customer-offers.gateway';
import { ErrorService } from '@data-access/services/error.service';

import type { AdminOfferSwitchView, OfferChannel, OfferStopHow } from '@saha-textile/contracts';

/** What the Offers tab hands the dialog: the customer, both switches as shown, and the card it was opened from. */
export interface OffersStopStart {
	customerId: string;
	customerName: string;
	email: AdminOfferSwitchView;
	sms: AdminOfferSwitchView;
	channel: OfferChannel;
}

/** One "Which offers" tick: an offer that is not on cannot be ticked. */
export interface OffersStopChoice {
	channel: OfferChannel;
	on: boolean;
	/** Why it can't be ticked: already off, or a newsletter email not confirmed yet. */
	suffix: string | null;
	ticked: boolean;
}

/**
 * "Stop at the customer's request" (consent brief, approved 23 Dec 2026): the admin's theme dialog. Tick which offers
 * to stop (one already off cannot be ticked), say how the customer asked, add a note if useful, and press Stop offers.
 * Saved as one history row with the staff member's name; one key per opening, so a double press saves once.
 */
@Component({
	selector: 'app-customer-offers-stop-popup',
	templateUrl: './customer-offers-stop-popup.html',
	imports: [TranslocoModule],
})
export class CustomerOffersStopPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(CustomerOffersGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly errors = inject(ErrorService);

	readonly hows: readonly OfferStopHow[] = ['phone', 'email', 'store', 'letter'];

	readonly customerId = signal('');
	readonly customerName = signal('');
	readonly choices = signal<OffersStopChoice[]>([]);
	readonly how = signal<OfferStopHow>('phone');
	readonly note = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	private requestKey = crypto.randomUUID();

	readonly picked = computed(() =>
		this.choices()
			.filter((choice) => choice.on && choice.ticked)
			.map((choice) => choice.channel),
	);
	readonly canStop = computed(() => !this.busy() && this.picked().length > 0);

	start(input: OffersStopStart): void {
		this.customerId.set(input.customerId);
		this.customerName.set(input.customerName);
		this.choices.set(
			(['email', 'sms'] as const).map((channel) => {
				const state = input[channel].state;
				const on = state === 'on';
				const suffix = on ? null : state === 'off' ? 'cofr_already_off' : 'cofr_not_confirmed';
				return { channel, on, suffix, ticked: on && channel === input.channel };
			}),
		);
		this.requestKey = crypto.randomUUID();
	}

	tick(channel: OfferChannel, ticked: boolean): void {
		this.choices.update((rows) => rows.map((row) => (row.channel === channel ? { ...row, ticked } : row)));
	}

	setHow(value: string): void {
		this.how.set(value as OfferStopHow);
	}

	async stop(): Promise<void> {
		if (!this.canStop()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const note = this.note().trim();
			const view = await firstValueFrom(
				this.gateway.stop(this.customerId(), {
					channels: this.picked(),
					how: this.how(),
					...(note ? { note } : {}),
					requestKey: this.requestKey,
				}),
			);
			this.modal.close(view);
		} catch (error) {
			this.error.set(this.errors.getClientErrorMessage(error, 'ord_action_failed'));
		} finally {
			this.busy.set(false);
		}
	}
}
