import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BUSINESSES_KEY } from '@core/business/businesses.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { everyItem } from '@core/lists/every-row';
import { EXPENSE_BILL_KEYS, ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import {
	PILLS,
	RupeesPipe,
	ShortDatePipe,
	ShortDateTimePipe,
	rupees,
	shortDate,
} from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway, injectSupplierSummaryQuery } from '@core/purchasing/purchasing.gateway';
import { injectInventorySettingsQuery } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { nobodyHasIt } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { askUndo } from '@features/accounts/document-undo';
import { inWords } from '@features/business/opening-words';
import { PartyOpeningsCard } from '@features/business/party-openings-card';
import { PayByLawNotice } from '@features/purchasing/shared/pay-by-law';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { PluralPipe, translateCount } from '@shared/pipes/language.pipes';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, captured, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { termsText } from './supplier-list';
import { SupplierPrepayPopup, type PrepayStep } from './supplier-prepay-popup';
import { returnNumberWords } from '../shared/purchasing-labels';
import { exportSupplierStatement, recordSupplierPayment, setAgainstAdvance } from '../shared/supplier-actions';

import type { SupplierPrepayments, SupplierStatementRow } from '@saha-textile/contracts';

export type SupplierTab = 'purchases' | 'payments' | 'returns' | 'statement' | 'activity';

/** Where a statement row's document opens. */
export function statementLink(row: SupplierStatementRow, supplierId: string): string[] | null {
	// A set-off between the business's two accounts is read, and undone, on the business's own page.
	if (row.kind === 'business_set_off' || row.kind === 'business_set_off_undone') return ['/businesses', supplierId];
	// Reverse charge (accounts brief D): the self-invoice, or the payment voucher that paid it.
	if (row.kind === 'self_invoice' || row.kind === 'self_invoice_cancelled') {
		return ['/accounts/self-invoices', row.documentId];
	}
	if (row.kind === 'self_invoice_payment' || row.kind === 'self_invoice_payment_cancelled') {
		return ['/accounts/payment-vouchers', row.documentId];
	}
	// Brief 25 EB: the expense bill, or the payment voucher that paid it.
	if (row.kind === 'expense_bill' || row.kind === 'expense_bill_cancelled') return ['/expense-bills', row.documentId];
	if (row.kind === 'expense_bill_payment' || row.kind === 'expense_bill_payment_cancelled') {
		return ['/accounts/payment-vouchers', row.documentId];
	}
	// A bill still unpaid when the books started has no page; the payment voucher that paid it does.
	if (row.kind === 'opening_bill_payment' || row.kind === 'opening_bill_payment_cancelled') {
		return ['/accounts/payment-vouchers', row.documentId];
	}
	if (row.kind === 'bill' || row.kind === 'payment' || row.kind === 'payment_reversed') {
		return ['/purchase-entries', row.documentId];
	}
	if (
		row.kind === 'debit_note' ||
		row.kind === 'debit_note_cancelled' ||
		row.kind === 'credit_note' ||
		row.kind === 'refund_received' ||
		row.kind === 'claim_written_off'
	) {
		return ['/purchase-returns', row.documentId];
	}
	return null;
}

/** The supplier page (s03): what we owe, what we bought and returned, and every document with a running balance. */
@Component({
	selector: 'app-supplier-page',
	templateUrl: './supplier-page.html',
	imports: [
		WholeNumbersPipe,
		HasPermissionDirective,
		PageWrapper,
		PartyOpeningsCard,
		PayByLawNotice,
		PluralPipe,
		RouterModule,
		RupeesPipe,
		ShortDatePipe,
		ShortDateTimePipe,
		TranslocoModule,
		ExportMenu,
		ReadFailed,
	],
})
export class SupplierPage {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(PurchasingGateway);
	private readonly expenseBills = inject(ExpenseBillsGateway);
	private readonly openings = inject(PartyOpeningsGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);

	readonly id = signal(this.route.snapshot.paramMap.get('id') ?? '');
	readonly tab = signal<SupplierTab>('statement');
	readonly tabs: readonly SupplierTab[] = ['purchases', 'payments', 'returns', 'statement', 'activity'];
	readonly pills = PILLS;

	readonly summary = injectSupplierSummaryQuery(() => this.id() || null);
	readonly supplier = computed(() => this.summary.data()?.supplier ?? null);
	private readonly settings = injectInventorySettingsQuery(() => this.auth.permissions().includes('setting.index'));
	/** Bills older than this (days) are near the 180-day input-credit limit (x02). */
	readonly alertDays = computed(() => this.settings.data()?.unpaidAlertDays ?? 150);

