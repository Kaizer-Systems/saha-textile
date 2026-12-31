import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { PAPER_BOOK_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { PAPER_BOOK_KEYS, PaperBooksGateway } from '@core/orders/paper-books.gateway';
import { rupees } from '@core/purchasing/purchasing-format';
import { WORKLIST_KEYS } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Pagination } from '@shared/ui/pagination/pagination';

import type { PaperLeafTab } from '@saha-textile/contracts';

const PAGE_SIZE = 20;

/**
 * One paper invoice book's leaves (date rules, version 2, approved 26 Dec 2026, picture 5): each used leaf with its day,
 * its place in the books and in the GST return, each cancelled one with its reason, and each missing one with what to do
 * about it. Whoever sells at the book's shop enters or cancels a leaf; the accountant and the settings' readers read.
 */
@Component({
	selector: 'app-paper-book-leaves',
	templateUrl: './paper-book-leaves.html',
	imports: [
		PageWrapper,
		TranslocoModule,
		RouterModule,
		AdminDatePipe,
		HasPermissionDirective,
		NgTemplateOutlet,
		Pagination,
	],
})
export class PaperBookLeaves {
	private readonly gateway = inject(PaperBooksGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly rupees = rupees;
	private readonly route = inject(ActivatedRoute);
	readonly id = toSignal(this.route.paramMap.pipe(map((params) => String(params.get('id')))), {
		requireSync: true,
	});
	readonly tabs: readonly { key: PaperLeafTab; label: string }[] = [
		{ key: 'all', label: 'pbl_all' },
		{ key: 'missing', label: 'pbk_missing' },
		{ key: 'cancelled', label: 'pbk_cancelled' },
		{ key: 'later', label: 'pbl_later' },
	];
	/** The tab the address names (the Worklist opens a book on its missing leaves), else all of them. */
	readonly tab = signal<PaperLeafTab>(
		this.tabs.find(({ key }) => key === this.route.snapshot.queryParamMap.get('tab'))?.key ?? 'all',
	);
	readonly page = signal(1);
	private readonly asked = computed(() => ({ tab: this.tab(), page: this.page(), pageSize: PAGE_SIZE }));

	readonly query = injectQuery(() => ({
		queryKey: PAPER_BOOK_KEYS.page(this.id(), this.asked()),
		queryFn: () => firstValueFrom(this.gateway.leaves(this.id(), this.asked())),
		placeholderData: keepPreviousData,
	}));

	show(tab: PaperLeafTab): void {
		this.tab.set(tab);
		this.page.set(1);
	}

	/** A reason as it stands before "Marked by": without the full stop it was typed with. */
	reasonSaid(reason: string): string {
		return reason.replace(/[.।\s]+$/u, '');
	}

	/** Asks why, and marks a missing leaf cancelled; the list is read again either way, as another counter may be faster. */
	async cancel(leaf: { leaf: number; number: string }): Promise<void> {
		const id = this.id();
		const done = await askReason(this.modals, {
			title: 'pbl_cancel_title',
			params: { number: leaf.number },
			label: 'reason',
			help: 'pbl_cancel_help',
			confirm: 'pbl_cancel',
			act: (reason) =>
				firstValueFrom(this.gateway.cancel(id, leaf.leaf, { reason })).catch((error: unknown) => {
					throw { error: { message: pageProblem(error, this.transloco, PAPER_BOOK_PAGES) } };
				}),
		});
		if (done) this.notifier.showSuccess(this.transloco.translate('pbl_cancel_done', { number: leaf.number }));
		await this.queryClient.invalidateQueries({ queryKey: PAPER_BOOK_KEYS.list });
		// Its row on the Worklist counts the missing leaves, and goes with the last one.
		await this.queryClient.invalidateQueries({ queryKey: WORKLIST_KEYS.all });
	}
}
