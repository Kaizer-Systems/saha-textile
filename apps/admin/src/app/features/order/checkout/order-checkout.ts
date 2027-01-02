import { Component, computed, effect, inject, signal, viewChild, type WritableSignal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAYMENT_KIND_ICON } from '@core/accounts/payment-methods.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { injectGeoCountryQuery } from '@core/geo/geo.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { couponWhy, money, shippingReason } from '@core/orders/order-format';
import { orderProblem, orderRefusal } from '@core/orders/order-refusal';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { roundOffWords } from '@core/orders/round-off';
import { RupeesPipe, rupees, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { buyerLabel } from '@features/order/create-order/order-buyer-card';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { PaymentMethodPickerComponent, type PaymentPick } from '@shared/ui/payment-method-picker/payment-method-picker';
import { PaymentPlaceComponent } from '@shared/ui/payment-method-picker/payment-place';
import { PostalAddressForm } from '@shared/ui/postal-address-form/postal-address-form';
import { revealOpened } from '@shared/utils/reveal-opened';

import { OrderCouponPopup } from './order-coupon-popup';

import type {
	AdminCartLine,
	AdminCheckoutPayment,
	AdminCheckoutQuote,
	AppliedCoupon,
	AdminOrderAddressChoice,
	AdminOrderCreate,
	AdminOrderDetail,
	PaymentMethodChoice,
	PostalAddressInput,
	SavedAddressRow,
} from '@saha-textile/contracts';

/**
 * The payment methods as the brief draws them (ck01–ck08), in its order, then "Keep the order open"
 * (owner, 21 Nov: option A, a sixth payment card).
 */
export const CHECKOUT_METHODS = [
	'paymentLink',
	'upi',
	'card',
	'bankTransfer',
	'cashOnDelivery',
	'onAccount',
	'keepOpen',
] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];
const METHOD_ICON: Record<CheckoutMethod, string> = {
	paymentLink: 'ri-links-line',
	upi: PAYMENT_KIND_ICON.upi,
	card: PAYMENT_KIND_ICON.card,
	bankTransfer: PAYMENT_KIND_ICON.bankTransfer,
	cashOnDelivery: 'ri-hand-coin-line',
	onAccount: 'ri-file-list-3-line',
	keepOpen: 'ri-folder-open-line',
};

/** The kinds a payment step card may come from Settings › Payment methods for (wallet brief version 3, V3.1). */
export const LISTED_KINDS: readonly string[] = ['upi', 'card', 'bankTransfer'];

/** A card in the payment step: a fixed choice, or one method from Settings › Payment methods with its kind. */
export interface MethodCard {
	key: string;
	kind: CheckoutMethod;
	row: PaymentMethodChoice | null;
}

/** Where an address comes from: one of the buyer's saved addresses, or typed for this order. */
type AddressPick = { kind: 'saved'; id: string } | { kind: 'new' };

