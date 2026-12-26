import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import type { DocumentKind, DocumentOutput } from '@saha-textile/contracts';

/** The documents as the pop-up groups them (F04): two columns, Sales and Purchases left, the rest right. */
const COLUMNS: ReadonlyArray<ReadonlyArray<{ group: string; docs: readonly DocumentKind[] }>> = [
	[
		{
			group: 'sales',
			docs: [
				'taxInvoice',
				'creditNote',
				'debitNote',
				// Order to Invoice brief, picture 24: an extra charge's debit note prints as a supplementary invoice.
				'supplementaryInvoice',
				// Date rules, QG: a credit note made after the last day to lower GST, and the debit note undoing one.
				'commercialNote',
				'receipt',
				'refundVoucher',
				'deliveryChallan',
			],
		},
		{
			group: 'purchases',
			docs: ['purchaseOrder', 'purchaseEntry', 'purchaseReturnNote', 'selfInvoice', 'paymentVoucher'],
		},
	],
	[
		{ group: 'parcels', docs: ['stockOutNote', 'packingSlip', 'returnNote'] },
		{ group: 'stock', docs: ['stockAdjustment', 'stockCount', 'openingStock', 'journal'] },
		// Payroll documents (payroll documents brief PD1, approved 2 Dec 2026): made in the builder like the rest.
		// A person's sales commission for a payroll month (Payroll › Sales commission, its Print buttons).
		{ group: 'payroll', docs: ['payslip', 'revisionLetter', 'form16', 'commissionStatement'] },
		// Locations brief §9 (9.1): the statements, made as a PDF or an Excel workbook.
		{ group: 'statements', docs: ['profitAndLoss', 'balanceSheet', 'plByLocation'] },
	],
];

/** §9: the documents whose formats may make an Excel workbook. */
const STATEMENTS: readonly DocumentKind[] = ['profitAndLoss', 'balanceSheet', 'plByLocation'];

/** A document's name inside a sentence: only its first letter lowered, so "Form 16, Part B (salary TDS)" keeps its capitals. */
export function inSentence(name: string): string {
	const [first = '', second = ''] = name;
	return second && second === second.toUpperCase() && second !== second.toLowerCase()
		? name
		: first.toLowerCase() + name.slice(1);
}

/**
 * Make new layout: which document? (bundle builder brief F04, approved 2026-11-22). The builder that opens offers
 * only what that document can show; it starts from our format or from blank.
 */
@Component({
	selector: 'app-make-layout-popup',
	imports: [FormsModule, TranslocoModule],
	template: `
		<div class="modal-header">
			<h2 id="docf_make_title">{{ 'docf_make_title' | transloco }}</h2>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</button>
		</div>
		<div class="modal-body text-start">
			<p class="text-muted">{{ 'docf_make_body' | transloco }}</p>
			<div class="row g-3">
				@for (column of columns; track $index) {
					<div class="col-sm-6">
						@for (part of column; track part.group) {
							<h6 class="text-uppercase text-muted small mt-2 mb-1">
								{{ 'docf_group_' + part.group | transloco }}
							</h6>
							@for (kind of part.docs; track kind) {
								<div class="form-check">
									<input
										class="form-check-input"
										type="radio"
										name="docf_doc"
										[id]="'docf_pick_' + kind"
										[checked]="doc() === kind"
										(change)="doc.set(kind)"
									/>
									<label
										class="form-check-label"
										[for]="'docf_pick_' + kind"
									>
										{{ 'docf_doc_' + kind | transloco }}
									</label>
								</div>
							}
						}
					</div>
				}
			</div>
			<div class="d-flex align-items-center mt-3 flex-wrap gap-3">
				<strong>{{ 'docf_start_from' | transloco }}</strong>
				<div class="form-check form-check-inline mb-0">
					<input
						class="form-check-input"
						type="radio"
						name="docf_from"
						id="docf_from_ours"
						[checked]="from() === 'ours'"
						(change)="from.set('ours')"
					/>
					<label
						class="form-check-label"
						for="docf_from_ours"
					>
						{{ 'docf_from_ours' | transloco }}
					</label>
				</div>
				<div class="form-check form-check-inline mb-0">
					<input
						class="form-check-input"
						type="radio"
						name="docf_from"
						id="docf_from_blank"
						[checked]="from() === 'blank'"
						(change)="from.set('blank')"
					/>
					<label
						class="form-check-label"
						for="docf_from_blank"
					>
						{{ 'docf_from_blank' | transloco }}
					</label>
				</div>
			</div>
			@if (statement()) {
				<div class="d-flex align-items-center mt-3 flex-wrap gap-3">
					<strong>{{ 'docf_makes' | transloco }}</strong>
					<div class="btn-group">
						@for (kind of outputs; track kind) {
							<button
								type="button"
								class="btn btn-sm"
								[id]="'docf_make_' + kind"
								[class.btn-theme]="output() === kind"
								[class.btn-outline]="output() !== kind"
								(click)="output.set(kind)"
							>
								{{ 'docf_output_' + kind | transloco }}
							</button>
						}
					</div>
				</div>
			}
			<div class="mt-3">
				<label
					class="form-label"
					for="docf_new_name"
				>
					{{ 'docf_layout_name' | transloco }}
				</label>
				<input
					class="form-control"
					id="docf_new_name"
					maxlength="60"
					[ngModel]="name()"
					(ngModelChange)="name.set($event)"
				/>
			</div>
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
				id="docf_make_continue"
				[disabled]="!ready()"
				(click)="
					modal.close({
						doc: doc(),
						from: from(),
						name: name().trim(),
						output: statement() ? output() : 'pdf',
					})
				"
			>
				{{ 'docf_continue' | transloco: { doc: sentenceName('docf_doc_' + doc() | transloco) } }}
			</button>
		</div>
	`,
})
export class MakeLayoutPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);

	readonly columns = COLUMNS;
	readonly doc = signal<DocumentKind>('taxInvoice');
	readonly from = signal<'ours' | 'blank'>('ours');
	/** §9: "Make new layout" asks PDF or Excel for a statement; every other document makes a PDF. */
	readonly output = signal<DocumentOutput>('pdf');
	readonly outputs: readonly DocumentOutput[] = ['pdf', 'xlsx'];
	readonly statement = computed(() => STATEMENTS.includes(this.doc()));
	readonly name = signal(this.transloco.translate('docf_new_layout'));
	readonly ready = computed(() => this.name().trim().length > 0);
	readonly sentenceName = inSentence;
}
