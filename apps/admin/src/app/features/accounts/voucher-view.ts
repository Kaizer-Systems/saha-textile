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

import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';
import { historySteps } from './voucher-history';

const today = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * The admin page of each document that undoes or corrects its own entry (E3, the allow-list in core's
 * `DOCUMENT_SOURCES`): by the document's id, or a page with no id. A supplier payment opens from its purchase entry,
 * whose id the voucher doesn't carry, so it has none.
 */
const DOCUMENT_PAGES: Readonly<Record<string, { page: string; byId: boolean }>> = {
	paymentVoucher: { page: '/accounts/payment-vouchers', byId: true },
	stockAdjustment: { page: '/stock/adjustments', byId: true },
	selfInvoice: { page: '/accounts/self-invoices', byId: true },
	purchaseEntry: { page: '/purchase-entries', byId: true },
	giftCard: { page: '/gift-cards', byId: true },
	expenseBill: { page: '/expense-bills', byId: true },
	yearClose: { page: '/accounts/year-close', byId: false },
	profitShare: { page: '/accounts/year-close', byId: false },
	import: { page: '/accounts/import', byId: false },
	creditNote: { page: '/accounts/credit-notes', byId: true },
	creditNoteInputTax: { page: '/accounts/credit-notes', byId: true },
	taxInvoice: { page: '/accounts/invoices', byId: true },
	refundVoucher: { page: '/accounts/refund-vouchers', byId: true },
	// B7-ED5: each landed with its own undo.
	stockTransfer: { page: '/transfers', byId: true },
	purchaseReturn: { page: '/purchase-returns', byId: true },
	creditNoteRefund: { page: '/accounts/credit-notes', byId: true },
	// NB-01 (owner, 23 Dec 2026): entries that carry GST or a statutory payment change only with their document.
	creditNoteCancel: { page: '/accounts/credit-notes', byId: true },
	creditNoteInputTaxCancel: { page: '/accounts/credit-notes', byId: true },
	gstSetOff: { page: '/accounts/gst/returns/3b', byId: true },
	gstChallan: { page: '/accounts/gst/returns', byId: false },
	compositionTax: { page: '/accounts/gst/returns', byId: false },
	isdDistribution: { page: '/accounts/gst/returns', byId: false },
	tdsChallan: { page: '/accounts/tds', byId: false },
	payroll: { page: '/payroll/runs', byId: false },
	payrollPay: { page: '/payroll/runs', byId: false },
	bonus: { page: '/payroll/runs', byId: false },
};

/**
 * A document's name inside a sentence ("the refund voucher does"): its first letter small, unless the name starts with
 * a short form ("GST challan"); scripts without capitals are left as they are.
 */
export function inSentence(name: string): string {
	return name.length > 1 && name.charAt(1) === name.charAt(1).toLowerCase()
		? `${name.charAt(0).toLowerCase()}${name.slice(1)}`
		: name;
}

/** The link to a voucher's document, when the admin has a page for that kind of document. */
export function documentLink(source: { type: string; id: string } | null): string[] | null {
	const target = source ? DOCUMENT_PAGES[source.type] : undefined;
	if (!target || !source) return null;
	return target.byId ? [target.page, source.id] : [target.page];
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
	imports: [PageWrapper, TranslocoModule, FormsModule, RouterLink, AdminDatePipe, HistoryList],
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
			documentKind: voucher.source ? this.transloco.translate(`accounts_doc_${voucher.source.type}`) : '',
			documentType: voucher.source?.type ?? '',
		});
	});
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	/** G4c: the document that posted this entry, by its kind and number, with its own page's link (E3). */
	readonly sourceDocument = computed(() => {
		this.lang();
		const source = this.voucher.data()?.source;
		if (!source) return null;
		const kind = this.transloco.translate(`accounts_doc_${source.type}`);
		return { kind, kindLower: inSentence(kind), number: source.number, link: documentLink(source) };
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