	readonly entries = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.entries, 'supplier', this.id()],
		queryFn: () =>
			everyItem((page) => this.gateway.entries({ supplierId: this.id(), pageSize: 100, page, filter: 'all' })),
		enabled: !!this.id() && this.tab() === 'purchases',
	}));
	readonly returnNumberWords = returnNumberWords;
	readonly returns = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.returns, 'supplier', this.id()],
		queryFn: () =>
			everyItem((page) => this.gateway.returns({ supplierId: this.id(), pageSize: 100, page, filter: 'all' })),
		enabled: !!this.id() && this.tab() === 'returns' && this.auth.permissions().includes('purchase_return.index'),
	}));
	readonly activity = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.suppliers, 'activity', this.id()],
		queryFn: () => firstValueFrom(this.gateway.supplierActivity(this.id())),
		enabled: !!this.id() && this.tab() === 'activity',
	}));

	/** The statement's payment rows: paid on any of their bills (goods, costs, reverse charge, earlier) or taken back. */
	readonly payments = computed(() =>
		(this.summary.data()?.statement ?? []).filter((row) => /(^|_)payment(_|$)/.test(row.kind)),
	);

	readonly terms = computed(() => {
		const supplier = this.supplier();
		if (!supplier) return '';
		return termsText(
			supplier.paymentTermsDays,
			(key, count) => translateCount(this.transloco, key, count),
			(key) => this.transloco.translate(key),
		);
	});
	readonly taxKey = computed(() => {
		const supplier = this.supplier();
		if (!supplier || supplier.taxType === 'none') return 'tax_none';
		return supplier.taxType === 'intra_state' ? 'tax_cgst_sgst' : 'tax_igst';
	});

	link = (row: SupplierStatementRow) => statementLink(row, this.id());

	/** Revision 10, H3: the supplier's advances held and prepaid recharges, when they pay before their bills. */
	readonly prepayments = injectQuery(() => ({
		queryKey: EXPENSE_BILL_KEYS.prepayments(this.id()),
		queryFn: () => firstValueFrom(this.expenseBills.prepayments(this.id())),
		enabled: !!this.id() && this.auth.permissions().includes('accounts.index'),
	}));

	/** H3: "Pay in advance" or "Used this month"; the supplier's figures read again once done. */
	async prepay(step: PrepayStep): Promise<void> {
		const supplier = this.supplier();
		if (!supplier) return;
		const popup = this.modals.open(SupplierPrepayPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as SupplierPrepayPopup).start(
			step,
			{ id: supplier.id, name: supplier.shortName || supplier.legalName },
			this.prepayments.data()?.prepaidINR ?? 0,
			this.prepayments.data()?.prepaidFrom ?? null,
		);
		const done: unknown = await popup.result.catch(() => null);
		if (!done) return;
		await this.queryClient.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.prepayments(this.id()) });
		await this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
		this.notifier.showSuccess(this.transloco.translate('supplier_prepay_done_' + step));
	}

	/** The uses listed: the last three, or every one once "View all" is pressed. */
	readonly everyUse = signal(false);
	readonly usesShown = computed(() => {
		const used = this.prepayments.data()?.used ?? [];
		return this.everyUse() ? used : used.slice(-3);
	});

	/** R5-10: a use typed by mistake is undone here: its entry is turned round and the recharge is prepaid again. */
	async undoUse(use: { id: string; date: string; amountINR: number }): Promise<void> {
		const supplierId = this.id();
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_prepaid_use_title',
			body: 'undo_prepaid_use_body',
			params: { amount: rupees(use.amountINR), date: shortDate(use.date) },
			act: (reason) => firstValueFrom(this.expenseBills.undoUse(supplierId, use.id, { reason })),
		});
		if (!done) return;
		await this.queryClient.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.prepayments(supplierId) });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	/** An advance set against a purchase entry or an opening bill; an expense bill's own page has its set-off. */
	async useAdvance(): Promise<void> {
		const supplier = this.supplier();
		if (!supplier) return;
		const done = await setAgainstAdvance(
			{ id: supplier.id, name: supplier.shortName || supplier.legalName },
			{
				heldINR: this.prepayments.data()?.advanceHeldINR ?? 0,
				from: this.prepayments.data()?.advancesFrom ?? null,
			},
			{
				gateway: this.gateway,
				openings: this.openings,
				modals: this.modals,
				notifier: this.notifier,
				t: (key) => this.transloco.translate(key),
			},
		);
		if (done) await this.advanceChanged('ahead_done_payable');
	}

	async undoAdvanceUse(use: SupplierPrepayments['uses'][number]): Promise<void> {
		const supplierId = this.id();
		const done = await askReason(this.modals, {
			title: 'undo_advance_use_title',
			body: 'undo_advance_use_body',
			params: { amount: rupees(use.amountINR), number: use.number },
			label: 'undo_reason',
			help: 'undo_reason_help',
			confirm: 'undo_confirm',
			confirmClass: 'btn-danger',
			act: (reason) =>
				inWords(this.transloco, firstValueFrom(this.openings.undoAdvanceUse(supplierId, use.useId, reason))),
		});
		if (done) await this.advanceChanged('undo_done');
	}

	private async advanceChanged(message: string): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.prepayments(this.id()) });
		await this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
		await this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.entries });
		await this.queryClient.invalidateQueries({ queryKey: [...BUSINESSES_KEY] });
		this.notifier.showSuccess(this.transloco.translate(message));
	}

	edit(): void {
		void this.router.navigate(['/suppliers', this.id(), 'edit']);
	}

	/** The statement as a spreadsheet for the CA or the supplier (s03 Export statement). */
	/** EX1: the supplier's statement for the Export menu (written by the statement's CSV code). */
	readonly statementSource = (): ExportSource | null => {
		const summary = this.summary.data();
		if (!summary) return null;
		const title = summary.supplier.shortName || summary.supplier.legalName;
		return captured(title, 'accounts', (save) =>
			exportSupplierStatement(summary, (key) => this.transloco.translate(key), save),
		);
	};

	exportStatement(): void {
		const summary = this.summary.data();
		if (summary) exportSupplierStatement(summary, (key) => this.transloco.translate(key));
	}

	/** Record payment (s03): the same popup as on a purchase entry, with the unpaid bills to pick from. */
	async recordPayment(): Promise<void> {
		await recordSupplierPayment(this.id(), {
			gateway: this.gateway,
			expenseBills: this.expenseBills,
			openings: this.auth.permissions().includes('accounts.edit') ? this.openings : null,
			modals: this.modals,
			notifier: this.notifier,
			queryClient: this.queryClient,
			t: (key) => this.transloco.translate(key),
		});
	}
}
