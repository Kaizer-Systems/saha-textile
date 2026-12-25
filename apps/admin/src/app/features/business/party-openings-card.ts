import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BUSINESSES_KEY } from '@core/business/businesses.gateway';
import { injectPartyOpeningsQuery, PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { EXPENSE_BILL_KEYS } from '@core/purchasing/expense-bills.gateway';
import { rupees, RupeesPipe, ShortDatePipe } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askReason } from '@features/purchasing/shared/popups';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { inWords } from './opening-words';
import { PartyOpeningPopup } from './party-opening-popup';

import type { LedgerSide, PartyOpening } from '@saha-textile/contracts';

/**
 * A party's opening balances on one side of its account: every bill still unpaid and every sum paid ahead when the
 * books started, each with its undo, and what an import brought in that no bill explains yet. On the supplier page and
 * on the business page, on the details card's own markup. Shown to those who may read the accounts, and only while there
 * is something in it or something can still be entered.
 */
@Component({
	selector: 'app-party-openings-card',
	imports: [HasPermissionDirective, RupeesPipe, ShortDatePipe, TranslocoModule],
	template: `
		@if (openings.data(); as data) {
			@if (items().length || lines().length || !data.closed || data.closed === 'opening_needs_books_start') {
				<div class="card">
					<div class="card-body">
						<div class="title-header">
							<div class="d-flex align-items-center">
								<h5>{{ 'po_card_' + side() | transloco }}</h5>
							</div>
						</div>
						<div class="customer-detail tracking-wrapper">
							<ul>
								@for (item of items(); track item.id) {
									<li>
										<label>{{ item.number }} · {{ item.date | shortDate }}:</label>
										<h4 [id]="'opening_' + item.id">
											{{ item.amountINR | rupees }}
											<small class="d-block text-muted">
												@if (item.kind === 'advance') {
													{{ 'po_kind_' + side() + '_advance' | transloco }}
												} @else if (left(item) > 0) {
													{{
														'po_left_due'
															| transloco
																: {
																		left: (left(item) | rupees),
																		day: (item.dueOn | shortDate),
																  }
													}}
												} @else {
													{{ 'po_settled' | transloco }}
												}
											</small>
											@if (!data.closed) {
												<button
													*hasPermission="'accounts.post'"
													type="button"
													class="btn btn-sm btn-outline"
													[id]="'opening_undo_' + item.id"
													(click)="undo(item)"
												>
													{{ 'undo_this' | transloco }}
												</button>
											}
										</h4>
									</li>
								}
								@for (line of lines(); track line.voucherId + line.line) {
									<li>
										<label>{{ line.name }}:</label>
										<h4>
											{{ line.leftINR | rupees }}
											<small class="d-block text-muted">{{ 'po_brought_in' | transloco }}</small>
										</h4>
									</li>
								}
							</ul>
							<p class="small text-muted mb-0">
								{{ (data.closed ? 'po_problem_' + data.closed : 'po_card_help') | transloco }}
							</p>
						</div>
						@if (!data.closed) {
							<div
								*hasPermission="'accounts.post'"
								class="d-flex mt-2 flex-wrap gap-2"
							>
								<button
									type="button"
									class="btn btn-theme btn-sm"
									[id]="'opening_add_' + side()"
									(click)="add()"
								>
									{{ 'po_add' | transloco }}
								</button>
							</div>
						}
					</div>
				</div>
			}
		}
	`,
})
export class PartyOpeningsCard {
	readonly businessId = input.required<string>();
	readonly name = input.required<string>();
	readonly side = input.required<LedgerSide>();

	private readonly gateway = inject(PartyOpeningsGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);

	readonly openings = injectPartyOpeningsQuery(
		() => this.businessId(),
		() => this.auth.permissions().includes('accounts.index'),
	);
	readonly items = computed(() =>
		(this.openings.data()?.items ?? []).filter((item) => item.side === this.side() && item.status === 'standing'),
	);
	/** Sums an import brought in under this party's own name; another party's are offered in the pop-up only. */
	readonly lines = computed(() =>
		(this.openings.data()?.broughtIn ?? []).filter(
			(line) => line.side === this.side() && line.name.trim().toLowerCase() === this.name().trim().toLowerCase(),
		),
	);
	readonly left = (item: PartyOpening) => Math.round((item.amountINR - item.paidINR) * 100) / 100;

	async add(): Promise<void> {
		const data = this.openings.data();
		if (!data) return;
		const popup = this.modals.open(PartyOpeningPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'party_opening_title',
		});
		(popup.componentInstance as PartyOpeningPopup).start(
			{ id: this.businessId(), name: this.name() },
			this.side(),
			data,
		);
		if (await popup.result.catch(() => null)) await this.refresh('po_added');
	}

	/** One entered wrongly: its entry is turned round on the day it was entered on, the day before the books start. */
	async undo(item: PartyOpening): Promise<void> {
		const done = await askReason(this.modals, {
			title: 'po_undo_title',
			body: 'po_undo_body',
			params: { number: item.number, amount: rupees(item.amountINR) },
			label: 'undo_reason',
			help: 'po_undo_help',
			confirm: 'undo_confirm',
			confirmClass: 'btn-danger',
			act: (reason) =>
				inWords(this.transloco, firstValueFrom(this.gateway.undo(this.businessId(), item.id, reason))),
		});
		if (done) await this.refresh('undo_done');
	}

	private async refresh(message: string): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: [...BUSINESSES_KEY] });
		await this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
		await this.queryClient.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.prepayments(this.businessId()) });
		this.notifier.showSuccess(this.transloco.translate(message));
	}
}
