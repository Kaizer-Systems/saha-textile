import { Component, computed, effect, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { selfInvoiceDay } from '@saha-textile/core-domain/self-invoice';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { booksRefusalKey } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SELF_INVOICE_KEYS, SelfInvoicesGateway, selfInvoiceProblemKey } from '@core/accounts/self-invoices.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { dateWords } from '@core/i18n/date-language';
import { apiIssueParams, apiProblem, openPdf } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { monthLabel } from '@features/payroll/payroll-format';
import { PAYMENT_MODES, parseRupees } from '@features/purchasing/shared/payment-popup';
import { ReasonPopup } from '@features/purchasing/shared/reason-popup';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { AttachmentsBox } from '@shared/ui/attachments-box/attachments-box';

import { BookOnDeclined, sendOrBookOn } from './book-on';
import { bankLedgers, cashLedgers } from './cash-bank-ledgers';
import { askingOverLimit } from './cash-over-limit';
import { editLogHistory } from './edit-log-rows';
import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';
import { TdsDeduct, amountBeside, tdsWriteOf, type TdsPicked, type TdsWait } from './tds-deduct';

import type { Ledger, PaymentMode, SelfInvoice, VoucherAttachment } from '@saha-textile/contracts';

/**
 * D3: an issued self-invoice (as drawn): its details and the day of the 30 it was made on, Print and Record payment.
 * Paying issues the payment voucher (Rule 52) and reminds you of the reverse-charge tax still to pay. A draft opens
 * the D2 form instead; a super admin cancels an unpaid one while its month isn't filed.
 */
