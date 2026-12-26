import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, type Observable } from 'rxjs';

import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { requestKey, rupees } from '@core/purchasing/purchasing-format';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { openingProblem } from './opening-words';

import type { AdvancePaperKind } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** A bill or an order that money paid ahead can go on. */
export interface AheadPaper {
	kind: AdvancePaperKind | 'order';
	id: string;
	number: string;
	leftINR: number;
}

/**
 * Money paid ahead put on what it pays: an advance a supplier holds, on one of their bills ("Set against a bill"), or a
 * customer's money lying on their account, on their orders and opening bills ("Use account money"), the oldest first
 * unless one is picked. The modal and fields are the supplier page's "Pay in advance" pop-up's.
 */
@Component({
	selector: 'app-money-ahead-popup',
	imports: [DateBox, FormsModule, NumberDirective, TranslocoModule],
	template: `
		<div class="modal-header">
			<h5
				class="mb-0"
				id="money_ahead_title"
			>
				{{ 'ahead_title_' + side() | transloco: { name: name() } }}
			</h5>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			></button>
		</div>
		<div class="modal-body theme-form theme-form-2">
			<p class="small text-muted">{{ 'ahead_help_' + side() | transloco: { held: inr(held()) } }}</p>
			<div class="row g-2">
				<div class="col-12">
					<label
						class="form-label-title"
						for="ahead_paper"
					>
						{{ 'ahead_paper_' + side() | transloco }}
					</label>
					<select
						class="form-select"
						id="ahead_paper"
						[ngModel]="paperId()"
						(ngModelChange)="choose($event)"
					>
						@if (side() === 'receivable') {
							<option value="">{{ 'ahead_oldest_first' | transloco }}</option>
						}
						@for (paper of papers(); track paper.id) {
							<option [value]="paper.id">
								{{ 'ahead_paper_line' | transloco: { number: paper.number, left: inr(paper.leftINR) } }}
							</option>
						}
					</select>
				</div>
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="ahead_amount"
					>
						{{ 'doc_amount' | transloco }}
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="ahead_amount"
							inputmode="decimal"
							autocomplete="off"
							[ngModel]="amount()"
							(ngModelChange)="amount.set($event)"
						/>
					</div>
					@if (tooMuch()) {
						<p class="small text-danger mb-0">{{ 'ahead_too_much' | transloco: { most: inr(most()) } }}</p>
					}
				</div>
				@if (side() === 'payable') {
					<div class="col-md-6">
						<label
							class="form-label-title"
							for="ahead_date"
						>
							{{ 'date' | transloco }}
						</label>
						<app-date-box
							boxId="ahead_date"
							field="advanceUse.date"
							[record]="paperId()"
							[follows]="follows()"
							[required]="true"
							[filled]="true"
							[(value)]="date"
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
				id="ahead_confirm"
				[disabled]="!canSave()"
				(click)="save()"
			>
				{{ 'ahead_confirm_' + side() | transloco: { amount: inr(amountValue() ?? 0) } }}
			</button>
		</div>
	`,
})
export class MoneyAheadPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(PartyOpeningsGateway);
	private readonly transloco = inject(TranslocoService);

	private readonly businessId = signal('');
	readonly name = signal('');
	readonly side = signal<'payable' | 'receivable'>('payable');
	/** What was paid ahead and is on nothing yet. */
	readonly held = signal(0);
	readonly papers = signal<readonly AheadPaper[]>([]);
	readonly paperId = signal('');
	readonly amount = signal('');
	/** The day an advance goes on a bill; the box fills in today. */
	readonly date = signal('');
	/** The advance's own day; the bill's come from its record. */
	readonly follows = signal<readonly DateThing[]>([]);
	private readonly dateBox = viewChild(DateBox);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** This form's own key, sent with every press: the money is used once. */
	private readonly key = requestKey('money-ahead');

	readonly paper = computed(() => this.papers().find((each) => each.id === this.paperId()) ?? null);
	/** The most that can go: what is held, and what the paper picked, or all of them, still ask for. */
	readonly most = computed(() => {
		const left = this.paper()?.leftINR ?? this.papers().reduce((sum, each) => sum + each.leftINR, 0);
		return Math.round(Math.min(this.held(), left) * 100) / 100;
	});
	readonly amountValue = computed(() => parseRupees(this.amount()));
	readonly tooMuch = computed(() => (this.amountValue() ?? 0) > this.most());
	readonly inr = (value: number) => rupees(value);

	start(
		business: { id: string; name: string },
		side: 'payable' | 'receivable',
		heldINR: number,
		papers: readonly AheadPaper[],
		advancesFrom: string | null = null,
	): void {
		this.businessId.set(business.id);
		this.name.set(business.name);
		this.side.set(side);
		this.held.set(heldINR);
		this.papers.set(papers);
		this.follows.set([{ event: 'advance', on: advancesFrom }]);
		this.choose(side === 'payable' ? (papers[0]?.id ?? '') : '');
	}

	/** Choosing a paper fills in the most that can go on it. */
	choose(id: string): void {
		this.paperId.set(id);
		this.amount.set(String(this.most()));
		this.error.set(null);
	}

	canSave(): boolean {
		// A customer's own money is used as of now: nothing asks for its day.
		const dayFits = this.side() === 'receivable' || (!!this.date() && !this.dateBox()?.invalid());
		return !this.busy() && !!this.amountValue() && !this.tooMuch() && dayFits;
	}

	private send(amountINR: number): Observable<unknown> {
		const paper = this.paper();
		if (paper && paper.kind !== 'order' && this.side() === 'payable')
			return this.gateway.useAdvance(this.businessId(), {
				requestKey: this.key,
				kind: paper.kind,
				id: paper.id,
				amountINR,
				date: this.date(),
			});
		return this.gateway.useAccountMoney(this.businessId(), {
			requestKey: this.key,
			amountINR,
			allocations: paper ? [{ orderId: paper.id, amountINR }] : [],
		});
	}

	async save(): Promise<void> {
		const value = this.amountValue();
		if (value === null || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			this.modal.close(await firstValueFrom(this.send(value)));
		} catch (error) {
			this.error.set(openingProblem(this.transloco, error));
		} finally {
			this.busy.set(false);
		}
	}
}
