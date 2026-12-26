import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ExpenseBillsGateway, expenseBillProblemKey } from '@core/purchasing/expense-bills.gateway';
import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { apiIssueParams, apiProblem, requestKey } from '@core/purchasing/purchasing-format';
import { bankLedgers, cashLedgers } from '@features/accounts/cash-bank-ledgers';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { rupees } from '@features/accounts/ledger-helpers';
import { PAYMENT_MODES, parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { Ledger, PaymentMode } from '@saha-textile/contracts';

/** Which of the supplier page's two steps the pop-up is for. */
export type PrepayStep = 'advance' | 'use';

/**
 * Brief 26 revision 10, H3: the supplier page's "Pay in advance" (a payment voucher to Advances to suppliers) and "Used
 * this month" (what was used of a prepaid recharge, moved to the supplier's expense ledger). The modal and fields are
 * the expense bill's Pay pop-up's as built; nothing of its own to style.
 */
@Component({
	selector: 'app-supplier-prepay-popup',
	imports: [NumberDirective, FormsModule, TranslocoModule],
	template: `
		<div class="modal-header">
			<h5 class="mb-0">{{ 'supplier_prepay_title_' + step() | transloco: { name: name() } }}</h5>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			></button>
		</div>
		<div class="modal-body theme-form theme-form-2">
			<p class="small text-muted">
				{{ 'supplier_prepay_help_' + step() | transloco: { left: inr(left()) } }}
			</p>
			<div class="row g-2">
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="prepay_amount"
					>
						{{ 'doc_amount' | transloco }}
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="prepay_amount"
							inputmode="decimal"
							autocomplete="off"
							ngbAutofocus
							[ngModel]="amount()"
							(ngModelChange)="amount.set($event)"
						/>
					</div>
				</div>
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="prepay_date"
					>
						{{ 'date' | transloco }}
					</label>
					<input
						class="form-control"
						id="prepay_date"
						type="date"
						[max]="today"
						[ngModel]="date()"
						(ngModelChange)="date.set($event)"
					/>
				</div>
				@if (step() === 'advance') {
					<div class="col-md-6">
						<label
							class="form-label-title"
							for="prepay_mode"
						>
							{{ 'payment_how' | transloco }}
						</label>
						<select
							class="form-select"
							id="prepay_mode"
							[ngModel]="mode()"
							(ngModelChange)="mode.set($event)"
						>
							@for (m of modes; track m) {
								<option [value]="m">{{ 'payment_mode_' + m | transloco }}</option>
							}
						</select>
					</div>
					@if (choosesFrom()) {
						<div class="col-md-6">
							<label
								class="form-label-title"
								for="prepay_bank"
							>
								{{ 'cn_refund_from' | transloco }}
							</label>
							<select
								class="form-select"
								id="prepay_bank"
								[ngModel]="paidFrom()"
								(ngModelChange)="paidFrom.set($event)"
							>
								<option value="">—</option>
								@for (b of payFrom(); track b.id) {
									<option [value]="b.id">{{ b.name }}</option>
								}
							</select>
						</div>
					}
					<div class="col-12">
						<label
							class="form-label-title"
							for="prepay_reference"
						>
							{{ 'payment_reference' | transloco }}
						</label>
						<input
							class="form-control"
							id="prepay_reference"
							maxlength="80"
							[ngModel]="reference()"
							(ngModelChange)="reference.set($event)"
						/>
					</div>
				} @else {
					<div class="col-12">
						<label
							class="form-label-title"
							for="prepay_note"
						>
							{{ 'supplier_prepay_note' | transloco }}
						</label>
						<input
							class="form-control"
							id="prepay_note"
							maxlength="200"
							[ngModel]="note()"
							(ngModelChange)="note.set($event)"
						/>
					</div>
				}
			</div>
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
				id="prepay_confirm"
				[disabled]="!canSave()"
				(click)="save()"
			>
				{{ 'supplier_prepay_confirm_' + step() | transloco: { amount: inr(amountValue() ?? 0) } }}
			</button>
		</div>
	`,
})
export class SupplierPrepayPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(ExpenseBillsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly modes = PAYMENT_MODES;
	get today(): string {
		return todayInIndia();
	}
	readonly step = signal<PrepayStep>('advance');
	readonly supplierId = signal('');
	readonly name = signal('');
	/** "Used this month": what is still prepaid, the most that can be moved. */
	readonly left = signal(0);
	readonly amount = signal('');
	readonly date = signal(todayInIndia());
	readonly mode = signal<PaymentMode>('bank_transfer');
	readonly paidFrom = signal('');
	readonly reference = signal('');
	readonly note = signal('');
	readonly banks = signal<Ledger[]>([]);
	readonly cash = signal<Ledger[]>([]);
	/** Where it can be paid from: the cash ledgers for cash, else the banks. */
	readonly payFrom = computed(() => (this.mode() === 'cash' ? this.cash() : this.banks()));
	/** "Paid from" shows only when it could come from more than one of them. */
	readonly choosesFrom = computed(() => this.payFrom().length > 1);
	/** The ledger picked, when it is one this way of paying can come from. */
	private readonly from = computed(() => this.payFrom().find((ledger) => ledger.id === this.paidFrom())?.id ?? null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** This form's own key, sent with every press: the money moves once. */
	private readonly key = requestKey('supplier-prepay');
	readonly amountValue = computed(() => parseRupees(this.amount()));
	readonly inr = (value: number) => rupees(Math.round(value * 100));

	async start(step: PrepayStep, supplier: { id: string; name: string }, left = 0): Promise<void> {
		this.step.set(step);
		this.supplierId.set(supplier.id);
		this.name.set(supplier.name);
		this.left.set(left);
		if (step === 'use') this.amount.set(left > 0 ? String(left) : '');
		if (step === 'advance') {
			const chart = await firstValueFrom(this.ledgers.chart()).catch(() => undefined);
			// With several banks the API asks which one paid, and there would be none here to choose.
			if (!chart) this.error.set(this.transloco.translate('rf_ledgers_failed'));
			this.banks.set(bankLedgers(chart));
			this.cash.set(cashLedgers(chart));
		}
	}

	canSave(): boolean {
		const value = this.amountValue();
		if (this.busy() || value === null || value <= 0 || !this.date()) return false;
		if (this.step() === 'use') return value <= this.left() + 0.005;
		return !this.choosesFrom() || !!this.from();
	}

	async save(): Promise<void> {
		const value = this.amountValue();
		if (value === null || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const done =
				this.step() === 'advance'
					? // Cash above the day's limit for one person is asked about, then sent again (audit A-70).
						await askingOverLimit(this.modals, (cashOverLimit) =>
							firstValueFrom(
								this.gateway.payAdvance(this.supplierId(), {
									amountINR: value,
									paidOn: this.date(),
									mode: this.mode(),
									reference: this.reference().trim() || null,
									paidFromLedgerId: this.choosesFrom() ? this.from() : null,
									cashOverLimit,
									requestKey: this.key,
								}),
							),
						)()
					: await firstValueFrom(
							this.gateway.useUp(this.supplierId(), {
								amountINR: value,
								date: this.date(),
								note: this.note().trim(),
								requestKey: this.key,
							}),
						);
			this.modal.close(done);
		} catch (error) {
			const known = expenseBillProblemKey(apiProblem(error, ''), apiIssueParams(error));
			this.error.set(
				known ? this.transloco.translate(known.key, known.params) : purchaseRefusal(error, this.transloco),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
