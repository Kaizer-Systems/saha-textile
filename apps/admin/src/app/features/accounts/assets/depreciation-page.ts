import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { assetProblem } from './asset-problem';
import { FirstMonthPolicy } from './first-month-policy';

/** This month in India, `YYYY-MM`. */
export function thisMonth(now = new Date()): string {
	return istDay(now).slice(0, 7);
}

/**
 * Depreciation for a month (accounts brief R3): each asset's amount and book value after, posted once as one journal,
 * and the latest month posted taken back. A voucher's "open its document" link names its month
 * (`assets/depreciation/2026-10`); the page opens on this month otherwise.
 */
@Component({
	selector: 'app-depreciation-page',
	imports: [FirstMonthPolicy, PageWrapper, TranslocoModule, FormsModule, RouterLink, HasPermissionDirective],
	templateUrl: './depreciation-page.html',
})
export class DepreciationPage {
	private readonly gateway = inject(AssetsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);

	readonly money = rupees;
	readonly month = signal(inject(ActivatedRoute, { optional: true })?.snapshot.paramMap.get('month') ?? thisMonth());
	readonly busy = signal(false);
	readonly run = injectQuery(() => ({
		queryKey: ASSET_KEYS.run(this.month()),
		queryFn: () => firstValueFrom(this.gateway.preview(this.month())),
		enabled: /^\d{4}-\d{2}$/.test(this.month()),
	}));

	/** Written-down-value assets whose earlier months fell short of their method; nothing here re-posts them. */
	readonly short = injectQuery(() => ({
		queryKey: ASSET_KEYS.methodCheck,
		queryFn: () => firstValueFrom(this.gateway.methodCheck()),
	}));

	async post(): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.post(this.month()));
			this.notifier.showSuccess(this.transloco.translate('assets_depreciation_posted'));
			await this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all });
		} catch (error) {
			this.notifier.showError(assetProblem(this.transloco, error));
		} finally {
			this.busy.set(false);
		}
	}

	/** The month taken back in the books and on every asset, with the reason; it can then be posted again. */
	async undo(): Promise<void> {
		const month = this.month();
		const done = await askUndo(this.modals, this.transloco, {
			title: 'assets_dep_undo_title',
			body: 'assets_dep_undo_body',
			help: 'assets_dep_undo_help',
			params: { month },
			act: (reason) => firstValueFrom(this.gateway.undoMonth(month, { reason })),
		});
		if (!done) return;
		this.notifier.showSuccess(this.transloco.translate('assets_dep_undone'));
		await Promise.all([
			this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all }),
			this.queries.invalidateQueries({ queryKey: ['accounts'] }),
		]);
	}
}