/** An idempotency key per visit, so a double click can't create two orders. */
function newKey(): string {
	return typeof crypto !== 'undefined' && 'randomUUID' in crypto
		? `admin-order-${crypto.randomUUID()}`
		: `admin-order-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** OA-09: the server's refusals about held money (picture 4), and the words for each. */
const HELD_REFUSALS: Readonly<Record<string, string>> = {
	held_money_none: 'ord_held_gone',
	held_money_other_buyer: 'ord_held_other_buyer',
	held_money_rupees_only: 'ord_held_rupees_only',
};

/**
 * Admin › Orders › Checkout (brief ck01–ck08, ad07, cp07; concerns K2, K3, K7, K9): the theme's checkout
 * steps. Who it's for, the delivery and billing addresses (saved or typed, saved back when ticked),
 * the optional Indian invoice address when both are abroad, the shipping line from the rule sets,
 * and how the money is taken. Every figure is the server's quote; placing asks the server again.
 */
@Component({
	selector: 'app-order-checkout',
	templateUrl: './order-checkout.html',
	imports: [
		DateBox,
		NumberDirective,
		HasPermissionDirective,
		PaymentMethodPickerComponent,
		PaymentPlaceComponent,
		PostalAddressForm,
		RouterModule,
		RupeesPipe,
		TranslocoModule,
		TitleCaseDirective,
		Select2,
		Select2OptionDirective,
	],
})
export class OrderCheckout {
	readonly draft = inject(OrderDraftStore);
	private readonly gateway = inject(OrdersGateway);
	private readonly dates = inject(DateRulesGateway);
	private readonly router = inject(Router);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);

	readonly methods = CHECKOUT_METHODS;
	readonly methodIcon = METHOD_ICON;
	readonly key = newKey();
	readonly india = injectGeoCountryQuery(() => 'IN');

	readonly buyer = this.draft.buyer;

	/** K2 / mx01: "PayPal can’t take payments from India. Switch to ₹" — the cart is priced again in ₹. */
	switchToRupees(): void {
		this.draft.setCurrency('INR');
	}
	readonly buyerWords = computed(() => {
		const buyer = this.buyer();
		return buyer ? buyerLabel(buyer) : '';
	});
	readonly addresses = injectQuery(() => {
		const buyer = this.buyer();
		const id = buyer ? (buyer.kind === 'person' ? buyer.customer.id : buyer.business.id) : null;
		return {
			queryKey: [...ORDERS_KEY, 'buyer-addresses', buyer?.kind, id],
			queryFn: () => firstValueFrom(this.gateway.buyerAddresses(buyer?.kind ?? 'person', id as string)),
			enabled: !!id,
		};
	});
	readonly saved = computed<SavedAddressRow[]>(() => this.addresses.data() ?? []);

	readonly deliveryPick = signal<AddressPick | null>(null);
	readonly newDelivery = signal<PostalAddressInput | null>(null);
	readonly saveDelivery = signal(false);
	readonly saveDeliveryAs = signal('');
	readonly billingSame = signal(true);
	readonly billingPick = signal<AddressPick | null>(null);
	readonly newBilling = signal<PostalAddressInput | null>(null);

	/** Add new opens the address form below every saved card: it comes into view with the cursor in it (ib-off). */
	addNew(pick: WritableSignal<AddressPick | null>, prefix: string): void {
		pick.set({ kind: 'new' });
		revealOpened(document, `${prefix}_name`);
	}

	readonly invoice = signal({ fullName: '', line1: '', city: '', subdivisionCode: '', postalCode: '' });
	readonly couponCodes = signal<string[]>([]);
	readonly couponText = signal('');

	readonly method = signal<CheckoutMethod>('paymentLink');
	/**
	 * Brief 26 revision 9 (F4), wallet brief V3.1: the methods taken in Record payment, which Create order follows, from
	 * Settings › Payment methods. The order has no store yet, so rows tied to a store wait for revision 11's "Where was
	 * this payment taken?". While they can't be read, the fixed cards stay, without Card.
	 */
	readonly payMethods = signal<PaymentMethodChoice[] | null>(null);
	readonly listedKinds = LISTED_KINDS;
	/** Revision 11 (Q-b, K3): where the payment was taken; the shared picker lists that place's rows. */
	readonly takenAt = signal<string | null | undefined>(undefined);
	readonly chosen = signal<PaymentPick | null>(null);
	readonly methodId = signal('');
	readonly instrumentId = signal('');
	/** The method picked from the list: the one chosen, else the first of the chosen kind. */
	readonly pickedRow = computed(() => {
		const rows = this.payMethods() ?? [];
		return rows.find((row) => row.id === this.methodId()) ?? rows.find((row) => row.kind === this.method()) ?? null;
	});
	/** The language the admin is shown in, for a method's printed name. */
	get locale(): string {
		return this.transloco.getActiveLang();
	}
	readonly amount = signal('');
	/** What was typed in the box, in rupees; null while it only says what is left to pay. */
	private readonly typedINR = signal<number | null>(null);
	/** The text the box was filled with. While it still says that, it follows what is left to pay. */
	private filled = '';
	/** Less is left to pay now than was typed as received: the amount came down, and the alert says so. */
	readonly cameDown = computed(() => {
		const typed = this.typedINR();
		const left = this.leftToPayINR();
		return typed !== null && typed > left && this.amount() === String(left)
			? { typed: rupees(typed), left: rupees(left) }
			: null;
	});
	readonly reference = signal('');
	readonly receivedOn = signal('');
	/** The UPI's or the card's date box: a day that can't be used keeps the order from being placed. */
	private readonly dayBox = viewChild<DateBox>('paidOn');
	/**
	 * Date rules (Part 9): the day the order was taken; today, unless it is keyed later. The money typed here follows it.
	 * Empty only when its limits couldn't be read and nobody chose a day: the order is then dated as it is placed.
	 */
	readonly orderedOn = signal('');
	private readonly orderDay = viewChild<DateBox>('orderDay');
	readonly received = signal(true);
	readonly transferType = signal<'NEFT' | 'RTGS' | 'IMPS'>('NEFT');
	readonly note = signal('');
	readonly collector = signal<'staff' | 'courier'>('staff');
	readonly overrideReason = signal('');
	/** ck07: over the limit, Place order waits until staff with the override press Allow once. */
	readonly overrideAllowed = signal(false);

	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** W6: the customer's (or the business's) wallet starts ticked; staff untick it to keep the balance. */
	readonly useWallet = signal(true);
	/** What the wallet holds and takes off, from the quote; null when it holds nothing. */
	readonly wallet = computed(() => this.quote.data()?.wallet ?? null);
	/** Order to Invoice brief, picture 4: the new order goes in the first order's parcel unless unticked. */
	readonly sameParcel = signal(true);
	/**
	 * OA-09: the server said the held money can't be used on this order (given back or used elsewhere meanwhile, or it
	 * is another buyer's): the order is priced without it, and this says why in the alert's place.
	 */
	readonly heldGone = signal<{ key: string; number: string } | null>(null);
	/** Picture 4: the money held on another order of this buyer, used first, as the server works it out. */
	readonly held = computed(() => this.quote.data()?.held ?? null);
	/**
	 * Order to Invoice brief, picture 28: the "Round off" row, "− ₹0.25" or "+₹0.10", for an order in rupees; null
	 * when the quote has no paise to round. An order in another currency shows none: its amount is converted from the
	 * whole-rupee total, to the cent.
	 */
	readonly roundOff = computed(() => {
		const quote = this.quote.data();
		const amount = quote?.currency === 'INR' ? (quote.totals.roundOffINR ?? 0) : 0;
		return amount ? roundOffWords(amount) : null;
	});
	/** The wallet's share when it takes something off: the summary's Wallet and "To pay" lines. */
	readonly walletUsed = computed(() => {
		const wallet = this.wallet();
		return wallet && wallet.takesINR > 0 ? wallet : null;
	});
	/** Whose wallet it is, in full, as W6 and W22 draw it. */
	readonly walletOwnerName = computed(() => {
		const buyer = this.buyer();
		if (!buyer) return '';
		return buyer.kind === 'business' ? buyer.business.tradeName || buyer.business.legalName : buyer.customer.name;
	});
	/** W2: the wallet pays the whole order, so the methods step aside. */
	readonly walletCovers = computed(() => {
		const used = this.walletUsed();
		return !!used && used.toPay <= 0;
	});
	/** The wallet or held money (picture 4) pays the whole order, so no payment is typed and no request is sent. */
	readonly paidAhead = computed(() => {
		const held = this.held();
		return this.walletCovers() || (!!held && held.toPayINR <= 0);
	});
	/**
	 * What is left to pay in rupees once held money (picture 4) and the wallet (W1) are taken off, as the summary's last
	 * line says: cash on delivery collects this, and a typed amount opens at it.
	 */
	readonly leftToPayINR = computed(() => {
		const quote = this.quote.data();
		if (!quote) return 0;
		if (quote.held) return quote.held.toPayINR;
		return Math.round((quote.totals.totalINR - (quote.wallet?.takesINR ?? 0)) * 100) / 100;
	});
	/** Set once the order is saved, so clearing the draft doesn't send the page back to Create order. */
	private placed = false;

	private choice(pick: AddressPick | null, typed: PostalAddressInput | null, saveAs: string | null) {
		if (!pick) return null;
		if (pick.kind === 'saved') return { kind: 'saved', savedAddressId: pick.id } satisfies AdminOrderAddressChoice;
		return typed ? ({ kind: 'new', address: typed, saveAs } satisfies AdminOrderAddressChoice) : null;
	}

	readonly deliveryChoice = computed(() =>
		this.choice(
			this.deliveryPick(),
			this.newDelivery(),
			this.saveDelivery() && this.saveDeliveryAs().trim() ? this.saveDeliveryAs().trim() : null,
		),
	);
	readonly billingChoice = computed(() =>
		this.billingSame() ? null : this.choice(this.billingPick(), this.newBilling(), null),
	);

	/** The country of an address the staff picked or typed. */
	private countryOf(pick: AddressPick | null, typed: PostalAddressInput | null): string | null {
		if (!pick) return null;
		if (pick.kind === 'new') return typed?.countryCode ?? null;
		const row = this.saved().find((address) => address.id === pick.id);
		return (row?.countryCode ?? row?.country ?? null)?.toUpperCase() ?? null;
	}
	/** ck02: both addresses abroad (export off) asks, optionally, for an address in India for the invoice. */
	readonly bothAbroad = computed(() => {
		const delivery = this.countryOf(this.deliveryPick(), this.newDelivery());
		const billing = this.billingSame() ? delivery : this.countryOf(this.billingPick(), this.newBilling());
		return !!delivery && !!billing && delivery !== 'IN' && billing !== 'IN';
	});
	readonly invoiceAddress = computed<PostalAddressInput | null>(() => {
		if (!this.bothAbroad()) return null;
		const typed = this.invoice();
		const mobile = this.newDelivery()?.mobile ?? this.mobileOf(this.deliveryPick());
		const state = (this.india.data()?.subdivisions ?? []).find((row) => row.code === typed.subdivisionCode);
		if (!typed.fullName.trim() || !typed.line1.trim() || !typed.city.trim() || !state || !mobile) return null;
		if (!/^\d{6}$/.test(typed.postalCode.trim())) return null;
		return {
			fullName: typed.fullName.trim(),
			line1: typed.line1.trim(),
			city: typed.city.trim(),
			state: state.name,
			subdivisionCode: state.code,
			postalCode: typed.postalCode.trim(),
			countryCode: 'IN',
			mobile,
		};
	});

	private mobileOf(pick: AddressPick | null) {
		if (pick?.kind !== 'saved') return null;
		return this.saved().find((address) => address.id === pick.id)?.mobile ?? null;
	}

	readonly payment = computed<AdminCheckoutPayment>(() => {
		const method = this.method();
		if (method === 'paymentLink') return { method: 'paymentLink' };
		if (method === 'keepOpen') return { method: 'keepOpen' };
		if (method === 'cashOnDelivery') return { method: 'cashOnDelivery', collector: this.collector() };
		if (method === 'onAccount') {
			const reason = this.overrideReason().trim();
			return {
				method: 'onAccount',
				creditOverrideReason: this.overrideAllowed() && reason.length >= 3 ? reason : null,
			};
		}
		// ck04 draws no note for a bank transfer: its type goes with the payment.
		const note = method === 'bankTransfer' ? this.transferType() : this.note().trim();
		return {
			method: 'manual',
			payment: {
				method,
				amountINR: parseRupees(this.amount()) ?? 0,
				reference: this.reference().trim() || '—',
				receivedOn: this.receivedOn(),
				received: method === 'bankTransfer' ? this.received() : true,
				note: note || null,
				proofMediaId: null,
				collector: null,
				collectedBy: null,
				...this.pick(),
			},
		};
	});

	/** F4, revision 11: the method row, instrument and place the payment keeps; no row for a fixed card. */
	private pick(): { methodId?: string; instrumentId?: string | null; placeLocationId?: string | null } {
		const place = this.takenAt();
		const where = place === undefined ? {} : { placeLocationId: place };
		const row = this.pickedRow();
		if (!row) return where;
		const chosen = this.chosen();
		return { methodId: row.id, instrumentId: chosen?.methodId === row.id ? chosen.instrumentId : null, ...where };
	}

	/** What the server prices and places: null until there is a buyer, lines and a delivery address. */
	readonly body = computed<AdminOrderCreate | null>(() => {
		const write = this.draft.cartWrite();
		const delivery = this.deliveryChoice();
		if (!write.buyer || !write.lines.length || !delivery) return null;
		if (!this.billingSame() && !this.billingChoice()) return null;
		const held = this.draft.heldFrom();
		return {
			cart: { ...write, buyer: write.buyer },
			delivery,
			billing: this.billingChoice(),
			indianInvoiceAddress: this.invoiceAddress(),
			couponCodes: this.couponCodes(),
			payment: this.payment(),
			// ck05: the cash-on-delivery note goes on the order's first history line.
			comment: this.method() === 'cashOnDelivery' && this.note().trim() ? this.note().trim() : null,
			...(this.orderedOn() ? { orderedOn: this.orderedOn() } : {}),
			idempotencyKey: this.key,
			useWallet: this.useWallet(),
			// Order to Invoice brief, picture 4: money held on another order of this buyer (set by "Use it for another item").
			heldFrom: held ? { orderId: held.orderId, sameParcel: this.sameParcel() } : null,
			// The figures to check again are added at Place order, from the quote this body asks for.
			expected: null,
		};
	});
	/** The quote ignores the day too: one for as long as the page is open, so choosing another asks nothing again. */
	private readonly quoteDay = istDay(new Date());
	/**
	 * The quote ignores the payment details typed by hand, so typing a UTR or an amount doesn't ask
	 * again. The amount sent is a fixed ₹1 the server never uses: the typed one opens at the quote's
	 * total, so an empty box (UPI chosen before the first quote came back, or cleared to retype)
	 * would otherwise be refused and leave the summary empty for good. The order's day changes only the day an
	 * order on account falls due: prices are those of today.
	 */
	private readonly quoteBody = computed(() => {
		const body = this.body();
		if (!body) return null;
		const method = this.method();
		return {
			...body,
			comment: null,
			orderedOn: method === 'onAccount' ? body.orderedOn : undefined,
			expected: body.useWallet || body.heldFrom ? { total: 0, walletTakes: 0, heldTakes: 0 } : null,
			payment: LISTED_KINDS.includes(method)
				? ({
						method: 'manual',
						payment: {
							...(body.payment as { payment: object }).payment,
							amountINR: 1,
							reference: '—',
							receivedOn: this.quoteDay,
							note: null,
						},
					} as AdminCheckoutPayment)
				: body.payment,
		} as AdminOrderCreate;
	});
	readonly quote = injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'checkout-quote', this.quoteBody()],
		queryFn: () =>
			firstValueFrom(this.gateway.checkoutQuote(this.quoteBody() as AdminOrderCreate)).catch((error: unknown) => {
				// OA-09: a quote refused because of the held money lets go of it, so the order is priced again without
				// it (a new quote, as the body changes), and the page says why.
				this.heldRefused(error);
				throw error;
			}),
		enabled: !!this.quoteBody(),
		placeholderData: (previous) => previous,
	}));

	readonly methodOff = computed(() => {
		const off = new Map<string, string>();
		for (const row of this.quote.data()?.methodsOff ?? []) off.set(row.method, row.reason);
		if (this.buyer()?.kind !== 'business') off.set('onAccount', 'notABusiness');
		return off;
	});
	/**
	 * On account shows for a business only. "Keep the order open" shows only while open orders are on and
	 * for staff who may keep them; the quote says when it isn't (switched off, no permission).
	 */
	readonly shownMethods = computed(() =>
		this.methods.filter((method) => {
			if (method === 'onAccount') return this.buyer()?.kind === 'business';
			if (method === 'keepOpen') return !!this.quote.data() && !this.methodOff().has('keepOpen');
			if (method === 'card') return !!this.payMethods()?.some((row) => row.kind === 'card');
			return true;
		}),
	);
	/**
	 * Wallet brief V3.1: UPI, Card and Bank transfer become the methods set up in Settings › Payment methods, one card
	 * each, with their kind's icon; Card shows only from there. The other cards stay as they are.
	 */
	readonly methodCards = computed<MethodCard[]>(() => {
		const rows = this.payMethods();
		const cards: MethodCard[] = [];
		for (const kind of this.shownMethods()) {
			const listed = LISTED_KINDS.includes(kind) ? (rows ?? []).filter((row) => row.kind === kind) : [];
			if (listed.length) for (const row of listed) cards.push({ key: row.id, kind, row });
			else cards.push({ key: kind, kind, row: null });
		}
		return cards;
	});
	/** Why a card is greyed: the quote's reason for its kind first, then its own row's (no bank yet). */
	cardOff(card: MethodCard): string | null {
		return this.methodOff().get(card.kind) ?? card.row?.off ?? null;
	}
	isChosen(card: MethodCard): boolean {
		return card.row ? this.pickedRow()?.id === card.row.id : this.method() === card.kind;
	}
	choose(card: MethodCard): void {
		this.method.set(card.kind);
		this.methodId.set(card.row?.id ?? '');
		this.instrumentId.set('');
	}
	/** A card's name: the method's printed name in the admin's language, else the fixed card's words. */
	cardName(card: MethodCard): string {
		return card.row
			? card.row.name[this.locale === 'bn' ? 'bn' : 'en'] || card.row.name.en
			: this.t(`ord_pay_${card.kind}`);
	}

	/** K9: over the limit, on account needs the override permission and a reason. */
	readonly overLimit = computed(() => this.methodOff().get('onAccount') === 'overLimit');

	readonly placeWords = computed(() => {
		if (this.paidAhead()) return this.t('ord_place_wallet');
		const method = this.method();
		const quote = this.quote.data();
		// Pictures 4 and 28: "Place order and request ₹400", what the request asks for: the summary's last line.
		if (quote && method === 'paymentLink') {
			const held = this.held();
			const amount = held ? rupees(held.toPayINR) : this.money(this.walletUsed()?.toPay ?? quote.totals.total);
			return this.t('ord_place_request_amount', { amount });
		}
		if (method === 'bankTransfer')
			return this.received()
				? this.t('ord_place_bank_received', { type: this.transferType() })
				: this.t('ord_place_bank_waiting');
		return this.t(`ord_place_${method}`);
	});

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	/** The reason under the shipping charge and in the summary (ck01–ck06). */
	readonly shipWhy = computed(() => {
		const quote = this.quote.data();
		return quote ? shippingReason(quote.shipping, this.t) : null;
	});

	/** "MRP ₹9,800 · discounted" under a cart line priced below its MRP (ck01), in the order's currency. */
	mrpLine(line: AdminCartLine): string | null {
		if (!line.mrpINR || line.mrpINR <= line.unitPriceINR) return null;
		const rate = line.unitPriceINR > 0 ? line.unitPrice / line.unitPriceINR : 1;
		const quote = this.quote.data();
		return this.t('ord_mrp_discounted', {
			mrp: money(Math.round(line.mrpINR * rate * 100) / 100, quote?.currency ?? 'INR'),
		});
	}

	couponWhyOf(coupon: AppliedCoupon): string {
		return couponWhy(coupon, (id) => this.lineTitle(id), this.t);
	}

	/** cp07: a refused coupon that doesn't combine names the coupons to remove. */
	refusalWords(refused: { code: string; refusal: string }): string {
		const applied = (this.quote.data()?.coupons ?? []).map((coupon) => coupon.code);
		if (refused.refusal === 'doesNotCombine' && applied.length)
			return this.t('ord_coupon_refused_combine', { code: refused.code, others: applied.join(' and ') });
		return `${this.t('ord_coupon_refused', { code: refused.code })} · ${this.t(`ord_coupon_refusal_${refused.refusal}`)}`;
	}

	/** ck01: who the gateway's request goes to — the billing contact. */
	readonly linkGoesTo = computed(() => {
		const buyer = this.buyer();
		if (!buyer) return '';
		if (buyer.kind === 'business')
			return [buyer.business.legalName, buyer.business.phone].filter((part) => !!part).join(' · ');
		const billing = this.billingChoice();
		const name =
			billing?.kind === 'new'
				? billing.address.fullName
				: (this.saved().find((row) => billing?.kind === 'saved' && row.id === billing.savedAddressId)
						?.fullName ?? buyer.customer.name);
		return [this.t('ord_billing_contact', { name }), buyer.customer.email, buyer.customer.phone]
			.filter((part) => !!part)
			.join(' · ');
	});

	/**
	 * ck01/ck02: "27 Nov, 15:02 (7 days); the price stays fixed until then"; a £ or $ link, "2 Dec, 17:11 (24 hours);
	 * US$19.08 stays fixed until then" (owner, 1 Dec).
	 */
	readonly linkValidUntil = computed(() => {
		const quote = this.quote.data();
		if (!quote) return '';
		const days = quote.linkValidDays;
		const hours = quote.linkValidHours;
		if (quote.currency !== 'INR' && hours) {
			const until = shortDateTime(new Date(Date.now() + hours * 3_600_000).toISOString());
			return this.t('ord_valid_until_hours', { until, hours, total: money(quote.totals.total, quote.currency) });
		}
		const until = shortDateTime(new Date(Date.now() + days * 86_400_000).toISOString());
		return quote.currency === 'INR'
			? this.t('ord_valid_until_inr', { until, days })
			: this.t('ord_valid_until_foreign', { until, days, total: money(quote.totals.total, quote.currency) });
	});

	/** ck06/ck07: the credit box's figures. */
	readonly creditView = computed(() => {
		const credit = this.quote.data()?.credit;
		const buyer = this.buyer();
		if (!credit) return null;
		const available = Math.round((credit.limitINR - credit.usedINR) * 100) / 100;
		return {
			usedLine: this.t('ord_credit_used_line', {
				used: rupees(credit.usedINR),
				order: rupees(credit.thisOrderINR),
			}),
			limitLine: this.t('ord_credit_limit_line', { limit: rupees(credit.limitINR) }),
			after: rupees(available - credit.thisOrderINR),
			available: rupees(Math.max(0, available)),
			over: rupees(credit.usedINR + credit.thisOrderINR - credit.limitINR),
			due: credit.dueOn
				? this.t('ord_payment_due_line', {
						date: shortDate(credit.dueOn),
						days: buyer?.kind === 'business' ? buyer.business.creditDays : 0,
					})
				: null,
			name: buyer?.kind === 'business' ? buyer.business.tradeName || buyer.business.legalName : '',
		};
	});

	/** ck08: a business on credit hold, or blocked, says so in the Business step. */
	readonly standingNotice = computed(() => {
		const buyer = this.buyer();
		if (buyer?.kind !== 'business' || buyer.business.standing === 'active') return null;
		const { business } = buyer;
		const since = business.standingAt ? shortDate(business.standingAt).replace(/ \d{4}$/, '') : null;
		// "since 12 Nov, by Moulik: “Two invoices 45 days overdue.”" (ck08)
		let line = since ? this.t('ord_standing_since', { date: since }) : '';
		if (business.standingBy)
			line += `${line ? ', ' : ''}${this.t('ord_standing_by', { name: business.standingBy })}`;
		if (business.standingReason) line += `${line ? ': ' : ''}“${business.standingReason}”`;
		return { kind: business.standing, since, line, id: business.id };
	});

	/** ck08: "Credit on hold since 12 Nov" on the On account card. */
	methodOffWords(item: string, off: string): string {
		const since = this.standingNotice()?.since;
		if (off === 'creditOnHold' && since) return this.t('ord_method_off_creditOnHold_since', { date: since });
		return this.t(`ord_method_off_${off}`);
	}

	allowOnce(): void {
		if (this.overrideReason().trim().length >= 3) this.overrideAllowed.set(true);
	}

	canPlace(): boolean {
		const quote = this.quote.data();
		const method = this.method();
		if (this.busy() || !this.body() || !quote || this.quote.isFetching()) return false;
		if (quote.shipping.cannotShip.length || this.orderDay()?.invalid()) return false;
		if (this.paidAhead()) return true;
		const off = this.methodOff().get(method);
		if (off && !(method === 'onAccount' && off === 'overLimit' && this.overrideAllowed())) return false;
		if (LISTED_KINDS.includes(method)) {
			const value = parseRupees(this.amount());
			if (value === null || value <= 0) return false;
			// A transfer still to come has neither a reference nor a day.
			if (method !== 'bankTransfer' || this.received()) {
				if (!this.reference().trim() || !this.receivedOn() || this.dayBox()?.invalid()) return false;
			}
			if (!this.methodReady()) return false;
		}
		return true;
	}

	/** F4/F6: a method from the list can be used once it isn't greyed and its instrument is known (the picker says). */
	private methodReady(): boolean {
		const row = this.pickedRow();
		if (!row) return true;
		const chosen = this.chosen();
		return !row.off && chosen?.methodId === row.id && chosen.ready;
	}

	constructor() {
		// Nothing to check out: back to Create order.
		effect(() => {
			if (!this.placed && (!this.draft.buyer() || !this.draft.count())) {
				void this.router.navigateByUrl('/order/create');
			}
		});
		// The first saved address is the default delivery address; with none, a new one is typed.
		effect(() => {
			if (this.deliveryPick() || this.addresses.isPending()) return;
			const rows = this.saved();
			const preferred = rows.find((row) => row.isDefault) ?? rows[0];
			this.deliveryPick.set(preferred ? { kind: 'saved', id: preferred.id } : { kind: 'new' });
		});
		// The amount typed by hand opens at the order's ₹ total (K3), less held money (picture 4) and the wallet (W1), and
		// follows it. One typed is what was received: it stays when the figures move, or comes down to what is left.
		effect(() => {
			const text = this.amount();
			if (!this.quote.data() || (text && text !== this.filled)) return;
			const left = this.leftToPayINR();
			this.filled = String(Math.min(this.typedINR() ?? left, left));
			this.amount.set(this.filled);
		});
	}

	/** Typed in the box; emptied, it says what is left to pay again. */
	typeAmount(text: string): void {
		this.amount.set(text);
		this.typedINR.set(parseRupees(text));
	}

	/** Why the order can't be priced: the server's refusal in words, or the general line when it gave none. */
	readonly unpriced = computed(() => orderProblem(this.quote.error(), this.transloco, null, 'ord_quote_failed'));

	/**
	 * A refusal about the held money, at the quote or at Place order: the draft lets go of it (the quote then prices the
	 * order without it), and the page says what happened: the words, or null when the refusal was another.
	 */
	private heldRefused(error: unknown): { key: string; number: string } | null {
		const key = HELD_REFUSALS[orderRefusal(error).code];
		const held = this.draft.heldFrom();
		if (!key) return null;
		const gone = { key, number: held?.orderNumber ?? this.heldGone()?.number ?? '' };
		this.heldGone.set(gone);
		this.amount.set('');
		this.draft.dropHeld();
		return gone;
	}

	/** The alert's ×: staff choose not to use the held money on this order; it stays held on the first one. */
	dropHeld(): void {
		this.amount.set('');
		this.draft.dropHeld();
	}

	/** The goods in the order's currency (lines the server can sell). */
	readonly subtotal = computed(() =>
		(this.quote.data()?.lines ?? [])
			.filter((line) => !line.problem || line.problem === 'limited')
			.reduce((sum, line) => sum + line.lineTotal, 0),
	);

	lineTitle(lineId: string): string {
		return this.quote.data()?.lines.find((line) => line.lineId === lineId)?.title ?? '';
	}

	money(amount: number): string {
		const currency = this.quote.data()?.currency ?? this.draft.currency();
		return money(amount, currency, this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN');
	}

	addressLine(row: SavedAddressRow): string {
		return [
			row.line1,
			row.line2,
			row.landmark,
			row.city,
			row.state,
			this.countryName(row.countryCode ?? row.country),
		]
			.filter((part) => !!part && String(part).trim())
			.join(', ');
	}

	/** ad07: "Save to Kavita’s addresses" — the shop customer's first name. */
	readonly buyerName = computed(() => {
		const buyer = this.buyer();
		if (!buyer) return '';
		if (buyer.kind === 'business') return buyer.business.tradeName || buyer.business.legalName;
		// split() always answers at least one part.
		return buyer.customer.name.trim().split(/\s+/)[0] as string;
	});

	/** What a saved address's country calls its postal code (PIN code, Postcode, ZIP code). */
	postalKey(row: SavedAddressRow): string {
		const code = row.countryCode ?? row.country;
		return code === 'IN'
			? 'addr_postal_pin'
			: code === 'GB'
				? 'addr_postal_postcode'
				: code === 'US'
					? 'addr_postal_zip'
					: 'addr_postal_postal';
	}

	phoneOf(row: SavedAddressRow): string {
		return row.mobile ? `+${row.mobile.countryCallingCode} ${row.mobile.number}` : (row.phone ?? '');
	}

	countryName(code: string | null | undefined): string {
		if (!code) return '';
		try {
			// With the default fallback ('code'), of() answers a name or the code itself, never undefined.
			return new Intl.DisplayNames([this.transloco.getActiveLang() === 'bn' ? 'bn' : 'en'], {
				type: 'region',
			}).of(code.toUpperCase()) as string;
		} catch {
			return code;
		}
	}

	setInvoice(field: 'fullName' | 'line1' | 'city' | 'subdivisionCode' | 'postalCode', value: string): void {
		this.invoice.update((current) => ({ ...current, [field]: value }));
	}

	applyCoupon(): void {
		const code = this.couponText().trim().toUpperCase();
		if (!code || this.couponCodes().includes(code)) return;
		this.couponCodes.update((codes) => [...codes, code]);
		this.couponText.set('');
	}

	/**
	 * Apply a coupon (cp06): the popup lists what each usable coupon would take off this order. It asks with the quote's
	 * own body, so an order paid partly by the wallet or held money carries the figures the server asks for (B11).
	 */
	async openCoupons(): Promise<void> {
		const body = this.quoteBody();
		if (!body) return;
		const popup = this.modals.open(OrderCouponPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_coupon_popup_title',
		});
		await (popup.componentInstance as OrderCouponPopup).start(body);
		const code = (await popup.result.catch(() => null)) as string | null;
		if (code && !this.couponCodes().includes(code)) this.couponCodes.update((codes) => [...codes, code]);
	}

	removeCoupon(code: string): void {
		this.couponCodes.update((codes) => codes.filter((row) => row !== code));
	}

	/**
	 * A payment whose day lies in a shut month is offered the first open day of the books, as on Record payment (A-21); it
	 * keeps its own day. Both tries carry the order's one key, so it is saved once. The wallet's share is of today, and a
	 * request or a credit has no day: only a typed payment is offered one.
	 */
	private create(send: AdminOrderCreate): Promise<AdminOrderDetail> {
		const { payment } = send;
		if (payment.method !== 'manual') return firstValueFrom(this.gateway.create(send));
		return sendOrBookOn(this.modals, (bookOn) =>
			firstValueFrom(
				this.gateway.create({ ...send, payment: { ...payment, payment: { ...payment.payment, bookOn } } }),
			),
		);
	}

	async place(): Promise<void> {
		const body = this.body();
		if (!body || !this.canPlace()) return;
		this.busy.set(true);
		this.error.set(null);
		// canPlace() above needs a quote, so there is one.
		const quote = this.quote.data() as AdminCheckoutQuote;
		const send: AdminOrderCreate = {
			...body,
			// W2: the wallet (or held money, picture 4) pays it all, so no payment is typed and no request is sent.
			...(this.paidAhead() ? { payment: { method: 'paymentLink' } as AdminCheckoutPayment } : {}),
			// Wallet brief Q7: the server checks these again and stops if the total or the wallet's share moved.
			expected: {
				total: quote.totals.total,
				walletTakes: quote.wallet?.takes ?? 0,
				heldTakes: quote.held?.takesINR ?? 0,
			},
		};
		try {
			// A transfer still to come is asked no day: Mark received asks it. Until then the order's own day stands, by the API's clock.
			const { payment } = send;
			if (payment.method === 'manual' && !payment.payment.received) {
				const { today } = await firstValueFrom(this.dates.bounds({ field: 'payment.receivedOn' }));
				send.payment = { ...payment, payment: { ...payment.payment, receivedOn: today } };
			}
			const detail = await this.create(send);
			const order = detail.order;
			this.placed = true;
			let toast = 'ord_order_placed';
			const due = order.balance?.dueINR ?? 0;
			if (this.method() === 'paymentLink' && due > 0) {
				try {
					await firstValueFrom(
						this.gateway.requestPayment(order.id, {
							amountINR: due,
							revision: order.revision,
						}),
					);
					toast = 'ord_order_placed_request_sent';
				} catch (error) {
					// The order is saved; the request can be sent again from the order page.
					this.notifier.showError(
						orderProblem(error, this.transloco, 'ord_request_problem_', 'ord_request_not_sent'),
					);
				}
			}
			this.draft.clear();
			this.notifier.showSuccess(this.transloco.translate(toast, { number: order.orderNumber }));
			await this.router.navigate(['/order/details', order.id]);
		} catch (error) {
			const moved = amountChanged(error);
			const gone = moved ? null : this.heldRefused(error);
			if (error instanceof BookOnDeclined) {
				// Nothing is placed, and everything typed stays: the sentence says why its month can't take it.
				this.error.set(this.t(error.message));
			} else if (moved) {
				// W5 at the admin: nothing is placed; the new figures come in and the sentence says what changed.
				const walletMoved = moved.walletTakesBefore !== moved.walletTakesAfter;
				this.error.set(
					this.t(walletMoved ? 'ord_wallet_takes_changed' : 'ord_amount_changed', {
						before: this.money(walletMoved ? moved.walletTakesBefore : moved.totalBefore),
						after: this.money(walletMoved ? moved.walletTakesAfter : moved.totalAfter),
					}),
				);
				this.amount.set('');
				void this.quote.refetch();
			} else if (gone) {
				// Nothing is placed: the order is priced again without the held money, and the alert says why.
				this.error.set(this.t(gone.key, { number: gone.number }));
			} else if (orderRefusal(error).code === 'coupon_used_up') {
				// Its last use went to another order meanwhile. Nothing is placed: the order is priced again without it.
				const { coupon, limit } = orderRefusal(error).params;
				this.error.set(
					this.refusalWords({
						code: String(coupon),
						refusal: limit === 'buyer' ? 'usedUpForCustomer' : 'usedUp',
					}),
				);
				this.amount.set('');
				void this.quote.refetch();
			} else this.error.set(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}

/** What moved between the quote the screen showed and Place order (wallet brief Q7). */
export interface AmountChanged {
	totalBefore: number;
	totalAfter: number;
	walletTakesBefore: number;
	walletTakesAfter: number;
}

/** The figures of a "checkout_amount_changed" refusal, or null for any other error. */
export function amountChanged(error: unknown): AmountChanged | null {
	// The API's exception filter wraps every refusal as { error: { code, message, issues } }.
	const issues = (error as { error?: { error?: { issues?: { code: string; params?: AmountChanged }[] } } } | null)
		?.error?.error?.issues;
	return issues?.find((row) => row.code === 'checkout_amount_changed')?.params ?? null;
}
