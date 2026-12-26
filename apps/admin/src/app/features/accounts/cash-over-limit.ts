import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, type NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { CashGateway } from '@core/cash/cash.gateway';
import { apiIssueParams, apiIssues, rupees, shortDate } from '@core/purchasing/purchasing-format';

import type { CashOverLimitChoices, CashOverLimitPick } from '@saha-textile/contracts';

/** The answer that is not one of the exceptions: paid anyway, and not counted as an expense for income tax. */
const NOT_DEDUCTIBLE: CashOverLimitPick = 'not_deductible';

/**
 * A payment in cash refused until it is answered: who, the day, the limit and their cash of the day with this payment.
 * One press may pay several people above it (salaries): all their names, how many, and the largest of their totals.
 */
export interface CashOverLimitAsk {
	payee: string;
	people: number;
	day: string;
	limitINR: number;
	totalINR: number;
}

/** The figures of a payment refused with `cash_payment_over_limit`; null for any other refusal. */
export function cashOverLimitAsk(error: unknown): CashOverLimitAsk | null {
	if (apiIssues(error)[0]?.code !== 'cash_payment_over_limit') return null;
	const values = apiIssueParams(error);
	return {
		payee: String(values['payee'] ?? ''),
		people: Number(values['people'] ?? 1),
		day: String(values['day'] ?? ''),
		limitINR: Number(values['limitINR'] ?? 0),
		totalINR: Number(values['totalINR'] ?? 0),
	};
}

/**
 * Cash above the day's income-tax limit for one person (audit A-70): what the payment is, one of the exceptions the law
 * allows on that day, or paid anyway and not deductible. The answer stays on the payment and is listed for the CA. The
 * exceptions are rule data, read from the API for the payment's own day; the reason pop-up's modal and the theme
 * dropdown.
 */
@Component({
	selector: 'app-cash-over-limit-popup',
	imports: [TranslocoModule, Select2],
	template: `
		@if (ask(); as a) {
			<div class="modal-header">
				<h2 id="cash_over_limit_title">{{ 'cash_over_limit_title' | transloco }}</h2>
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
				<p>
					{{
						(a.people > 1 ? 'cash_over_limit_body_many' : 'cash_over_limit_body')
							| transloco
								: { payee: a.payee, day: day(a.day), total: inr(a.totalINR), limit: inr(a.limitINR) }
					}}
				</p>
				<label
					class="form-label-title"
					id="cash_over_limit_label"
				>
					{{ 'cash_over_limit_label' | transloco }}
					<span class="theme-color required-dot ms-2">*</span>
				</label>
				<select2
					class="custom-select keep-case d-block"
					id="cash_over_limit_pick"
					ariaLabelledby="cash_over_limit_label"
					[data]="options()"
					[value]="pick() ?? ''"
					[placeholder]="'cash_over_limit_choose' | transloco"
					[noResultMessage]="'no_data_found' | transloco"
					(update)="choose($event)"
				/>
				<p class="help-text">{{ 'cash_over_limit_help' | transloco }}</p>
				@if (failed()) {
					<div
						class="alert alert-warning d-flex align-items-start mt-3 mb-0 gap-2"
						role="alert"
					>
						<i class="ri-error-warning-line mt-1"></i>
						<div>{{ 'cash_over_limit_no_list' | transloco }}</div>
					</div>
				}
			</div>
			<div class="modal-footer">
				<button
					type="button"
					class="btn btn-outline"
					(click)="modal.dismiss()"
				>
					{{ 'cancel' | transloco }}
				</button>
				<button
					type="button"
					class="btn btn-theme"
					id="cash_over_limit_confirm"
					[disabled]="!pick()"
					(click)="modal.close(pick())"
				>
					{{ 'cash_over_limit_confirm' | transloco }}
				</button>
			</div>
		}
	`,
})
export class CashOverLimitPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(CashGateway);
	private readonly transloco = inject(TranslocoService);

	readonly ask = signal<CashOverLimitAsk | null>(null);
	readonly pick = signal<CashOverLimitPick | null>(null);
	private readonly exceptions = signal<CashOverLimitChoices['exceptions']>([]);
	readonly failed = signal(false);
	readonly inr = rupees;
	readonly day = shortDate;

	/** The exceptions of the day, then "Paid anyway, not deductible". */
	readonly options = computed<Select2Data>(() => [
		...this.exceptions().map((exception) => ({ value: exception.key, label: exception.name })),
		{ value: NOT_DEDUCTIBLE, label: this.transloco.translate('cash_not_deductible') },
	]);

	async start(ask: CashOverLimitAsk): Promise<void> {
		this.ask.set(ask);
		try {
			const choices = await firstValueFrom(
				this.gateway.overLimitChoices({ day: ask.day, totalINR: ask.totalINR }),
			);
			this.exceptions.set(choices.exceptions);
		} catch {
			// The list could not be read: the pop-up says so, and "Paid anyway" can still be chosen.
			this.failed.set(true);
		}
	}

	choose(event: Select2UpdateEvent): void {
		this.pick.set(String(event.value ?? '') || null);
	}
}

/** Asks what a payment above the limit is; null when the person closed the question, so nothing is paid. */
export async function askCashOverLimit(modals: NgbModal, ask: CashOverLimitAsk): Promise<CashOverLimitPick | null> {
	const popup = modals.open(CashOverLimitPopup, {
		centered: true,
		windowClass: 'theme-modal',
		ariaLabelledBy: 'cash_over_limit_title',
	});
	void (popup.componentInstance as CashOverLimitPopup).start(ask);
	return popup.result.catch(() => null) as Promise<CashOverLimitPick | null>;
}

/**
 * A payment's sender that asks when the payment is refused for the limit, and sends it again with the answer. The
 * answer is kept for the payment, so another question on the way ("Book it on <day>?", "The same payment again?") never
 * asks it twice. A question closed throws the refusal as it came, for the screen to show in words.
 */
export function askingOverLimit<T, A extends unknown[]>(
	modals: NgbModal,
	send: (cashOverLimit: CashOverLimitPick | null, ...rest: A) => Promise<T>,
): (...rest: A) => Promise<T> {
	let pick: CashOverLimitPick | null = null;
	return async (...rest) => {
		try {
			return await send(pick, ...rest);
		} catch (error) {
			const ask = pick ? null : cashOverLimitAsk(error);
			if (!ask) throw error;
			pick = await askCashOverLimit(modals, ask);
			if (!pick) throw error;
			return send(pick, ...rest);
		}
	};
}
