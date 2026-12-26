import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { dateWords } from '@core/i18n/date-language';

import type { DocumentSignatureView } from '@saha-textile/contracts';

/**
 * Use a saved signature (payroll documents brief PD6, revision 6, approved 2 Dec 2026): every signature saved in
 * these books, newest first, with whose it is, the formats using it, and when and by whom it was saved. Choosing one
 * points the format at the same file: nothing is uploaded, nothing is copied.
 */
@Component({
	selector: 'app-saved-signatures',
	imports: [TranslocoModule],
	template: `
		<div class="modal-header">
			<h2 id="saved_signatures_title">{{ 'docf_sig_saved_title' | transloco }}</h2>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</button>
		</div>
		<div class="modal-body">
			<p class="text-muted">{{ 'docf_sig_saved_body' | transloco }}</p>
			<div
				class="sgs-list"
				role="radiogroup"
				[attr.aria-label]="'docf_sig_saved_title' | transloco"
			>
				@for (row of signatures(); track row.id) {
					<label
						class="sgs-item"
						[class.is-on]="chosen() === row.id"
					>
						<input
							type="radio"
							class="form-check-input"
							name="saved_signature"
							[value]="row.id"
							[checked]="chosen() === row.id"
							(change)="chosen.set(row.id)"
						/>
						<img
							[src]="row.imageUrl"
							[alt]="row.name"
						/>
						<span>
							<b>{{ row.name || ('docf_sig_unnamed' | transloco) }}</b>
							@if (row.title) {
								· {{ row.title }}
							}
							<small>{{ 'docf_sig_on' | transloco: { list: usedOn(row) } }}</small>
							<small>
								{{
									'docf_sig_saved_when'
										| transloco: { when: day(row.savedAt), who: row.savedByName || row.savedBy }
								}}
							</small>
						</span>
					</label>
				} @empty {
					<p class="text-muted mb-0">{{ 'docf_sig_none_saved' | transloco }}</p>
				}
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
				id="saved_signature_use"
				[disabled]="!picked()"
				(click)="modal.close(picked())"
			>
				{{ 'docf_sig_use_this' | transloco }}
			</button>
		</div>
	`,
	styles: `
		.sgs-list {
			display: grid;
			gap: 8px;
		}
		.sgs-item {
			display: grid;
			grid-template-columns: auto 150px minmax(0, 1fr);
			gap: 12px;
			align-items: center;
			padding: 8px 10px;
			border: 1px solid var(--bs-border-color);
			border-radius: 8px;
			cursor: pointer;
			&.is-on {
				border-color: var(--theme-color);
			}
			img {
				width: 150px;
				height: 50px;
				object-fit: contain;
				border-radius: 6px;
				background: conic-gradient(#e6e6e6 25%, #fff 0 50%, #e6e6e6 0 75%, #fff 0) 0 0 / 10px 10px;
			}
			small {
				display: block;
				color: var(--admin-muted);
			}
			@media (max-width: 575px) {
				grid-template-columns: auto minmax(0, 1fr);
				span {
					grid-column: 1 / -1;
				}
			}
		}
	`,
})
export class SavedSignatures {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);

	readonly signatures = signal<DocumentSignatureView[]>([]);
	readonly chosen = signal<string | null>(null);
	readonly picked = computed(() => this.signatures().find((row) => row.id === this.chosen()) ?? null);

	/** "Payslip · Saha Textile standard, Tax invoice · Compact", or "not on any format yet". */
	usedOn(row: DocumentSignatureView): string {
		if (!row.usedOn.length) return this.transloco.translate('docf_sig_on_none');
		return row.usedOn
			.map((entry) => {
				const [doc = '', ...name] = entry.split(':');
				return `${this.transloco.translate(`docf_doc_${doc}`)} · ${name.join(':')}`;
			})
			.join(', ');
	}

	day(iso: string): string {
		return dateWords(
			new Date(iso).toLocaleDateString('en-IN', {
				timeZone: 'Asia/Kolkata',
				day: 'numeric',
				month: 'long',
				year: 'numeric',
			}),
		);
	}
}