@Component({
	selector: 'app-self-invoice-page',
	imports: [
		NumberDirective,
		AttachmentsBox,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		TdsDeduct,
		HistoryList,
	],
	templateUrl: './self-invoice-page.html',
})
export class SelfInvoicePage {
	private readonly gateway = inject(SelfInvoicesGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly today = istDay(new Date());
	readonly modes = PAYMENT_MODES;
	readonly busy = signal(false);
	readonly amount = signal('');
	readonly paidOn = signal(this.today);
	readonly mode = signal<PaymentMode>('bank_transfer');
	readonly reference = signal('');
	readonly paidFrom = signal('');
	readonly banks = signal<Ledger[]>([]);
	readonly cash = signal<Ledger[]>([]);
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	private modal: NgbModalRef | null = null;
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly invoice = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.get(this.id())),
		enabled: !!this.id(),
	}));
	readonly log = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.log(this.id()),
		queryFn: () => firstValueFrom(this.gateway.log(this.id())),
		enabled: !!this.id(),
	}));
	readonly vouchers = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.vouchers(this.id()),
		queryFn: () => firstValueFrom(this.gateway.paymentVouchers(this.id())),
		enabled: !!this.id(),
	}));
	/** Revision 10, H6: the files kept with it, with links. */
	readonly files = injectQuery(() => ({
		queryKey: [...SELF_INVOICE_KEYS.one(this.id()), 'attachments'],
		queryFn: () => firstValueFrom(this.gateway.attachments(this.id())),
		enabled: !!this.id(),
	}));

	/** H6: a new list of files kept with it. */
	keepFiles(invoice: SelfInvoice, attachments: VoucherAttachment[]): Promise<void> {
		return this.run(async () => {
			await firstValueFrom(this.gateway.attach(invoice.id, { attachments, version: invoice.version }));
		});
	}

	constructor() {
		// A draft is still the D2 form.
		effect(() => {
			const invoice = this.invoice.data();
			if (invoice?.status === 'draft') void this.router.navigate(['/accounts/self-invoices', invoice.id, 'edit']);
		});
	}

	/** B9-HIST: the log as the voucher page's History. */
	readonly history = computed(() => {
		this.lang();
		return editLogHistory(this.log.data() ?? [], (key, params) => this.transloco.translate(key, params), this.inr);
	});
	/** "Made on day 20 of 30". */
	readonly madeOnDay = computed(() => {
		const invoice = this.invoice.data();
		return invoice?.date ? selfInvoiceDay(invoice.receivedOn, invoice.date) : 0;
	});
	readonly owed = computed(() => {
		const invoice = this.invoice.data();
		return invoice ? Math.round((invoice.taxableINR - invoice.paidINR) * 100) / 100 : 0;
	});
	readonly canPay = computed(
		() =>
			this.invoice.data()?.status === 'issued' &&
			this.owed() > 0 &&
			this.auth.permissions().includes('purchase.payment'),
	);
	readonly canCancel = computed(() => {
		const invoice = this.invoice.data();
		return (
			invoice?.status === 'issued' && invoice.paidINR === 0 && this.auth.permissions().includes('accounts.post')
		);
	});
	readonly amountValue = computed(() => parseRupees(this.amount()));
	/** Where it can be paid from: the cash ledgers for cash, else the banks. */
	readonly payFrom = computed(() => (this.mode() === 'cash' ? this.cash() : this.banks()));
	/** "Paid from" shows only when it could come from more than one of them. */
	readonly choosesFrom = computed(() => this.payFrom().length > 1);
	/** The ledger picked, when it is one this way of paying can come from. */
	private readonly from = computed(() => this.payFrom().find((ledger) => ledger.id === this.paidFrom())?.id ?? null);
	/** Brief 26 B2: TDS deducted with this payment (rent, professional fees); the invoice is settled by both. */
	readonly tds = signal<TdsPicked | null>(null);
	/** What a ticked "Deduct TDS" still waits for; nothing is paid until its TDS is known, or the tick is taken off. */
	readonly tdsWait = signal<TdsWait | null>(null);

	/** The amount a person typed for this payment; null while it is the one the pop-up filled in. */
	private readonly typed = signal<number | null>(null);
	setAmount(text: string): void {
		this.amount.set(text);
		this.typed.set(parseRupees(text));
	}

	/** B2: what reaches the payee is what was typed, or what is owed less the TDS. */
	pickTds(picked: TdsPicked | null): void {
		this.tds.set(picked);
		this.amount.set(amountBeside(picked, this.owed(), this.typed()));
	}

	readonly canConfirm = computed(() => {
		const value = this.amountValue();
		return (
			!this.busy() &&
			!this.tdsWait() &&
			value !== null &&
			value > 0 &&
			value + (this.tds()?.amountINR ?? 0) <= this.owed() + 0.005 &&
			!!this.paidOn() &&
			(!this.choosesFrom() || !!this.from())
		);
	});
	readonly settles = computed(() => (this.amountValue() ?? 0) + (this.tds()?.amountINR ?? 0) >= this.owed() - 0.005);

	/** A month in the reader's language, for the return its tax counts in. */
	monthWords(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	day(iso: string): string {
		return dateWords(
			new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				year: 'numeric',
			}),
		);
	}

	monthName(month: string): string {
		return dateWords(
			new Date(`${month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
		);
	}

	private translateProblem(error: unknown): string {
		// A day offered and declined: why the payment's own month could not take it.
		if (error instanceof BookOnDeclined) return this.transloco.translate(error.message);
		const day = dateRefusal(error, (key, params) => this.transloco.translate(key, params));
		if (day) return day;
		const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
		const known = selfInvoiceProblemKey(message) ?? booksRefusalKey(message, apiIssueParams(error));
		return known ? this.transloco.translate(known.key, known.params) : message;
	}

	private async refresh(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: ['self-invoices', this.id()] });
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.modal?.close();
			await this.refresh();
		} catch (error) {
			this.notifier.showError(this.translateProblem(error));
		} finally {
			this.busy.set(false);
		}
	}

	print(): Promise<void> {
		return this.run(async () => openPdf(await firstValueFrom(this.gateway.pdf(this.id()))));
	}

	async openPay(template: TemplateRef<unknown>): Promise<void> {
		this.amount.set(String(this.owed()));
		this.typed.set(null);
		this.paidOn.set(this.today);
		this.mode.set('bank_transfer');
		this.reference.set('');
		this.paidFrom.set('');
		this.tds.set(null);
		this.tdsWait.set(null);
		await this.loadPayFrom();
		this.modal = this.modals.open(template, { centered: true });
	}

	/** The banks and the cash a payment can come from, read once for the page. */
	private async loadPayFrom(): Promise<void> {
		if (this.banks().length) return;
		const chart = await firstValueFrom(this.ledgers.chart());
		this.banks.set(bankLedgers(chart));
		this.cash.set(cashLedgers(chart));
	}

	private tdsWrite() {
		return tdsWriteOf(this.tds());
	}

	pay(invoice: SelfInvoice): Promise<void> {
		return this.run(async () => {
			// The late-document rule: a payment whose day lies in a shut month is offered the first open day ("Book it on
			// <day>?", saying why); the voucher keeps its own day, only its entry in the books takes the day accepted.
			// Cash above the day's limit for one person is asked about first (audit A-70).
			const send = askingOverLimit(this.modals, (cashOverLimit, bookOn: string | null) =>
				firstValueFrom(
					this.gateway.pay(invoice.id, {
						amountINR: this.amountValue() ?? 0,
						paidOn: this.paidOn(),
						mode: this.mode(),
						reference: this.reference().trim() || null,
						paidFromLedgerId: this.choosesFrom() ? this.from() : null,
						cashOverLimit,
						version: invoice.version,
						tds: this.tdsWrite(),
						bookOn,
					}),
				),
			);
			const { voucher } = await sendOrBookOn(this.modals, send);
			this.notifier.showSuccess(this.transloco.translate('si_paid_done', { number: voucher.number }));
		});
	}

	async cancel(invoice: SelfInvoice): Promise<void> {
		const popup = this.modals.open(ReasonPopup, { centered: true });
		(popup.componentInstance as ReasonPopup).start({
			title: 'si_cancel_title',
			params: { number: invoice.number },
			body: 'si_cancel_body',
			label: 'si_cancel_reason',
			confirm: 'si_cancel_confirm',
			confirmClass: 'btn-danger',
			act: (reason) =>
				firstValueFrom(this.gateway.cancel(invoice.id, { reason, version: invoice.version })).catch(
					(error: unknown) => {
						throw { error: { message: this.translateProblem(error) } };
					},
				),
		});
		if (await popup.result.catch(() => null)) await this.refresh();
	}
}
