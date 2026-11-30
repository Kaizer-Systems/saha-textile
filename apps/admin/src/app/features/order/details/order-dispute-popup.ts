import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { money } from '@core/orders/order-format';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { apiIssues, apiProblem, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { cashAndBankLedgers } from '@features/accounts/cash-bank-ledgers';
import { parseRupees } from '@features/purchasing/shared/payment-popup';

import { indiaToday } from './order-status-popup';

import type {
	AdminOrderDetail,
	DisputeLostPreview,
	DisputeMoneyFrom,
	Ledger,
	OrderDocumentRow,
	PaymentDispute,
	PaymentDisputeKind,
} from '@saha-textile/contracts';

export type DisputePopupMode = 'confirm' | 'record' | 'close' | 'recovery' | 'writeOff';

/**
 * Wallet brief W14, W16 and W18 (approved 30 Nov): confirm a draft with PayPal's own figures, record a case by hand,
 * record how it ended (won, or lost with its settlement shown before it is saved), a payment back from the customer,
 * and a write-off asked of a super admin. Nothing here reaches PayPal or the customer.
 */
@Component({
	selector: 'app-order-dispute-popup',
	templateUrl: './order-dispute-popup.html',
	imports: [FormsModule, TranslocoModule],
})
export class OrderDisputePopup {
	readonly modal = inject(NgbActiveModal);
	private readonly orders = inject(OrdersGateway);
	private readonly returns = inject(ReturnsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly mode = signal<DisputePopupMode>('confirm');
	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly dispute = signal<PaymentDispute | null>(null);
	readonly ledgersOf = signal<Ledger[]>([]);
	readonly notes = signal<OrderDocumentRow[]>([]);
	readonly preview = signal<DisputeLostPreview | null>(null);
	readonly today = indiaToday();
	// Stage 1 (W14)
	readonly caseId = signal('');
	readonly kind = signal<PaymentDisputeKind>('dispute');
	readonly openedOn = signal(indiaToday());
	readonly reason = signal('');
	readonly amount = signal('');
	readonly held = signal('');
	readonly fee = signal('0');
	readonly feeGst = signal('0');
	readonly gstInvoice = signal(false);
	readonly moneyFrom = signal<DisputeMoneyFrom>('gateway_balance');
	readonly bankLedgerId = signal('');
	readonly note = signal('');
	// Stage 3 (W16)
	readonly outcome = signal<'won' | 'lost'>('won');
	readonly on = signal(indiaToday());
	readonly back = signal('');
	readonly feeBack = signal('0');
	readonly feeGstBack = signal('0');
	readonly creditNoteId = signal('');
	// After a lost case (W18)
	readonly paid = signal('');
	readonly reference = signal('');
	readonly writeOffReason = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	/** The order's PayPal payment: its currency, amount and reference head the popup. */
	readonly payment = computed(() => {
		const dispute = this.dispute();
		const payments = this.detail()?.payments ?? [];
		return (
			payments.find((p) => p.id === dispute?.paymentId) ??
			payments.find((p) => p.method === 'gateway' && p.gateway?.id === 'paypal') ??
			null
		);
	});
	readonly currency = computed(() => this.dispute()?.currency ?? this.payment()?.currency ?? 'INR');
	/** PayPal's rate on the case, from the rupees it took and the amount disputed. */
	readonly rate = computed(() => {
		const amount = this.dispute()?.amount ?? parseRupees(this.amount());
		const held = parseRupees(this.held());
		return amount && held ? Math.round((held / amount) * 100) / 100 : null;
	});
	readonly what = computed(() => this.t(`dsp_what_${this.dispute()?.kind ?? this.kind()}`));
	/** What the customer still owes on a lost case: the receivable less payments back. */
	readonly owing = computed(() => {
		const dispute = this.dispute();
		const owed = dispute?.close?.receivableINR ?? 0;
		const back = (dispute?.recoveries ?? []).reduce((sum, r) => sum + r.amountINR, 0);
		return Math.round((owed - back) * 100) / 100;
	});

	/** "What changes", in the drawn order for each step, before it is saved. */
	readonly changes = computed(() => {
		const d = this.dispute();
		const wallet = d?.walletHeldINR ?? 0;
		const line = (icon: string, title: string, text: string) => ({ icon, title: this.t(title), text });
		const order = d?.orderNumber ?? '';
		switch (this.mode()) {
			case 'record':
			case 'confirm': {
				const held = rupees(parseRupees(this.held()) ?? 0);
				return [
					line(
						'ri-book-2-line',
						'ppr_change_books_title',
						this.t('dpp_change_books_open', {
							held,
							fee: rupees(parseRupees(this.fee()) ?? 0),
							gst: rupees(parseRupees(this.feeGst()) ?? 0),
						}),
					),
					...(wallet
						? [
								line(
									'ri-wallet-3-line',
									'rf_change_wallet_title',
									this.t('dpp_change_wallet_open', { amount: rupees(wallet) }),
								),
							]
						: []),
					line('ri-file-list-3-line', 'ppr_change_order_title', this.t('dpp_change_order_open', { held })),
				];
			}
			case 'close': {
				const preview = this.preview();
				if (this.outcome() === 'won')
					return [
						line(
							'ri-book-2-line',
							'ppr_change_books_title',
							this.t('dpp_change_books_won', {
								back: rupees(parseRupees(this.back()) ?? 0),
								held: rupees(d?.heldINR ?? 0),
							}),
						),
						...(wallet
							? [
									line(
										'ri-wallet-3-line',
										'rf_change_wallet_title',
										this.t('dpp_change_wallet_won', { amount: rupees(wallet) }),
									),
								]
							: []),
						line('ri-file-list-3-line', 'ppr_change_order_title', this.t('dpp_change_order_won')),
					];
				return preview
					? [
							...(preview.walletINR
								? [
										line(
											'ri-wallet-3-line',
											'rf_change_wallet_title',
											this.t('dpp_change_wallet_lost', {
												amount: rupees(preview.walletINR),
												number: order,
											}),
										),
									]
								: []),
							...(preview.receivableINR
								? [
										line(
											'ri-user-line',
											'rf_change_customer_title',
											this.t('dpp_change_customer_lost', {
												amount: rupees(preview.receivableINR),
											}),
										),
									]
								: []),
							line(
								'ri-file-list-3-line',
								'ppr_change_order_title',
								this.t('dpp_change_order_lost', { amount: rupees(preview.receivableINR) }),
							),
						]
					: [];
			}
			case 'recovery':
				return [
					line(
						'ri-book-2-line',
						'ppr_change_books_title',
						this.t('dpp_change_books_recovery', {
							amount: rupees(parseRupees(this.paid()) ?? 0),
							left: rupees(Math.max(0, this.owing() - (parseRupees(this.paid()) ?? 0))),
						}),
					),
				];
			default:
				return [
					line(
						'ri-book-2-line',
						'ppr_change_books_title',
						this.t('dpp_change_books_writeoff', { amount: rupees(this.owing()) }),
					),
					line('ri-task-line', 'dpp_worklist', this.t('dpp_change_worklist')),
				];
		}
	});

	readonly canSave = computed(() => {
		if (this.busy()) return false;
		const bankOk = this.moneyFrom() === 'gateway_balance' || !!this.bankLedgerId();
		switch (this.mode()) {
			case 'record':
				return this.caseId().trim().length >= 3 && !!parseRupees(this.amount()) && !!this.rate() && bankOk;
			case 'confirm':
				return !!this.rate() && bankOk;
			case 'close':
				return this.outcome() === 'lost' ? !!this.preview() : !!parseRupees(this.back());
			case 'recovery': {
				const amount = parseRupees(this.paid()) ?? 0;
				return (
					amount > 0 && amount <= this.owing() && !!this.bankLedgerId() && this.reference().trim().length >= 4
				);
			}
			default:
				return this.writeOffReason().trim().length >= 10;
		}
	});

	async start(mode: DisputePopupMode, detail: AdminOrderDetail, dispute: PaymentDispute | null): Promise<void> {
		this.mode.set(mode);
		this.detail.set(detail);
		this.dispute.set(dispute);
		if (mode === 'recovery') {
			this.paid.set(String(this.owing()));
			await this.loadLedgers();
		}
		if (mode === 'close') {
			const view = await firstValueFrom(this.returns.view(detail.order.id));
			this.notes.set(view.documents.filter((doc) => doc.kind === 'creditNote' && !doc.status));
		}
	}

	async chooseMoneyFrom(from: DisputeMoneyFrom): Promise<void> {
		this.moneyFrom.set(from);
		if (from === 'bank') await this.loadLedgers();
	}

	/** W16: lost shows what it settles before it is saved, from the server's own rule. */
	async chooseOutcome(outcome: 'won' | 'lost'): Promise<void> {
		this.outcome.set(outcome);
		if (outcome === 'lost') await this.loadPreview();
	}

	async chooseCreditNote(id: string): Promise<void> {
		this.creditNoteId.set(id);
		await this.loadPreview();
	}

	private async loadPreview(): Promise<void> {
		const dispute = this.dispute() as PaymentDispute;
		this.preview.set(null);
		try {
			this.preview.set(await firstValueFrom(this.orders.lostPreview(dispute.id, this.creditNoteId() || null)));
		} catch (error) {
			this.error.set(this.problem(error));
		}
	}

	/** A dispute refusal in its own words (ret_problem_payment_dispute_*), else the server's sentence. */
	private problem(error: unknown): string {
		const code = apiIssues(error)[0]?.code ?? '';
		return code.startsWith('payment_dispute_')
			? this.t(`ret_problem_${code}`)
			: apiProblem(error, this.t('ord_action_failed'));
	}

	private async loadLedgers(): Promise<void> {
		if (!this.ledgersOf().length)
			this.ledgersOf.set(cashAndBankLedgers(await firstValueFrom(this.ledgers.chart())));
	}

	inr(value: number): string {
		return rupees(value);
	}

	moneyIn(value: number): string {
		return money(value, this.currency());
	}

	day(iso: string): string {
		return shortDate(iso);
	}

	/** "PayPal’s rate on this case: £1 = ₹107.15". */
	rateWords(rate: number): string {
		return this.t('dpp_rate', { unit: money(1, this.currency()), rate: rupees(rate) });
	}

	async save(): Promise<void> {
		const detail = this.detail() as AdminOrderDetail;
		const dispute = this.dispute();
		if (!this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		const money = {
			heldINR: parseRupees(this.held()) as number,
			feeINR: parseRupees(this.fee()) ?? 0,
			feeGstINR: parseRupees(this.feeGst()) ?? 0,
			gstInvoice: this.gstInvoice(),
			moneyFrom: this.moneyFrom(),
			bankLedgerId: this.moneyFrom() === 'bank' ? this.bankLedgerId() : null,
			note: this.note().trim(),
		};
		try {
			const version = dispute?.version ?? 0;
			const id = dispute?.id ?? '';
			const saved = await firstValueFrom(
				this.mode() === 'record'
					? this.orders.recordDispute(detail.order.id, {
							...money,
							caseId: this.caseId().trim(),
							kind: this.kind(),
							gatewayReason: this.reason().trim(),
							openedOn: this.openedOn(),
							amount: parseRupees(this.amount()) as number,
						})
					: this.mode() === 'confirm'
						? this.orders.confirmDispute(id, { ...money, version })
						: this.mode() === 'close'
							? this.orders.closeDispute(
									id,
									this.outcome() === 'won'
										? {
												outcome: 'won',
												version,
												on: this.on(),
												backINR: parseRupees(this.back()) as number,
												feeBackINR: parseRupees(this.feeBack()) ?? 0,
												feeGstBackINR: parseRupees(this.feeGstBack()) ?? 0,
												note: this.note().trim(),
											}
										: {
												outcome: 'lost',
												version,
												on: this.on(),
												creditNoteId: this.creditNoteId() || null,
												note: this.note().trim(),
											},
								)
							: this.mode() === 'recovery'
								? this.orders.recoverDispute(id, {
										version,
										amountINR: parseRupees(this.paid()) as number,
										on: this.on(),
										ledgerId: this.bankLedgerId(),
										reference: this.reference().trim(),
									})
								: this.orders.writeOffDispute(id, { version, reason: this.writeOffReason().trim() }),
			);
			this.modal.close(saved);
		} catch (error) {
			this.error.set(this.problem(error));
		} finally {
			this.busy.set(false);
		}
	}
}
