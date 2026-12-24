import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
	afterNextRender,
	Component,
	computed,
	inject,
	linkedSignal,
	signal,
	TemplateRef,
	viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { gstinProblem, gstStateName } from '@saha-textile/core-domain/company';
import { addressCaseWords, titleCaseWords } from '@saha-textile/core-domain/title-case';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { lengthText } from '@core/catalog/metre-length';
import { CheckoutGateway, followHandoff, type CheckoutCartLine } from '@core/checkout/checkout.gateway';
import { injectGeoCountryQuery } from '@core/geo/geo.gateway';
import { rupees2 } from '@core/gift-cards/gift-card-words';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { IUserAddress } from '@data-access/interfaces/user.interface';
import { toShopCurrency } from '@data-access/services/currency.service';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { GiftCardBagLine } from '@shared/ui/gift-card-bag-line/gift-card-bag-line';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';
import { NoData } from '@shared/ui/no-data/no-data';
import { ShopAddressForm } from '@shared/ui/shop-address-form/shop-address-form';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';

import { CheckoutGiftCards } from './checkout-gift-cards/checkout-gift-cards';
import { PaymentCurrencyPopup, popupCurrencies } from './payment-currency-popup/payment-currency-popup';

import type { ReturnedPayment } from './payment-return/payment-return';
import type {
	AddressInIndiaInput,
	CheckoutAddressChoice,
	CheckoutGiftCards as CheckoutGiftCardsView,
	CheckoutQuote,
	PostalAddressInput,
} from '@saha-textile/contracts';

/**
 * Wallet brief W5: what the rate popup says when Pay finds our rate moved: the rate before and after (₹ per unit), what
 * the wallet takes off now and before, and the new amount to pay.
 */
export interface RateChange {
	rateBefore: number;
	rateAfter: number;
	takesBefore: number;
	takesAfter: number;
	/** The wallet's rupees taken off (the same before and after; only their worth in the order's currency moves). */
	takesINR: number;
	toPay: number;
}

/**
 * What the checkout's popup says when Pay finds the checkout changed while the page was open: the rate popup's figures
 * when only our rate moved; when the order itself changed (a price, an offer, the cart, an address), that it changed and
 * the new amount to pay.
 */
export interface CheckoutChange extends RateChange {
	/**
	 * Only our rate moved: the order comes to the same rupees and to another amount in its own currency. False when
	 * the order itself changed, and always for an order in rupees.
	 */
	rateOnly: boolean;
}

/** Wallet brief W2: an order the wallet paid in full, handed to the return page in the history state. */
export interface WalletPaidOrder {
	orderId: string;
	orderNumber: string;
}

/** What a coded refusal carries (`issues[0].params`): `checkout_amount_changed`'s figures, or words (a code, a number). */
export function refusalParams<Value extends string | number = number>(error: unknown): Record<string, Value> {
	const payload = (error as { error?: { error?: { issues?: { params?: Record<string, Value> }[] } } })?.error?.error;
	return payload?.issues?.[0]?.params ?? {};
}

/** "new" or a saved address's server id. */
type Choice = 'new' | string;

/** An amount in the order's currency, the way the shop writes money. */
/**
 * The words after the amount in "You pay the rest, ₹3,500, by card…" (checkout and pay page). They start with the
 * comma, so the templates keep them in their own element right after the amount: a space before them would read
 * "₹3,500 , by card".
 */
export function payRestTail(currency: string): string {
	return currency === 'INR' ? 'chk_pay_rest_inr' : 'chk_pay_rest_paypal';
}

export function shopMoney(amount: number, currency: string): string {
	if (currency === 'INR') return `₹${Math.round(amount).toLocaleString('en-IN')}`;
	try {
		return new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount);
	} catch {
		return `${currency} ${amount.toFixed(2)}`;
	}
}

