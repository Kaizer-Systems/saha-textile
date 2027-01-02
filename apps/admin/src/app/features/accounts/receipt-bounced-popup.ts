import { Component, computed, inject, signal, viewChild } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { lostCodeOf } from '@saha-textile/http-transport';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';

import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { askBookOn, bookOnOffer } from './book-on';
import { undoProblemKey } from './document-undo';

import type { ReceiptBounced } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** What "Cheque bounced" sends: the bank's return day, why, the day accepted when that month is shut, and a charge. */
export type ReceiptBouncedInput = Pick<ReceiptBounced, 'returnedOn' | 'reason'> & {
	bookOn: string | null;
	charge: { amountINR: number; ledgerId: string } | null;
};

export interface BouncedAsk {
	/** The receipt or payment in words ("RC/26-27/000161", "₹10,000 by bank transfer"). */
	what: string;
	/** The day it was received: the return day is never before it. */
	receivedOn: string;
	/** The ledgers a bank's charge passed on may be credited to; none: the charge is not offered. */
	chargeLedgers: readonly { id: string; name: string }[];
	act: (write: ReceiptBouncedInput) => Promise<unknown>;
}

/**
 * "Cheque bounced" (audit A-31): the day the bank returned it and why, and, only when the person adds it, the bank's
 * charge to recover from the customer with the ledger it goes to. A return day in a shut month is answered with the
 * first open day, asked as "Book it on <day>?". A refusal stays in the pop-up in its own words. Built from the reason
 * pop-up's own layout and form classes.
 */
