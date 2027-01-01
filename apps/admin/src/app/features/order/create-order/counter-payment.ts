import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAYMENT_KIND_ICON } from '@core/accounts/payment-methods.gateway';
import { counterProblem } from '@core/counter/counter-refusal';
import { CounterGateway } from '@core/counter/counter.gateway';
import { dateText } from '@core/date-rules/date-text';
import { money } from '@core/orders/order-format';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { leafBooksText, leafReturnText, type LeafSold } from './leaf-words';

import type {
	CounterHere,
	CounterPaymentMethod,
	CounterPaymentWrite,
	CounterSaleWrite,
	PaymentInstrumentChoice,
	PaymentMethodChoice,
} from '@saha-textile/contracts';

/** What the counter screen hands the payment popup. */
export interface CounterPaymentStart {
	store: CounterHere['stores'][number];
	totalINR: number;
	taxableINR: number;
	gstINR: number;
	/** Pieces, with a length of fabric counted once. */
	pieces: number;
	sale: Omit<CounterSaleWrite, 'payments' | 'cashHandedINR' | 'print'>;
	/**
	 * Brief 26 revision 9 (F3): the methods taken at this store's counter, from Settings › Payment methods. Null when
	 * they couldn't be read: the popup keeps its fixed UPI, Cash and Card rows.
	 */
	methods?: PaymentMethodChoice[] | null;
	/** Entered from a paper book: what was paid on the leaf's day, not now (date rules, version 2, picture 4). */
	leaf?: LeafSold;
}

/** The kinds the counter takes. */
const COUNTER_KINDS: readonly string[] = ['cash', 'upi', 'card'];

/** One method's row as typed (F3). */
export interface MethodEntry {
	amount: string;
	reference: string;
	instrumentId: string;
}
const EMPTY_ENTRY: MethodEntry = { amount: '', reference: '', instrumentId: '' };

const round2 = (value: number) => Math.round(value * 100) / 100;

/** A typed amount in rupees: empty is nothing, anything that isn't a sum of money is null. */
export function rupeesTyped(text: string): number | null {
	const plain = text.replace(/[,\s₹]/g, '');
	if (!plain) return 0;
	return /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}

/**
 * Take payment (accounts brief P2): split between UPI, cash and card; the change is worked out from the cash handed
 * over; the invoice prints as an A4 tax invoice or on the 80 mm roll. Taking it sells, invoices, moves the stock, the
 * cash sheet and the books at once; a refusal stays here, in words. Every press sends the bill's own key (made by the
 * counter), so a press after an answer that never came is answered with the bill the first one made.
 */
@Component({
	selector: 'app-counter-payment',
	templateUrl: './counter-payment.html',
	imports: [NumberDirective, TranslocoModule, FormsModule, Select2, Select2OptionDirective],
})
export class CounterPayment {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(CounterGateway);
	private readonly transloco = inject(TranslocoService);