/**
 * Shop › Checkout (shipping brief shop01–shop06, approved 19 Nov; orders brief shop07–shop17, approved
 * 20 Nov), built on the ported Fastkart checkout markup (checkout-section-2, checkout-detail-box,
 * delivery-address-box, pos-detail-card, summary-total, coupon box). Delivery and billing come from
 * saved addresses or a new one with the country rules; the optional "Address in India" step shows
 * only when the server says so (both abroad, export off) and never mentions invoices; the shipping
 * line explains itself; coupons say why they did or didn't apply; Pay stays off while a piece can't
 * be sent. The server prices every step and picks the gateway from the currency.
 */
@Component({
	selector: 'app-checkout',
	templateUrl: './checkout.html',
	imports: [
		Breadcrumb,
		CheckoutGiftCards,
		GiftCardBagLine,
		GiftCardPreview,
		NgTemplateOutlet,
		NoData,
		RouterLink,
		ShopAddressForm,
		TranslocoModule,
	],
})
export class Checkout {
	private readonly gateway = inject(CheckoutGateway);
	private readonly account = inject(AccountStore);
	private readonly settings = inject(SettingStore);
	private readonly cartFacade = inject(CartFacade);
	private readonly transloco = inject(TranslocoService);
	private readonly doc = inject(DOCUMENT);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);

	constructor() {
		afterNextRender(() => this.afterGatewayReturn());
	}

	public breadcrumb = translatedBreadcrumb('checkout');

	readonly addresses = computed<IUserAddress[]>(() => this.account.user()?.address ?? []);
	readonly currency = computed(() => this.settings.selectedCurrency()?.code ?? 'INR');

	/* Delivery and billing (shop17): a saved address, or a new one for this order. */
	readonly deliveryChoice = signal<Choice | null>(null);
	readonly newDelivery = signal<PostalAddressInput | null>(null);
	readonly saveDelivery = signal(true);
	readonly deliveryName = signal('');
	readonly billingSame = signal(true);
	readonly billingChoice = signal<Choice | null>(null);
	readonly newBilling = signal<PostalAddressInput | null>(null);
	readonly saveBilling = signal(false);
	readonly billingName = signal('');

	/*
	 * Buying as (OD7 brief B1–B4, approved 29 Nov): Personal starts chosen. Business takes its name and one optional
	 * number: the GSTIN when billed in India, a tax ID anywhere else. Changing the billing country clears the number.
	 */
	readonly buyingAs = signal<'personal' | 'business'>('personal');
	readonly businessName = signal('');
	readonly businessNameLeft = signal(false);

	/** Where the bill goes: the billing address (or delivery, when the same), as far as this step needs it. */
	readonly billingPlace = computed<{ country: string; state: string } | null>(() => {
		const same = this.billingSame();
		const choice = same ? this.delivery() : this.billing();
		if (choice === 'new') {
			const typed = same ? this.newDelivery() : this.newBilling();
			return typed ? { country: typed.countryCode, state: typed.state ?? '' } : null;
		}
		const saved = this.addresses().find((row) => row.address_id === choice);
		return saved ? { country: saved.country?.iso_3166_2 ?? '', state: saved.state?.name ?? '' } : null;
	});
	/** India unless the billing address is known to be elsewhere. */
	readonly billedInIndia = computed(() => (this.billingPlace()?.country || 'IN') === 'IN');
	readonly businessNumber = linkedSignal({ source: this.billedInIndia, computation: () => '' });

	/** Why the business details can't go yet (B4), in the shopper's words; null when they can. */
	readonly businessProblem = computed<string | null>(() => {
		if (this.buyingAs() !== 'business') return null;
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		if (!this.businessName().trim()) return this.businessNameLeft() ? t('chk_business_name_needed') : '';
		const number = this.businessNumber().trim().toUpperCase();
		if (!number) return null;
		if (!this.billedInIndia()) return number.length < 3 ? t('chk_tax_id_short') : null;
		const issue = gstinProblem(number);
		if (issue) return t(`chk_gstin_${issue.problem}`, { character: issue.expected ?? '' });
		// gstinProblem passed, so its first two digits are a known State: the name is always there.
		const gstinState = gstStateName(number.slice(0, 2)) as string;
		const billingState = this.billingPlace()?.state.trim() ?? '';
		if (billingState && billingState.toLowerCase() !== gstinState.toLowerCase())
			return t('chk_gstin_other_state', { gstinState, billingState });
		return null;
	});

	/** What Pay tells the server: a business only once its details can go; otherwise a person. */
	readonly buyer = computed(() => {
		const number = this.businessNumber().trim().toUpperCase() || null;
		if (this.buyingAs() !== 'business' || this.businessProblem() !== null) return { kind: 'personal' as const };
		return {
			kind: 'business' as const,
			businessName: this.businessName().trim(),
			gstin: this.billedInIndia() ? number : null,
			taxId: this.billedInIndia() ? null : number,
		};
	});

	/* Address in India (shop03): every field optional; only a complete one is used. */
	readonly indiaOpen = signal(true);
	readonly india = signal<AddressInIndiaInput>({
		fullName: '',
		line1: '',
		line2: '',
		city: '',
		state: '',
		postalCode: '',
	});
	readonly indiaStates = injectGeoCountryQuery(() => 'IN');

	/* Coupons (shop12, shop13). */
	readonly couponCodes = signal<string[]>([]);
	readonly couponInput = signal('');

	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	/* The customer wallet (wallet brief W1–W5, approved 29 Nov): the step starts ticked; unticking keeps the balance. */
	readonly useWallet = signal(true);
	readonly wallet = computed(() => this.q()?.wallet ?? null);
	/** The wallet takes something off this order. */
	readonly walletUsed = computed(() => this.useWallet() && (this.wallet()?.takesINR ?? 0) > 0);
	/*
	 * Gift cards (brief "Gift cards" S3, approved 7 Dec 2026): the balance goes first, ticked, from the cards that expire
	 * first; never with a gift card in the bag. The wallet comes after it, then UPI or card for the rest.
	 */
	readonly useGiftCards = signal(true);
	readonly gift = computed(() => this.q()?.giftCards ?? null);
	/** The gift card balance takes something off this order. */
	readonly giftUsed = computed(() => {
		const gift = this.gift();
		return this.useGiftCards() && !!gift && !gift.blocked && gift.takesINR > 0;
	});
	/** Either balance takes something off, so the total becomes "To pay". */
	readonly balancesUsed = computed(() => this.walletUsed() || this.giftUsed());
	/** What is left to pay: after the gift cards and the wallet when they are used, otherwise the whole total. */
	readonly toPay = computed(() => {
		const q = this.q();
		const wallet = this.wallet();
		if (!q) return 0;
		// The wallet's own figure already takes the gift cards off first.
		if (this.walletUsed() && wallet) return wallet.toPay;
		const gift = this.gift();
		const takes = gift && this.giftUsed() ? gift.takes : 0;
		return Math.max(0, Math.round((q.totals.total - takes) * 100) / 100);
	});
	/** The wallet's rupees left after this order, when it is used. */
	readonly walletLeftINR = computed(() => {
		const wallet = this.wallet();
		return wallet && this.walletUsed() ? Math.max(0, wallet.balanceINR - wallet.takesINR) : 0;
	});
	/**
	 * W23: what an open PayPal dispute holds. All of it: the step is greyed and says why. Part of it: the tick uses what
	 * can be spent and one line names the rest. Null when nothing is held.
	 */
	readonly walletHold = computed(() => {
		const wallet = this.wallet();
		if (!wallet || wallet.heldINR <= 0) return null;
		const order = wallet.holds[0]?.orderNumber ?? '';
		const all = wallet.balanceINR === 0;
		const key = `chk_wallet_held_${all ? 'all' : 'part'}${order ? '' : '_no_order'}`;
		return { all, key, params: { amount: this.rupees(wallet.heldINR), order } };
	});
	/** Set when Pay finds the checkout changed while the page was open (W5: our rate; or the order itself); the popup reads it. */
	readonly rateChange = signal<CheckoutChange | null>(null);
	private readonly rateChangedPopup = viewChild<TemplateRef<unknown>>('rateChanged');

	readonly restTail = payRestTail;

	/** "£1" for the conversion line: one unit of the order's currency, without pence. */
	oneUnit(): string {
		return this.money(1).replace(/\.00$/, '');
	}

	/** "₹106.00": our rate, ₹ per unit, always with paise. */
	rateWords(inrPerUnit: number | null | undefined): string {
		return `₹${(inrPerUnit ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	}

	/** The default saved address starts chosen; with none saved, a new one. */
	readonly delivery = computed<Choice>(() => {
		const chosen = this.deliveryChoice();
		if (chosen) return chosen;
		const list = this.addresses();
		return (list.find((row) => row.is_default) ?? list[0])?.address_id ?? 'new';
	});
	readonly billing = computed<Choice>(() => this.billingChoice() ?? this.delivery());
	readonly pickDelivery = (choice: Choice) => this.deliveryChoice.set(choice);
	readonly pickBilling = (choice: Choice) => this.billingChoice.set(choice);

	private choiceOf(choice: Choice, typed: PostalAddressInput | null, save: boolean, name: string) {
		if (choice !== 'new') return { kind: 'saved', savedAddressId: choice } as CheckoutAddressChoice;
		if (!typed) return null;
		return {
			kind: 'new',
			address: typed,
			saveAs: save && name.trim() ? name.trim() : null,
		} as CheckoutAddressChoice;
	}

	/** What the server prices; null until the delivery address is complete. */
	readonly request = computed(() => {
		const delivery = this.choiceOf(this.delivery(), this.newDelivery(), this.saveDelivery(), this.deliveryName());
		if (!delivery) return null;
		const billing = this.billingSame()
			? null
			: this.choiceOf(this.billing(), this.newBilling(), this.saveBilling(), this.billingName());
		if (!this.billingSame() && !billing) return null;
		const india = this.india();
		const anyIndia = Object.values(india).some((value) => value.trim());
		return {
			// The buyer never changes a price: it goes with Pay only, so typing a business's details never prices the
			// order again (review A6).
			buyer: { kind: 'personal' as const },
			delivery,
			billing,
			addressInIndia: anyIndia ? india : null,
			currency: this.currency(),
			couponCodes: this.couponCodes(),
			// Wallet brief W1–W5: the quote prices the wallet in; what the screen showed goes with Pay only (W5).
			useWallet: this.useWallet(),
			useGiftCards: this.useGiftCards(),
			expected: null,
		};
	});

	readonly quote = injectQuery(() => ({
		queryKey: ['shop-checkout', 'quote', this.request()],
		queryFn: () =>
			firstValueFrom(this.gateway.quote(this.request() as NonNullable<ReturnType<Checkout['request']>>)),
		enabled: !!this.request(),
		staleTime: 0,
		// The last quote stays on screen while the next one loads, so the summary never blanks (review A6).
		placeholderData: keepPreviousData,
	}));
	readonly cart = injectQuery(() => ({
		queryKey: ['shop-checkout', 'cart'],
		queryFn: () => firstValueFrom(this.gateway.cart()),
	}));
	readonly cartLines = computed(() => new Map((this.cart.data()?.lines ?? []).map((line) => [line.id, line])));
	/** The shop's currencies, shared with the currency popup's list. */
	private readonly shopCurrencies = injectQuery(() => ({
		queryKey: ['shop-checkout', 'currencies'],
		queryFn: () => firstValueFrom(this.gateway.currencies()),
		staleTime: 5 * 60_000,
	}));

	readonly q = computed<CheckoutQuote | null>(() => this.quote.data() ?? null);
	/**
	 * Why there is no total: a saved address the server will not take as it is (saved before the country rules, or its
	 * PIN code no longer fits its State) says so, with the way out; anything else is "try again".
	 */
	readonly quoteProblem = computed(() =>
		refusalCode(this.quote.error(), '') === 'saved_address_incomplete'
			? 'chk_saved_address_incomplete'
			: 'chk_quote_failed',
	);
	readonly freeDelivery = computed(() => this.q()?.coupons.find((row) => row.kind === 'freeDelivery') ?? null);
	readonly goodsCoupons = computed(() => (this.q()?.coupons ?? []).filter((row) => row.kind !== 'freeDelivery'));
	/**
	 * Order to Invoice brief, picture 25: the "Round off" row, "−₹0.25" or "+₹0.50", for a checkout in rupees; null
	 * when the quote has no paise to round. A buyer paying in another currency sees none: their amount is converted
	 * from the whole-rupee total, to the cent.
	 */
	readonly roundOff = computed(() => {
		const q = this.q();
		const amount = q?.currency === 'INR' ? (q.totals.roundOffINR ?? 0) : 0;
		return amount ? `${amount < 0 ? '−' : '+'}${this.rupees(Math.abs(amount))}` : null;
	});

	money(amount: number): string {
		return shopMoney(amount, this.q()?.currency ?? this.currency());
	}

	/** A coupon's rupees in the order's currency (the quote converts at the same rate as the total). */
	couponMoney(amountINR: number): string {
		const q = this.q();
		if (!q || q.currency === 'INR') return this.rupees(amountINR);
		const rate = q.totals.totalINR ? q.totals.total / q.totals.totalINR : 1;
		return this.money(amountINR * rate);
	}

	rupees(amount: number): string {
		return shopMoney(amount, 'INR');
	}

	/** "₹500.00": a balance with paise, as the gift cards and wallet step writes it (brief S3). */
	readonly rupees2 = rupees2;

	imageOf(lineId: string): string {
		const line: CheckoutCartLine | undefined = this.cartLines().get(lineId);
		const roles = line?.image?.roles ?? {};
		return roles['thumb']?.[0]?.url ?? roles['card']?.[0]?.url ?? 'assets/images/product.png';
	}

	/** A line that stops Pay (sold out, gone, below the shortest cut), in the cart page's own words. */
	problemWords(lineId: string): string {
		const line = this.cartLines().get(lineId);
		if (!line?.problem || line.problem === 'limited') return '';
		const unit = this.transloco.translate('unit_m');
		return this.transloco.translate(`cart_line_${line.problem}`, {
			cut: line.shortestCutTenths ? lengthText(line.shortestCutTenths, unit) : '',
		});
	}

	/** shop01: "MRP ₹12,000 · discounted" / "Full price"; a coupon's share; why a sale piece got none. */
	lineSub(line: CheckoutQuote['lines'][number]): string {
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const cart = this.cartLines().get(line.lineId);
		const coupon = this.q()?.coupons.find((row) =>
			row.lines.some((part) => part.lineId === line.lineId && part.amountINR > 0),
		);
		if (coupon) return t('chk_line_coupon', { code: coupon.code, amount: this.money(line.couponAmount) });
		const onSale = this.q()?.coupons.some((row) =>
			row.lines.some((part) => part.lineId === line.lineId && part.reason === 'onSale'),
		);
		if (cart?.mrpINR && cart.mrpINR > cart.unitPriceINR) {
			return onSale
				? t('chk_line_on_sale_left_out', { mrp: this.rupees(cart.mrpINR) })
				: t('chk_line_mrp_discounted', { mrp: this.rupees(cart.mrpINR) });
		}
		return '';
	}

	/** The shipping line's reason, from the engine's own explanation (shop01–shop03). */
	shippingWhy(): string {
		const q = this.q();
		if (!q) return '';
		const entries = q.shipping.reason
			.map((text) => {
				try {
					return JSON.parse(text) as {
						result: string;
						units?: number;
						furtherUnits?: number;
						unitAmountINR?: number;
						amountINR: number;
						lineIds: string[];
					};
				} catch {
					return null;
				}
			})
			.filter((entry): entry is NonNullable<typeof entry> => !!entry);
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const abroad = entries.find((entry) => entry.result === 'firstAndFurther');
		if (abroad) return t('chk_ship_abroad', { count: abroad.furtherUnits ?? 0 });
		const charged = entries.filter((entry) => entry.result === 'productCharge' && entry.amountINR > 0);
		const [first] = charged;
		if (!first) return entries.length ? t('chk_ship_all_free') : '';
		const units = charged.reduce((sum, entry) => sum + (entry.units ?? 1), 0);
		const unit = first.unitAmountINR ?? first.amountINR;
		const free = entries.some((entry) => entry.result === 'free');
		const words = t(units === 1 ? 'chk_ship_discounted_one' : 'chk_ship_discounted_other', {
			count: units,
			amount: this.rupees(unit),
		});
		return free ? `${words} · ${t('chk_ship_full_price_free')}` : words;
	}

	/**
	 * Pay's own words (owner, 21 Nov: option 1, the reason on the button): the amount, or why Pay is off
	 * (bag empty, a piece marked above, delivery only within India, a piece that can't be sent). With no
	 * gateway, the Payment box carries the notice and Pay shows its amount, off.
	 */
	payWords(): string {
		const q = this.q();
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		if (!q) return t('chk_pay');
		if (q.payBlocked === 'pieceCannotShip') return t('chk_remove_cannot_ship');
		// Revision 6, C5: with no gateway the Payment box says why; Pay keeps its amount and stays off.
		if (q.payBlocked && q.payBlocked !== 'noGateway') return t(`chk_pay_off_${q.payBlocked}`);
		// Nothing left to pay (the balances cover the whole order, or its discounts take the whole price): there is no
		// gateway step, so the button places the order and names no amount.
		if (this.toPay() === 0) return t('chk_place_order');
		const total = this.money(this.toPay());
		return q.currency === 'INR' ? t('chk_pay_amount', { amount: total }) : t('chk_pay_paypal', { amount: total });
	}

	/* ------------------------------------------------------------------ actions */

	setIndia(field: keyof AddressInIndiaInput, value: string): void {
		this.india.update((current) => ({ ...current, [field]: value }));
	}

	/** Brief 26 B10: names and address lines start each word with a capital when left. */
	readonly titleCase = titleCaseWords;
	/** NC (owner, 5 Dec 2026): an address line keeps its linking words small ("near City Centre Mall"). */
	readonly addressCase = addressCaseWords;

	applyCoupon(): void {
		const code = this.couponInput().trim().toUpperCase();
		if (!code || this.couponCodes().includes(code)) return;
		this.couponCodes.update((codes) => [...codes, code]);
		this.couponInput.set('');
	}

	removeCoupon(code: string): void {
		this.couponCodes.update((codes) => codes.filter((row) => row !== code));
	}

	/** shop12, shop13: why a coupon can't apply, in plain words. */
	refusalWords(code: string, refusal: string): string {
		const others = this.couponCodes().filter((row) => row !== code);
		const allOnSale =
			refusal === 'nothingEligible' &&
			(this.q()?.lines ?? []).every((line) => {
				const cart = this.cartLines().get(line.lineId);
				return !!cart?.mrpINR && cart.mrpINR > cart.unitPriceINR;
			});
		const key = allOnSale ? 'chk_coupon_refusal_allOnSale' : `chk_coupon_refusal_${refusal}`;
		return this.transloco.translate(key, { code, others: others.join(' and ') });
	}

	/** shop09: the billing country's currency first, without ₹ (cards from abroad can't pay in ₹ yet). */
	pickerChoices(first: string) {
		return popupCurrencies(first, false);
	}

	/** Sets the shop's currency by its code, with the shop's own row (its rate) so every price follows. */
	useCurrency(code: string, symbol: string): void {
		const data = this.shopCurrencies.data();
		const rows = Array.isArray(data) ? data : [];
		const index = rows.findIndex((row) => row.code === code);
		const row = rows[index];
		this.settings.setCurrency(
			row ? toShopCurrency(row, index) : ({ ...(this.settings.selectedCurrency() ?? {}), code, symbol } as never),
		);
	}

	/** shop08 / K2: "Paying from India? … Pay in ₹ instead". */
	payInRupees(): void {
		this.useCurrency('INR', '₹');
	}

	/**
	 * Back from the gateway without a payment: the return page hands over what happened in the history
	 * state. With a popup the approved one opens over the checkout (shop04, shop05); without one the
	 * page says the payment didn't go through. The state is cleared first, so a reload or Back never
	 * opens it again.
	 */
	afterGatewayReturn(): void {
		const view = this.doc.defaultView;
		const state = (view?.history.state ?? null) as { paymentOutcome?: ReturnedPayment } | null;
		const outcome = state?.paymentOutcome;
		if (!view || !outcome) return;
		view.history.replaceState({ ...state, paymentOutcome: undefined }, '');
		if (!outcome.popup) {
			this.error.set(this.transloco.translate('ret_failed_text'));
			return;
		}
		const popup = this.modals.open(PaymentCurrencyPopup, {
			ariaLabelledBy: 'currency-popup-title',
			centered: true,
			windowClass: 'theme-modal text-center',
		});
		const content = popup.componentInstance as PaymentCurrencyPopup;
		content.kind.set(outcome.popup);
		content.first.set(outcome.firstCurrency);
	}

	/**
	 * Pay found the checkout changed while the page was open (the server priced the live bag again and it is no longer
	 * what this page showed). Nothing was charged; the page takes the new figures and the popup says what changed. W5:
	 * when only our rate moved, the rate, what the wallet takes off now, and the new amount to pay. Otherwise (a price,
	 * an offer, the bag or an address changed) that the order changed, and the new amount to pay.
	 */
	async showRateChange(params: Record<string, number>, before: CheckoutQuote): Promise<void> {
		// The re-read's own answer: the page's figures take it a moment after this promise settles, so reading them
		// here gave the old amount to pay.
		const fresh = (await this.quote.refetch())?.data ?? before;
		const wallet = fresh.wallet;
		const walletUsed = this.useWallet() && !!wallet && wallet.takesINR > 0;
		const freshGift = fresh.giftCards;
		const gift = this.useGiftCards() && freshGift && !freshGift.blocked ? freshGift.takes : 0;
		const paise = (amount: number) => Math.round(amount * 100);
		this.rateChange.set({
			// The same rupees and another amount in the order's currency: nothing but our rate moved.
			rateOnly:
				paise(fresh.totals.totalINR) === paise(before.totals.totalINR) &&
				paise(fresh.totals.total) !== paise(before.totals.total),
			rateBefore: before.wallet?.inrPerUnit ?? 0,
			rateAfter: params['inrPerUnitAfter'] ?? 0,
			takesBefore: params['walletTakesBefore'] ?? 0,
			takesAfter: params['walletTakesAfter'] ?? 0,
			takesINR: wallet?.takesINR ?? 0,
			toPay: walletUsed ? wallet.toPay : Math.max(0, Math.round((fresh.totals.total - gift) * 100) / 100),
		});
		const popup = this.rateChangedPopup();
		if (popup)
			this.modals.open(popup, {
				ariaLabelledBy: 'rate-changed-title',
				centered: true,
				windowClass: 'theme-modal text-center',
			});
	}

	removeLine(lineId: string): void {
		this.cartFacade.deleteCart(lineId);
		void this.cart.refetch();
	}

	async pay(): Promise<void> {
		const request = this.request();
		const q = this.q();
		if (!request || !q || q.payBlocked || this.businessProblem() !== null || this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		// Every Pay sends what the screen showed (W5 / Q7, and for every order): the quote's own `seen` value and its
		// figures. The server prices the live bag again and charges nothing when a price, an offer, the bag, an address
		// or our rate has changed since this quote.
		const withWallet = this.useWallet() && !!q.wallet;
		// The gift cards too: the screen's figure goes with Pay, and a balance spent elsewhere meanwhile stops it.
		const withGift = this.giftUsed();
		const giftCardTakes = withGift ? (q.giftCards as CheckoutGiftCardsView).takes : null;
		const expected = {
			total: q.totals.total,
			walletTakes: q.wallet?.takes ?? 0,
			...(giftCardTakes !== null ? { giftCardTakes } : {}),
		};
		try {
			const handoff = await firstValueFrom(
				this.gateway.place({
					...request,
					useWallet: withWallet,
					useGiftCards: withGift,
					expected,
					seen: q.seen,
					buyer: this.buyer(),
					// Names this one request. One checkout still makes one order however often Pay is pressed: the
					// server knows the order by what the shopper saw.
					idempotencyKey: `shop-${crypto.randomUUID()}`,
				}),
			);
			if (handoff.handoff.kind === 'none') {
				// W2: the wallet paid it all, so there is no gateway step; the return page's paid view says so.
				const walletPaid: WalletPaidOrder = { orderId: handoff.orderId, orderNumber: handoff.orderNumber };
				// The order used up the cart on the server; the header's cart reads it again.
				this.cartFacade.getCartItems();
				await this.router.navigate(['/checkout/payment-return'], { replaceUrl: true, state: { walletPaid } });
				return;
			}
			followHandoff(handoff.handoff, this.doc);
		} catch (error) {
			// The server's own check of the business details (its GST State against the billing address) says so in
			// the shopper's words, not as a failed payment (review A7).
			const code = refusalCode(error, '');
			if (code === 'checkout_amount_changed') {
				await this.showRateChange(refusalParams(error), q);
				return;
			}
			if (code === 'gift_card_balance_changed') {
				// Spent elsewhere meanwhile: nothing was charged; the step shows the balance as it is now.
				this.error.set(this.transloco.translate('chk_gc_balance_changed'));
				await this.quote.refetch();
				return;
			}
			if (code === 'saved_address_incomplete') {
				// The saved address was changed after this page priced the order: nothing was charged.
				this.error.set(this.transloco.translate('chk_saved_address_incomplete'));
				return;
			}
			if (code === 'out_of_stock') {
				// The last piece went to another order while this page was open: nothing was charged. The bag and the
				// price are read again, so the piece says it is sold and Pay stays off until it leaves the bag.
				this.error.set(this.transloco.translate('chk_piece_sold'));
				this.cartFacade.getCartItems();
				await this.quote.refetch();
				return;
			}
			if (code === 'coupon_on_waiting_order') {
				// The shopper's own earlier order holds the coupon until it is paid or let go: nothing was charged.
				const { coupon, orderNumber } = refusalParams<string>(error);
				this.error.set(
					this.transloco.translate('chk_coupon_on_waiting_order', { code: coupon, order: orderNumber }),
				);
				return;
			}
			if (code === 'coupon_order_being_paid') {
				// That order may be paid already, and the bag's pieces with it: nothing was charged here, and the bag and
				// the price are read again.
				const { coupon, orderNumber } = refusalParams<string>(error);
				this.error.set(
					this.transloco.translate('chk_coupon_order_being_paid', { code: coupon, order: orderNumber }),
				);
				this.cartFacade.getCartItems();
				await this.quote.refetch();
				return;
			}
			this.error.set(
				this.transloco.translate(code.startsWith('buyer_') ? 'chk_buyer_refused' : 'chk_pay_failed'),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
