import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { bankInvoiceOf, bankOfFeeInvoice } from '@saha-textile/contracts/values';
import { monthEnd } from '@saha-textile/core-domain/days';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { bankLedgers } from '@features/accounts/cash-bank-ledgers';
import { rupees } from '@features/accounts/ledger-helpers';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import type {
	FeeChargeHow,
	FeeInvoiceBooked,
	Ledger,
	PaymentMethodRowView,
	SupplierListRow,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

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
 * A bank account sends one too, for its own charges: they are on its statement already, so its lines say nothing of how
 * they were paid, and the supplier the bank is gets picked here.
 */
@Component({
	selector: 'app-fee-invoice-popup',
	imports: [DateBox, NumberDirective, FormsModule, TranslocoModule, Select2, Select2OptionDirective],
	templateUrl: './fee-invoice-popup.html',
})
export class FeeInvoicePopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(SettlementsGateway);
	private readonly methods = inject(PaymentMethodsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly purchasing = inject(PurchasingGateway);
	private readonly transloco = inject(TranslocoService);

	readonly hows: readonly FeeChargeHow[] = ['keptFromPayouts', 'debitedFromBank', 'toBePaid'];
	readonly providers = signal<PaymentMethodRowView[]>([]);
	readonly banks = signal<Ledger[]>([]);
	readonly methodRowId = signal('');
	/** The bank account whose invoice this is; null for a provider's. */
	readonly bank = computed(() => bankOfFeeInvoice(this.methodRowId()));
	readonly bankInvoiceOf = bankInvoiceOf;
	readonly suppliers = signal<SupplierListRow[]>([]);
	readonly supplierId = signal('');
	readonly month = signal('');
	readonly number = signal('');
	readonly date = signal('');
	private readonly dayBoxes = viewChildren(DateBox);
	/** An invoice for a month is dated on that month's last day or after it. */
	readonly billed = computed((): DateThing[] => [
		{ event: 'billed_month', on: this.month() ? monthEnd(this.month()) : null },
	]);
	readonly lines = signal<FeeLineForm[]>([blankLine()]);
	readonly booked = signal<FeeInvoiceBooked | null>(null);
	/** What could not be read is said where it is missing: an empty list or no figure would say something else. */
	readonly listUnread = signal(false);
	readonly suppliersUnread = signal(false);
	readonly bookedUnread = signal(false);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly inr = (paise: number) => rupees(paise);

	/** What the invoice's charges kept from payouts add up to, in paise, beside what the payouts booked; all of a bank's. */
	readonly kept = computed(() =>
		this.lines()
			.filter((line) => this.bank() || line.how === 'keptFromPayouts')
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
		this.listUnread.set(!view || !chart);
		this.providers.set(feeProviders(view?.rows ?? []));
		this.banks.set(bankLedgers(chart));
	}

	/** A provider or a bank picked: a bank's supplier is picked too, from every supplier, read the first time. */
	async pick(methodRowId: string): Promise<void> {
		this.methodRowId.set(methodRowId);
		await this.readBooked();
		if (!this.bank() || this.suppliers().length) return;
		this.suppliersUnread.set(false);
		const found: SupplierListRow[] = [];
		try {
			for (let page = 1; ; page++) {
				const query = { filter: 'all', page, pageSize: 100 } as const;
				const { items, total } = await firstValueFrom(this.purchasing.suppliers(query));
				found.push(...items);
				if (!items.length || found.length >= total) break;
			}
			this.suppliers.set(found);
		} catch {
			// A list cut short could lack the very supplier: none is shown, and the next pick reads it again.
			this.suppliersUnread.set(true);
		}
	}

	/** The provider or month changed: what its payouts booked that month, read again. */
	async readBooked(): Promise<void> {
		const id = this.methodRowId();
		this.bookedUnread.set(false);
		if (!id || !this.month()) return this.booked.set(null);
		this.booked.set(
			await firstValueFrom(this.gateway.feeBooked(id, this.month())).catch(() => {
				this.bookedUnread.set(true);
				return null;
			}),
		);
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
			(!this.bank() || !!this.supplierId()) &&
			!!this.month() &&
			!!this.number().trim() &&
			!!this.date() &&
			!this.dayBoxes().some((box) => box.invalid()) &&
			this.lines().every(
				(line) =>
					!!line.what.trim() &&
					parseRupees(line.taxable) !== null &&
					(!line.gst.trim() || parseRupees(line.gst) !== null) &&
					(!!this.bank() || line.how !== 'debitedFromBank' || !!line.bankLedgerId),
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
					...(this.bank() ? { supplierId: this.supplierId() } : {}),
					month: this.month(),
					number: this.number().trim(),
					date: this.date(),
					lines: this.lines().map((line) => ({
						what: line.what.trim(),
						taxableINR: amountOf(line.taxable),
						gstINR: amountOf(line.gst),
						how: line.how,
						bankLedgerId: !this.bank() && line.how === 'debitedFromBank' ? line.bankLedgerId : null,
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
