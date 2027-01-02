import { createHash, randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Optional,
	UnauthorizedException,
} from '@nestjs/common';
import {
	PostalAddressInput,
	type CartGiftCard,
	type CheckoutGiftCards,
	type CartView,
	type CartViewLine,
	type CheckoutAddressChoice,
	type CheckoutHandoff,
	type CheckoutPlace,
	type CheckoutQuote,
	type CheckoutRequest,
	type Customer,
	type Order,
	type OrderGiftCard,
	type OrderLine,
	type OrderPayment,
	type PayBlockedReason,
	type PaymentGateway,
	type ShippingCartTryResult,
} from '@saha-textile/contracts';
import {
	DuplicateOrderKeyError,
	applyCoupons,
	asksForAddressInHomeCountry,
	checkoutChoicesText,
	checkoutOrderKeyText,
	checkoutSeenText,
	decideInvoiceAddress,
	firstCurrencyFor,
	holdIsLive,
	businessBuyer,
	holdUntilFrom,
	isCompleteIndianAddress,
	derivePaymentStatus,
	orderBalance,
	replacedByNewerOrder,
	roundMoney,
	wholeRupees,
	warnIndiaBillingForeignCurrency,
	couponBuyerKey,
	CouponUsedUpError,
	type AdminOrderRepository,
	type BusinessBuyerDetails,
	type CouponContext,
	type CouponDefinition,
	type CouponRepository,
	type CustomerRepository,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	type ShippingRuleRepository,
	type TransactionContext,
	type TransactionManagerPort,
	walletTake,
	spreadDiscount,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../consent/marketing-consent.service';
import { AddressBookService, type CheckedPostalAddress } from '../addresses/address-book.service';
import { historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import { takeCouponUses } from '../admin-orders/coupon-uses';
import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CartLinesService } from '../cart/cart-lines.service';
import { codedRefusal } from '../common/coded-refusal';
import { CurrencyService } from '../currency/currency.service';
import type { PaymentRequestPorts } from '../infra/payment-gateway-factory';
import {
	ADMIN_ORDER_REPOSITORY,
	COUPON_REPOSITORY,
	CUSTOMER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_REQUEST_PORTS,
	SHIPPING_RULE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentNumbersService, isOrderNumberClash } from '../orders-setup/document-numbers.service';
import { ZonePricingService } from '../orders-setup/zone-pricing.service';
import { WalletService } from '../wallet/wallet.service';
import { DEFAULT_SHIPPING_SETTINGS, ShippingAdminService } from '../shipping/shipping-admin.service';
import { childLines, keepsStock, parcelUnits, setLine } from '../orders/order-tree';
import { ReturnableAtSale } from '../orders/returnable-at-sale';
import { saleOnLine } from '../orders/sale-on-line';
import { PaymentRoutingService } from '../fx/payment-routing.service';
import { GiftCardCatalogueService } from '../gift-cards/gift-card-catalogue.service';
import { type GiftCardPlan, GiftCardsService } from '../gift-cards/gift-cards.service';
import {
	EarlierOrderMoved,
	ShopPaymentsService,
	gatewayForNewPayment,
	ownOrderBeingPaid,
	type FreeOrder,
	type ShortOf,
} from './shop-payments.service';
import { isBalanceShort, shortSku } from './pay-refusals';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/** A comparable value of a text: short, the same on every server, and it says nothing of what it was made from. */
const valueOf = (text: string): string => createHash('sha256').update(text).digest('base64url');

/** Everything the quote worked out, kept for placing the order from the same figures. */
interface Built {
	quote: CheckoutQuote;
	customer: Customer;
	view: CartView;
	delivery: CheckedPostalAddress;
	billing: CheckedPostalAddress;
	india: (CheckedPostalAddress & { country: string }) | null;
	invoice: NonNullable<Order['addresses']>['invoice'];
	shipping: ShippingCartTryResult | null;
	facts: Awaited<ReturnType<ZonePricingService['factsFor']>>;
	conversion: { rateFromINR: number; markupPercent: number };
	couponByLine: Map<string, number>;
	/** Personal or Business (OD7): what the invoice bills. */
	business: BusinessBuyerDetails;
	/** The goods in the bag (gift cards left out): what ships, is invoiced and takes coupons. */
	goods: CartViewLine[];
	/** Gift cards in the bag (brief "Gift cards", 7 Dec 2026): never shipped or invoiced, counted in the total. */
	cards: CartViewLine[];
	/** What the gift card balance takes, lot by lot. */
	giftPlan: GiftCardPlan;
	/** The gateway a new payment in this currency goes to (Settings › Payment method); null when none takes it. */
	gateway: PaymentGateway | null;
}

/**
 * The shop checkout (shipping brief shop01–shop06; orders brief shop07–shop17): the shipping line
 * with its reason, the optional "Address in India" step (both addresses abroad, export-off path),
 * coupons, the quiet "Pay in ₹ instead" note for buyers billed in India (K2), the currency picker
 * for buyers billed abroad paying ₹ before the INR gateway takes foreign cards (S5/S7), and Pay held
 * off when a piece can't go to the delivery country. Shop words never mention invoices, GST or
 * gateways; the reasons are codes the shop turns into its own words.
 *
 * Pay (`place`) saves the order from the same figures the quote showed, takes its number, holds the
 * pieces for 15 minutes (OD1) and starts the payment; `ShopPaymentsService` takes it from there.
 */
@Injectable()
export class ShopCheckoutService {
	constructor(
		private readonly cart: CartLinesService,
		private readonly addressBook: AddressBookService,
		private readonly shipping: ShippingAdminService,
		private readonly currency: CurrencyService,
		private readonly zones: ZonePricingService,
		private readonly numbers: DocumentNumbersService,
		private readonly stock: OrderStock,
		private readonly payments: ShopPaymentsService,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(COUPON_REPOSITORY) private readonly coupons: CouponRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: AdminOrderRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shippingRules: ShippingRuleRepository,
		@Inject(PAYMENT_REQUEST_PORTS) private readonly gateways: PaymentRequestPorts,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/**
		 * The customer wallet (owner, 29 Nov): its balance at checkout. What the balances paid on an order is read by
		 * the order money rule when Pay decides whether anything is left for a gateway
		 * (`ShopPaymentsService.placeWhenNothingDue`), so the payments store below is not read here.
		 */
		@Optional()
		@Inject(WalletService)
		private readonly wallet: Pick<WalletService, 'available' | 'balance' | 'holds'> | null = null,
		@Optional()
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly walletPayments: Pick<OrderPaymentRepository, 'listByOrder'> | null = null,
		/** Brief 26 revision 8 (E2): a gateway takes payments only once it has a bank to pay into; last, like the above. */
		@Optional()
		@Inject(PaymentRoutingService)
		private readonly routing: Pick<PaymentRoutingService, 'gatewayReady' | 'current'> | null = null,
		/** Gift cards (7 Dec 2026): the gift card balance spent first, and gift cards bought; last, like the above. */
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<GiftCardsService, 'plan' | 'take'> | null = null,
		@Optional()
		@Inject(GiftCardCatalogueService)
		private readonly giftCardCatalogue: Pick<GiftCardCatalogueService, 'orderCard'> | null = null,
		/**
		 * The customer's own offer switches, read live for coupons "only for customers who get our offers" (consent brief,
		 * 23 Dec 2026), when a code is applied and again at Pay, which rebuilds this quote.
		 */
		@Optional()
		@Inject(MarketingConsentService)
		private readonly consents: Pick<MarketingConsentService, 'offersOf'> | null = null,
		/** Whether each line can be returned, as on the day of the sale. Always wired: a missing provider stops the start. */
		@Inject(ReturnableAtSale)
		private readonly returnable: Pick<ReturnableAtSale, 'onLines'> | null = null,
	) {}

	async quote(
		input: CheckoutRequest,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CheckoutQuote> {
		return (await this.build(input, principal, now)).quote;
	}

	/**
	 * Pay. One checkout makes one order (audit B-09, A-43):
	 *
	 * - the same request sent again (its `idempotencyKey`) answers with its order;
	 * - another request for the same checkout (Pay in a second tab, Back and Pay again, a second API copy) finds the
	 *   order this checkout already made by the checkout's key, which is what the shopper saw plus the business
	 *   details typed at Pay. The database allows one order per checkout until that order is cancelled, whatever its
	 *   amount (`once-per.ts`), so two requests arriving together still end with one order and one hold on the pieces;
	 * - an order found either way is used only while the request chooses what it was made with (`asChosen`): an address
	 *   picked while the page's next price was on its way is refused, as below;
	 * - only when neither exists is an order made, and then only if the live bag still gives what the shopper saw.
	 *
	 * An order found placed already (placed with nothing to pay, or paid from another tab, while its lines are still
	 * leaving the bag) is the answer as it stands, with no gateway step. A reused order still waiting for payment has
	 * its pieces held again when the hold has ended, and a new attempt starts. Each press is its
	 * own attempt at the gateway; when two gateway pages of the one order are both paid, the second payment is kept
	 * on the order as money paid ahead and the order is flagged `paidTwice` for staff to refund
	 * (`ShopPaymentsService.record`).
	 *
	 * A checkout changed in any way (an address corrected, a line added, another currency) has another key and makes
	 * its own order. When the earlier one, unpaid, is in another currency, or holds the last pieces, a coupon or the balance
	 * this one needs, this one takes its place (`takingOver`); otherwise it stays open until it is paid or the unpaid sweep
	 * cancels it.
	 */
	async place(
		input: CheckoutPlace,
		principal: AuthenticatedPrincipal | undefined,
		locale: string,
		now = new Date(),
	): Promise<CheckoutHandoff> {
		if (!principal || principal.audience !== 'storefront') throw new UnauthorizedException('Sign in to check out');
		const key = `shop:${principal.userId}:${input.idempotencyKey}`;
		const checkoutKey = valueOf(
			checkoutOrderKeyText(
				principal.userId,
				input.seen,
				input.buyer.kind === 'business'
					? { businessName: input.buyer.businessName, gstin: input.buyer.gstin, taxId: input.buyer.taxId }
					: { businessName: null, gstin: null, taxId: null },
			),
		);
		const keys = { request: key, checkout: checkoutKey };
		const existing = await this.madeBy(keys);
		// The same request again for an order that is placed already (a second press after the first placed it with
		// nothing to pay, or a request sent again after its payment landed): the same answer, and nothing is done twice.
		if (existing && placedAlready(existing)) return noGatewayStep(existing);
		const order = existing
			? await this.reuse(existing, input, principal, now)
			: await this.create(input, principal, keys, locale, now).catch(async (refusal: unknown) => {
					// Another press of this checkout made its order while this one was on its way (the same request
					// again, or another tab or API copy), and what stopped this one is that order's own doing: it has
					// the pieces, the coupon or the balance, or the bag is empty since. This one's work was undone with
					// its transaction, and it carries on with that order, as it does with one found from the start.
					const first = await this.madeBy(keys);
					if (!first) throw refusal;
					return placedAlready(first) ? first : this.reuse(first, input, principal, now);
				});
		// Nothing left to pay places the order now, with no gateway step: one rule, read from the order's own money,
		// whether the wallet or the gift card balance paid it all or its discounts took its whole price
		// (`ShopPaymentsService.placeWhenNothingDue`). Only an order with something still due goes to a gateway.
		const settled =
			order.status === 'awaiting_payment' ? await this.payments.placeWhenNothingDue(order, now) : order;
		if (placedAlready(settled)) return noGatewayStep(settled);
		// Cancelled since this press made it: the shopper's other tab checked out again and took its place.
		if (settled.status === 'cancelled') throw notPayable(settled);
		const attempt = await this.payments.start(settled, settled.locale ?? locale, now);
		if (!attempt.handoff) {
			throw new ConflictException(codedRefusal('payment_not_started', 'The payment could not start', 'pay'));
		}
		return { orderId: settled.id, orderNumber: settled.orderNumber, handoff: attempt.handoff };
	}

	/** The order this checkout already made, if there is one: by this very request, or by another press for the same. */
	private async madeBy(keys: { request: string; checkout: string }): Promise<Order | null> {
		return (
			(await this.orders.findByIdempotencyKey(keys.request)) ??
			(await this.orders.findByCheckoutKey(keys.checkout))
		);
	}

	/**
	 * A step of Pay that keeps the order's pieces, takes its share from the shopper's balances and its coupon uses (B-11).
	 * When one of them is not to be had, the step is undone, and the shopper's own unpaid orders are asked for it (owner,
	 * 2026-12-24): they went back from the payment page and changed something.
	 *
	 * - One of them has it and nobody has paid that order: the step runs again with it, and this order takes its place
	 *   in the same transaction.
	 * - That order is paid, or may be at this moment, or staff made it: Pay names it and changes nothing.
	 * - None has it: the pieces are sold, or the coupon's last use or the balance went elsewhere and Pay shows the price as
	 *   it is now. A use or a balance that came back in between is tried again.
	 *
	 * An earlier order that moved after it was judged is judged again. Two tabs doing this at once end with one order
	 * holding the piece and the use, because both write the earlier order.
	 */
	private async takingOver<T>(
		step: (earlier: readonly FreeOrder[]) => Promise<T>,
		input: CheckoutPlace,
		principal: AuthenticatedPrincipal,
		now: Date,
		/** The order this step is for, when it is made already: it never takes its own place. */
		own: string | null = null,
		/** Orders whose place it takes whether it is short of anything or not (the shopper changed the currency). */
		left: readonly FreeOrder[] = [],
	): Promise<T> {
		let earlier = [...left];
		/** What was short last. */
		let short: ShortOf = { kind: 'piece' };
		for (let retry = 0; ; retry += 1) {
			try {
				return await step(earlier);
			} catch (error) {
				if (retry >= 4) throw error;
				if (error instanceof EarlierOrderMoved) {
					const again = await this.payments.earlier(error.orderId, now);
					if (again.kind === 'beingPaid') throw ownOrderBeingPaid(again.order.orderNumber, short);
					earlier = earlier.filter((one) => one.order.id !== error.orderId);
					if (again.kind === 'free') earlier.push(again);
					continue;
				}
				let holders: Order[];
				if (error instanceof CouponUsedUpError) {
					short = { kind: 'coupon', code: await this.codeOf(error.couponId, input, principal, now) };
					const buyer = couponBuyerKey({ userId: principal.userId });
					const ids = await this.coupons.heldUses(error.couponId, buyer);
					holders = (await Promise.all(ids.map((id) => this.orders.findById(id)))).flatMap(
						(order) => order ?? [],
					);
				} else if (isBalanceShort(error)) {
					short = { kind: 'balance' };
					// The page counted what the shopper's own waiting orders hold. A balance spent anywhere else since
					// changes what this checkout costs them, and Pay shows it.
					const { quote } = await this.build(input, principal, now);
					if (quote.seen !== input.seen) throw amountChanged(input, quote);
					holders = (await this.payments.waitingShares(principal.userId)).orders;
				} else {
					const sku = shortSku(error);
					if (sku === null) throw error;
					short = { kind: 'piece' };
					holders = (await this.orders.listKeepingPieces(principal.userId)).filter((order) =>
						order.lines.some((line) => line.held && line.sku === sku),
					);
				}
				const asked = new Set([own, ...earlier.map((one) => one.order.id)]);
				const free = await this.firstFree(
					holders.filter((order) => !asked.has(order.id)),
					short,
					now,
				);
				if (free) earlier = [...earlier, free];
				else if (short.kind === 'piece') throw error;
			}
		}
	}

	/** The code of a coupon that is used up, while the checkout is still what the shopper saw; else Pay shows it anew. */
	private async codeOf(
		couponId: string,
		input: CheckoutPlace,
		principal: AuthenticatedPrincipal,
		now: Date,
	): Promise<string> {
		const { quote } = await this.build(input, principal, now);
		// The page still offers a coupon the shopper's own waiting orders hold. Two orders of one shopper never share a
		// use: one of those gives its use up, or is named.
		const row = quote.coupons.find((applied) => applied.couponId === couponId);
		if (!row || quote.seen !== input.seen) throw amountChanged(input, quote);
		return row.code;
	}

	/** The first of the shopper's own orders that a newer one may take the place of; or Pay's refusal, naming one. */
	private async firstFree(holders: readonly Order[], short: ShortOf, now: Date): Promise<FreeOrder | null> {
		let refused: ConflictException | null = null;
		for (const holder of holders) {
			if (holder.channel !== 'shop') {
				// Staff made it for the shopper: the shop never cancels it.
				refused ??= ownOrderWaiting(holder.orderNumber, short.kind === 'coupon' ? short.code : null);
				continue;
			}
			const earlier = await this.payments.earlier(holder.id, now);
			if (earlier.kind === 'free') return earlier;
			if (earlier.kind === 'beingPaid') refused ??= ownOrderBeingPaid(holder.orderNumber, short);
		}
		if (refused) throw refused;
		return null;
	}

	/**
	 * Whether the request chooses what the order was made with. The order is found by what the page showed, and a choice
	 * made while the next price was still on its way is not in that: carrying on would send the parcel to the address the
	 * shopper has just changed.
	 */
	private async asChosen(order: Order, input: CheckoutPlace, principal: AuthenticatedPrincipal): Promise<boolean> {
		const { delivery, billing } = await this.chosen(input, principal);
		const kept = order.addresses as NonNullable<Order['addresses']>;
		return (
			checkoutChoicesText({
				currency: input.currency,
				couponCodes: input.couponCodes,
				delivery,
				billing: input.billing ? billing : null,
				addressInIndia: input.addressInIndia,
				wallet: input.useWallet,
				giftCards: input.useGiftCards ?? false,
			}) ===
			checkoutChoicesText({
				currency: order.currency,
				couponCodes: order.coupons.map((coupon) => coupon.code),
				delivery: kept.delivery,
				billing: kept.billingSameAsDelivery ? null : kept.billing,
				addressInIndia: kept.addressInIndia,
				...(await this.payments.balancesOn(order)),
			})
		);
	}

	private async reuse(
		order: Order,
		input: CheckoutPlace,
		principal: AuthenticatedPrincipal,
		now: Date,
	): Promise<Order> {
		if (order.status !== 'awaiting_payment') throw notPayable(order);
		if (!(await this.asChosen(order, input, principal))) {
			// A code that was refused, or a balance with nothing to take, is on the request and not on the order. The
			// price says whether it is the same checkout: when it isn't what the shopper saw, nothing is charged.
			const { quote } = await this.build(input, principal, now);
			if (quote.seen !== input.seen) throw amountChanged(input, quote);
		}
		if (holdIsLive(order.holdUntil, now) && order.lines.some((line) => line.held)) return order;
		const at = now.toISOString();
		const holdAgain = async (context: TransactionContext, earlier: readonly FreeOrder[]) => {
			for (const one of earlier)
				await this.payments.replaceWithin(
					one,
					{ orderNumber: order.orderNumber, couponCodes: input.couponCodes },
					context,
					now,
				);
			const current = (await this.orders.findById(order.id)) ?? order;
			const held = current.lines.some((line) => line.held);
			const placed = held ? current : await this.stock.keepAgain(current, null, context, at);
			const next: Order = {
				...placed,
				holdUntil: holdUntilFrom(now),
				lastPayAt: at,
				lines: placed.lines.map((line) => ({ ...line, held: keepsStock(line) })),
				history: [
					...current.history,
					historyEntry(SHOPPER, at, 'payment', { detail: { hold: 'set', ...inPlaceOf(earlier) } }),
				],
			};
			const saved = await this.orders.update(next, current.revision, context, metaOf(next));
			// Its coupon uses went back with its pieces when the hold ended; one it still has is left as it is.
			await takeCouponUses(this.coupons, saved, context);
			return saved;
		};
		return this.takingOver(
			(earlier) => this.transactions.withTransaction((context) => holdAgain(context, earlier)),
			input,
			principal,
			now,
			order.id,
		);
	}

	private async create(
		input: CheckoutPlace,
		principal: AuthenticatedPrincipal,
		keys: { request: string; checkout: string },
		locale: string,
		now: Date,
	): Promise<Order> {
		const built = await this.build(input, principal, now);
		const { quote } = built;
		if (quote.payBlocked) {
			throw new ConflictException(
				codedRefusal('pay_blocked', 'Pay is off for this checkout', 'checkout', { reason: quote.payBlocked }),
			);
		}
		// What the shopper saw must still hold (audit A-43, L-11; wallet brief W5 / Q7), for every order: the bag's
		// lines, the addresses, the coupons, the delivery charge, what the wallet and the gift card balance take, the
		// total and, through it, our rate. The live bag priced again gives another value when any of them changed
		// while the page was open. The refusal is the page's own (path `request`): its popup shows the new figures,
		// so the shop's error toast stays out.
		if (input.seen !== quote.seen) throw amountChanged(input, quote);
		// The same bag in the currency they paid in before: that order, unpaid, is cancelled in this one's own step.
		const left = await this.payments.leftForAnotherCurrency(
			built.customer.id,
			quote.currency,
			new Set([...built.goods, ...built.cards].map((line) => line.id)),
			now,
		);
		const at = now.toISOString();
		const actor = { id: built.customer.id, name: built.customer.displayName ?? built.billing.fullName };
		// Promotional gift card money is a discount on the goods (brief "In the books"): spread over the lines as their
		// coupon share, so the invoice shows it line by line.
		const promo = spreadDiscount(
			built.goods.map((line) => ({
				lineId: line.id,
				netPaise: Math.round((line.lineTotalINR - (built.couponByLine.get(line.id) ?? 0)) * 100),
			})),
			built.giftPlan.promoPaise,
		);
		for (const [lineId, paise] of promo)
			built.couponByLine.set(lineId, round2((built.couponByLine.get(lineId) ?? 0) + paise / 100));
		const promoINR = built.giftPlan.promoPaise / 100;
		const sold = this.orderLines(built, at, promo);
		const lines = (await this.returnable?.onLines(sold)) ?? sold;
		const giftCards: OrderGiftCard[] = [];
		for (const line of built.cards) {
			const card = line.giftCard as CartGiftCard;
			giftCards.push(
				await (this.giftCardCatalogue as GiftCardCatalogueService).orderCard(line.id, {
					designId: card.designId,
					amount: card.amount,
					currency: card.currency,
					delivery: card.delivery,
					recipientName: card.recipientName,
					recipientContact: card.recipientContact,
					recipientMobile: card.recipientMobile,
					message: card.message,
					fromName: card.fromName,
					sendAt: card.sendAt,
				}),
			);
		}
		const deliveryCountry = built.delivery.country;
		// A bag of gift cards alone has no shipping quote (nothing ships); Pay is off for an empty cart.
		const shipped = built.shipping as ShippingCartTryResult | null;
		// The order's money before anything is paid; the wallet's share is added to it once it is spent.
		// The whole-rupee rule (owner, 19 Dec 2026): the order is placed under it, so its total is a whole rupee. The
		// promotional money is drawn in whole rupees (core `drawLots`), so the total after it is whole too.
		const money = {
			lineTotalsINR: lines.map((line) => line.lineTotalINR),
			couponINR: round2(quote.coupons.reduce((sum, row) => sum + row.amountINR, 0) + promoINR),
			shippingINR: quote.shipping.chargeINR,
			giftCardsINR: round2(giftCards.reduce((sum, card) => sum + card.amountINR, 0)),
			wholeRupees: true,
		};
		const convertINR = (amountINR: number) =>
			quote.currency === 'INR'
				? round2(amountINR)
				: round2(amountINR * built.conversion.rateFromINR * (1 + built.conversion.markupPercent / 100));
		const base: Omit<Order, 'id' | 'orderNumber' | 'history'> = {
			userId: built.customer.id,
			currency: quote.currency,
			locale,
			lines,
			...(giftCards.length ? { giftCards } : {}),
			subtotalINR: round2(built.goods.reduce((sum, line) => sum + line.lineTotalINR, 0)),
			subtotalPaid: quote.totals.goods,
			shipping: {
				value: quote.shipping.charge,
				currency: quote.currency,
				chargeINR: quote.shipping.chargeINR,
				zone: quote.shipping.zone,
				deliveryCountry,
				trace: quote.shipping.reason,
				ruleSets: (shipped?.groups ?? []).flatMap((group) =>
					group.ruleSetId && group.version
						? [{ id: group.ruleSetId, version: group.version, name: group.ruleSetName ?? '' }]
						: [],
				),
				pending: false,
				pieces: (shipped?.lines ?? []).map((line) => ({
					lineId: line.lineId,
					units: line.units,
					discounted: line.discounted,
				})),
			},
			promotionsApplied: [],
			totalINR: round2(quote.totals.totalINR - promoINR),
			totalPaid: round2(quote.totals.total - convertINR(promoINR)),
			// Recorded for the order's own reading; each payment attempt names the gateway that takes it.
			...(built.gateway ? { gateway: built.gateway } : {}),
			status: 'awaiting_payment',
			statusTimeline: [{ status: 'awaiting_payment', at }],
			channel: 'shop',
			createdBy: null,
			buyer: {
				kind: 'person',
				customerId: built.customer.id,
				businessId: null,
				name: built.customer.displayName ?? built.billing.fullName,
				email: built.customer.email ?? null,
				// The address check asks every address for its mobile.
				mobile: built.billing.mobile as NonNullable<CheckedPostalAddress['mobile']>,
				...built.business,
			},
			addresses: {
				billing: { ...built.billing, savedAddressId: savedId(input.billing ?? input.delivery) },
				delivery: { ...built.delivery, savedAddressId: savedId(input.delivery) },
				billingSameAsDelivery: input.billing === null,
				addressInIndia: built.india ? { ...built.india, savedAddressId: null } : null,
				invoice: built.invoice,
			},
			currencyRecord: {
				code: quote.currency,
				rateFromINR: built.conversion.rateFromINR,
				inrPerUnit: built.conversion.rateFromINR > 0 ? round2(1 / built.conversion.rateFromINR) : null,
				source: quote.currency === 'INR' ? 'home' : 'fetch',
				rateSetAt: null,
				markupPercent: built.conversion.markupPercent,
				pricedAt: at,
			},
			zone: null,
			coupons: quote.coupons,
			balance: orderBalance({ ...money, payments: [] }),
			wholeRupees: true,
			paymentStatus: 'unpaid',
			placedWith: null,
			holdUntil: holdUntilFrom(now),
			// Pay pressed now: still unpaid a day later, the sweep cancels it (owner, 2026-11-27).
			lastPayAt: at,
			openedAt: null,
			closedAt: null,
			eInvoice: null,
			eWayBill: null,
			packTicks: [],
			parcelState: null,
			revision: 0,
			createdAt: at,
			updatedAt: at,
		};
		for (let retry = 0; ; retry += 1) {
			try {
				const make = async (context: TransactionContext, earlier: readonly FreeOrder[]) => {
					const orderNumber = await this.numbers.orderNumber(context, now);
					// The shopper's earlier order lets go first, so its pieces are free for this one to keep.
					for (const one of earlier)
						await this.payments.replaceWithin(
							one,
							{ orderNumber, couponCodes: input.couponCodes },
							context,
							now,
						);
					// Where it goes from (accounts brief M2; Order to Invoice brief: one place, or two by itself), before its
					// pieces are kept there.
					const order: Order = await this.stock.route(
						{
							...base,
							id: `ord_${randomUUID()}`,
							orderNumber,
							lines: base.lines.map((line) => ({ ...line, held: keepsStock(line) })),
							history: [
								historyEntry(actor, at, 'created', {
									detail: { channel: 'shop', currency: quote.currency, ...inPlaceOf(earlier) },
								}),
							],
						},
						context,
					);
					// Free at each line's own place and the website's to sell, checked in the update that keeps them: two
					// shoppers taking the last online piece at the same moment end with one order.
					await this.stock.reserve(order, order.lines, built.customer.id, context, at, {
						guardLocation: true,
						guardWebsite: true,
					});
					// The checkout's key goes on the order with it, in this one write: a copy of what the order was made
					// from, kept as issued on purpose (it names the checkout and never follows the bag afterwards). A
					// second order for the same checkout meets the database's rule here and this whole step is undone:
					// its number, its hold on the pieces and anything the wallet or a gift card paid.
					const created = await this.orders.create(order, keys.request, context, {
						...metaOf(order),
						checkoutKey: keys.checkout,
					});
					// The gift card balance first (soonest expiry first), then the wallet: each paid with the order, in the
					// same step (tenders, never discounts; promotional money is the discount above), so the order's money
					// reads them at once: lists, payment links and Pay all see what is still due.
					const tenders: OrderPayment[] = [];
					let discounts: Order['giftCardDiscounts'] = [];
					// Draws are planned only by the gift card service, so it is here whenever there are any.
					if (built.giftPlan.draws.length) {
						const soldINR = round2((quote.giftCards as CheckoutGiftCards).takesINR - promoINR);
						const taken = await (this.giftCards as Pick<GiftCardsService, 'take'>).take(
							created,
							built.giftPlan.draws,
							{ soldTakes: convertINR(soldINR) },
							context,
							now,
						);
						if (taken.payment) tenders.push(taken.payment);
						discounts = taken.discounts;
					}
					if (quote.wallet && quote.wallet.takesINR > 0)
						tenders.push(await this.payments.spendWallet(created, quote.wallet, context, now));
					// "Save to my addresses" with "Name this address" (shop17): saved with the order Pay makes, so a press
					// that finds the order already made saves nothing a second time. The order keeps its own copy as issued
					// on purpose: the saved address may change afterwards.
					for (const choice of [input.delivery, input.billing]) {
						if (choice?.kind === 'new' && choice.saveAs) {
							await this.addressBook.add(built.customer.id, {
								...choice.address,
								label: choice.saveAs,
								isDefault: false,
							});
						}
					}
					// Its coupon uses are held from now until it is paid (B-11): two shoppers taking a coupon's last use at
					// the same moment end with one order at the coupon's price. Near the end of the step on purpose: every
					// use writes the coupon, which another Pay with the same coupon waits for.
					await takeCouponUses(this.coupons, created, context);
					// Promotional money alone is no payment, but the order keeps its draws to give back if never paid.
					if (!tenders.length && !discounts.length) return created;
					const balance = orderBalance({ ...money, payments: tenders });
					const withShare: Order = {
						...created,
						...(discounts.length ? { giftCardDiscounts: discounts } : {}),
						balance,
						paymentStatus: derivePaymentStatus({
							balance,
							cashOnDelivery: false,
							onAccount: false,
							activeRequest: false,
							pendingAtBank: false,
						}),
					};
					return this.orders.update(withShare, created.revision, context, metaOf(withShare));
				};
				const step = async (earlier: readonly FreeOrder[]) => {
					try {
						return await this.transactions.withTransaction((context) => make(context, earlier));
					} catch (error) {
						// Another press of this checkout made its order a moment before: that one has the pieces, the coupon
						// or the balance this one is short of, and it is this checkout's order, not an earlier one to replace.
						if (await this.orders.findByCheckoutKey(keys.checkout))
							throw new DuplicateOrderKeyError('checkoutKey');
						throw error;
					}
				};
				return await this.takingOver(step, input, principal, now, null, left);
			} catch (error) {
				if (isOrderNumberClash(error) && retry < 4) {
					// B-24: the next try takes another number (a counting format's counter is moved past this one).
					await this.numbers.skipOrderNumber(now);
					continue;
				}
				// Another press made the order first: `place` carries on with that one. When it was cancelled since, the
				// checkout is free again: try again.
				if (
					error instanceof DuplicateOrderKeyError &&
					error.key !== 'orderNumber' &&
					retry < 4 &&
					!(await this.madeBy(keys))
				)
					continue;
				throw error;
			}
		}
	}

	/**
	 * The order's lines, frozen from the cart as the shopper saw it (DEC-ORDER-SNAPSHOT A). `promo` is what promotional
	 * gift card money pays of each, in paise: every line says its part, 0 included, when the order uses any.
	 */
	private orderLines(built: Built, at: string, promo: ReadonlyMap<string, number>): OrderLine[] {
		const { rateFromINR, markupPercent } = built.conversion;
		const convert = (amountINR: number) =>
			built.quote.currency === 'INR' ? amountINR : round2(amountINR * rateFromINR * (1 + markupPercent / 100));
		return built.goods.flatMap((line, index) => {
			const fact = built.facts[index]?.facts;
			const promoINR = promo.size ? (promo.get(line.id) ?? 0) / 100 : undefined;
			const own: OrderLine = {
				lineId: line.id,
				productId: line.productId,
				variationId: line.variationId,
				title: { en: line.title },
				sku: line.sku || line.productId,
				quantity: line.quantity,
				attributes: Object.fromEntries(
					line.options.map((option) => [option.group || option.code, option.value]),
				),
				addons: [
					...line.options
						.filter((option) => option.priceDeltaINR !== 0)
						.map((option) => ({
							code: option.code,
							label: option.group,
							value: option.value,
							priceINR: option.priceDeltaINR,
						})),
					...line.measurements.map((field) => ({
						code: field.code,
						label: field.label,
						value: `${field.value} ${field.unit}`,
					})),
				],
				imageAssetId: line.image?.assetId ?? null,
				imageUrl: line.image?.roles['card']?.[0]?.url ?? null,
				unitPriceINR: line.unitPriceINR,
				unitPricePaid: convert(line.unitPriceINR),
				lineTotalINR: line.lineTotalINR,
				lineTotalPaid: convert(line.lineTotalINR),
				pricing: {
					...saleOnLine(line.sale, line.basePriceINR),
					mrpUnitINR: line.mrpINR !== null && line.mrpINR > line.unitPriceINR ? line.mrpINR : null,
					zoneRule: null,
					discounted: line.mrpINR !== null && line.basePriceINR < line.mrpINR,
					// Shop orders take the shop price; zone pricing is for business orders made by staff.
					addOnsZonePriced: false,
				},
				couponINR: built.couponByLine.get(line.id) ?? 0,
				...(promoINR === undefined ? {} : { promoINR }),
				categoryIds: [...new Set(fact?.categoryPaths.flat() ?? [])],
				// OD12: made to order as the cart read the product's switch at checkout. Copied value, kept as sold on
				// purpose: the order line is a snapshot of the sale, so turning the switch off later never changes an
				// order already made.
				...(line.madeToOrder ? { madeToOrder: true } : {}),
				held: false,
				addedAt: at,
				addedBy: null,
				role: 'product',
				parentLineId: null,
				set: null,
			};
			return [
				...setLine(own, line),
				...childLines(line, own, convert, built.couponByLine.get(line.id) ?? 0, at, promoINR),
			];
		});
	}

	private async build(
		input: CheckoutRequest,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<Built> {
		const { customer, delivery, billing } = await this.chosen(input, principal);
		const view = await this.cart.current({ principal });
		const settings = await this.settings.get();
		const shippingSettings = (await this.shippingRules.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
		// Both come from the address check, which gives the country's code as `country` and always a State ('' for none).
		const billingCountry = billing.country;
		const deliveryCountry = delivery.country;
		const business = businessBuyer(
			input.buyer,
			// The State's GST code as the address check gave it from the country data (saved addresses are checked
			// again on use), never worked out from a typed State name.
			{ countryCode: billingCountry, gstStateCode: billing.gstStateCode ?? null },
			shippingSettings.homeCountry,
		);
		if ('problem' in business) {
			throw new BadRequestException(
				codedRefusal(
					`buyer_${business.problem}`,
					'Those business details do not fit the billing address',
					'buyer',
				),
			);
		}

		// Gift cards in the bag (7 Dec 2026) never ship, take coupons or go on a tax invoice: the goods do.
		const goods = view.lines.filter((line) => !line.giftCard);
		const cards = view.lines.filter((line) => !!line.giftCard);
		let payBlocked: PayBlockedReason | null = view.lines.length ? null : 'cartEmpty';
		if (!payBlocked && view.lines.some((line) => line.problem && line.problem !== 'limited'))
			payBlocked = 'lineProblem';

		const india = input.addressInIndia ? { ...input.addressInIndia, country: shippingSettings.homeCountry } : null;
		const decision = decideInvoiceAddress({
			policy: shippingSettings.abroadPolicy,
			homeCountry: shippingSettings.homeCountry,
			buyerGstin: business.details.gstin,
			billing: { ...billing, country: billingCountry },
			delivery: { ...delivery, country: deliveryCountry },
			givenAtCheckout: india,
			addedByStaff: null,
		});
		if (decision.status === 'notAllowed') payBlocked ??= 'deliveryAbroadNotOffered';
		const showAddressInIndia =
			asksForAddressInHomeCountry(
				shippingSettings.abroadPolicy,
				shippingSettings.homeCountry,
				billingCountry,
				deliveryCountry,
				shippingSettings.abroadOptions.askForHomeAddress,
			) && !(india && isCompleteIndianAddress(india));
		const indiaAddress = india as unknown as (CheckedPostalAddress & { country: string }) | null;
		const invoice: Built['invoice'] =
			decision.status === 'ready'
				? {
						source:
							decision.source === 'givenAtCheckout' ? 'addressInIndia' : (decision.source as 'billing'),
						address: {
							...((decision.source === 'billing'
								? billing
								: decision.source === 'delivery'
									? delivery
									: indiaAddress) as CheckedPostalAddress),
							savedAddressId: null,
						},
						needed: false,
						addedBy: null,
						confirmedHow: null,
						at: null,
					}
				: { source: 'none', address: null, needed: true, addedBy: null, confirmedHow: null, at: null };

		// Shipping from the live rule sets; a length of fabric is one unit. A set is weighed by its pieces, extras and
		// free items, and a product with free items by itself and them (bundle builder brief: "the pieces added up").
		const parcel = parcelUnits(goods);
		const shippingResult = goods.length
			? await this.shipping.tryCart({
					lines: parcel.map(({ productId, variationId, quantity }) => ({ productId, variationId, quantity })),
					delivery: {
						country: deliveryCountry,
						state: delivery.state as string,
						pincode: delivery.postalCode || null,
					},
					shopper: {
						signedIn: true,
						groups: [],
						firstOrder: (await this.orders.countPlacedByCustomer(customer.id)) === 0,
					},
				})
			: null;
		const cannotShip = new Map<number, string>();
		shippingResult?.lines.forEach((line, index) => {
			const cartIndex = parcel[index]?.cartIndex;
			if (line.route === 'cantShip' && cartIndex !== undefined) cannotShip.set(cartIndex, 'cantShipThere');
		});
		if (cannotShip.size) payBlocked ??= 'pieceCannotShip';

		const code = input.currency.toUpperCase();
		const conversion = await this.currency.convert(0, code).catch(() => {
			throw new BadRequestException(codedRefusal('currency_unknown', 'That currency is not on sale', 'currency'));
		});
		// Settings › Payment method decides which gateway takes a new payment in this currency (owner OD20; audit
		// IB-4); a gateway switched off there takes none, whatever keys the server holds.
		const gatewayId = await gatewayForNewPayment(code, this.routing);
		// Revision 8 (E2): keys set, and a bank chosen for the gateway to pay into. Decided once the wallet is known
		// (below): a wallet that pays the whole order needs no gateway (wallet brief W2).
		const gatewayMissing =
			!gatewayId ||
			!this.gateways.get(gatewayId) ||
			(!!this.routing && !(await this.routing.gatewayReady(gatewayId)));
		const convert = (amountINR: number) =>
			code === 'INR'
				? round2(amountINR)
				: round2(amountINR * conversion.rateFromINR * (1 + conversion.markupPercent / 100));

		// Coupons (OD4): sale pieces left out unless the coupon includes them; never delivery.
		const facts = goods.length
			? await this.zones.factsFor(
					goods.map((line) => ({ productId: line.productId, variantId: line.variationId, quantity: 1 })),
					now,
				)
			: [];
		const couponLines = goods.map((line, index) => ({
			lineId: line.id,
			productId: line.productId,
			categoryPaths: facts[index]?.facts.categoryPaths ?? [],
			tagIds: facts[index]?.product.tags ?? [],
			amountINR: line.lineTotalINR,
			// On sale when a sale set the price in the bag, never by reading the sales a second time.
			onSale: line.setOnSale || !!line.sale,
			zonePriced: false,
			isSet: Boolean(line.setHeading),
		}));
		const definitions: CouponDefinition[] = [];
		const contexts = new Map<string, CouponContext>();
		const unknown: CheckoutQuote['couponRefusals'] = [];
		const firstOrder = (await this.orders.countPlacedByCustomer(customer.id)) === 0;
		// No copy: the switches as they are now (absent only without the consent store, which skips the check).
		const offers = this.consents ? await this.consents.offersOf(customer.id) : undefined;
		for (const typed of [...new Set(input.couponCodes.map((value) => value.toUpperCase()))]) {
			const coupon = await this.coupons.findByCode(typed);
			if (!coupon) {
				unknown.push({ code: typed, refusal: 'unknown' });
				continue;
			}
			definitions.push(coupon);
			// What this shopper's own orders hold while they wait for payment is left out, of their uses and of all: the
			// order may be this very checkout's, priced again after Back. Pay takes the use for real, counting them all
			// (`takingOver`).
			const buyerKey = couponBuyerKey({ userId: customer.id });
			const held = (await this.coupons.heldUses(coupon.id, buyerKey)).length;
			contexts.set(coupon.id, {
				channel: 'shop',
				now: now.toISOString(),
				buyer: { kind: 'person', customerId: customer.id, isFirstOrder: firstOrder, offers },
				usesByThisBuyer: (await this.coupons.usesBy(coupon.id, buyerKey)) - held,
				// The coupon schema defaults the count to 0, so it is always a number.
				usesInAll: coupon.usedCount - held,
				deliveryINR: shippingResult?.amountINR ?? 0,
			});
		}
		const run = applyCoupons(definitions, couponLines, contexts);
		const couponByLine = new Map<string, number>();
		for (const applied of run.applied) {
			for (const row of applied.lines)
				couponByLine.set(row.lineId, round2((couponByLine.get(row.lineId) ?? 0) + row.amountINR));
		}
		const goodsINR = round2(goods.reduce((sum, line) => sum + line.lineTotalINR, 0));
		const cardsINR = round2(cards.reduce((sum, line) => sum + line.lineTotalINR, 0));
		const couponINR = round2(run.applied.reduce((sum, row) => sum + row.amountINR, 0));
		// The engine gives every applied coupon its delivery share (0 unless it is free delivery).
		const shippingINR = round2(
			Math.max(
				0,
				(shippingResult?.amountINR ?? 0) - run.applied.reduce((sum, row) => sum + row.deliveryAmountINR, 0),
			),
		);
		// The whole-rupee rule (owner, 19 Dec 2026; picture 25): the goods less coupons plus delivery come to a whole
		// rupee, half up; gift cards in the bag are added as they are (the order money rule does the same).
		const sale = wholeRupees(round2(goodsINR - couponINR + shippingINR));
		const totalINR = round2(sale.totalINR + cardsINR);

		const notes: CheckoutQuote['notes'] = [];
		// Each setting is read only for a sale it is about: one that cannot be read never stops the others.
		if (warnIndiaBillingForeignCurrency(billingCountry, code) && settings.warnIndiaBillingForeignCurrency) {
			notes.push('payFromIndiaInRupees');
		}
		if (deliveryCountry !== shippingSettings.homeCountry && settings.importDutyNotice === 'buyerPaysOnDelivery') {
			notes.push('importDutyBuyerPays');
		}
		// What the shop sells, not every enabled currency: with rupees alone (PayPal's keys missing) there is nothing
		// to choose, so the choice stays shut and the shopper can try paying in rupees (owner, 6 Dec 2026: "Both cases").
		const enabled = (await this.currency.listForShop()).map((row) => row.code);
		const currencyPicker =
			code === 'INR' && billingCountry !== shippingSettings.homeCountry && !settings.inrGatewayForeignCards
				? (() => {
						const first = firstCurrencyFor(billingCountry, enabled);
						return first ? { first } : null;
					})()
				: null;

		// The customer wallet (owner, 29 Nov): shown when it holds a balance; it takes off what it can when used.
		// What can be spent: a balance held for an open dispute is not offered (30 Nov 2026), but the step still shows
		// it greyed and names the dispute (wallet brief W23). What the balances paid on the shopper's own unpaid shop orders
		// is theirs too: the order may be this very checkout's, priced again after its payment did not go through.
		const waiting = await this.payments.waitingShares(customer.id);
		const [balanceINR, wholeINR, holds] = this.wallet
			? await Promise.all([
					this.wallet.available(customer.id).then((free) => round2(free + waiting.walletINR)),
					this.wallet.balance(customer.id).then((whole) => round2(whole + waiting.walletINR)),
					this.wallet.holds(customer.id),
				])
			: [0, 0, []];
		// The gift card balance goes first, soonest expiry first; never with a gift card in the bag (owner, 7 Dec 2026).
		// No rate, no inverse (as on the order's own currency record): 1 ÷ 0 is not an amount to round.
		const inrPerUnit =
			code === 'INR' || !(conversion.rateFromINR > 0)
				? null
				: round2(1 / (conversion.rateFromINR * (1 + conversion.markupPercent / 100)));
		const giftPlan: GiftCardPlan = this.giftCards
			? await this.giftCards.plan(
					customer.id,
					{
						duePaise: Math.round(totalINR * 100),
						goodsPaise: Math.round((goodsINR - couponINR) * 100),
						giftCardInBag: cards.length > 0,
						use: input.useGiftCards ?? false,
						inrPerUnit,
						waiting: waiting.draws,
					},
					convert,
					now,
				)
			: { view: null, draws: [], promoPaise: 0 };
		const giftINR = giftPlan.view?.takesINR ?? 0;
		const takesINR = input.useWallet ? walletTake(balanceINR, round2(totalINR - giftINR)) : 0;
		const tendersINR = round2(giftINR + takesINR);
		// A gateway is needed only for what is left after the balances; with nothing left (the balances pay it all, or
		// the discounts took the whole price) the order is placed without one, so a missing gateway blocks nothing.
		if (gatewayMissing && round2(totalINR - tendersINR) > 0) payBlocked ??= 'noGateway';
		const wallet: CheckoutQuote['wallet'] =
			wholeINR > 0
				? {
						balanceINR,
						takesINR,
						takes: convert(takesINR),
						inrPerUnit,
						toPay: round2(convert(totalINR) - convert(giftINR) - convert(takesINR)),
						heldINR: round2(Math.max(0, wholeINR - balanceINR)),
						holds,
					}
				: null;

		// A gift card bought in the shop's currency costs exactly what was typed (its rupees were chosen to convert back).
		const cardPrice = (line: CartViewLine) =>
			line.giftCard?.currency === code ? line.giftCard.amount : convert(line.lineTotalINR);
		// What the shopper saw (core `checkoutSeenText`): everything this quote was priced from and the order will be
		// made from, as one value the page sends back with Pay. Worked out from the live bag each time, never stored.
		const seenLine = (line: CartViewLine) => ({
			lineId: line.id,
			productId: line.productId,
			variationId: line.variationId,
			quantity: line.quantity,
			unitPriceINR: line.unitPriceINR,
			lineTotalINR: line.lineTotalINR,
			lineTotal: line.giftCard ? cardPrice(line) : convert(line.lineTotalINR),
			couponINR: couponByLine.get(line.id) ?? 0,
			options: line.options,
			measurements: line.measurements,
			parts: line.children.map((child) => ({
				productId: child.productId,
				variationId: child.variantId,
				quantity: child.quantity,
			})),
			madeToOrder: line.madeToOrder === true,
			giftCard: line.giftCard ?? null,
		});
		const seen = valueOf(
			checkoutSeenText({
				customerId: customer.id,
				currency: code,
				lines: [...goods, ...cards].map(seenLine),
				coupons: run.applied,
				shipping: {
					chargeINR: shippingINR,
					charge: convert(shippingINR),
					zone:
						shippingResult?.zone ??
						(deliveryCountry === shippingSettings.homeCountry ? 'domestic' : 'international'),
				},
				totalINR,
				total: convert(totalINR),
				wallet: { takesINR, takes: convert(takesINR) },
				giftCards: { takesINR: giftINR, takes: giftPlan.view?.takes ?? 0 },
				delivery: { ...delivery, country: deliveryCountry },
				billing: { ...billing, country: billingCountry },
				billingSameAsDelivery: input.billing === null,
				addressInIndia: india,
				invoiceSource: invoice.source,
			}),
		);
		const quote: CheckoutQuote = {
			seen,
			wallet,
			giftCards: giftPlan.view,
			currency: code,
			lines: [
				...goods.map((line, index) => ({
					lineId: line.id,
					title: line.title,
					quantity: line.quantity,
					unitPrice: convert(line.unitPriceINR),
					lineTotal: convert(line.lineTotalINR),
					couponAmount: convert(couponByLine.get(line.id) ?? 0),
					problem: line.problem,
					available: line.available,
					cannotShipReason: cannotShip.get(index) ?? null,
				})),
				...cards.map((line) => ({
					lineId: line.id,
					title: line.title,
					quantity: 1,
					unitPrice: cardPrice(line),
					lineTotal: cardPrice(line),
					couponAmount: 0,
					problem: line.problem,
					available: null,
					cannotShipReason: null,
					giftCard: line.giftCard,
				})),
			],
			shipping: {
				charge: convert(shippingINR),
				chargeINR: shippingINR,
				reason: (shippingResult?.groups ?? [])
					.flatMap((group) => group.trace.map((entry) => JSON.stringify(entry)))
					.slice(0, 20),
				zone:
					shippingResult?.zone ??
					(deliveryCountry === shippingSettings.homeCountry ? 'domestic' : 'international'),
			},
			coupons: run.applied,
			couponRefusals: [...unknown, ...run.refused.map((row) => ({ code: row.code, refusal: row.refusal }))],
			totals: {
				goods: convert(goodsINR),
				coupon: convert(couponINR),
				shipping: convert(shippingINR),
				total: convert(totalINR),
				totalINR,
				...(sale.roundOffINR ? { roundOffINR: sale.roundOffINR } : {}),
			},
			showAddressInIndia,
			notes,
			currencyPicker,
			payBlocked,
		};
		return {
			quote,
			customer,
			view,
			delivery,
			billing,
			india: indiaAddress,
			invoice,
			shipping: shippingResult,
			facts,
			conversion: { rateFromINR: conversion.rateFromINR, markupPercent: conversion.markupPercent },
			couponByLine,
			business: business.details,
			goods,
			cards,
			giftPlan,
			gateway: gatewayMissing ? null : gatewayId,
		};
	}

	/** Who is checking out, and the addresses they chose as an order keeps them. */
	private async chosen(input: CheckoutRequest, principal: AuthenticatedPrincipal | undefined) {
		if (!principal || principal.audience !== 'storefront') throw new UnauthorizedException('Sign in to check out');
		const customer = await this.customers.findById(principal.userId);
		if (!customer) throw new UnauthorizedException('Account not found');
		const delivery = await this.address(input.delivery, customer, 'delivery');
		const billing = input.billing ? await this.address(input.billing, customer, 'billing') : delivery;
		return { customer, delivery, billing };
	}

	private async address(
		choice: CheckoutAddressChoice,
		customer: Customer,
		path: 'delivery' | 'billing',
	): Promise<CheckedPostalAddress> {
		if (choice.kind === 'saved') {
			const row = customer.addresses.find((candidate) => candidate.id === choice.savedAddressId);
			if (!row)
				throw new BadRequestException(
					codedRefusal('address_missing', 'That saved address does not exist', path),
				);
			// Saved in a country we no longer offer: refused by its name, not as an address to correct.
			await this.addressBook.refuseNotOffered(row);
			// A saved address is checked again each time it is used (audit A-57), by the same check a typed address
			// gets: a row may have been saved before the country rules, or its country data may have changed since.
			// The order then keeps the State's name and, in India, its GST State code from the country data, never
			// from what was once typed. A row the check cannot take (no country code, no mobile, a PIN code that is
			// not in its State) is refused here, in the shopper's reach: they correct it or type a new one.
			const typed = PostalAddressInput.safeParse({
				fullName: row.fullName,
				line1: row.line1,
				line2: row.line2,
				landmark: row.landmark,
				city: row.city,
				state: row.state,
				subdivisionCode: row.subdivisionCode,
				postalCode: row.postalCode,
				countryCode: row.countryCode,
				mobile: row.mobile,
				altMobile: row.altMobile,
			});
			const refusal = () =>
				new BadRequestException(
					codedRefusal(
						'saved_address_incomplete',
						'That saved address needs correcting before it can be used',
						path,
					),
				);
			if (!typed.success) throw refusal();
			return this.addressBook.check(typed.data).catch((error: unknown) => {
				if (error instanceof BadRequestException) throw refusal();
				throw error;
			});
		}
		const checked = await this.addressBook.check(choice.address);
		return checked;
	}
}

/** An order past waiting for its payment and not cancelled: placed, or further along. */
function placedAlready(order: Order): boolean {
	return order.status !== 'awaiting_payment' && order.status !== 'cancelled' && order.status !== 'open';
}

/** Pay stops: the bag priced again no longer comes to what the shopper saw. The page's popup shows these figures. */
function amountChanged(input: CheckoutPlace, quote: CheckoutQuote): ConflictException {
	return new ConflictException(
		codedRefusal('checkout_amount_changed', 'Your order changed; please check it and pay again', 'request', {
			totalBefore: input.expected?.total ?? 0,
			totalAfter: quote.totals.total,
			walletTakesBefore: input.expected?.walletTakes ?? 0,
			walletTakesAfter: quote.wallet?.takes ?? 0,
			// The popup's "from X to Y": our rate now (₹ per unit); 0 for a rupee order.
			inrPerUnitAfter: quote.wallet?.inrPerUnit ?? 0,
		}),
	);
}

/** What the new order's history says of the orders it took the place of; their own history names this one. */
function inPlaceOf(earlier: readonly FreeOrder[]): { replaces?: string } {
	return earlier.length ? { replaces: earlier.map((one) => one.order.orderNumber).join(', ') } : {};
}

/** Pay's refusal when an order staff made for the shopper has the piece or the coupon, and waits for payment. */
function ownOrderWaiting(orderNumber: string, coupon: string | null): ConflictException {
	return new ConflictException(
		coupon
			? codedRefusal(
					'coupon_on_waiting_order',
					'That coupon is on another of your orders, which waits for payment',
					'request',
					{ coupon, orderNumber },
				)
			: codedRefusal(
					'piece_on_waiting_order',
					'A piece in your bag is on another of your orders, which waits for payment',
					'request',
					{ orderNumber },
				),
	);
}

/** Pay stops: the order this press goes on with waits for payment no longer. Named when a newer one took its place. */
function notPayable(order: Order): ConflictException {
	const newer = replacedByNewerOrder(order);
	if (newer)
		return ownOrderBeingPaid(
			newer.orderNumber,
			newer.coupon ? { kind: 'coupon', code: newer.coupon } : { kind: 'piece' },
		);
	return new ConflictException(
		codedRefusal('order_not_payable', 'This order is no longer waiting for payment', 'pay', {
			status: order.status,
			orderNumber: order.orderNumber,
		}),
	);
}

/** Pay's answer for an order with no gateway step to take: the shop shows it as placed. */
function noGatewayStep(order: Order): CheckoutHandoff {
	return { orderId: order.id, orderNumber: order.orderNumber, handoff: { kind: 'none' } };
}

/** The shopper, as the order's history names them when the shop changes the order for them. */
const SHOPPER = { id: null, name: 'Shop checkout' };

function savedId(choice: CheckoutAddressChoice): string | null {
	return choice.kind === 'saved' ? choice.savedAddressId : null;
}
