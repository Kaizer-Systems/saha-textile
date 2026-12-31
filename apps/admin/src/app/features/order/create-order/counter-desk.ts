import { computed, inject, Injectable, signal } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { unpricedReason } from '@core/counter/counter-refusal';
import { COUNTER_KEYS, CounterGateway } from '@core/counter/counter.gateway';
import { money } from '@core/orders/order-format';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { PAPER_BOOK_KEYS } from '@core/orders/paper-books.gateway';
import { roundOffWords } from '@core/orders/round-off';
import { openPdf, requestKey } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CounterLeaf } from './counter-leaf';
import { CounterPayment, type CounterPaymentStart } from './counter-payment';
import { OrderSetPopup } from './order-set-popup';
import { OrderVariantPopup } from './order-variant-popup';

import type {
	AdminCartLine,
	AdminProductCard,
	AdminVariantChoice,
	BundleChoice,
	BusinessBuyerOption,
	CounterBuyerWrite,
	CounterHere,
	CounterLineWrite,
	CounterQuoteWrite,
	CounterSale as CounterSaleDone,
	CounterSalesman,
	CustomerBuyerOption,
	SavedAddressRow,
} from '@saha-textile/contracts';

/** A counter line as the screen keeps it until the sale. */
export interface CounterLine {
	key: string;
	productId: string;
	variationId: string | null;
	quantity: number;
	soldBy: 'piece' | 'metre';
	scanned: boolean;
	bundle?: BundleChoice;
}

/** A buyer added at the counter with "+ Add customer": phone and name only, kept on the bill, no account made. */
export interface CounterBillBuyer {
	name: string;
	phone: string;
}

/** A piece is sold one at a time, fabric a metre (ten tenths) at a time. */
const stepOf = (soldBy: 'piece' | 'metre') => (soldBy === 'metre' ? 10 : 1);
let counter = 0;
const nextKey = () => `c${++counter}`;

/**
 * The order lines a sale or a quote sends: the screen's own keys and units stay behind. `priceOf` gives a leaf's lines
 * the price written on it.
 */
export function counterWrites(
	lines: readonly CounterLine[],
	priceOf: (key: string) => number | undefined = () => undefined,
): CounterLineWrite[] {
	return lines.map((line) => {
		const priceINR = priceOf(line.key);
		return {
			productId: line.productId,
			variationId: line.variationId,
			quantity: line.quantity,
			scanned: line.scanned,
			...(line.bundle ? { bundle: line.bundle } : {}),
			...(priceINR === undefined ? {} : { priceINR }),
		};
	});
}

/** A saved address on one line, as the counter bill takes it: the default one, else the first. */
export function addressLine(rows: readonly SavedAddressRow[]): string {
	const row = rows.find((r) => r.isDefault) ?? rows[0];
	return row ? [row.line1, row.line2, row.city, row.postalCode].filter((part) => !!part).join(', ') : '';
}

/**
 * Counter mode in Create order (accounts brief P1; Order to Invoice brief, picture 12 as redrawn on 22 Dec): offered
 * only to a person with a day-sheet box at a store in their reach. Create order keeps its own screen and its own three
 * controls; this holds what the counter puts in them: the store and its cash sheet, the bill's lines priced at the
 * store with the tax the invoice will carry, and the buyer. The buyer starts as a walk-in customer, needing no account;
 * a past buyer is found by phone, "+ Add customer" takes a phone and a name only, and a business is found by its GSTIN
 * and fills in its name and address. The address appears only when the bill needs one (CGST rule 46: with a GSTIN, or
 * from the limit RS-GST gives for today), and then the name is needed too. Take payment (P2) sells, invoices and prints
 * in one go. One per Create order screen (provided there): leaving the page clears the bill, as before.
 *
 * Sold by (Salesman and commission brief, pictures a1, a2, f2; owner 23 Dec 2026): every counter bill names one of the
 * shop's own staff, whether Sales commission is on or off, so Take payment waits for one. The choice belongs to the
 * shop it was made at (another shop's counter starts with nobody) and to one bill (the next bill asks again).
 */
@Injectable()
export class CounterDesk {
	private readonly gateway = inject(CounterGateway);
	private readonly methodsGateway = inject(PaymentMethodsGateway);
	private readonly orders = inject(OrdersGateway);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queryClient = inject(QueryClient);

