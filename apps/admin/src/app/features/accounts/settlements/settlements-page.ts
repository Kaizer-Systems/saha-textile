import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { bankOfFeeInvoice } from '@saha-textile/contracts/values';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { SETTLEMENT_KEYS, SettlementsGateway } from '@core/accounts/settlements.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { apiProblem, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsHint, accountsRange } from '@features/accounts/accounts-period';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { Pagination } from '@shared/ui/pagination/pagination';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { FeeInvoicePopup } from './fee-invoice-popup';
import { SettlementImportPopup } from './settlement-import-popup';
import { SettlementView } from './settlement-view';

import type { FeeInvoice, Settlement, SettlementKind } from '@saha-textile/contracts';

export const SETTLEMENT_TABS: readonly SettlementKind[] = ['gateway', 'cod', 'card_machine'];

/**
 * Settlements (accounts brief Q10): gateway payouts and courier COD remittances by period, each with its orders,
 * money and how many rows matched an order payment; Import payout file; and gateway payments no payout has paid
 * after 7 days, flagged.
 */
@Component({
	selector: 'app-settlements-page',
	imports: [
		DateBox,
		PageWrapper,
		TranslocoModule,
		HasPermissionDirective,
		PeriodPicker,
		Pagination,
		RouterLink,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './settlements-page.html',
})
export class SettlementsPage {
	private readonly gateway = inject(SettlementsGateway);
	private readonly locations = inject(LocationsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly tabs = SETTLEMENT_TABS;
	readonly presets = ACCOUNTS_PRESETS;
	readonly hint = accountsHint;
	readonly pageSize = 20;

	readonly kind = signal<SettlementKind>('gateway');
	readonly range = signal(accountsRange({ period: 'this_month' }));
	readonly page = signal(1);
	/** Revision 8 (E4): every payout, or only those that differ from what their payments should have brought. */
	readonly show = signal<'all' | 'differences'>('all');
	/** Revision 11 (K8): a card machine's payouts for one store; '' for every store. */
	readonly store = signal('');
	readonly stores = injectQuery(() => ({
		queryKey: ['locations', 'list'],
		queryFn: () => firstValueFrom(this.locations.list()),
	}));
	readonly storeChoices = computed(() => (this.stores.data() ?? []).filter((l) => l.active && l.store));
	readonly query = injectQuery(() => {
		const store = this.kind() === 'card_machine' ? this.store() : '';
		const query = {
			kind: this.kind(),
			...this.range(),
			page: this.page(),
			pageSize: this.pageSize,
			show: this.show(),
			...(store ? { locationId: store } : {}),
		};
		return {
			queryKey: SETTLEMENT_KEYS.list(query),
			queryFn: () => firstValueFrom(this.gateway.list(query)),
		};
	});
	readonly rows = computed(() => this.query.data()?.items ?? []);

	setKind(kind: SettlementKind): void {
		this.kind.set(kind);
		this.show.set('all');
		this.page.set(1);
	}

	/** Revision 10, H8: providers' monthly fee invoices, a month at a time. */
	readonly feeView = signal(false);
	readonly feeMonth = signal(istDay(new Date()).slice(0, 7));
	readonly fees = injectQuery(() => ({
		queryKey: SETTLEMENT_KEYS.fees(this.feeMonth()),
		queryFn: () => firstValueFrom(this.gateway.feeInvoices(this.feeMonth())),
		enabled: this.feeView(),
	}));
	readonly busy = signal(false);

	readonly bankOfFeeInvoice = bankOfFeeInvoice;
	/** What a fee invoice adds up to (paise): its lines' charges and GST. */
	feeTotal(invoice: FeeInvoice): number {
		return invoice.lines.reduce((sum, line) => sum + Math.round((line.taxableINR + line.gstINR) * 100), 0);
	}

	async addFeeInvoice(): Promise<void> {
		const popup = this.modals.open(FeeInvoicePopup, { centered: true, size: 'xl' });
		await (popup.componentInstance as FeeInvoicePopup).start();
		const saved = (await popup.result.catch(() => null)) as FeeInvoice | null;
		if (!saved) return;
		this.feeMonth.set(saved.month);
		await this.queries.invalidateQueries({ queryKey: ['settlements', 'fee-invoices'] });
	}

	/** NB-01: a match made wrongly is undone here; the invoice goes back to saved and can be matched again. */
	async unmatchFee(invoice: FeeInvoice): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_fee_match_title',
			body: 'undo_fee_match_body',
			params: { number: invoice.number },
			act: (reason) => firstValueFrom(this.gateway.unmatchFeeInvoice(invoice.id, reason)),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: ['settlements', 'fee-invoices'] });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	/** H8 Match: what the invoice still has to post, posted once. */
	async matchFee(invoice: FeeInvoice): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.matchFeeInvoice(invoice.id));
			await this.queries.invalidateQueries({ queryKey: ['settlements', 'fee-invoices'] });
			this.notifier.showSuccess(this.transloco.translate('fee_matched', { number: invoice.number }));
		} catch (error) {
			// A charge still to be paid becomes a bill: one already in the books is named in the words.
			const { key, params } =
				billSeenKey(apiProblem(error, 'failed')) ??
				refusalWords(error, 'accounts_problem_', (word, values) => this.transloco.translate(word, values), {
					failed: 'ord_action_failed',
				});
			this.notifier.showError(this.transloco.translate(key, params));
		} finally {
			this.busy.set(false);
		}
	}

	setStore(id: string): void {
		this.store.set(id);
		this.page.set(1);
	}

	toggleDifferences(): void {
		this.show.update((show) => (show === 'all' ? 'differences' : 'all'));
		this.page.set(1);
	}

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
		this.page.set(1);
	}

	rupees(paise: number): string {
		return rupees(paise);
	}

	day(date: string): string {
		return shortDate(date);
	}

	/** Every row of the payout matched to an order payment, or some not. */
	allMatched(row: Settlement): boolean {
		return row.matched === row.rows.length;
	}

	async importFile(): Promise<void> {
		const popup = this.modals.open(SettlementImportPopup, {
			centered: true,
			size: 'xl',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'stl_import_title',
		});
		(popup.componentInstance as SettlementImportPopup).start(this.kind());
		const done = await popup.result.catch(() => false);
		if (done) await this.queries.invalidateQueries({ queryKey: SETTLEMENT_KEYS.all });
	}

	/** The payout's rows; with `print`, printed through the browser once shown. C-13: undone there, the list is read again. */
	async open(row: Settlement, print = false): Promise<void> {
		const popup = this.modals.open(SettlementView, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'stl_view_title',
		});
		(popup.componentInstance as SettlementView).start(row, print);
		if (!(await popup.result.catch(() => false))) return;
		await this.queries.invalidateQueries({ queryKey: SETTLEMENT_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}
}
