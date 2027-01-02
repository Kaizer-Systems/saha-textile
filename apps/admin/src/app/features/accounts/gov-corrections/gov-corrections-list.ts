import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { GOV_CORRECTION_KEYS, GovCorrectionsGateway } from '@core/accounts/gov-corrections.gateway';
import { AuthStore } from '@core/state/auth.store';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { GovCorrectionFormPopup } from './gov-correction-form';
import { figure, foundByWords, periodWords, statusTone, statusWords, subtitleWords } from './gov-correction-words';

import type { GovCorrectionListFilter, GovCorrectionRow } from '@saha-textile/contracts';

const PAGE_SIZE = 25;

/**
 * Accounts › Government corrections (E7b, picture g1-corrections-list): every correction with the period it belongs
 * to, who found it, tax, interest, late fee or penalty, and where it stands; chips All, Open, Under appeal and Closed;
 * Add a correction for those who may post. On a phone each correction is a bordered card.
 */
@Component({
	selector: 'app-gov-corrections-list',
	imports: [PageWrapper, TranslocoModule, RouterLink, ReadFailed],
	templateUrl: './gov-corrections-list.html',
})
export class GovCorrectionsListPage {
	private readonly gateway = inject(GovCorrectionsGateway);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly queryClient = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly chips: readonly GovCorrectionListFilter[] = ['all', 'open', 'under_appeal', 'closed'];
	readonly filter = signal<GovCorrectionListFilter>('all');
	readonly page = signal(1);
	readonly figure = figure;
	readonly canRecord = computed(() => this.auth.permissions().includes('accounts.post'));

	private readonly listQuery = computed(() => ({ filter: this.filter(), page: this.page(), pageSize: PAGE_SIZE }));
	readonly list = injectQuery(() => ({
		queryKey: GOV_CORRECTION_KEYS.list(this.listQuery()),
		queryFn: () => firstValueFrom(this.gateway.list(this.listQuery())),
	}));
	readonly pages = computed(() => Math.max(1, Math.ceil((this.list.data()?.total ?? 0) / PAGE_SIZE)));

	/** Each row's words in the reader's language. */
	readonly rows = computed(() => {
		this.lang();
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		return (this.list.data()?.items ?? []).map((c: GovCorrectionRow) => ({
			c,
			subtitle: subtitleWords(c, t),
			belongsTo: periodWords(c, t),
			foundBy: foundByWords(c, t),
			status: statusWords(c, t),
			tone: statusTone(c.status),
			lateOrPenaltyPaise: c.demand.lateFeePaise + c.demand.penaltyPaise,
		}));
	});

	setFilter(filter: GovCorrectionListFilter): void {
		this.filter.set(filter);
		this.page.set(1);
	}

	/** Add a correction: the form popup; a saved one opens its page. */
	async add(): Promise<void> {
		const popup = this.modals.open(GovCorrectionFormPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as GovCorrectionFormPopup).start();
		const saved = (await popup.result.catch(() => null)) as GovCorrectionRow | null;
		if (!saved) return;
		await this.queryClient.invalidateQueries({ queryKey: GOV_CORRECTION_KEYS.all });
		await this.router.navigate(['/accounts/gov-corrections', saved.id]);
	}
}
