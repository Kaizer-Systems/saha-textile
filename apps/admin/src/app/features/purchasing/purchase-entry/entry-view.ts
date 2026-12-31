import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { entryOutstanding } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SELF_INVOICE_KEYS, SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import {
	PILLS,
	RupeesPipe,
	ShortDatePipe,
	ShortDateTimePipe,
	StockQuantityPipe,
	apiIssues,
	type ApiIssue,
} from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { nobodyHasIt } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { payingLedgerNames } from '@features/accounts/cash-bank-ledgers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { ENTRY_STEPS, entryStep } from './entry-steps';
import { VoidRefused } from './void-refused';
import { claimedCredit } from '../shared/claimed-credit';
import { PayByLawNotice } from '../shared/pay-by-law';
import { PaymentPopup } from '../shared/payment-popup';
import { askReason } from '../shared/popups';
import { injectPurchasePlaces } from '../shared/purchase-places';
import { returnNumberWords, returnStatus, returnWhy } from '../shared/purchasing-labels';
import { TwoPlaces } from '../shared/two-places';

import type { PurchaseEntry, SupplierPayment } from '@saha-textile/contracts';

export type EntryTab = 'lines' | 'payments' | 'returns' | 'activity';

/**
 * A purchase entry (p10, p10b, x03): steps on top, lines, then Summary and Supplier-and-bill on the
 * right. Posted entries are locked: mistakes are fixed with a purchase return or an adjustment, or
 * by voiding while nothing from it has moved on.
 */
