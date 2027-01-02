import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { rupeesCredited } from '@saha-textile/core-domain/shipping';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { currencyDisplayName } from '@core/fx/fx.gateway';
import { orderProblem, orderRefusal } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { RupeesPipe, rupees } from '@core/purchasing/purchasing-format';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { PaymentMethodPickerComponent, type PaymentPick } from '@shared/ui/payment-method-picker/payment-method-picker';
import { PaymentPlaceComponent } from '@shared/ui/payment-method-picker/payment-place';

import type { ManualPaymentMethod, ManualPaymentWrite, Order, PaymentMethodChoice } from '@saha-textile/contracts';

/** The kinds Record payment takes (cash is taken at the counter or by a business receipt). */
export const RECORD_KINDS: readonly string[] = ['upi', 'bankTransfer', 'cashOnDelivery', 'card'];

/**
 * Decision 7: the currencies money from abroad comes in, the launch currencies PayPal takes (FX6), US dollars first.
 * Each sets the sign on every foreign-money box; rupee boxes keep ₹. The brief draws US dollars as a plain $.
 */
export const ABROAD_CURRENCIES: Readonly<Record<string, string>> = {
	USD: '$',
	GBP: '£',
	EUR: '€',
	CAD: 'C$',
	AUD: 'A$',
	SGD: 'S$',
	NZD: 'NZ$',
};

/** A typed amount with up to `places` decimals ("1,200.00", "84.6125"); null when it isn't one. */
export function typedNumber(text: string, places: number): number | null {
	const cleaned = text.replace(/[,\s]/g, '');
	return new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(cleaned) ? Number(cleaned) : null;
}

/** A foreign amount as the help line writes it: "1,200", "1,100.50". */
const foreign = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * Record payment (brief ck03–ck05, oo03–oo05, od08; concern K3): UPI, bank transfer or cash on
 * delivery, always in ₹ at the order's ₹ total. The amount opens at what is due now; less leaves the
 * rest due, more leaves the order paid ahead. A bank transfer not yet in the account waits as pending.
 */