@Component({
	selector: 'app-receipt-bounced-popup',
	imports: [TranslocoModule, Select2, DateBox, NumberDirective],
	template: `
		@if (ask(); as asking) {
			<div class="modal-header">
				<h2 id="receipt_bounced_title">{{ 'bounced_title' | transloco }}</h2>
				<button
					type="button"
					class="btn btn-close"
					[title]="'close' | transloco"
					(click)="modal.dismiss()"
				>
					<i class="ri-close-line"></i>
				</button>
			</div>
			<div class="modal-body theme-form theme-form-2">
				<p>{{ 'bounced_body' | transloco: { what: asking.what } }}</p>
				<div class="row align-items-start g-2 mb-2">
					<label
						class="form-label-title col-sm-3 mb-0"
						for="bounced_on"
					>
						{{ 'bounced_returned_on' | transloco }}
						<span class="theme-color required-dot ms-2">*</span>
					</label>
					<div class="col-sm-9">
						<app-date-box
							boxId="bounced_on"
							field="businessReceipt.returnedOn"
							[follows]="received()"
							[required]="true"
							[filled]="true"
							[(value)]="returnedOn"
						/>
						<p class="help-text">{{ 'bounced_returned_on_help' | transloco }}</p>
					</div>
				</div>
				<div class="row align-items-start g-2 mb-2">
					<label
						class="form-label-title col-sm-3 mb-0"
						for="bounced_reason"
					>
						{{ 'bounced_reason' | transloco }}
						<span class="theme-color required-dot ms-2">*</span>
					</label>
					<div class="col-sm-9">
						<textarea
							class="form-control"
							id="bounced_reason"
							rows="2"
							maxlength="300"
							[value]="reason()"
							(input)="reason.set($any($event.target).value)"
						></textarea>
					</div>
				</div>
				@if (asking.chargeLedgers.length) {
					<div class="form-check mb-2">
						<input
							class="form-check-input"
							id="bounced_charge_on"
							type="checkbox"
							[checked]="charging()"
							(change)="charging.set($any($event.target).checked)"
						/>
						<label
							class="form-check-label"
							for="bounced_charge_on"
						>
							{{ 'bounced_charge_on' | transloco }}
						</label>
					</div>
					@if (charging()) {
						<div class="row align-items-start g-2 mb-2">
							<label
								class="form-label-title col-sm-3 mb-0"
								for="bounced_charge"
							>
								{{ 'bounced_charge' | transloco }}
							</label>
							<div class="col-sm-9">
								<input
									numbersOnly="2"
									class="form-control"
									id="bounced_charge"
									inputmode="decimal"
									[value]="charge()"
									(input)="charge.set($any($event.target).value)"
								/>
							</div>
						</div>
						<div class="row align-items-start g-2 mb-2">
							<label
								class="form-label-title col-sm-3 mb-0"
								for="bounced_charge_ledger"
							>
								{{ 'bounced_charge_ledger' | transloco }}
							</label>
							<div class="col-sm-9">
								<select2
									class="custom-select keep-case"
									id="bounced_charge_ledger"
									[data]="ledgerOptions()"
									[value]="ledgerId()"
									[placeholder]="'bounced_charge_ledger_pick' | transloco"
									(update)="pickLedger($event)"
								/>
								<p class="help-text">{{ 'bounced_charge_help' | transloco }}</p>
							</div>
						</div>
					}
				}
				@if (error(); as problem) {
					<div
						class="alert alert-warning d-flex align-items-start mt-3 mb-0 gap-2"
						role="alert"
					>
						<i class="ri-error-warning-line mt-1"></i>
						<div>{{ problem }}</div>
					</div>
				}
			</div>
			<div class="modal-footer">
				<div class="left-part"></div>
				<div class="right-part d-flex gap-2">
					<button
						type="button"
						class="btn btn-outline"
						(click)="modal.dismiss()"
					>
						{{ 'cancel' | transloco }}
					</button>
					<button
						type="button"
						class="btn btn-danger"
						id="bounced_confirm"
						[disabled]="!canConfirm()"
						(click)="confirm()"
					>
						{{ 'bounced_confirm' | transloco }}
					</button>
				</div>
			</div>
		}
	`,
})
export class ReceiptBouncedPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);

	readonly ask = signal<BouncedAsk | null>(null);
	/** The day the bank returned it; the box fills in today. */
	readonly returnedOn = signal('');
	/** It comes back on or after the day it was received. */
	readonly received = computed((): DateThing[] => [{ event: 'received', on: this.ask()?.receivedOn ?? null }]);
	private readonly returnedBox = viewChild(DateBox);
	readonly reason = signal('');
	readonly charging = signal(false);
	readonly charge = signal('');
	readonly ledgerId = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly ledgerOptions = computed<Select2Data>(() =>
		(this.ask()?.chargeLedgers ?? []).map((ledger) => ({ value: ledger.id, label: ledger.name })),
	);

	start(ask: BouncedAsk): void {
		this.ask.set(ask);
	}

	pickLedger(event: Select2UpdateEvent): void {
		this.ledgerId.set(typeof event.value === 'string' ? event.value : '');
	}

	private chargeOf(): { amountINR: number; ledgerId: string } | null {
		if (!this.charging()) return null;
		const amountINR = Number(this.charge());
		return amountINR > 0 && this.ledgerId() ? { amountINR, ledgerId: this.ledgerId() } : null;
	}

	canConfirm(): boolean {
		const dayFits = !!this.ask() && !!this.returnedOn() && !this.returnedBox()?.invalid();
		const chargeFits = !this.charging() || !!this.chargeOf();
		return dayFits && chargeFits && this.reason().trim().length >= 3 && !this.busy();
	}

	async confirm(): Promise<void> {
		const ask = this.ask();
		if (!ask || !this.canConfirm()) return;
		this.busy.set(true);
		this.error.set(null);
		const send = (bookOn: string | null) =>
			ask.act({ returnedOn: this.returnedOn(), reason: this.reason().trim(), bookOn, charge: this.chargeOf() });
		try {
			this.modal.close((await send(null)) ?? true);
		} catch (first) {
			try {
				// The return day's month is shut: the first open day is offered, and the entry is dated there.
				const day = bookOnOffer(first) ? await askBookOn(this.modals, first) : null;
				if (!day) throw first;
				this.modal.close((await send(day)) ?? true);
			} catch (error) {
				const key = lostCodeOf(error) ?? undoProblemKey(apiIssues(error)[0]?.code ?? 'failed');
				const words =
					dateRefusal(error, (word, params) => this.transloco.translate(word, params)) ??
					this.transloco.translate(key, apiIssueParams(error));
				this.error.set(words === key ? this.transloco.translate('undo_problem_failed') : words);
			}
		} finally {
			this.busy.set(false);
		}
	}
}

/** Opens "Cheque bounced"; true when it went through. */
export async function askBounced(modals: NgbModal, ask: BouncedAsk): Promise<boolean> {
	const popup = modals.open(ReceiptBouncedPopup, {
		centered: true,
		windowClass: 'theme-modal',
		ariaLabelledBy: 'receipt_bounced_title',
	});
	(popup.componentInstance as ReceiptBouncedPopup).start(ask);
	return popup.result.then(
		(done) => !!done,
		() => false,
	);
}
