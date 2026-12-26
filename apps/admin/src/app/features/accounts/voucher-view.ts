import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { ASSET_KEYS } from '@core/accounts/assets.gateway';
import { ledgerRefusal, refusalCode } from '@core/accounts/books-refusal';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { apiIssueParams, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { DateBox } from '@shared/ui/date-box/date-box';

import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';
import { historySteps } from './voucher-history';

import type { JournalVoucher } from '@saha-textile/contracts';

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
	// The bill the advance was set against; a recharge's use opens from its supplier, whose id the voucher doesn't carry.
	advanceSetOff: { page: '/expense-bills', byId: true },
	// A business's two accounts set off against each other: its page is named by the entry's own words.
	businessSetOff: { page: '/businesses', byId: false },
	// Both carry the business's own id, which is its supplier page's too.
	partyOpening: { page: '/businesses', byId: true },
	advanceUse: { page: '/suppliers', byId: true },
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
	// C-13: an imported payout is undone from its own view on that page.
	settlement: { page: '/accounts/settlements', byId: false },
	payroll: { page: '/payroll/runs', byId: false },
	payrollPay: { page: '/payroll/runs', byId: false },
	bonus: { page: '/payroll/runs', byId: false },
	// The person's page holds its undo; the entry carries the advance's id, and its own words name the person.
	payrollAdvance: { page: '/payroll/advances', byId: false },
	// A month's depreciation opens its month; an asset's purchase, sale, scrapping or correction opens the asset.
	depreciation: { page: '/accounts/assets/depreciation', byId: true },
	fixedAsset: { page: '/accounts/assets', byId: true },
};

/** Documents whose page says where or which of its undos to use (`accounts_doc_how_<type>`). */
const UNDO_NAMED: readonly string[] = [
	'depreciation',
	'fixedAsset',
	'advanceSetOff',
	'prepaidUse',
	'businessSetOff',
	'payrollAdvance',
	'partyOpening',
	'advanceUse',
];

/**
 * A document's name inside a sentence ("the refund voucher does"): its first letter small, unless the name starts with
 * a short form ("GST challan"); scripts without capitals are left as they are.
 */
export function inSentence(name: string): string {
	return name.length > 1 && name.charAt(1) === name.charAt(1).toLowerCase()
		? `${name.charAt(0).toLowerCase()}${name.slice(1)}`
		: name;
}

/**
 * Whether an entry is a purchase return's write-off: what the goods check kept out, not taken back by the supplier. Such
 * an entry names the return without a number, and so does the input tax taken back with it, which GSTR-3B lists by a
 * source it shares with stock counts.
 */
export const ofWriteOff = (source: { type: string; number: string | null } | null): boolean =>
	!!source && !source.number && ['purchaseReturn', 'purchaseItcReversal'].includes(source.type);

/**
 * The document type whose own posting words History uses. A transfer's words say it was dispatched, which only its
 * dispatch entry was; its other entries (received, the carrier's claim paid or written off) take the general words.
 */
export const postedWordsOf = (voucher: Pick<JournalVoucher, 'source' | 'idempotencyKey'>): string => {
	if (ofWriteOff(voucher.source)) return 'purchaseReturnWrittenOff';
	const type = voucher.source?.type ?? '';
	return type === 'stockTransfer' && !voucher.idempotencyKey?.endsWith(':dispatch') ? '' : type;
};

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
 * and Reverse, says why and links to the document. V-14: an entry dated before the books start is reversed here on their
 * eve, its register following, whatever posted it. D5: the History beneath tells every step, with who, when and
 * exactly what changed. On a phone the lines are cards, as drawn.
 */
@Component({
	selector: 'app-voucher-view',
	imports: [
		AdminDatePipe,
		DateBox,
		FormsModule,
		HistoryList,
		PageWrapper,
		RouterLink,
		TranslocoModule,
		WholeNumbersPipe,
	],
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
	/** The API turns an entry round for an Administrator only, so Reverse shows to nobody else. */
	readonly canReverse = computed(() => this.canPost() && this.auth.administrator());
	readonly reversing = signal(false);
	readonly reverseDate = signal('');
	readonly reverseBox = viewChild(DateBox);
	readonly reason = signal('');
	readonly busy = signal(false);
	private readonly key = `rev-${crypto.randomUUID()}`;
	readonly undoNamed = UNDO_NAMED;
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
			documentType: postedWordsOf(voucher),
		});
	});
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	/** G4c: the document that posted this entry, by its kind and number, with its own page's link (E3). */
	readonly sourceDocument = computed(() => {
		this.lang();
		const posted = this.voucher.data()?.source;
		if (!posted) return null;
		const source = ofWriteOff(posted) ? { ...posted, type: 'purchaseReturn' } : posted;
		const kind = this.transloco.translate(`accounts_doc_${source.type}`);
		return { kind, kindLower: inSentence(kind), number: source.number, link: documentLink(source) };
	});
	readonly ledgerName = (id: string) => this.chart.data()?.ledgers.find((l) => l.id === id)?.name ?? id;
	readonly locationName = (id: string) => this.locations.data()?.find((l) => l.id === id)?.name ?? id;

	/** V-14: the day before the books start, for an entry older than them that still stands. */
	readonly eve = computed(() => this.voucher.data()?.booksEve ?? null);
	day(date: string): string {
		return shortDate(date);
	}

	/** Opens the reversal: on the books' eve for an entry older than the books; the box fills in today for any other. */
	startReversal(): void {
		this.reverseDate.set(this.eve() ?? '');
		this.reversing.set(true);
	}

	/** The books' eve is shut: said with the first open day, which the date box then holds. */
	private eveShut(error: unknown): string {
		const { eve, bookOn } = apiIssueParams(error);
		if (!bookOn)
			return this.transloco.translate('accounts_refused_books_eve_shut_all', { eve: shortDate(String(eve)) });
		this.reverseDate.set(String(bookOn));
		return this.transloco.translate('accounts_refused_books_eve_shut', {
			eve: shortDate(String(eve)),
			date: shortDate(String(bookOn)),
		});
	}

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
			await Promise.all([
				this.queryClient.invalidateQueries({ queryKey: ['accounts'] }),
				// An older depreciation or purchase takes its assets with it.
				...(this.eve() ? [this.queryClient.invalidateQueries({ queryKey: ASSET_KEYS.all })] : []),
			]);
			this.notifier.showSuccess(this.transloco.translate('accounts_reversed_as', { number: reversal.number }));
			this.reversing.set(false);
			await this.router.navigate(['/accounts/vouchers', reversal.id]);
		} catch (error) {
			this.notifier.showError(
				refusalCode(error) === 'books_eve_shut'
					? this.eveShut(error)
					: ledgerRefusal(
							error,
							(key, params) => this.transloco.translate(key, params),
							'accounts_post_failed',
						),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
