import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectQueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SETUP_PAGES, pageWords } from '@core/accounts/page-refusals';
import {
	BUSINESSES_KEY,
	BusinessesGateway,
	injectBusinessBalancesQuery,
	injectBusinessLedgerQuery,
	injectBusinessQuery,
	injectZoneChoicesQuery,
} from '@core/business/businesses.gateway';
import { injectAccountMoneyQuery, PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { everyRow } from '@core/lists/every-row';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { RupeesPipe, ShortDatePipe, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { PurchasingGateway, injectSupplierSummaryQuery } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { nobodyHasIt, unreadOf } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { askUndo } from '@features/accounts/document-undo';
import { askBounced } from '@features/accounts/receipt-bounced-popup';
import { askReason } from '@features/purchasing/shared/popups';
import { exportSupplierStatement, recordSupplierPayment } from '@features/purchasing/shared/supplier-actions';
import { statementLink } from '@features/purchasing/supplier/supplier-page';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, captured, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { BusinessReceiptPopup } from './business-receipt-popup';
import { BusinessSetOffPopup } from './business-setoff-popup';
import { setOffProblem } from './business-setoff-words';
import { BusinessStandingPopup } from './business-standing-popup';
import { MoneyAheadPopup } from './money-ahead-popup';
import { inWords } from './opening-words';
import { PartyOpeningsCard } from './party-openings-card';
import { CustomerMoneyHeld } from '../customer/customer-money-held/customer-money-held';
import { CustomerWallet } from '../customer/customer-wallet/customer-wallet';

import type { WalletOwnerRef } from '@core/orders/orders.gateway';
import type { LedgerStatementRow } from '@saha-textile/contracts';

export type BusinessTab = 'details' | 'customer' | 'wallet' | 'supplier' | 'activity';

/** What one side owes the other, never below ₹0; null while the balance isn't read. */
const owed = (balanceINR: number | undefined) => (balanceINR === undefined ? null : Math.max(0, balanceINR));

const INDIA_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

/** A statement as CSV for Export statement: date, document, debit, credit, balance, due. */
export function statementCsv(
	rows: readonly LedgerStatementRow[],
	heads: readonly string[],
	document: (row: LedgerStatementRow) => string = (row) => row.documentNumber ?? row.kind,
): string {
	const cell = (value: string) => `"${value.replace(/"/g, '""')}"`;
	const lines = rows.map((row) =>
		[
			INDIA_DAY.format(new Date(row.at)),
			document(row),
			row.amountINR > 0 ? String(row.amountINR) : '',
			row.amountINR < 0 ? String(-row.amountINR) : '',
			String(row.balanceINR),
			row.dueOn ?? '',
		]
			.map(cell)
			.join(','),
	);
	return [heads.map(cell).join(','), ...lines].join('\n');
}

/**
 * One business (bz03, bz04): details, its customer account (orders on account, receipts, the running
 * balance with due dates), a link to its supplier statement, and the two balances side by side for
 * information, with a set-off between them while the company allows one. Record a receipt, Export statement, Change standing.
 */
@Component({
	selector: 'app-business-page',
	templateUrl: './business-page.html',
	imports: [
		WholeNumbersPipe,
		HasPermissionDirective,
		RouterModule,
		RupeesPipe,
		ShortDatePipe,
		TranslocoModule,
		ExportMenu,
		CustomerWallet,
		CustomerMoneyHeld,
		PartyOpeningsCard,
		ReadFailed,
	],
})
export class BusinessPage {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = injectQueryClient();
	private readonly gateway = inject(BusinessesGateway);
	private readonly auth = inject(AuthStore);
	private readonly ledgers = inject(LedgerGateway);

	readonly id = toSignal(this.route.paramMap.pipe(map((params) => params.get('id'))), { initialValue: null });
	readonly query = injectBusinessQuery(() => this.id());
	readonly business = computed(() => this.query.data() ?? null);
	readonly tab = signal<BusinessTab>('customer');
	/** Wallet brief W21: the business account whose wallet its Wallet tab shows. */
	readonly walletOwner = computed((): WalletOwnerRef | null => {
		const id = this.business()?.id;
		return id ? { kind: 'business', id } : null;
	});
	readonly receivable = injectBusinessLedgerQuery(
		() => (this.business()?.roles.customer ? this.id() : null),
		() => 'receivable',
	);
	readonly payable = injectBusinessLedgerQuery(
		() => (this.business()?.roles.supplier ? this.id() : null),
		() => 'payable',
	);
	/** bz04: the supplier statement from Purchases › Suppliers, shown unchanged on the "As supplier" tab. */
	readonly supplierSummary = injectSupplierSummaryQuery(() =>
		this.business()?.roles.supplier && this.tab() === 'supplier' ? this.id() : null,
	);
	readonly statementLink = statementLink;
	private readonly purchasing = inject(PurchasingGateway);
	private readonly expenseBills = inject(ExpenseBillsGateway);
	private readonly openings = inject(PartyOpeningsGateway);
	readonly zones = injectZoneChoicesQuery();
	readonly zoneName = computed(() => {
		const zoneId = this.business()?.roles.customer?.zoneId;
		return this.zones.data()?.find((zone) => zone.id === zoneId)?.name ?? zoneId ?? '';
	});

	readonly customer = computed(() => this.business()?.roles.customer ?? null);
	/** Where things stand (bz03, so04): what they owe us, and what we owe them (unpaid bills plus set-offs). */
	readonly balances = injectBusinessBalancesQuery(() => this.id());
	/** Money of theirs on no order yet: what a receipt left over, or paid ahead before the books started. */
	readonly accountMoney = injectAccountMoneyQuery(
		() => this.id(),
		() => !!this.business()?.roles.customer && this.auth.permissions().includes('business.settle'),
	);
	readonly unspent = computed(() =>
		this.accountMoney.isLoadingError() ? null : (this.accountMoney.data()?.unspentINR ?? 0),
	);
	/** Null until it is read, so no figure of the page stands on a nought that isn't so. */
	readonly owesUs = computed(() => owed(this.balances.data()?.theyOweUsINR ?? this.receivable.data()?.closingINR));
	readonly weOwe = computed(() => owed(this.balances.data()?.weOweThemINR));
	/** Set-offs already reversed (so04): their reversing entries point back at them. */
	readonly reversedIds = computed(
		() =>
			new Set(
				[...(this.receivable.data()?.rows ?? []), ...(this.payable.data()?.rows ?? [])]
					.map((row) => row.reversalOf)
					.filter((id): id is string => !!id),
			),
	);
	/**
	 * The entries only the supplier account holds: set-offs recorded before they entered the books, and their reversals.
	 * A set-off entered there is on its bills, so the supplier's statement above already shows it.
	 */
	readonly supplierEntries = computed(() => (this.payable.data()?.rows ?? []).filter((row) => !row.setOff));
	/** Set-offs on the customer account that can still be reversed. */
	readonly setOffRows = computed(() => (this.receivable.data()?.rows ?? []).filter((row) => this.canReverse(row)));
	/** Never below ₹0: an account past its limit (an approved one-off) shows ₹0 available; Used says by how much. */
	readonly available = computed(() => {
		const used = this.owesUs();
		return used === null ? null : Math.max(0, (this.customer()?.creditLimitINR ?? 0) - used);
	});
	readonly usedPercent = computed(() => {
		const used = this.owesUs();
		const limit = this.customer()?.creditLimitINR ?? 0;
		if (used === null) return null;
		return limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
	});
	/** Of the accounts it has, those that couldn't be read: the other's rows still show. */
	readonly activityUnread = computed(() => unreadOf(this.receivable, this.payable));
	/** The two accounts' tabs also say so of the balances under Where things stand, which have no line of their own. */
	readonly customerUnread = computed(() => unreadOf(this.receivable, this.balances, this.accountMoney));
	readonly supplierUnread = computed(() => unreadOf(this.supplierSummary, this.balances));
	/** Every Try again of the page asks for whatever of it couldn't be read, on any tab. */
	readonly unread = computed(() =>
		unreadOf(this.receivable, this.payable, this.supplierSummary, this.balances, this.accountMoney),
	);
	/** Activity: both accounts' entries, newest first. */
	readonly activity = computed(() =>
		[
			...(this.receivable.data()?.rows ?? []).map((row) => ({ ...row, sideKey: 'biz_side_customer' })),
			...(this.payable.data()?.rows ?? []).map((row) => ({ ...row, sideKey: 'biz_side_supplier' })),
		].sort((a, b) => b.at.localeCompare(a.at)),
	);

	/** bz04 Supplier account: the same Record payment and Export statement as Purchases › Suppliers. */
	async recordSupplierPayment(): Promise<void> {
		const id = this.id();
		if (!id) return;
		await recordSupplierPayment(id, {
			gateway: this.purchasing,
			expenseBills: this.expenseBills,
			openings: this.auth.permissions().includes('accounts.edit') ? this.openings : null,
			modals: this.modals,
			notifier: this.notifier,
			queryClient: this.queryClient,
			t: (key) => this.transloco.translate(key),
		});
	}

	/** EX1: the supplier's statement for the Export menu (written by the statement's CSV code). */
	readonly supplierStatementSource = (): ExportSource | null => {
		const summary = this.supplierSummary.data();
		if (!summary) return null;
		const title = summary.supplier.shortName || summary.supplier.legalName;
		return captured(title, 'accounts', (save) =>
			exportSupplierStatement(summary, (key) => this.transloco.translate(key), save),
		);
	};

	exportSupplierStatement(): void {
		const summary = this.supplierSummary.data();
		if (summary) exportSupplierStatement(summary, (key) => this.transloco.translate(key));
	}

	day(value: string | null | undefined): string {
		return shortDate(value);
	}

	money(amount: number): string {
		return rupees(amount);
	}

	/** Receipts (RC) and journal vouchers (JV) print on their document formats. */
	printable(row: LedgerStatementRow): boolean {
		return row.documentType === 'receipt' || row.documentType === 'journal';
	}

	async printDocument(row: LedgerStatementRow): Promise<void> {
		const id = this.id();
		if (!id) return;
		const blob = await firstValueFrom(this.gateway.documentPdf(id, row.documentId)).catch((error: unknown) => {
			const why = pageWords(error, this.transloco, SETUP_PAGES) ?? this.transloco.translate('print_failed');
			this.notifier.showError(why);
			return null;
		});
		if (!blob) return;
		const url = URL.createObjectURL(blob);
		window.open(url, '_blank', 'noopener');
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
	}

	documentWords(row: LedgerStatementRow): string {
		if (row.kind === 'setOff') {
			// so04: "Set-off JV/26-27/000001 against what we owe them · agreement STS/2026/04".
			const words = this.transloco.translate(
				row.side === 'receivable' ? 'biz_setoff_row_customer' : 'biz_setoff_row_supplier',
				{ number: row.documentNumber ?? '' },
			);
			const setting = this.business()?.setOff;
			const reference = row.agreement?.reference ?? (setting?.mode === 'agreement' ? setting.reference : null);
			return reference
				? `${words} · ${this.transloco.translate('biz_setoff_row_agreement', { reference })}`
				: words;
		}
		const kind = this.transloco.translate(`biz_entry_${row.kind}`);
		return row.documentNumber ? `${kind} · ${row.documentNumber}` : kind;
	}

	/** A line's document on the statement the business is given: a set-off in words, as its JV number alone says nothing. */
	private paperDocument(row: LedgerStatementRow): string {
		return row.kind === 'setOff' ? this.documentWords(row) : (row.documentNumber ?? row.kind);
	}

	/**
	 * What a set-off settled, bill by bill and order by order, and the TDS deducted with it, or what money on account was
	 * put on; null for any other row.
	 */
	setOffPapers(row: LedgerStatementRow): string | null {
		const orders = [
			...(row.setOff?.orders ?? row.used?.orders ?? []),
			...(row.setOff?.openings ?? row.used?.openings ?? []).map(({ number, amountINR }) => ({
				orderNumber: number,
				amountINR,
			})),
		];
		if (row.used) return orders.map((order) => `${order.orderNumber} ${rupees(order.amountINR)}`).join(', ');
		if (row.kind !== 'setOff' || !row.setOff) return null;
		const { bills, tdsINR, tdsDeducted } = row.setOff;
		const settled = this.transloco.translate(tdsINR ? 'biz_setoff_row_papers_tds' : 'biz_setoff_row_papers', {
			bills: bills.map((bill) => `${bill.number} ${rupees(bill.amountINR)}`).join(', '),
			orders: orders.map((order) => `${order.orderNumber} ${rupees(order.amountINR)}`).join(', '),
			tds: rupees(tdsINR),
		});
		if (!tdsDeducted) return settled;
		const theirs = this.transloco.translate('biz_setoff_row_their_tds', {
			amount: rupees(tdsDeducted.amountINR),
			section: tdsDeducted.section,
		});
		return `${settled} · ${theirs}`;
	}

	/** Account money put on orders that can still be taken back off them. */
	canTakeOff(row: LedgerStatementRow): boolean {
		return row.kind === 'accountMoneyUsed' && !this.reversedIds().has(row.id);
	}

	/** "Use money on account": their money on no order yet, put on the orders and opening bills that are due. */
	async useAccountMoney(): Promise<void> {
		const business = this.business();
		const money = this.accountMoney.data();
		if (!business || !money) return;
		const popup = this.modals.open(MoneyAheadPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'money_ahead_title',
		});
		(popup.componentInstance as MoneyAheadPopup).start(
			{ id: business.id, name: business.tradeName || business.legalName },
			'receivable',
			money.unspentINR,
			money.papers.map((paper) => ({
				kind: 'order',
				id: paper.orderId,
				number: paper.orderNumber,
				leftINR: paper.dueINR,
			})),
		);
		if (await popup.result.catch(() => null)) await this.refresh('ahead_done_receivable');
	}

	async takeOffAccountMoney(row: LedgerStatementRow): Promise<void> {
		const id = this.id();
		if (!id || !row.used) return;
		const { orders, openings } = row.used;
		const done = await askReason(this.modals, {
			title: 'undo_account_money_title',
			body: 'undo_account_money_body',
			params: { amount: rupees([...orders, ...openings].reduce((sum, share) => sum + share.amountINR, 0)) },
			label: 'undo_reason',
			help: 'undo_account_money_help',
			confirm: 'undo_confirm',
			confirmClass: 'btn-danger',
			act: (reason) =>
				inWords(this.transloco, firstValueFrom(this.openings.undoAccountMoney(id, row.documentId, reason))),
		});
		if (done) await this.refresh('undo_done');
	}

	canReverse(row: LedgerStatementRow): boolean {
		return row.kind === 'setOff' && !this.reversedIds().has(row.id);
	}

	/** Record a set-off (so02, so03): at most the smaller balance, under an agreement. */
	async recordSetOff(): Promise<void> {
		const business = this.business();
		if (!business) return;
		const popup = this.modals.open(BusinessSetOffPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'business_setoff_popup_title',
		});
		void (popup.componentInstance as BusinessSetOffPopup).start(business);
		if (await popup.result.catch(() => null)) await this.refresh('biz_setoff_saved');
	}

	/** so04: "Reverse this set-off" on a day, with its reason: a reversing entry, both accounts and its papers as before. */
	async reverseSetOff(row: LedgerStatementRow): Promise<void> {
		const id = this.id();
		if (!id) return;
		const on = signal('');
		const done = await askReason(this.modals, {
			title: 'biz_reverse_setoff',
			body: 'biz_reverse_setoff_body',
			params: { number: row.documentNumber ?? '' },
			label: 'biz_reason',
			day: {
				label: 'biz_setoff_undo_day',
				field: 'setOff.undoneOn',
				record: id,
				row: row.documentId,
				value: on,
			},
			confirm: 'biz_reverse_setoff',
			act: async (reason) => {
				try {
					return await firstValueFrom(this.gateway.reverseSetOff(id, row.documentId, { reason, on: on() }));
				} catch (error) {
					// The pop-up shows a refusal's message: hand it the sentence, never the code.
					throw { error: { message: setOffProblem(this.transloco, error) } };
				}
			},
		});
		if (done) await this.refresh('biz_setoff_reversed');
	}

	/**
	 * A-31: the two ways a receipt is taken back, offered on a receipt's own row while nothing has taken it back yet
	 * (no "Cheque bounced" or "Receipt entered wrongly" row of the same receipt on the page).
	 */
	receiptStands(row: LedgerStatementRow): boolean {
		// A payment made on one order is taken back on that order's page.
		if (row.kind !== 'receipt' || row.documentType !== 'receipt' || row.side !== 'receivable') return false;
		return !(this.receivable.data()?.rows ?? []).some(
			(other) =>
				other.documentId === row.documentId &&
				(other.kind === 'receiptBounced' || other.kind === 'receiptReversed'),
		);
	}

	/** A-31 "Cheque bounced": the money came and failed; turned round on the bank's return day. */
	async receiptBounced(row: LedgerStatementRow): Promise<void> {
		const id = this.id();
		if (!id) return;
		const ledgers = this.auth.permissions().includes('accounts.index')
			? await firstValueFrom(this.ledgers.chart()).then(
					(chart) => chart.ledgers.filter((l) => l.active !== false && l.handPosting),
					() => [],
				)
			: [];
		const done = await askBounced(this.modals, {
			what: row.documentNumber ?? this.money(-row.amountINR),
			receivedOn: istDay(row.at),
			chargeLedgers: ledgers.map((l) => ({ id: l.id, name: l.name })),
			act: (write) => firstValueFrom(this.gateway.receiptBounced(id, row.documentId, write)),
		});
		if (done) await this.refresh('bounced_done');
	}

	/** A-31 "Receipt entered wrongly": the receipt never happened; all of it is taken back. */
	async receiptEnteredWrongly(row: LedgerStatementRow): Promise<void> {
		const id = this.id();
		if (!id) return;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'receipt_wrong_title',
			body: 'receipt_wrong_body',
			params: { what: row.documentNumber ?? this.money(-row.amountINR) },
			act: (reason) => firstValueFrom(this.gateway.receiptEnteredWrongly(id, row.documentId, reason)),
		});
		if (done) await this.refresh('receipt_wrong_done');
	}

	async recordReceipt(): Promise<void> {
		const business = this.business();
		if (!business) return;
		const popup = this.modals.open(BusinessReceiptPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'business_receipt_popup_title',
		});
		void (popup.componentInstance as BusinessReceiptPopup).start(business);
		if (await popup.result.catch(() => null)) await this.refresh('biz_receipt_saved');
	}

	async changeStanding(): Promise<void> {
		const business = this.business();
		if (!business?.roles.customer) return;
		const popup = this.modals.open(BusinessStandingPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'business_standing_popup_title',
		});
		(popup.componentInstance as BusinessStandingPopup).start(business);
		if (await popup.result.catch(() => null)) await this.refresh('biz_standing_saved');
	}

	/** EX1: the business's statement for the Export menu, the same columns as its CSV. */
	readonly statementSource = async (): Promise<ExportSource | null> => {
		const business = this.business();
		if (!business?.roles.customer) return null;
		// Every entry of the account, each with the balance after it, however many pages they take.
		const entries = await everyRow(
			(page) => firstValueFrom(this.gateway.ledger(business.id, { side: 'receivable', page, pageSize: 200 })),
			(entry) => entry.id,
			{ waits: true },
		);
		const name = business.tradeName || business.legalName;
		return {
			fileName: `${name.replace(/[^\w-]+/g, '-')}-statement`,
			title: name,
			header: [
				'biz_col_date',
				'biz_col_document',
				'biz_col_debit',
				'biz_col_credit',
				'biz_col_balance',
				'biz_col_due',
			].map((key) => this.transloco.translate(key)),
			rows: entries.map((row) => [
				INDIA_DAY.format(new Date(row.at)),
				this.paperDocument(row),
				row.amountINR > 0 ? row.amountINR : null,
				row.amountINR < 0 ? -row.amountINR : null,
				row.balanceINR,
				row.dueOn ?? null,
			]),
			days: entries.map((row) => istDay(row.at)),
			balance: { column: 4, words: 1 },
			kinds: { 2: 'money', 3: 'money', 4: 'money' },
			area: 'accounts',
		};
	};

	exportStatement(): void {
		const business = this.business();
		const statement = this.receivable.data();
		if (!business || !statement) return;
		const heads = [
			'biz_col_date',
			'biz_col_document',
			'biz_col_debit',
			'biz_col_credit',
			'biz_col_balance',
			'biz_col_due',
		].map((key) => this.transloco.translate(key));
		const blob = new Blob([statementCsv(statement.rows, heads, (row) => this.paperDocument(row))], {
			type: 'text/csv;charset=utf-8',
		});
		const link = document.createElement('a');
		link.href = URL.createObjectURL(blob);
		link.download = `${(business.tradeName || business.legalName).replace(/[^\w-]+/g, '-')}-statement.csv`;
		link.click();
		URL.revokeObjectURL(link.href);
	}

	private async refresh(message: string): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: [...BUSINESSES_KEY] });
		this.notifier.showSuccess(this.transloco.translate(message));
	}
}