	readonly here = injectQuery(() => ({
		queryKey: COUNTER_KEYS.here,
		queryFn: () => firstValueFrom(this.gateway.here()),
		enabled: this.auth.permissions().includes('cash.count'),
	}));
	readonly stores = computed(() => this.here.data()?.stores ?? []);
	readonly on = signal(false);
	/** A store picked when the chip is on all locations and there are several. */
	readonly picked = signal<string | null>(null);
	/** A sale entered from a paper book (date rules, version 2, pictures 3 and 4). */
	readonly paper: CounterLeaf = new CounterLeaf(
		() => this.store()?.locationId ?? null,
		() => this.on(),
	);
	readonly store = computed((): CounterHere['stores'][number] | null => {
		const stores = this.stores();
		const id =
			this.picked() ??
			this.paper.bookShop() ??
			this.here.data()?.current ??
			(stores.length === 1 ? stores[0]?.locationId : null);
		return stores.find((s) => s.locationId === id) ?? null;
	});

	readonly lines = signal<CounterLine[]>([]);
	readonly write = computed<CounterQuoteWrite | null>(() => {
		const store = this.store();
		const paper = this.paper.taken();
		return store && this.lines().length
			? {
					locationId: store.locationId,
					lines: counterWrites(this.lines(), (key) => this.paper.priceOf(key)),
					...(paper ? { paper } : {}),
				}
			: null;
	});
	readonly quote = injectQuery(() => ({
		queryKey: COUNTER_KEYS.quote(this.write()),
		queryFn: () => firstValueFrom(this.gateway.quote(this.write() as CounterQuoteWrite)),
		enabled: this.on() && !!this.write(),
		placeholderData: (previous: unknown) => previous as never,
	}));
	/** Why the bill has no price, when the API said so. */
	readonly unpriced = computed(() => unpricedReason(this.quote.error(), this.transloco));
	/** The server answers line for line, in the order the lines were sent. */
	readonly rows = computed(() => {
		const priced = this.quote.data()?.lines ?? [];
		const lines = this.lines();
		return lines.map((line, index) => ({
			line,
			priced: priced.length === lines.length ? (priced[index] as AdminCartLine) : null,
		}));
	});
	/** Where the leaf goes and the bill that looks the same: the whole bill's answer, else the leaf's own. */
	readonly leafPlan = computed(() =>
		this.paper.taken() ? (this.lines().length && this.quote.data()?.paper) || this.paper.plan() : null,
	);
	/** The bill's figures: ₹0 for an empty bill, null (a dash) for one that isn't there: being worked out, or not read. */
	readonly total = computed(() => (this.lines().length ? (this.quote.data()?.totalINR ?? null) : 0));
	/** The bill once its tax is whole: the API leaves a piece without its HSN code or rate out of the tax it answers. */
	private readonly taxed = computed(() => {
		const quote = this.quote.data();
		return quote && !quote.problems.length ? quote : null;
	});
	readonly taxable = computed(() => (this.lines().length ? (this.taxed()?.taxableINR ?? null) : 0));
	/** The bill's "Round off" row ("− ₹0.25" or "+₹0.10"), from the server's quote; null when it has no paise. */
	readonly roundOff = computed(() => {
		const amount = this.lines().length ? (this.quote.data()?.roundOffINR ?? 0) : 0;
		return amount ? roundOffWords(amount) : null;
	});
	readonly gst = computed(() => {
		if (!this.lines().length) return 0;
		const quote = this.taxed();
		return quote ? Math.round((quote.cgstINR + quote.sgstINR) * 100) / 100 : null;
	});

	/** Order for: a shop customer or a business, as on Create order. */
	readonly kind = signal<'person' | 'business'>('person');
	/** A past buyer found by phone; none (and no bill buyer) is the walk-in customer. */
	readonly customer = signal<CustomerBuyerOption | null>(null);
	readonly billBuyer = signal<CounterBillBuyer | null>(null);
	readonly business = signal<BusinessBuyerOption | null>(null);
	readonly address = signal('');
	/**
	 * The bill's own key: made with the first Take payment, sent with every press, and kept while the bill is on the
	 * counter, the pop-up closed and opened again included. A press whose answer never came is then answered with the
	 * bill it made. The next bill gets a key of its own.
	 */
	private billKey: string | null = null;
	/** Who sold this bill, with the shop they were chosen at. */
	private readonly soldBy = signal<{ locationId: string; salesman: CounterSalesman } | null>(null);
	/** The bill's salesman; nobody while the counter is at another shop than the one they were chosen at. */
	readonly salesman = computed(() => {
		const pick = this.soldBy();
		return pick && pick.locationId === this.store()?.locationId ? pick.salesman : null;
	});

