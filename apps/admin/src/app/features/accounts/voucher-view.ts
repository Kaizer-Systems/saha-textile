import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { rupees } from './ledger-helpers';
import { historySteps } from './voucher-history';

const today = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The admin page of a document that posts its own entry, where that entry is changed (E3). */
const DOCUMENT_PAGES: Readonly<Record<string, string>> = {
	taxInvoice: '/accounts/invoices',
	creditNote: '/accounts/credit-notes',
	refundVoucher: '/accounts/refund-vouchers',
	selfInvoice: '/accounts/self-invoices',
	paymentVoucher: '/accounts/payment-vouchers',
	fixedAsset: '/accounts/assets',
};

/** The link to a voucher's document, when the admin has a page for that kind of document. */
export function documentLink(source: { type: string; id: string } | null): string[] | null {
	const page = source ? DOCUMENT_PAGES[source.type] : undefined;
	return page && source ? [page, source.id] : null;
}

/**
 * One voucher with its lines (accounts brief Q3, Q5). Edit (E1) opens the same lines and saves the next version
 * under the same number; Reverse posts the opposite entry on a chosen date with a reason (super admin; the API
 * refuses anyone else). E3: an entry a document posted is changed through that document, so the page hides its Edit
 * and Reverse, says why and links to the document. D5: the History beneath tells every step, with who, when and
 * exactly what changed. On a phone the lines are cards, as drawn.
 */
@Component({
	selector: 'app-voucher-view',
	imports: [PageWrapper, TranslocoModule, FormsModule, RouterLink, AdminDatePipe],
	templateUrl: './voucher-view.html',
})
export class VoucherViewPage {
	private readonly gateway = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly canPost = computed(() => this.auth.permissions().includes('accounts.post'));
	readonly reversing = signal(false);
	readonly reverseDate = signal(today());
	readonly reason = signal('');
	readonly busy = signal(false);
	private readonly key = `rev-${crypto.randomUUID()}`;
	readonly rupees = rupees;

	readonly voucher = injectQuery(() => ({
		queryKey: LEDGER_KEYS.voucher(this.id()),
		queryFn: () => firstValueFrom(this.gateway.voucher(this.id())),
		enabled: !!this.id(),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.gateway.chart()),
	}));
	readonly history = injectQuery(() => ({
		queryKey: LEDGER_KEYS.history(this.id()),
		queryFn: () => firstValueFrom(this.gateway.history(this.id())),
		enabled: !!this.id(),
	}));
	/** The language, so the history's words follow a switch at once. */
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly steps = computed(() => {
		this.lang();
		const history = this.history.data();
		const voucher = this.voucher.data();
		if (!history || !voucher) return [];
		return historySteps(history, {
			t: (key, params) => this.transloco.translate(key, params),
			inr: rupees,
			ledger: (id) => this.ledgerName(id),
			location: (id) => this.locationName(id),
			byDocument: voucher.postedByDocument,
		});
	});
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	/** The document that posted this entry, by its number, with its page when the admin has one (E3). */
	readonly sourceDocument = computed(() => {
		const source = this.voucher.data()?.source;
		return source?.number ? { number: source.number, link: documentLink(source) } : null;
	});
	readonly ledgerName = (id: string) => this.chart.data()?.ledgers.find((l) => l.id === id)?.name ?? id;
	readonly locationName = (id: string) => this.locations.data()?.find((l) => l.id === id)?.name ?? id;

	async reverse(): Promise<void> {
		this.busy.set(true);
		try {
			const reversal = await firstValueFrom(
				this.gateway.reverse(this.id(), {
					date: this.reverseDate(),
					reason: this.reason(),
					idempotencyKey: this.key,
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: ['accounts'] });
			this.notifier.showSuccess(this.transloco.translate('accounts_reversed_as', { number: reversal.number }));
			this.reversing.set(false);
			await this.router.navigate(['/accounts/vouchers', reversal.id]);
		} catch (error) {
			const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
			this.notifier.showError(
				this.transloco.translate(
					code === 'reverse_super_admin_only'
						? 'accounts_reverse_super_admin'
						: code === 'voucher_posted_by_document'
							? 'accounts_refused_posted_by_document'
							: code.startsWith('voucher_problem:')
								? `accounts_problem_${code.split(':')[1]}`
								: 'accounts_post_failed',
				),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