	readonly data = signal<CounterPaymentStart | null>(null);
	readonly upi = signal('');
	readonly upiRef = signal('');
	readonly cash = signal('');
	readonly card = signal('');
	readonly cardRef = signal('');
	readonly handed = signal('');
	readonly print = signal<'a4' | 'roll80'>('roll80');
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);
	/** This bill was made by an earlier press, with other items, payments or buyer: there is nothing left to take here. */
	readonly alreadyMade = signal(false);
	readonly icons = PAYMENT_KIND_ICON;
	/** The language the admin is shown in, for a method's printed name. */
	get locale(): string {
		return this.transloco.getActiveLang();
	}

	/** A leaf's words: its number and day, and where the books and the return take it. Null for a sale made now. */
	readonly leaf = computed(() => {
		const leaf = this.data()?.leaf;
		if (!leaf) return null;
		const say = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		return {
			number: leaf.plan.number,
			day: dateText(leaf.day),
			// A leaf of today is paid into today's cash sheet, as any bill is.
			earlier: leaf.day < istDay(new Date()),
			books: leafBooksText(leaf, say),
			gst: leafReturnText(leaf, say),
		};
	});

	/** Cash goes on the till's open sheet; cash of an earlier leaf went in on its own day, whatever today's sheet is. */
	readonly cashOpen = computed(() => !!this.data()?.store.sheetOpen || !!this.leaf()?.earlier);
	/** Beside the cash: where it counts. */
	readonly cashWhere = computed(() => {
		if (this.leaf()?.earlier) return 'cp_pay_cash';
		return this.cashOpen() ? 'counter_cash_where' : 'counter_cash_sheet_closed';
	});

	/** F3: the counter's rows, the methods taken at this store in their set order. */
	readonly methodRows = computed(() => (this.data()?.methods ?? []).filter((m) => COUNTER_KINDS.includes(m.kind)));
	/** Rows from Settings › Payment methods; the fixed rows only when they couldn't be read. */
	readonly fromMethods = computed(() => this.methodRows().length > 0);
	readonly entries = signal<Readonly<Record<string, MethodEntry>>>({});

	entry(id: string): MethodEntry {
		return this.entries()[id] ?? EMPTY_ENTRY;
	}

	setEntry(id: string, change: Partial<MethodEntry>): void {
		this.entries.update((all) => ({ ...all, [id]: { ...this.entry(id), ...change } }));
	}

	/** "Which": the machine or QR code picked, else the store's default (revision 11, K5), else the only one usable. */
	instrumentOf(method: PaymentMethodChoice): string | null {
		const chosen = this.entry(method.id).instrumentId;
		if (chosen) return chosen;
		const usable = method.instruments.filter((row) => !row.off);
		const preset = usable.find((row) => row.isDefault);
		if (preset) return preset.id;
		return usable.length === 1 ? (usable[0] as PaymentInstrumentChoice).id : null;
	}

	/** The one usable machine or QR code, shown rather than asked. */
	onlyOne(method: PaymentMethodChoice): string | null {
		const usable = method.instruments.filter((row) => !row.off);
		return method.instruments.length === 1 && usable.length === 1
			? (usable[0] as PaymentInstrumentChoice).path.join(' › ')
			: null;
	}

	/** The typed amounts, or null while any of them isn't a sum of money. */
	readonly amounts = computed(() => {
		if (this.fromMethods()) {
			const handed = rupeesTyped(this.handed());
			let cash = 0;
			let other = 0;
			for (const method of this.methodRows()) {
				const amount = rupeesTyped(this.entry(method.id).amount);
				if (amount === null) return null;
				if (method.kind === 'cash') cash += amount;
				else other += amount;
			}
			return handed === null ? null : { upi: round2(other), cash: round2(cash), card: 0, handed };
		}
		const upi = rupeesTyped(this.upi());
		const cash = rupeesTyped(this.cash());
		const card = rupeesTyped(this.card());
		const handed = rupeesTyped(this.handed());
		return upi === null || cash === null || card === null || handed === null ? null : { upi, cash, card, handed };
	});
	readonly cashINR = computed(() => this.amounts()?.cash ?? 0);
	readonly paidINR = computed(() => {
		const typed = this.amounts();
		return typed ? round2(typed.upi + typed.cash + typed.card) : 0;
	});
	readonly changeINR = computed(() => {
		const typed = this.amounts();
		return typed && typed.cash > 0 && typed.handed > typed.cash ? round2(typed.handed - typed.cash) : 0;
	});
	readonly canTake = computed(() => {
		const data = this.data();
		const typed = this.amounts();
		if (!data || !typed || this.busy() || this.alreadyMade()) return false;
		if (Math.abs(this.paidINR() - data.totalINR) > 0.005) return false;
		if (!this.methodsReady()) return false;
		return !typed.cash || (this.cashOpen() && (!!this.leaf() || typed.handed >= typed.cash));
	});

	/** F3/F6: every row with an amount can take it: not greyed, and its machine or QR code known. */
	private readonly methodsReady = computed(() =>
		this.methodRows().every((method) => {
			if (!rupeesTyped(this.entry(method.id).amount)) return true;
			if (method.off) return false;
			return !method.instruments.length || this.instrumentOf(method) !== null;
		}),
	);

	/** Cash by default when the till's sheet is open, or was on an earlier leaf's day; else UPI. */
	start(data: CounterPaymentStart): void {
		this.data.set(data);
		const total = data.totalINR.toFixed(2);
		if (this.fromMethods()) {
			const rows = this.methodRows();
			const cash = this.cashOpen() ? rows.find((m) => m.kind === 'cash') : undefined;
			const first = cash ?? rows.find((m) => m.kind !== 'cash' && !m.off);
			if (first) this.setEntry(first.id, { amount: total });
			if (cash) this.handed.set(total);
			return;
		}
		if (this.cashOpen()) {
			this.cash.set(total);
			this.handed.set(total);
		} else this.upi.set(total);
	}

	/** English digits in both languages. */
	rupees(amount: number): string {
		return money(amount, 'INR');
	}

	/** The books line of "What this changes": cash and the UPI and card clearing debited, sales and GST credited. */
	readonly booksWords = computed(() => {
		const data = this.data();
		const typed = this.amounts();
		if (!data || !typed) return '';
		const cash = typed.cash;
		const clearing = round2(typed.upi + typed.card);
		const debits = [
			...(cash > 0 ? [this.transloco.translate('counter_dr_cash', { amount: this.rupees(cash) })] : []),
			...(clearing > 0
				? [
						this.transloco.translate(this.fromMethods() ? 'counter_dr_on_its_way' : 'counter_dr_clearing', {
							amount: this.rupees(clearing),
						}),
					]
				: []),
		];
		return this.transloco.translate('counter_effect_books', {
			debits: debits.join(' · '),
			taxable: this.rupees(data.taxableINR),
			gst: this.rupees(data.gstINR),
		});
	});

	async take(): Promise<void> {
		const data = this.data();
		const typed = this.amounts();
		if (!data || !typed || !this.canTake()) return;
		const payments: CounterPaymentWrite[] = this.fromMethods()
			? this.methodPayments()
			: [
					{ method: 'upi' as const, amountINR: typed.upi, reference: this.upiRef().trim() },
					{ method: 'cash' as const, amountINR: typed.cash, reference: '' },
					{ method: 'card' as const, amountINR: typed.card, reference: this.cardRef().trim() },
				].filter((p) => p.amountINR > 0);
		this.busy.set(true);
		this.problem.set(null);
		try {
			const sold = await firstValueFrom(
				this.gateway.sell({
					...data.sale,
					payments,
					cashHandedINR: typed.cash > 0 && !this.leaf() ? typed.handed : 0,
					print: this.print(),
				}),
			);
			this.modal.close(sold);
		} catch (error) {
			const code = apiProblem(error, 'cash_failed');
			this.alreadyMade.set(code === 'counter_sale_already_made');
			this.problem.set(counterProblem(error, (key, params) => this.transloco.translate(key, params)));
		} finally {
			this.busy.set(false);
		}
	}

	/** F3: a payment for each row with an amount, naming its method and its machine or QR code. */
	private methodPayments(): CounterPaymentWrite[] {
		return (
			this.methodRows()
				// Take is offered only once every amount is a sum of money (canTake).
				.map((method) => ({ method, amount: Number(rupeesTyped(this.entry(method.id).amount)) }))
				.filter((row) => row.amount > 0)
				.map(({ method, amount }) => ({
					method: method.kind as CounterPaymentMethod,
					amountINR: amount,
					reference: method.kind === 'cash' ? '' : this.entry(method.id).reference.trim(),
					methodId: method.id,
					instrumentId: method.instruments.length ? this.instrumentOf(method) : null,
				}))
		);
	}
}