@Component({
	selector: 'app-order-payment-popup',
	templateUrl: './order-payment-popup.html',
	imports: [
		DateBox,
		NumberDirective,
		FormsModule,
		PaymentMethodPickerComponent,
		PaymentPlaceComponent,
		RupeesPipe,
		TranslocoModule,
		Select2,
		Select2OptionDirective,
	],
})
export class OrderPaymentPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(OrdersGateway);
	private readonly transloco = inject(TranslocoService);

	readonly order = signal<Order | null>(null);
	readonly dueINR = signal(0);
	readonly method = signal<ManualPaymentMethod>('upi');
	readonly amount = signal('');
	readonly reference = signal('');
	readonly receivedOn = signal('');
	/** The open tab's date box: a day that can't be used keeps the payment from being sent. */
	private readonly dayBox = viewChild(DateBox);
	readonly received = signal(true);
	readonly note = signal('');
	/** od08: who collected the cash on delivery. */
	readonly collectedBy = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly methods: readonly ManualPaymentMethod[] = ['upi', 'bankTransfer', 'cashOnDelivery'];
	readonly recordKinds = RECORD_KINDS;

	/**
	 * Money from abroad (locations and money brief §5, decision 7): a From abroad tab beside rupees, only while export
	 * is on. The same payment record, receipt number and proof; it settles the amount due, the books putting any gap to
	 * Exchange gain or loss.
	 */
	readonly exportOn = signal(false);
	readonly tab = signal<'india' | 'abroad'>('india');
	readonly currencies = Object.keys(ABROAD_CURRENCIES);
	readonly currency = signal('USD');
	readonly amountSent = signal('');
	readonly bankRate = signal('');
	readonly foreignCharges = signal('');
	readonly ourCharges = signal('');
	readonly firaNumber = signal('');
	readonly firaDate = signal('');
	readonly bankReference = signal('');
	readonly sign = computed(() => ABROAD_CURRENCIES[this.currency()] ?? this.currency());
	/** "USD · US Dollar", in the admin's language. */
	currencyLabel(code: string): string {
		const t = (key: string) => this.transloco.translate(key);
		return `${code} · ${currencyDisplayName(code, this.transloco.getActiveLang(), t)}`;
	}
	/** The bank's figures as typed; charges left empty are none. Null while one isn't a number. */
	readonly figures = computed(() => {
		const amountSent = typedNumber(this.amountSent(), 2);
		const bankRate = typedNumber(this.bankRate(), 4);
		const foreignCharges = this.foreignCharges().trim() ? typedNumber(this.foreignCharges(), 2) : 0;
		const ourChargesINR = this.ourCharges().trim() ? typedNumber(this.ourCharges(), 2) : 0;
		if (!amountSent || !bankRate || foreignCharges === null || ourChargesINR === null) return null;
		return { amountSent, bankRate, foreignCharges, ourChargesINR };
	});
	/** Worked out as the bank does: (amount sent − foreign charges) × rate − our charge. */
	readonly credited = computed(() => {
		const figures = this.figures();
		return figures ? rupeesCredited(figures) : null;
	});
	readonly creditedText = computed(() => {
		const credited = this.credited();
		return credited === null
			? ''
			: credited.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	});
	/** "($1,200 − $15) × 84.6125 − ₹590." under Rupees credited. */
	readonly creditedWorking = computed(() => {
		const figures = this.figures();
		if (!figures) return '';
		const sign = this.sign();
		return `(${sign}${foreign(figures.amountSent)} − ${sign}${foreign(figures.foreignCharges)}) × ${figures.bankRate} − ${rupees(figures.ourChargesINR)}.`;
	});

	canSaveAbroad(): boolean {
		const credited = this.credited();
		return (
			!this.busy() &&
			this.dueINR() > 0 &&
			credited !== null &&
			credited > 0 &&
			!!this.firaNumber().trim() &&
			!!this.firaDate() &&
			!this.dayBox()?.invalid() &&
			!!this.bankReference().trim()
		);
	}

	/**
	 * Brief 26 revision 9 (F4) and revision 11 (K3): the shared picker lists the methods taken in Record payment where
	 * the payment was taken. Null while they couldn't be read: the fixed list above stays; undefined while loading.
	 */
	readonly choices = signal<PaymentMethodChoice[] | null | undefined>(undefined);
	readonly fromMethods = computed(() => !!this.choices()?.length);
	readonly fixedList = computed(() => this.choices() !== undefined && !this.fromMethods());
	/** Where the payment was taken: a store, null for not at a store, undefined until known. */
	readonly place = signal<string | null | undefined>(undefined);
	readonly methodId = signal('');
	readonly instrumentId = signal('');
	readonly chosen = signal<PaymentPick | null>(null);

	/** The picker's choice: its kind decides the fields below. */
	onPick(pick: PaymentPick): void {
		this.chosen.set(pick);
		if (pick.method) this.method.set(pick.method.kind as ManualPaymentMethod);
	}

	/** F4/F6: a method from the list can be saved once it isn't greyed and its instrument is known. */
	private methodReady(): boolean {
		return !this.fromMethods() || !!this.chosen()?.ready;
	}

	readonly amountValue = computed(() => parseRupees(this.amount()));
	/** What recording this amount does to the balance (oo03–oo05). */
	readonly outcome = computed<{ tone: 'success' | 'info' | 'warning'; lead: string; rest: string } | null>(() => {
		const value = this.amountValue();
		if (value === null || value <= 0) return null;
		const due = this.dueINR();
		const order = this.order();
		const open = !!order?.openedAt && !order.closedAt;
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		if (Math.abs(value - due) < 0.005)
			return { tone: 'success', lead: t('ord_pay_lead_exact'), rest: open ? t('ord_pay_rest_exact_open') : '' };
		if (value < due)
			return {
				tone: 'warning',
				lead: t('ord_pay_lead_less', { amount: rupees(due - value) }),
				rest: t('ord_pay_rest_less'),
			};
		return {
			tone: 'info',
			lead: t('ord_pay_lead_more', { amount: rupees(value - due) }),
			rest: t(open ? 'ord_pay_rest_more_open' : 'ord_pay_rest_more'),
		};
	});

	async start(order: Order, exportOn = false): Promise<void> {
		this.order.set(order);
		this.exportOn.set(exportOn);
		// An order priced in a currency money can come from abroad in opens on it.
		if (order.currency in ABROAD_CURRENCIES) this.currency.set(order.currency);
		try {
			const prefill = await firstValueFrom(this.gateway.paymentPrefill(order.id));
			this.dueINR.set(prefill.amountINR);
		} catch {
			this.dueINR.set(order.balance?.dueINR ?? order.totalINR);
		}
		this.amount.set(String(this.dueINR()));
	}

	/** Brief 26 B9: more than the balance is taken only when ticked as an advance. */
	readonly advance = signal(false);
	readonly overBalance = computed(() => (this.amountValue() ?? 0) > this.dueINR() + 0.005);

	canSave(): boolean {
		const value = this.amountValue();
		return (
			!this.busy() &&
			value !== null &&
			value > 0 &&
			!!this.reference().trim() &&
			!!this.receivedOn() &&
			!this.dayBox()?.invalid() &&
			(!this.overBalance() || this.advance()) &&
			this.methodReady()
		);
	}

	async save(): Promise<void> {
		if (this.tab() === 'abroad') return this.saveAbroad();
		const order = this.order();
		const value = this.amountValue();
		if (!order || value === null || !this.canSave()) return;
		await this.send(order, {
			method: this.method(),
			amountINR: value,
			reference: this.reference().trim(),
			receivedOn: this.receivedOn(),
			received: this.method() === 'bankTransfer' ? this.received() : true,
			note: this.note().trim() || null,
			proofMediaId: null,
			collector: this.method() === 'cashOnDelivery' ? 'staff' : null,
			collectedBy: this.method() === 'cashOnDelivery' ? this.collectedBy().trim() || null : null,
			advance: this.overBalance() && this.advance(),
			...this.pick(),
			revision: order.revision,
		});
	}

	/** From abroad: a bank transfer already in, settling what is due; the server works the rupees out again. */
	private async saveAbroad(): Promise<void> {
		const order = this.order();
		const figures = this.figures();
		if (!order || !figures || !this.canSaveAbroad()) return;
		await this.send(order, {
			method: 'bankTransfer',
			amountINR: this.dueINR(),
			reference: this.bankReference().trim(),
			receivedOn: this.firaDate(),
			received: true,
			note: null,
			proofMediaId: null,
			collector: null,
			collectedBy: null,
			abroad: {
				currency: this.currency(),
				...figures,
				firaNumber: this.firaNumber().trim(),
				firaDate: this.firaDate(),
			},
			revision: order.revision,
		});
	}

	private async send(order: Order, body: ManualPaymentWrite): Promise<void> {
		this.busy.set(true);
		this.error.set(null);
		try {
			// A-21: a payment whose day lies in a shut month is offered the first open day; it keeps its own day.
			const saved = await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(this.gateway.recordPayment(order.id, { ...body, bookOn })),
			);
			this.modal.close(saved);
		} catch (error) {
			// A day the API refused, or a step the books refused, says why in words (Postings and Convert brief AP2).
			this.error.set(
				error instanceof BookOnDeclined
					? this.transloco.translate(error.message)
					: orderProblem(error, this.transloco),
			);
			// Transfers still on their way count too: what is really left stands under the amount, with the advance's box.
			const { code, params } = orderRefusal(error);
			if (code === 'payment_over_balance' && !body.abroad) this.dueINR.set(Number(params['dueINR']));
		} finally {
			this.busy.set(false);
		}
	}

	/** F4, revision 11: the method row, instrument and place the payment keeps; no row from the fixed list. */
	private pick(): { methodId?: string; instrumentId?: string | null; placeLocationId?: string | null } {
		const place = this.place();
		const where = place === undefined ? {} : { placeLocationId: place };
		const chosen = this.chosen();
		if (!this.fromMethods() || !chosen?.methodId) return where;
		return { methodId: chosen.methodId, instrumentId: chosen.instrumentId, ...where };
	}
}