	/** The bill's buyer as the sale sends it: the business's GSTIN, name and phone, or the customer's name and phone. */
	readonly buyer = computed<CounterBuyerWrite>(() => {
		const business = this.kind() === 'business' ? this.business() : null;
		const person = this.kind() === 'person' ? (this.customer() ?? this.billBuyer()) : null;
		return {
			phone: business?.phone ?? person?.phone ?? '',
			name: business?.legalName ?? person?.name ?? '',
			// The address goes on the bill only when it shows on the screen, that is when the bill needs one.
			address: this.addressNeeded() ? this.address().trim() : '',
			gstin: business?.gstin ?? '',
		};
	});
	/** Rule 46's limit for a buyer without a GSTIN, as the API reads it from RS-GST for today; null: none in force. */
	readonly addressLimit = computed(() => this.quote.data()?.addressLimitINR ?? null);
	/**
	 * CGST rule 46: the buyer's name and address are needed with a GSTIN, or from the bill value the API's quote reads
	 * from RS-GST for today (owner lock 12 Dec 2026: the screen keeps no copy of the limit; none in force, only a GSTIN
	 * needs them).
	 */
	readonly addressNeeded = computed(() => {
		const limit = this.addressLimit();
		const gstin = this.kind() === 'business' && !!this.business()?.gstin;
		const total = this.total();
		return gstin || (limit !== null && total !== null && total >= limit);
	});
	/** The bill needs a name and the buyer is still the walk-in customer. */
	readonly nameMissing = computed(() => this.addressNeeded() && !this.buyer().name.trim());
	/** Why the address shows: the GSTIN, or the bill's value with the limit in words; nothing with neither. */
	readonly addressWhy = computed(() => {
		const limit = this.addressLimit();
		if (this.kind() === 'business' && !!this.business()?.gstin)
			return this.transloco.translate('counter_needs_address_gstin');
		return limit === null
			? ''
			: this.transloco.translate('counter_needs_address_value', { limit: this.rupees(limit) });
	});

	/**
	 * Take payment waits for the salesman, priced lines the invoice can take, a business when Business is chosen, and
	 * rule 46. A leaf's sale waits for the server to take the leaf, for a month that can take it, and for the price of
	 * each line; an item sold out since doesn't stop it, because the customer has it.
	 */
	readonly canPay = computed(() => {
		const quote = this.quote.data();
		const paper = this.paper.on();
		return (
			!!this.store() &&
			!!this.salesman() &&
			this.lines().length > 0 &&
			!this.quote.isFetching() &&
			!!quote &&
			quote.lines.length === this.lines().length &&
			!quote.problems.length &&
			quote.lines.every(({ problem }) => !this.stops(problem)) &&
			(!paper || this.leafReady()) &&
			(this.kind() === 'person' || !!this.business()) &&
			(!this.addressNeeded() || (!!this.address().trim() && !this.nameMissing()))
		);
	});

	/**
	 * What keeps a line from being sold here; null when nothing does. The counter sells what the store holds, and "limited"
	 * says only that. An item sold on a paper leaf already is gone, so none left in stock doesn't stop it either; nor does
	 * one off sale by now, which the server can only tell once it is asked with the leaf.
	 */
	stops(problem: AdminCartLine['problem'] | undefined): NonNullable<AdminCartLine['problem']> | null {
		if (!problem || problem === 'limited') return null;
		if (!this.paper.on()) return problem;
		return problem === 'out_of_stock' || (problem === 'unavailable' && !this.quote.data()?.paper) ? null : problem;
	}

	private readonly leafReady = computed(
		() =>
			this.paper.settled() &&
			!!this.quote.data()?.paper?.booksOn &&
			this.lines().every((line) => this.paper.priceOf(line.key) !== undefined),
	);

