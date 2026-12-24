import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { bankLedgers } from '@features/accounts/cash-bank-ledgers';
import { rupees } from '@features/accounts/ledger-helpers';
import { indiaToday } from '@features/order/details/order-status-popup';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { FeeChargeHow, FeeInvoiceBooked, Ledger, PaymentMethodRowView } from '@saha-textile/contracts';

/** One line as typed: amounts stay text until read. */
export interface FeeLineForm {
	what: string;
	taxable: string;
	gst: string;
	how: FeeChargeHow;
	bankLedgerId: string;
}

/** An amount as typed, in rupees; one that can't be read counts as nothing (the form isn't ready with it). */
const amountOf = (text: string): number => parseRupees(text) ?? 0;

const blankLine = (): FeeLineForm => ({ what: '', taxable: '', gst: '', how: 'keptFromPayouts', bankLedgerId: '' });

/**
 * The rows a fee invoice comes from: a card machine provider or courier (inside its method), or a gateway's own row
 * (CCAvenue, PayPal), never the Online payment gateways group.
 */
export function feeProviders(rows: readonly PaymentMethodRowView[]): PaymentMethodRowView[] {
	return rows.filter((row) =>
		row.kind === 'gateway'
			? !!row.gateway
			: (row.kind === 'card' || row.kind === 'cashOnDelivery') && row.depth > 0,
	);
}

/**
 * Brief 26 revision 10, H8: a provider's monthly fee invoice, typed line by line with how each charge was paid, beside
 * what the month's payouts booked. Saved here; Match on the list posts it. The modal and table are Import payout file's.
 */
@Component({
	selector: 'app-fee-invoice-popup',
	imports: [NumberDirective, FormsModule, TranslocoModule],
	templateUrl: './fee-invoice-popup.html',
})
export class FeeInvoicePopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(SettlementsGateway);
	private readonly methods = inject(PaymentMethodsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly hows: readonly FeeChargeHow[] = ['keptFromPayouts', 'debitedFromBank', 'toBePaid'];
	readonly today = indiaToday();
	readonly providers = signal<PaymentMethodRowView[]>([]);
	readonly banks = signal<Ledger[]>([]);
	readonly methodRowId = signal('');
	readonly month = signal(this.today.slice(0, 7));
	readonly number = signal('');
	readonly date = signal(this.today);
	readonly lines = signal<FeeLineForm[]>([blankLine()]);
	readonly booked = signal<FeeInvoiceBooked | null>(null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly inr = (paise: number) => rupees(paise);

	/** What the invoice's charges kept from payouts add up to, in paise, beside what the payouts booked. */
	readonly kept = computed(() =>
		this.lines()
			.filter((line) => line.how === 'keptFromPayouts')
			.reduce(
				(sum, line) => ({
					charges: sum.charges + Math.round(amountOf(line.taxable) * 100),
					gst: sum.gst + Math.round(amountOf(line.gst) * 100),
				}),
				{ charges: 0, gst: 0 },
			),
	);
	readonly difference = computed(() => {
		const booked = this.booked();
		return booked ? this.kept().charges + this.kept().gst - booked.chargesPaise - booked.gstPaise : 0;
	});

	async start(): Promise<void> {
		const [view, chart] = await Promise.all([
			firstValueFrom(this.methods.view()).catch(() => null),
			firstValueFrom(this.ledgers.chart()).catch(() => undefined),
		]);
		this.providers.set(feeProviders(view?.rows ?? []));
		this.banks.set(bankLedgers(chart));
	}

	/** The provider or month changed: what its payouts booked that month, read again. */
	async readBooked(): Promise<void> {
		const id = this.methodRowId();
		if (!id || !this.month()) return this.booked.set(null);
		this.booked.set(await firstValueFrom(this.gateway.feeBooked(id, this.month())).catch(() => null));
	}

	setLine(index: number, change: Partial<FeeLineForm>): void {
		this.lines.update((lines) => lines.map((line, i) => (i === index ? { ...line, ...change } : line)));
	}

	addLine(): void {
		this.lines.update((lines) => [...lines, blankLine()]);
	}

	removeLine(index: number): void {
		this.lines.update((lines) => (lines.length > 1 ? lines.filter((_, i) => i !== index) : lines));
	}

	readonly ready = computed(
		() =>
			!this.busy() &&
			!!this.methodRowId() &&
			!!this.month() &&
			!!this.number().trim() &&
			!!this.date() &&
			this.lines().every(
				(line) =>
					!!line.what.trim() &&
					parseRupees(line.taxable) !== null &&
					(!line.gst.trim() || parseRupees(line.gst) !== null) &&
					(line.how !== 'debitedFromBank' || !!line.bankLedgerId),
			),
	);

	async save(): Promise<void> {
		if (!this.ready()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const saved = await firstValueFrom(
				this.gateway.saveFeeInvoice({
					methodRowId: this.methodRowId(),
					month: this.month(),
					number: this.number().trim(),
					date: this.date(),
					lines: this.lines().map((line) => ({
						what: line.what.trim(),
						taxableINR: amountOf(line.taxable),
						gstINR: amountOf(line.gst),
						how: line.how,
						bankLedgerId: line.how === 'debitedFromBank' ? line.bankLedgerId : null,
					})),
				}),
			);
			this.modal.close(saved);
		} catch (error) {
			// The provider's invoice already in the books as a bill: its words name where.
			const { key, params } =
				billSeenKey(apiProblem(error, 'failed')) ??
				refusalWords(error, 'accounts_problem_', (word, values) => this.transloco.translate(word, values), {
					failed: 'ord_action_failed',
				});
			this.error.set(this.transloco.translate(key, params));
		} finally {
			this.busy.set(false);
		}
	}
}