@Component({
	selector: 'app-entry-view',
	templateUrl: './entry-view.html',
	imports: [
		WholeNumbersPipe,
		ActsAtDirective,
		HasPermissionDirective,
		PageWrapper,
		PayByLawNotice,
		RouterModule,
		RupeesPipe,
		ShortDatePipe,
		ShortDateTimePipe,
		StockQuantityPipe,
		TranslocoModule,
		TwoPlaces,
		ReadFailed,
	],
})
export class EntryView {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(PurchasingGateway);
	private readonly paymentVouchers = inject(SelfInvoicesGateway);
	private readonly gst = inject(GstReturnsGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly ledgers = inject(LedgerGateway);

	readonly id = signal(this.route.snapshot.paramMap.get('id') ?? '');
	readonly tab = signal<EntryTab>('lines');
	/** §1: Received at, by name. */
	readonly places = injectPurchasePlaces();
	readonly tabs: readonly EntryTab[] = ['lines', 'payments', 'returns', 'activity'];
	readonly steps = ENTRY_STEPS;
	readonly pills = PILLS;
	readonly canSeeCost = computed(() => this.auth.permissions().includes('stock.cost'));

	readonly query = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.entries, 'one', this.id()],
		queryFn: () => firstValueFrom(this.gateway.entry(this.id())),
		enabled: !!this.id(),
	}));
	readonly payments = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.entries, 'payments', this.id()],
		queryFn: () => firstValueFrom(this.gateway.payments(this.id())),
		enabled: !!this.id() && this.tab() === 'payments',
	}));
	/** The bank or cash each payment left from, by name. */
	readonly paidFrom = injectQuery(() => ({
		queryKey: ['paying-ledger-names'],
		queryFn: () => payingLedgerNames(this.ledgers, this.auth.permissions()),
		enabled: (this.payments.data() ?? []).some((payment) => !!payment.paidFromLedgerId),
	}));
	/** Each payment's own voucher (accounts brief D4, decision D5). */
	readonly vouchers = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.entryVouchers(this.id()),
		queryFn: () => firstValueFrom(this.paymentVouchers.purchaseEntryVouchers(this.id())),
		enabled: !!this.id() && this.tab() === 'payments',
	}));
	readonly voucherOf = computed(
		() => new Map((this.vouchers.data() ?? []).map((voucher) => [voucher.supplierPaymentId, voucher])),
	);
	readonly returns = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.returns, 'for-entry', this.id()],
		queryFn: () => firstValueFrom(this.gateway.returnsForEntry(this.id())),
		enabled: !!this.id() && this.tab() === 'returns' && this.auth.permissions().includes('purchase_return.index'),
	}));
	/** Read always: the Activity tab, and who posted for the Supplier-and-bill card. */
	readonly activity = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.entries, 'activity', this.id()],
		queryFn: () => firstValueFrom(this.gateway.entryActivity(this.id())),
		enabled: !!this.id(),
	}));

	readonly entry = computed(() => this.query.data() ?? null);
	/** What stock counts had of its goods already, found over; without the cost figures for a reader who sees none. */
	readonly againstCounts = computed(() => {
		const lines = new Map((this.entry()?.lines ?? []).map((line) => [line.variantId, line]));
		return (this.entry()?.againstCounts ?? []).map((row) => {
			const line = lines.get(row.variantId);
			const soldBy = line?.soldBy ?? 'piece';
			const priced = soldBy === 'metre' ? 'pe_against_count_metres' : 'pe_against_count';
			return {
				...row,
				sku: line?.sku ?? '',
				soldBy,
				costINR: line?.unitCostINR ?? null,
				said: row.gainINR ? priced : 'pe_against_count_plain',
			};
		});
	});
	readonly step = computed(() => {
		const entry = this.entry();
		return entry ? entryStep(entry) : 0;
	});
	readonly left = computed(() => {
		const entry = this.entry();
		return entry && entry.status === 'posted' ? Math.max(0, entryOutstanding(entry)) : 0;
	});
	readonly postedBy = computed(
		() => (this.activity.data() ?? []).find((row) => row.action === 'purchase.entry.post')?.actorName ?? null,
	);

	t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
	/** A-21: the month a late entry's input tax was claimed in, in words ("January 2027"). */
	monthWords(day: string): string {
		return monthLabel(day.slice(0, 7), this.transloco.getActiveLang());
	}
	returnStatus = returnStatus;
	returnNumberWords = returnNumberWords;
	returnWhy = returnWhy;

	private refresh(): void {
		void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.entries });
		void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
		// Every voucher read: a payment issues one, and its reversal cancels it.
		void this.queryClient.invalidateQueries({ queryKey: ['payment-vouchers'] });
	}

	edit(): void {
		void this.router.navigate(['/purchase-entries', this.id(), 'edit']);
	}

	check(): void {
		void this.router.navigate(['/purchase-entries', this.id(), 'check']);
	}

	returnToSupplier(): void {
		void this.router.navigate(['/purchase-returns', 'create'], { queryParams: { entry: this.id() } });
	}

	labels(): void {
		void this.router.navigate(['/purchase-entries', this.id(), 'labels']);
	}

	async recordPayment(): Promise<void> {
		const entry = this.entry();
		if (!entry) return;
		const popup = this.modals.open(PaymentPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'payment_popup_title',
		});
		(popup.componentInstance as PaymentPopup).start([
			{
				id: entry.id,
				number: entry.number ?? '',
				billNumber: entry.billNumber,
				totalINR: entry.totals.totalINR,
				paidINR: entry.paidINR,
				leftINR: this.left(),
				// Brief 26 B2: TDS on the bill before GST.
				supplierId: entry.supplierId,
				taxableINR: entry.totals.taxableINR,
			},
		]);
		if (await popup.result.catch(() => null)) {
			this.notifier.showSuccess(this.t('payment_saved'));
			this.refresh();
		}
	}

	async reversePayment(payment: SupplierPayment): Promise<void> {
		const done = await askReason(this.modals, {
			title: 'payment_reverse_title',
			body: 'payment_reverse_body',
			params: { amount: payment.amountINR },
			label: 'reason',
			confirm: 'payment_reverse_confirm',
			confirmClass: 'btn-danger',
			act: (reason) => firstValueFrom(this.gateway.reversePayment(this.id(), payment.id, reason)),
		});
		if (done) {
			this.notifier.showSuccess(this.t('payment_reversed'));
			this.refresh();
		}
	}

	/** Void (restricted): a reason, then either done, or p12 naming the pieces that moved on. Credit claimed on it is said. */
	async voidEntry(): Promise<void> {
		const entry = this.entry();
		if (!entry) return;
		const claimed = await claimedCredit(this.gst, 'purchase-entry', entry.id, this.transloco.getActiveLang());
		const done = (await askReason(this.modals, {
			title: 'void_title',
			body: claimed ? 'void_body_claimed' : 'void_body',
			params: { number: entry.number ?? '', ...claimed },
			label: 'reason',
			help: 'void_help',
			confirm: 'void_confirm',
			confirmClass: 'btn-danger',
			act: async (reason) => {
				try {
					return await firstValueFrom(this.gateway.voidEntry(entry.id, reason));
				} catch (error) {
					// Pieces that moved on close this popup and open p12; any other refusal stays in it.
					const moved = apiIssues(error).filter((issue) => issue.code === 'void_stock_moved');
					if (moved.length) return { blocked: moved };
					throw error;
				}
			},
		})) as PurchaseEntry | { blocked: ApiIssue[] } | null;
		if (!done) return;
		if ('blocked' in done) {
			await this.showBlocked(done.blocked);
			return;
		}
		this.notifier.showSuccess(this.t('entry_voided', { number: entry.number ?? '' }));
		this.refresh();
	}

	private async showBlocked(issues: ApiIssue[]): Promise<void> {
		const popup = this.modals.open(VoidRefused, {
			centered: true,
			windowClass: 'theme-modal text-center',
			ariaLabelledBy: 'void_refused_title',
		});
		(popup.componentInstance as VoidRefused).start(issues);
		if ((await popup.result.catch(() => null)) === 'return') this.returnToSupplier();
	}

	/** Lines posted under the margin floor stay red (the warning accepted at posting, p10b). */
	readonly lowMargin = computed(() => {
		const entry = this.entry();
		const warnings = [...(entry?.acceptedWarnings ?? []), ...(entry?.warnings ?? [])];
		return new Set(warnings.filter((warning) => warning.code === 'margin_floor').map((warning) => warning.lineId));
	});
}