	/** "Enter this leaf" on a paper book's page: the counter at that book's shop, with the leaf's number filled in. */
	openLeaf(bookId: string, leaf: string): void {
		this.toggle(true);
		this.paper.open(bookId, leaf);
	}

	toggle(on: boolean): void {
		this.on.set(on);
	}

	/** Sold by: one of this shop's own staff, or nobody again. */
	setSalesman(salesman: CounterSalesman | null): void {
		const store = this.store();
		this.soldBy.set(salesman && store ? { locationId: store.locationId, salesman } : null);
	}

	/** Enter in "Scan or search an item": an exact SKU joins the bill as scanned (true); anything else stays a search. */
	async scan(text: string): Promise<boolean> {
		const code = text.trim();
		if (!code) return false;
		try {
			const found = await firstValueFrom(this.gateway.scan(code));
			this.addLine({
				productId: found.productId,
				variationId: found.variationId,
				soldBy: found.soldBy,
				scanned: true,
			});
			return true;
		} catch {
			return false;
		}
	}

	/** Add from a card, as Create order does: a set opens Configure, variants open the picker with this store's stock. */
	async add(card: AdminProductCard): Promise<void> {
		if (card.isBundle) {
			const popup = this.modals.open(OrderSetPopup, {
				centered: true,
				size: 'lg',
				windowClass: 'theme-modal',
				ariaLabelledBy: 'order_set_popup_title',
			});
			void (popup.componentInstance as OrderSetPopup).start(card.productId, card.title);
			const bundle = (await popup.result.catch(() => null)) as BundleChoice | null;
			if (bundle)
				this.addLine({ productId: card.productId, variationId: null, soldBy: 'piece', scanned: false, bundle });
			return;
		}
		if (!card.hasVariants) {
			this.addLine({ productId: card.productId, variationId: null, soldBy: card.soldBy, scanned: false });
			return;
		}
		const popup = this.modals.open(OrderVariantPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_variant_popup_title',
		});
		await (popup.componentInstance as OrderVariantPopup).start(
			card,
			'INR',
			null,
			this.store()?.locationId ?? null,
			this.paper.on(),
		);
		const chosen = (await popup.result.catch(() => null)) as AdminVariantChoice | null;
		if (chosen)
			this.addLine({
				productId: card.productId,
				variationId: chosen.variationId,
				soldBy: card.soldBy,
				scanned: false,
			});
	}

	/** The same item again adds to its line; a set is always its own line. */
	addLine(line: Omit<CounterLine, 'key' | 'quantity'>): void {
		const step = stepOf(line.soldBy);
		const same = this.lines().find(
			(l) => !l.bundle && !line.bundle && l.productId === line.productId && l.variationId === line.variationId,
		);
		if (same) {
			this.change(same.key, 1);
			return;
		}
		this.lines.update((lines) => [...lines, { ...line, key: nextKey(), quantity: step }]);
	}

	/** − to nothing takes the line off the bill. */
	change(key: string, direction: 1 | -1): void {
		this.lines.update((lines) =>
			lines.flatMap((line) => {
				if (line.key !== key) return [line];
				const quantity = line.quantity + direction * stepOf(line.soldBy);
				return quantity > 0 ? [{ ...line, quantity }] : [];
			}),
		);
	}

	/** Shop customer or Business: the buyer starts again as the walk-in customer, or no business yet. */
	setKind(kind: 'person' | 'business'): void {
		this.kind.set(kind);
		this.walkIn();
	}

	/** Back to the walk-in customer: no account, no name, no address. */
	walkIn(): void {
		this.customer.set(null);
		this.billBuyer.set(null);
		this.business.set(null);
		this.address.set('');
	}

	/** A past buyer found by phone: their name and phone, and their saved address ready in case the bill needs it. */
	pickCustomer(row: CustomerBuyerOption): void {
		this.walkIn();
		this.customer.set(row);
		if (row.addressCount > 0) void this.fillAddress('person', row.id);
	}

	/** "+ Add customer": phone and name only, on this bill; no account is made. */
	setBillBuyer(buyer: CounterBillBuyer): void {
		this.walkIn();
		this.billBuyer.set(buyer);
	}

	/** A business found by its GSTIN (or name or phone) fills in its name, GSTIN and address. */
	pickBusiness(row: BusinessBuyerOption | null): void {
		this.walkIn();
		this.business.set(row);
		if (row) void this.fillAddress('business', row.id);
	}

	/** The buyer's saved address, unless one was typed meanwhile; none found leaves it to be typed. */
	private async fillAddress(kind: 'person' | 'business', id: string): Promise<void> {
		const rows = await firstValueFrom(this.orders.buyerAddresses(kind, id)).catch(() => []);
		this.fillIfEmpty(addressLine(rows));
	}

	/** Kept out of the async fillAddress() so V8 counts both outcomes (it miscounts a branch right after an await). */
	private fillIfEmpty(line: string): void {
		if (!this.address().trim()) this.address.set(line);
	}

	quantityWords(line: CounterLine): string {
		return line.soldBy === 'metre'
			? this.transloco.translate('ord_metres', { metres: (line.quantity / 10).toLocaleString('en-IN') })
			: String(line.quantity);
	}

	/** English digits in both languages. */
	rupees(amount: number | null): string {
		return amount === null ? '—' : money(amount, 'INR');
	}

	/** P2: the payment popup sells; then the invoice prints and the bill clears for the next buyer. */
	async takePayment(): Promise<void> {
		const store = this.store();
		const quote = this.quote.data();
		const salesman = this.salesman();
		if (!this.canPay() || !store || !quote || !salesman) return;
		const leaf = this.paper.taken();
		// Only a leaf the books can take reaches here (`canPay`), so its plan names their day.
		const sold = leaf && quote.paper?.booksOn ? { leaf, plan: quote.paper, booksOn: quote.paper.booksOn } : null;
		// Revision 9 (F3): the methods taken at this store's counter; the popup keeps its fixed rows if they can't be read.
		const methods = await firstValueFrom(
			this.methodsGateway.choices({ screen: 'counter', locationId: store.locationId }),
		).then(
			(choices) => choices.methods,
			() => null,
		);
		const popup = this.modals.open(CounterPayment, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'counter_payment_title',
		});
		const start: CounterPaymentStart = {
			store,
			totalINR: quote.totalINR,
			taxableINR: quote.taxableINR,
			gstINR: this.gst(),
			pieces: this.lines().reduce((sum, line) => sum + (line.soldBy === 'metre' ? 1 : line.quantity), 0),
			sale: {
				locationId: store.locationId,
				lines: counterWrites(this.lines(), (key) => this.paper.priceOf(key)),
				buyer: this.buyer(),
				expectedTotalINR: quote.totalINR,
				salesmanEmployeeId: salesman.employeeId,
				requestKey: (this.billKey ??= requestKey('counter')),
				...(sold ? { paper: { ...sold.leaf, booksOn: sold.booksOn } } : {}),
			},
			methods,
			...(sold ? { leaf: { day: sold.leaf.day, plan: sold.plan } } : {}),
		};
		const payment = popup.componentInstance as CounterPayment;
		payment.start(start);
		const done = (await popup.result.catch(() => null)) as CounterSaleDone | null;
		// Sold, or told that this bill is already made with other things on it: what is taken next is another bill.
		if (done || payment.alreadyMade()) this.billKey = null;
		// The leaf is used now, or was refused for what changed meanwhile: neither is answered from what was read before. A
		// used leaf is not asked about again.
		if (sold) {
			if (done) this.paper.next();
			void this.queryClient.invalidateQueries({ queryKey: PAPER_BOOK_KEYS.list });
			void this.queryClient.invalidateQueries({
				queryKey: COUNTER_KEYS.quotes,
				refetchType: done ? 'none' : 'active',
			});
		}
		if (!done) return;
		this.lines.set([]);
		this.setKind('person');
		// One salesman per bill: the next bill asks who sold it.
		this.soldBy.set(null);
		this.notifier.showSuccess(this.transloco.translate('counter_sold', { number: done.invoiceNumber }));
		// The customer holds the paper itself: nothing is printed.
		if (sold) return;
		try {
			openPdf(await firstValueFrom(this.gateway.print(done.orderId, done.print)));
		} catch {
			// The sale stands; the invoice prints again from the order's Documents.
			this.notifier.showError(this.transloco.translate('counter_print_failed'));
		}
	}
}
