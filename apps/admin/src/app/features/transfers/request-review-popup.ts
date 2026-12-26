import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { addDays } from '@saha-textile/core-domain/purchasing';

import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';

import { quantityText } from './transfer-format';

/** Needed by: from today up to this many days ahead (the server refuses any other day). */
export const NEEDED_BY_DAYS = 30;

/** One item asked from one store, as the grid's box holds it. */
export interface AskedLine {
	variantId: string;
	title: string;
	sku: string;
	soldBy: 'piece' | 'metre';
	/** Free at the sending store when the box was filled. */
	free: number;
	quantity: number;
}

/** One sending store and everything asked from it: one request. */
export interface AskedStore {
	id: string;
	name: string;
	store: boolean;
	lines: AskedLine[];
}

/** What the grid hands the review: where the stock goes, and each store's lines. */
export interface ReviewStart {
	toId: string;
	toName: string;
	stores: AskedStore[];
}

/** Pieces, and fabric in metres, as one short phrase. */
export function piecesWords(
	lines: readonly Pick<AskedLine, 'soldBy' | 'quantity'>[],
	t: (key: string, params?: object) => string,
): string {
	const pieces = lines.filter((l) => l.soldBy === 'piece').reduce((sum, l) => sum + l.quantity, 0);
	const tenths = lines.filter((l) => l.soldBy === 'metre').reduce((sum, l) => sum + l.quantity, 0);
	return [
		...(pieces || !tenths ? [t(pieces === 1 ? 'tr_multi_piece_one' : 'tr_multi_pieces', { count: pieces })] : []),
		...(tenths ? [quantityText(tenths, 'metre')] : []),
	].join(' + ');
}

/**
 * Request from several stores at once, the review (part 7, locations brief §8b, 8.4, approved 11 Dec 2026): the items
 * grouped by the store they come from, one request per store with all its items; Needed by from today up to 30 days
 * ahead and a note for the stores; Send makes every request at once. A store whose request is refused stays here with
 * its reason while the others go; Back returns to the grid with its boxes as they were.
 */
