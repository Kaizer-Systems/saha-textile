import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { dayBefore } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { requestKey, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { openingProblem } from './opening-words';

import type { DateFieldId, LedgerSide, PartyOpeningKind, PartyOpenings } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/**
 * "Add an opening balance" on a supplier's or a customer's page: one bill still unpaid, or money paid ahead, when the
 * books started. When an import brought their balance in as one sum, the bill is entered as a part of it. The modal and
 * fields are the supplier page's "Pay in advance" pop-up's; nothing of its own to style.
 */
@Component({
	selector: 'app-party-opening-popup',
	imports: [DateBox, FormsModule, NumberDirective, TranslocoModule],
	template: `
		<div class="modal-header">
			<h5
				class="mb-0"
				id="party_opening_title"
			>
				{{ 'po_add_title' | transloco: { name: name() } }}
			</h5>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			></button>
		</div>
		<div class="modal-body theme-form theme-form-2">
			<p class="small text-muted">{{ 'po_add_help' | transloco: { day: day(last()) } }}</p>
			<div class="row g-2">
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="opening_kind"
					>
						{{ 'po_what' | transloco }}
					</label>
					<select
						class="form-select"
						id="opening_kind"
						[ngModel]="kind()"
						(ngModelChange)="setKind($event)"
					>
						@for (each of kinds; track each) {
							<option [value]="each">{{ 'po_kind_' + side() + '_' + each | transloco }}</option>
						}
					</select>
				</div>
				@if (lines().length) {
					<div class="col-md-6">
						<label
							class="form-label-title"
							for="opening_line"
						>
							{{ 'po_part_of' | transloco }}
						</label>
						<select
							class="form-select"
							id="opening_line"
							[ngModel]="line()"
							(ngModelChange)="line.set($event)"
						>
							<option value="">{{ 'po_part_of_none' | transloco }}</option>
							@for (each of lines(); track each.key) {
								<option [value]="each.key">
									{{ 'po_part_of_line' | transloco: { name: each.name, left: inr(each.leftINR) } }}
								</option>
							}
						</select>
					</div>
				}
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="opening_number"
					>
						{{ 'po_number_' + kind() | transloco }}
					</label>
					<input
						class="form-control"
						id="opening_number"
						maxlength="60"
						autocomplete="off"
						ngbAutofocus
						[ngModel]="number()"
						(ngModelChange)="number.set($event)"
					/>
				</div>
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="opening_date"
					>
						{{ 'date' | transloco }}
					</label>
					<app-date-box
						boxId="opening_date"
						[field]="dateField()"
						[precedes]="booksEve()"
						[required]="true"
						[(value)]="date"
					/>
				</div>
				@if (kind() === 'bill') {
					<div class="col-md-6">
						<label
							class="form-label-title"
							for="opening_due"
						>
							{{ 'po_due_day' | transloco }}
						</label>
						<app-date-box
							boxId="opening_due"
							field="partyOpening.dueOn"
							[follows]="billDay()"
							[required]="true"
							[(value)]="dueOn"
						/>
					</div>
				}
				<div class="col-md-6">
					<label
						class="form-label-title"
						for="opening_amount"
					>
						{{ 'po_amount_' + kind() | transloco }}
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="opening_amount"
							inputmode="decimal"
							autocomplete="off"
							[ngModel]="amount()"
							(ngModelChange)="amount.set($event)"
						/>
					</div>
				</div>
				<div class="col-12">
					<label
						class="form-label-title"
						for="opening_note"
					>
						{{ 'note' | transloco }}
					</label>
					<input
						class="form-control"
						id="opening_note"
						maxlength="300"
						[ngModel]="note()"
						(ngModelChange)="note.set($event)"
					/>
				</div>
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
				id="opening_confirm"
				[disabled]="!canSave()"
				(click)="save()"
			>
				{{ 'po_add_confirm' | transloco }}
			</button>
		</div>
	`,
})
export class PartyOpeningPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(PartyOpeningsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly kinds: readonly PartyOpeningKind[] = ['bill', 'advance'];
	private readonly businessId = signal('');
	readonly name = signal('');
	readonly side = signal<LedgerSide>('payable');
	private readonly openings = signal<PartyOpenings | null>(null);
	readonly kind = signal<PartyOpeningKind>('bill');
	readonly line = signal('');
	readonly number = signal('');
	readonly date = signal('');
	readonly dueOn = signal('');
	readonly amount = signal('');
	readonly note = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** This form's own key, sent with every press: it is entered once. */
	private readonly key = requestKey('party-opening');

	/** The last day an opening balance can be of: the day before the books start. */
	readonly last = computed(() => {
		const start = this.openings()?.booksStartOn;
		return start ? dayBefore(start) : '';
	});
	readonly booksEve = computed((): DateThing[] => [{ event: 'books_eve', on: this.last() || null }]);
	/** A supplier's bill is a paper of theirs, kept only so long; our own old invoice and money paid ahead are of any day. */
	readonly dateField = computed((): DateFieldId =>
		this.side() === 'payable' && this.kind() === 'bill' ? 'partyOpening.billDate' : 'partyOpening.date',
	);
	/** It falls due on its own day or after it. */
	readonly billDay = computed((): DateThing[] => [{ event: 'bill', on: this.date() || null }]);
	private readonly dayBoxes = viewChildren(DateBox);
	/** The sums an import brought in that this side and kind can be a part of. */
	readonly lines = computed(() =>
		(this.openings()?.broughtIn ?? [])
			.filter((each) => each.side === this.side() && each.kind === this.kind())
			.map((each) => ({ ...each, key: `${each.voucherId}:${each.line}` })),
	);
	readonly inr = (value: number) => rupees(value);
	readonly day = (value: string) => shortDate(value);

	start(business: { id: string; name: string }, side: LedgerSide, openings: PartyOpenings): void {
		this.businessId.set(business.id);
		this.name.set(business.name);
		this.side.set(side);
		this.openings.set(openings);
		this.setKind('bill');
	}

	/** Another kind is part of another sum: a sum that has this party's own name is picked, else none is guessed. */
	setKind(kind: PartyOpeningKind): void {
		this.kind.set(kind);
		const own = this.lines().find((each) => each.name.trim().toLowerCase() === this.name().trim().toLowerCase());
		this.line.set(own?.key ?? '');
	}

	private readonly amountValue = computed(() => parseRupees(this.amount()));

	canSave(): boolean {
		const value = this.amountValue();
		if (this.busy() || !value || !this.number().trim() || !this.date()) return false;
		if (this.dayBoxes().some((box) => box.invalid())) return false;
		return this.kind() === 'advance' || !!this.dueOn();
	}

	async save(): Promise<void> {
		const value = this.amountValue();
		if (value === null || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		const part = this.lines().find((each) => each.key === this.line());
		try {
			this.modal.close(
				await firstValueFrom(
					this.gateway.add(this.businessId(), {
						requestKey: this.key,
						side: this.side(),
						kind: this.kind(),
						number: this.number().trim(),
						date: this.date(),
						dueOn: this.kind() === 'bill' ? this.dueOn() : null,
						amountINR: value,
						note: this.note().trim() || null,
						broughtIn: part ? { voucherId: part.voucherId, line: part.line } : null,
					}),
				),
			);
		} catch (error) {
			this.error.set(openingProblem(this.transloco, error));
		} finally {
			this.busy.set(false);
		}
	}
}
