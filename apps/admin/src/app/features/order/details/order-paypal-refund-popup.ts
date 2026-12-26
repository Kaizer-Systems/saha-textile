import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { money } from '@core/orders/order-format';
import { orderProblem } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { rupees } from '@core/purchasing/purchasing-format';
import { cashAndBankLedgers } from '@features/accounts/cash-bank-ledgers';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import type {
	AdminOrderDetail,
	Ledger,
	PaypalRefund,
	PaypalRefundAgainstType,
	PaypalRefundTakenFrom,
} from '@saha-textile/contracts';

/** One document the refund can belong to, as "Belongs to" lists it. */
export interface PaypalRefundChoice {
	type: PaypalRefundAgainstType;
	id: string;
	number: string | null;
	owedINR: number;
}

/**
 * Wallet brief W11 (approved 29 Nov): "Record a refund made in PayPal", staff only. For the rare refund made inside
 * PayPal itself; nothing is sent to PayPal or the customer. PayPal's rate comes from the two amounts typed, never from
 * our rate service. The fee's GST counts only with PayPal's tax invoice (as W14 draws it), and the bank PayPal took the
 * money from is asked when it didn't come out of PayPal's own balance.
 */
@Component({
	selector: 'app-order-paypal-refund-popup',
	templateUrl: './order-paypal-refund-popup.html',
	imports: [DateBox, NumberDirective, FormsModule, TranslocoModule],
})
export class OrderPaypalRefundPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly orders = inject(OrdersGateway);
	private readonly returns = inject(ReturnsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly choices = signal<PaypalRefundChoice[]>([]);
	readonly banks = signal<Ledger[]>([]);
	readonly transactionId = signal('');
	readonly date = signal('');
	/** A day that can't be used keeps the record from being sent. */
	private readonly dayBox = viewChild(DateBox);
	readonly amount = signal('');
	readonly rupeesDebited = signal('');
	readonly fee = signal('0');
	readonly feeGst = signal('0');
	readonly gstInvoice = signal(false);
	readonly takenFrom = signal<PaypalRefundTakenFrom>('paypal_balance');
	readonly bankLedgerId = signal('');
	readonly against = signal('');
	readonly reason = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	/** The order's PayPal payment's currency: what the buyer got back is typed in it. */
	readonly currency = computed(
		() =>
			this.detail()?.payments.find((p) => p.method === 'gateway' && p.gateway?.id === 'paypal')?.currency ??
			'INR',
	);
	/** PayPal's rate on this refund, rupees per one unit, from the two amounts; null until both are in. */
	readonly rate = computed(() => {
		const amount = parseRupees(this.amount());
		const debited = parseRupees(this.rupeesDebited());
		return amount && debited ? Math.round((debited / amount) * 100) / 100 : null;
	});
	readonly chosen = computed(() => this.choices().find((c) => `${c.type}:${c.id}` === this.against()) ?? null);
	/** The credit note or voucher it pays, whose day the refund follows; a cancelled order's payment has none. */
	readonly paper = computed(() => {
		const chosen = this.chosen();
		return chosen && chosen.type !== 'cancellation' ? chosen.id : null;
	});
	/** The fee and its GST may stay empty (₹0); the server checks GST against PayPal's tax invoice. */
	readonly canSave = computed(
		() =>
			!this.busy() &&
			this.transactionId().trim().length >= 6 &&
			!!this.date() &&
			!this.dayBox()?.invalid() &&
			!!this.rate() &&
			!!this.chosen() &&
			this.reason().trim().length >= 3 &&
			(this.takenFrom() === 'paypal_balance' || !!this.bankLedgerId()),
	);

	/** Opens on the order: its credit notes and refund vouchers, and its PayPal payment when the order was cancelled. */
	async start(detail: AdminOrderDetail): Promise<void> {
		this.detail.set(detail);
		const view = await firstValueFrom(this.returns.view(detail.order.id));
		const documents: PaypalRefundChoice[] = view.documents
			.filter((doc) => (doc.kind === 'creditNote' || doc.kind === 'refundVoucher') && !doc.status)
			.map((doc) => ({
				type: doc.kind as PaypalRefundAgainstType,
				id: doc.id,
				number: doc.number,
				owedINR: doc.amountINR ?? 0,
			}));
		const held = detail.payments.find(
			(p) => p.method === 'gateway' && p.gateway?.id === 'paypal' && p.state === 'received',
		);
		this.choices.set(
			detail.order.status === 'cancelled' && held
				? [...documents, { type: 'cancellation', id: detail.order.id, number: null, owedINR: held.amountINR }]
				: documents,
		);
		const first = this.choices()[0];
		if (first) this.against.set(`${first.type}:${first.id}`);
	}

	async chooseTakenFrom(from: PaypalRefundTakenFrom): Promise<void> {
		this.takenFrom.set(from);
		if (from === 'bank' && !this.banks().length)
			this.banks.set(cashAndBankLedgers(await firstValueFrom(this.ledgers.chart())));
	}

	/** "Credit note CN/26-27/000031 (₹5,300.00)", or the cancelled order's PayPal payment. */
	choiceWords(choice: PaypalRefundChoice): string {
		return choice.type === 'cancellation'
			? this.transloco.translate('ppr_against_cancellation', { amount: rupees(choice.owedINR) })
			: this.transloco.translate(`ppr_against_${choice.type}`, {
					number: choice.number ?? '—',
					amount: rupees(choice.owedINR),
				});
	}

	/** "£1.00 = ₹104.20", for the line under the two amounts. */
	rateWords(rate: number): string {
		return this.transloco.translate('ppr_rate', { unit: money(1, this.currency()), rate: rupees(rate) });
	}

	/** What the books will say, before it is saved: PayPal's rupees out, the document settled, the difference. */
	readonly booksWords = computed(() => {
		const debited = parseRupees(this.rupeesDebited());
		const chosen = this.chosen();
		if (!debited || !chosen) return null;
		return this.transloco.translate('ppr_change_books', {
			debited: rupees(debited),
			owed: rupees(chosen.owedINR),
			difference: rupees(Math.abs(Math.round((debited - chosen.owedINR) * 100) / 100)),
		});
	});

	async save(): Promise<void> {
		const detail = this.detail();
		const chosen = this.chosen();
		if (!detail || !chosen || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const record: PaypalRefund = await firstValueFrom(
				this.orders.recordPaypalRefund(detail.order.id, {
					kind: 'refund',
					transactionId: this.transactionId().trim(),
					date: this.date(),
					amount: parseRupees(this.amount()) as number,
					rupeesDebitedINR: parseRupees(this.rupeesDebited()) as number,
					feeINR: parseRupees(this.fee()) ?? 0,
					feeGstINR: parseRupees(this.feeGst()) ?? 0,
					gstInvoice: this.gstInvoice(),
					takenFrom: this.takenFrom(),
					bankLedgerId: this.takenFrom() === 'bank' ? this.bankLedgerId() : null,
					reason: this.reason().trim(),
					against: { type: chosen.type, id: chosen.id },
				}),
			);
			this.modal.close(record);
		} catch (error) {
			this.error.set(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