@Component({
	selector: 'app-request-review-popup',
	template: `
		@if (start(); as s) {
			<div class="modal-header">
				<div>
					<h5
						class="modal-title"
						id="tr_review_title"
					>
						{{
							(stores().length === 1 ? 'tr_review_title_one' : 'tr_review_title')
								| transloco: { count: stores().length }
						}}
					</h5>
					<small class="text-muted">{{ 'tr_review_sub' | transloco: { place: s.toName } }}</small>
				</div>
			</div>
			<div class="modal-body">
				@for (store of stores(); track store.id) {
					<div
						class="mb-3"
						[attr.id]="'tr_review_' + store.id"
					>
						<div class="d-flex justify-content-between align-items-baseline">
							<h6 class="mb-1">
								{{ store.name }}
								<small class="text-muted fw-normal">
									· {{ (store.store ? 'tr_review_store' : 'tr_review_warehouse') | transloco }}
								</small>
							</h6>
							<small class="text-muted">{{ blockWords(store) }}</small>
						</div>
						<div class="table-responsive datatable-wrapper border-table">
							<table class="all-package theme-table no-footer mb-0 table">
								<thead>
									<tr>
										<th class="holds-name text-start">{{ 'counter_item' | transloco }}</th>
										<th class="tr-num holds-count">{{ 'tr_review_free_there' | transloco }}</th>
										<th class="tr-num holds-count">{{ 'tr_review_asking' | transloco }}</th>
									</tr>
								</thead>
								<tbody>
									@for (line of store.lines; track line.variantId) {
										<tr>
											<td class="text-start">
												<span
													class="name-lines"
													[title]="line.title"
												>
													{{ line.title }}
												</span>
												<small class="d-block text-muted">{{ line.sku }}</small>
											</td>
											<td class="tr-num">{{ text(line.free, line.soldBy) }}</td>
											<td class="tr-num">
												<b>{{ text(line.quantity, line.soldBy) }}</b>
											</td>
										</tr>
									}
								</tbody>
							</table>
						</div>
						@if (problemOf(store.id); as p) {
							<div
								class="alert alert-danger small mt-2 mb-0 py-2"
								role="alert"
							>
								{{ p.key | transloco: p.params }}
							</div>
						}
					</div>
				}
				<div class="row g-3">
					<div class="col-md-5">
						<label
							class="form-label"
							for="tr_review_needed_by"
						>
							{{ 'tr_needed_by' | transloco }}
						</label>
						<input
							class="form-control"
							id="tr_review_needed_by"
							type="date"
							[min]="today"
							[max]="lastDay"
							[ngModel]="neededBy()"
							(ngModelChange)="neededBy.set($event)"
						/>
						<small class="text-muted">{{ 'tr_review_needed_by_help' | transloco }}</small>
					</div>
					<div class="col-md-7">
						<label
							class="form-label"
							for="tr_review_note"
						>
							{{ 'tr_review_note' | transloco }}
						</label>
						<input
							class="form-control"
							id="tr_review_note"
							maxlength="500"
							[ngModel]="note()"
							(ngModelChange)="note.set($event)"
						/>
					</div>
				</div>
				<div class="alert alert-info small mt-3 mb-0 py-2">
					<i class="ri-information-line"></i>
					{{ 'tr_review_info' | transloco }}
				</div>
				@if (sentNote()) {
					<div
						class="alert alert-success small mt-2 mb-0 py-2"
						role="status"
					>
						{{ sentNote() }}
					</div>
				}
			</div>
			<div class="modal-footer">
				<button
					type="button"
					class="btn btn-outline"
					(click)="back()"
				>
					{{ 'tr_review_back' | transloco }}
				</button>
				<button
					type="button"
					class="btn btn-theme"
					id="tr_review_send"
					[disabled]="!stores().length || busy() || !dateOk()"
					(click)="send()"
				>
					<i class="ri-send-plane-line"></i>
					{{
						(stores().length === 1 ? 'tr_review_send_one' : 'tr_review_send')
							| transloco: { count: stores().length }
					}}
				</button>
			</div>
		}
	`,
	styles: `
		.tr-num {
			text-align: right !important;
			font-variant-numeric: tabular-nums;
		}
	`,
	imports: [TranslocoModule, FormsModule],
})
export class RequestReviewPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(TransfersGateway);
	private readonly transloco = inject(TranslocoService);

	get today(): string {
		return todayInIndia();
	}
	readonly lastDay = addDays(this.today, NEEDED_BY_DAYS);
	readonly start = signal<ReviewStart | null>(null);
	/** The stores still to send: a sent one leaves the popup. */
	readonly stores = signal<AskedStore[]>([]);
	readonly neededBy = signal('');
	readonly note = signal('');
	readonly busy = signal(false);
	readonly problems = signal<Record<string, { key: string; params: Record<string, string> }>>({});
	readonly sentNote = signal('');
	/** The stores whose requests went; the grid clears their boxes. */
	private readonly sentIds: string[] = [];

	/** The picker offers today to 30 days ahead; a typed day outside it keeps Send off. */
	readonly dateOk = computed(
		() => !this.neededBy() || (this.neededBy() >= this.today && this.neededBy() <= this.lastDay),
	);

	open(start: ReviewStart): void {
		this.start.set(start);
		this.stores.set(start.stores);
	}

	text(quantity: number, soldBy: 'piece' | 'metre'): string {
		return quantityText(quantity, soldBy);
	}

	/** "1 request · 2 items · 3 pieces". */
	blockWords(store: AskedStore): string {
		const t = (key: string, params?: object) => this.transloco.translate(key, params);
		return t('tr_review_block', {
			items: t(store.lines.length === 1 ? 'tr_multi_item_one' : 'tr_multi_items', { count: store.lines.length }),
			pieces: piecesWords(store.lines, t),
		});
	}

	problemOf(id: string) {
		return this.problems()[id] ?? null;
	}

	/** Back to the grid; it keeps the boxes of stores not sent. */
	back(): void {
		if (this.sentIds.length) this.modal.close({ sent: [...this.sentIds], all: false });
		else this.modal.dismiss();
	}

	/** One request per store, all at once; the refused ones stay with their reasons. */
	async send(): Promise<void> {
		const start = this.start();
		const stores = this.stores();
		if (!start || !stores.length || this.busy() || !this.dateOk()) return;
		this.busy.set(true);
		this.problems.set({});
		try {
			const answers = await this.gateway.requestEach(
				stores.map((store) => ({
					fromLocationId: store.id,
					toLocationId: start.toId,
					lines: store.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
					neededBy: this.neededBy() || null,
					forOrderId: null,
					note: this.note().trim(),
				})),
			);
			for (const answer of answers) if (answer.sent) this.sentIds.push(answer.write.fromLocationId);
			const failed = answers.filter((answer) => !answer.sent);
			// All went: the page says so once this closes (a toast here would close the popup with it).
			if (!failed.length) {
				this.modal.close({ sent: [...this.sentIds], all: true });
				return;
			}
			const left = new Set(failed.map((answer) => answer.write.fromLocationId));
			this.stores.update((list) => list.filter((store) => left.has(store.id)));
			this.problems.set(
				Object.fromEntries(
					failed.map((answer) => [
						answer.write.fromLocationId,
						transferProblemKey(answer.problem ?? 'cash_failed'),
					]),
				),
			);
			const sent = this.sentIds.length;
			this.sentNote.set(
				sent === 0
					? ''
					: sent === 1
						? this.transloco.translate('tr_request_sent_one')
						: this.transloco.translate('tr_requests_sent', { count: sent }),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
