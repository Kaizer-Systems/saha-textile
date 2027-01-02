import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Optional,
} from '@nestjs/common';
import {
	type AdminCartLine,
	type AdminCartPlaces,
	type AdminCartWrite,
	type AdminCheckoutQuote,
	type AdminOrderAddressChoice,
	type AdminOrderBuyerRef,
	type AdminOrderCreate,
	type AppliedCoupon,
	type Business,
	type BuyerName,
	type CouponOption,
	type CouponTryRequest,
	type CouponTryResult,
	type Customer,
	type CustomerBuyerOption,
	type DateStamp,
	type Order,
	type OrderAddress,
	type OrderLine,
	type OrderPayment,
	type SavedAddressRow,
} from '@saha-textile/contracts';
import {
	cashBuyerOf,
	type AdminOrderRepository,
	applyCoupons,
	type AuditLogRepository,
	type BusinessRepository,
	canOrderAtAll,
	chargedToAccount,
	checkCredit,
	type CouponContext,
	type CouponDefinition,
	type CouponLine,
	couponLineReason,
	type CouponRepository,
	CUSTOMER_WALLET_LEDGER_NAME,
	type CustomerRepository,
	decideInvoiceAddress,
	derivePaymentStatus,
	CouponUsedUpError,
	DuplicateOrderKeyError,
	firstMomentOf,
	isPlaceable,
	istDay,
	type LedgerRepository,
	lineFrom,
	onAccountDueDate,
	orderBalance,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	roundMoney,
	balanceTake,
	wholeRupees,
	type ShippingRuleRepository,
	type TransactionContext,
	type TransactionManagerPort,
	walletOwner,
	walletPayment,
	heldMoneyPayment,
	walletTake,
	warnIndiaBillingForeignCurrency,
	withPlan,
	sameParcelPossible,
	shipmentProgress,
	type ShipmentRepository,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../consent/marketing-consent.service';
import { AddressBookService, type CheckedPostalAddress } from '../addresses/address-book.service';
import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { codedRefusal, namesInWords } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { paymentFacts } from '../date-rules/records-money';
import { adminLineConfig } from './admin-line-snapshot';
import { CurrencyService } from '../currency/currency.service';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BUSINESS_REPOSITORY,
	COUPON_REPOSITORY,
	CUSTOMER_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	SHIPMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { LedgerService } from '../ledger/ledger.service';
import { WalletService } from '../wallet/wallet.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { BooksPostingService } from '../ledger/books-posting';
import { DocumentNumbersService, isOrderNumberClash } from '../orders-setup/document-numbers.service';
import { ZonePricingService } from '../orders-setup/zone-pricing.service';
import { DEFAULT_SHIPPING_SETTINGS, ShippingAdminService } from '../shipping/shipping-admin.service';
import { AdminCartService } from './admin-cart.service';
import { AccountHoldService } from '../invoicing/account-hold.service';
import { AdminOrdersService, historyEntry, linesSummary, metaOf, type Actor } from './admin-orders.service';
import { auditOrdersChange, refuseStale } from '../orders-setup/orders-audit';
import { OrderNoticesService } from './order-notices.service';
import { childLines, keepsStock, parcelUnits, setLine, type TreeLine } from '../orders/order-tree';
import { ReturnableAtSale } from '../orders/returnable-at-sale';
import { saleOnLine } from '../orders/sale-on-line';
import { takeCouponUses } from './coupon-uses';
import { OrderStock } from './order-stock';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/** Who may do what at checkout, from the person's permissions. */
export interface CheckoutRights {
	/** stock.cost: sell a zone price below cost (P8 cost guard). */
	belowCost: boolean;
	/** business.approve: let an order on account go over the limit once, with a reason (K9). */
	creditOverride: boolean;
	/** order.open: keep an order open to add pieces over time ("Keep the order open"). */
	keepOpen: boolean;
}

interface Built {
	quote: AdminCheckoutQuote;
	buyer: { kind: 'person'; customer: Customer } | { kind: 'business'; business: Business };
	delivery: CheckedPostalAddress & { savedAddressId: string | null };
	billing: CheckedPostalAddress & { savedAddressId: string | null };
	lines: AdminCartLine[];
	zone: Order['zone'];
	rate: { currency: string; rateFromINR: number; markupPercent: number };
	couponByLine: Map<string, number>;
	invoice: NonNullable<Order['addresses']>['invoice'];
	addressInIndia: CheckedPostalAddress | null;
	/** Picture 4: the order whose held money this one uses first, and how much of it. */
	held: { order: Order; takesINR: number; sameParcel: boolean } | null;
}

/**
 * What an order's lines are built from: the priced cart lines, the currency they were paid in, each line's coupon
 * share and the shipping engine's "discounted" marks. A checkout has all four; a cart that is only asked where it
 * would go from (picture 11) has the lines alone.
 */
type LineSource = Pick<Built, 'lines' | 'rate' | 'couponByLine'> & {
	quote: { shipping: { pieces: readonly { discounted: boolean }[] } };
};

/**
 * Create order and its checkout (brief oc01–oc03, ck01–ck08; owner 2026-11-16 to 2026-11-20). The
 * cart is priced the way the create-order screen shows it (shop pricing, or the business's zone);
 * addresses pass every country rule; the invoice address follows the shop's abroad policy; shipping
 * comes from the live rule sets; coupons follow OD4 with "Usable on zone prices"; credit is enforced
 * on the server (K9). Saving takes the order number, keeps the pieces (K7) and, for a payment typed
 * at checkout, records it, all in one transaction. A repeated idempotency key returns the first order.
 */
@Injectable()
export class AdminOrderCreateService {
	constructor(
		private readonly cart: AdminCartService,
		private readonly zones: ZonePricingService,
		private readonly currency: CurrencyService,
		private readonly addressBook: AddressBookService,
		private readonly shipping: ShippingAdminService,
		private readonly numbers: DocumentNumbersService,
		private readonly stock: OrderStock,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: AdminOrderRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledgers: LedgerRepository,
		@Inject(COUPON_REPOSITORY) private readonly couponRepo: CouponRepository,
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shippingRules: ShippingRuleRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		/** A payment typed at checkout posts to the books with the order (Postings and Convert brief P1). */
		@Optional() @Inject(BooksPostingService) private readonly books: BooksPostingService | null = null,
		/** The customer's wallet as a way to pay (owner, 29 Nov). */
		@Optional()
		@Inject(WalletService)
		private readonly wallet: Pick<WalletService, 'available' | 'move'> | null = null,
		@Optional()
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'ensureRoleLedger'> | null = null,
		/** Brief 26 revision 9 (F4): a typed payment's method and instrument from Settings › Payment methods. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'resolve' | 'markUsed' | 'placeOf'> | null = null,
		/** The order customer's own offer switches, read live for coupons "only for customers who get our offers". */
		@Optional()
		@Inject(MarketingConsentService)
		private readonly consents: Pick<MarketingConsentService, 'offersOf'> | null = null,
		/** Held money is the order money rule's own figure (OS-01, OS-08), read where it is used; last, as optional. */
		@Optional()
		@Inject(AdminOrdersService)
		private readonly orderMoney: Pick<AdminOrdersService, 'moneyOf' | 'summary'> | null = null,
		/** OS-22: the first order's parcels, to know whether a new order can still travel with it. */
		@Optional()
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listByOrder'> | null = null,
		/** A-65: the limit on cash from one person. The app always wires it: a missing provider stops the start. */
		@Inject(CashReceiptLimit)
		private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/** Whether each line can be returned, as on the day of the sale. Always wired: a missing provider stops the start. */
		@Inject(ReturnableAtSale)
		private readonly returnable: Pick<ReturnableAtSale, 'onLines'> | null = null,
		/** What the order writes on its business's account. Always wired: a missing provider stops the start. */
		@Inject(AccountHoldService)
		private readonly accountHold: Pick<
			AccountHoldService,
			'goesOnAccount' | 'moneyFollows' | 'creditInTurn'
		> | null = null,
		/**
		 * The date rules (Part 9): the day an order may be given, and its money. The app always wires them: a missing
		 * provider stops the start.
		 */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** An order keyed after the day it was taken is listed there. Always wired, as above. */
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: AuditLogRepository | null = null,
	) {}

	/**
	 * What an order holds for its buyer now: the order money rule's figure (OS-01, OS-08), read where the caller stands
	 * (inside a transaction, that transaction's own view); the order's own copy only without the rule's service.
	 */
	private async heldNow(order: Order): Promise<number> {
		const left = order.moneyLeft;
		if (order.status === 'cancelled' || !left || left.settledAt) return 0;
		return this.orderMoney ? (await this.orderMoney.moneyOf(order)).money.heldINR : left.amountINR;
	}

	private customerName(customer: Customer): string {
		return customer.displayName?.trim() || customer.email || customer.phone || customer.id;
	}

	private canOrder(customer: Customer): boolean {
		return customer.status === 'active' || customer.status === 'pending';
	}

	/** What the customers a form has saved are called now: the ones the search offers, and nothing but the name. */
	async customerNames(ids: readonly string[]): Promise<BuyerName[]> {
		const found = await this.customers.findManyByIds(ids);
		return found
			.filter((customer) => this.canOrder(customer))
			.map((customer) => ({ id: customer.id, name: this.customerName(customer) }));
	}

	/** The shop-customer picker on Create order: name, phone or email, active customers only. */
	async searchCustomers(q: string, limit: number): Promise<CustomerBuyerOption[]> {
		const page = await this.customers.list({ q, page: 1, pageSize: limit });
		return page.items
			.filter((customer) => this.canOrder(customer))
			.map((customer) => ({
				id: customer.id,
				name: this.customerName(customer),
				email: customer.email,
				phone: customer.phone,
				addressCount: customer.addresses.length,
			}));
	}

	/**
	 * The admin checkout's coupon popup (cp06): every coupon the admin can use now, with what it
	 * would take off this order (on top of the coupons already applied) or why it can't be used.
	 */
	async couponOptions(input: AdminOrderCreate, rights: CheckoutRights, now = new Date()): Promise<CouponOption[]> {
		const applied = new Set(input.couponCodes.map((code) => code.toUpperCase()));
		const usable = (await this.couponRepo.listUsable('admin', now)).filter((coupon) => !applied.has(coupon.code));
		const options: CouponOption[] = [];
		for (const coupon of usable.slice(0, 30)) {
			const quote = await this.quote({ ...input, couponCodes: [...input.couponCodes, coupon.code] }, rights, now);
			const hit = quote.coupons.find((row) => row.code === coupon.code);
			const refused = quote.couponRefusals.find((row) => row.code === coupon.code);
			options.push({
				couponId: coupon.id,
				code: coupon.code,
				title: coupon.title,
				kind: coupon.kind,
				value: coupon.value,
				combines: coupon.combines,
				wouldTakeINR: hit ? round2(hit.amountINR + hit.deliveryAmountINR) : 0,
				// A coupon tried is either applied or refused with why: the engine lists every one.
				refusal: hit ? null : ((refused as { refusal: string }).refusal as CouponOption['refusal']),
			});
		}
		return options.sort((a, b) => Number(!!a.refusal) - Number(!!b.refusal) || b.wouldTakeINR - a.wouldTakeINR);
	}

	/**
	 * Try it on the coupon builder (cp02): the coupon as typed, unsaved, on a real cart at shop
	 * prices, with why each line did or didn't get money off. Who may use it, its dates and its use
	 * counts are left out here: Try it shows what the coupon does to the pieces.
	 */
	async couponTry(request: CouponTryRequest, now = new Date()): Promise<CouponTryResult> {
		const view = await this.cart.price(
			{
				buyer: null,
				currency: 'INR',
				lines: request.items.map((item) => ({
					productId: item.productId,
					variationId: item.variantId,
					quantity: item.quantity,
					addons: [],
				})),
			},
			now,
		);
		const facts = await this.zones.factsFor(
			view.lines.map((line, index) => ({
				productId: line.productId,
				variantId: line.variationId,
				// The cart prices one line per item asked for, in order.
				quantity: (request.items[index] as (typeof request.items)[number]).quantity,
			})),
			now,
		);
		const lines: CouponLine[] = view.lines.map((line, index) => {
			// One fact per priced line, in order.
			const fact = facts[index] as (typeof facts)[number];
			return {
				lineId: line.lineId,
				productId: line.productId,
				categoryPaths: fact.facts.categoryPaths,
				tagIds: fact.product.tags,
				amountINR: line.lineTotalINR,
				onSale: line.setOnSale || !!line.sale,
				zonePriced: false,
				isSet: Boolean(line.setHeading),
			};
		});
		const definition: CouponDefinition = {
			...request.coupon,
			id: 'coupon_try',
			enabled: true,
			audience: { kind: 'everyone' },
			channels: { shop: true, admin: true },
			usesPerCustomer: null,
			totalUses: null,
			validFrom: null,
			validUntil: null,
		};
		// cp04: the switched-on coupons that combine, tried together with this one.
		const others: CouponDefinition[] = [];
		if (request.coupon.combines) {
			for (const code of request.withCodes) {
				const coupon = await this.couponRepo.findByCode(code);
				if (coupon && coupon.enabled && coupon.combines && coupon.code !== request.coupon.code)
					others.push(coupon);
			}
		}
		// The delivery charge for this cart in the home country, unless the caller gave one.
		let deliveryINR = request.deliveryINR;
		if (!deliveryINR) {
			const settings = (await this.shippingRules.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
			const shipping = await this.shipping
				.tryCart({
					lines: request.items.map((item) => ({
						productId: item.productId,
						variationId: item.variantId,
						quantity: item.quantity,
					})),
					delivery: { country: settings.homeCountry, state: null, pincode: null },
					shopper: { signedIn: true, groups: [], firstOrder: false },
				})
				.catch(() => null);
			deliveryINR = shipping?.status === 'priced' ? (shipping.amountINR ?? 0) : 0;
		}
		const context = {
			channel: 'admin' as const,
			now: now.toISOString(),
			buyer: { kind: 'person' as const, customerId: null, isFirstOrder: true },
			usesByThisBuyer: 0,
			usesInAll: 0,
			deliveryINR,
		};
		const all = [definition, ...others];
		const run = applyCoupons(all, lines, new Map(all.map((row) => [row.id, context])));
		const applied = run.applied.find((row) => row.couponId === definition.id) ?? null;
		const before = round2(view.subtotalINR + deliveryINR);
		const off = round2(run.applied.reduce((sum, row) => sum + row.amountINR + row.deliveryAmountINR, 0));
		const freeDelivery = run.applied.find((row) => row.deliveryAmountINR > 0) ?? null;
		return {
			refusal: run.refused.find((row) => row.code === definition.code)?.refusal ?? null,
			applied,
			lines: view.lines.map((line, index) => {
				const share = applied?.lines.find((row) => row.lineId === line.lineId);
				const couponLine = lines[index] as CouponLine;
				return {
					lineId: line.lineId,
					title: line.title,
					unitPriceINR: line.unitPriceINR,
					quantity: line.quantity,
					lineTotalINR: line.lineTotalINR,
					onSale: couponLine.onSale,
					reason: share?.reason ?? couponLineReason(definition, couponLine),
					amountINR: round2(
						run.applied.reduce(
							// An applied coupon lists every line, with 0 where it took nothing.
							(sum, row) =>
								sum +
								(row.lines.find((part) => part.lineId === line.lineId) as (typeof row.lines)[number])
									.amountINR,
							0,
						),
					),
					byCoupon: run.applied.flatMap((row) => {
						const part = row.lines.find(
							(piece) => piece.lineId === line.lineId,
						) as (typeof row.lines)[number];
						return part.amountINR > 0 ? [{ code: row.code, amountINR: part.amountINR }] : [];
					}),
				};
			}),
			deliveryINR,
			deliveryOff: freeDelivery ? { code: freeDelivery.code, amountINR: freeDelivery.deliveryAmountINR } : null,
			used: run.applied.map((row) => ({
				code: row.code,
				amountINR: round2(row.amountINR + row.deliveryAmountINR),
			})),
			totalBeforeINR: before,
			totalAfterINR: round2(before - off),
		};
	}

	/** The buyer's saved addresses for the checkout's address boxes (ck01, ad07). */
	async buyerAddresses(ref: AdminOrderBuyerRef): Promise<SavedAddressRow[]> {
		const buyer = await this.buyer({ cart: { buyer: ref } } as AdminOrderCreate);
		return buyer.kind === 'person'
			? (buyer.customer.addresses as unknown as SavedAddressRow[])
			: buyer.business.addresses;
	}

	async quote(input: AdminOrderCreate, rights: CheckoutRights, now = new Date()): Promise<AdminCheckoutQuote> {
		return (await this.build(input, rights, now)).quote;
	}

	/**
	 * Order to Invoice brief, picture 11: the place each line of a Create order cart would go from if the order were
	 * placed now, and the places together (two: "Goes from two places"). The lines are built by the same step Place
	 * order saves them with (a set with its pieces, free items and extras), and planned by the same routing read, so
	 * the answer is the plan the order would get. It writes nothing; without a delivery address yet, "a place near the
	 * buyer" can't count, so Place order may still pick another of several places that each hold every piece.
	 */
	async cartPlaces(cart: AdminCartWrite, now = new Date()): Promise<AdminCartPlaces> {
		const view = await this.cart.price(cart, now);
		const lines = this.orderLines(
			{
				lines: view.lines,
				rate: { currency: 'INR', rateFromINR: 1, markupPercent: 0 },
				couponByLine: new Map(),
				quote: { shipping: { pieces: [] } },
			},
			now.toISOString(),
			null,
		);
		const { plan, names } = await this.stock.planNow({ lines });
		const planned = withPlan({ shipsFromLocationId: null, lines }, plan);
		return {
			lines: view.lines.map((line) => {
				// Every cart line is built as an order line under its own id.
				const at = lineFrom(planned, planned.lines.find((row) => row.lineId === line.lineId) as OrderLine);
				return { lineId: line.lineId, locationId: at, locationName: at ? (names.get(at) ?? null) : null };
			}),
			places: (plan?.places ?? []).map((id) => ({ id, name: names.get(id) ?? id })),
		};
	}

	async create(input: AdminOrderCreate, actor: Actor, rights: CheckoutRights, now = new Date()): Promise<Order> {
		const repeat = await this.orders.findByIdempotencyKey(input.idempotencyKey);
		if (repeat) return repeat;
		const built = await this.build(input, rights, now);
		const { quote } = built;
		if (quote.shipping.cannotShip.length) {
			const stay = new Set(quote.shipping.cannotShip.map((row) => row.lineId));
			throw new ConflictException(
				codedRefusal('cannot_ship', 'Remove the pieces that cannot go there', 'lines', {
					skus: namesInWords(built.lines.filter((line) => stay.has(line.lineId)).map((line) => line.sku)),
				}),
			);
		}
		const method = input.payment.method;
		// A typed payment is off by its own method (UPI, bank transfer, card), as the quote lists it, not as "manual".
		const shown = input.payment.method === 'manual' ? input.payment.payment.method : method;
		const off = quote.methodsOff.find((row) => row.method === shown);
		if (off && !(method === 'onAccount' && off.reason === 'overLimit' && this.overrideAllowed(input, rights))) {
			throw new ConflictException(
				codedRefusal('method_off', 'That payment method cannot be used here', 'payment', {
					reason: off.reason,
				}),
			);
		}
		// Brief 26 revision 9 (F4), wallet brief V3.2: a card payment names its machine, which only a method from
		// Settings › Payment methods knows. A card on an order not in rupees never reaches here: the quote lists the
		// card as off for its currency, and the check above refuses it as `foreignCurrency`.
		const typed = input.payment.method === 'manual' ? input.payment.payment : null;
		if (typed?.method === 'card' && this.cardRefused(typed)) {
			throw new ConflictException(
				codedRefusal('method_off', 'That payment method cannot be used here', 'payment', {
					reason: 'switchedOff',
				}),
			);
		}
		const at = now.toISOString();
		const sold = this.orderLines(built, at, actor.id);
		// Date rules: an order keyed later is dated the day it was taken. Today is now, with its time.
		const orderedOn = input.orderedOn && input.orderedOn !== istDay(now) ? input.orderedOn : null;
		const orderedStamp = orderedOn ? await this.checkOrderDay(orderedOn, actor, now) : null;
		const createdAt = orderedOn ? firstMomentOf(orderedOn) : at;
		const orderDay = orderedOn ?? istDay(now);
		// One still on its way has no day yet: "Mark received" gives it one.
		const moneyStamp = typed?.received
			? await this.dates?.check('payment.receivedOn', typed.receivedOn, {
					person: actor.dates ?? null,
					record: paymentFacts({ createdAt }),
					now,
					path: 'payment.payment.receivedOn',
				})
			: null;
		// Wallet brief Q7: the figures the screen showed must still hold.
		const walletTakes = quote.wallet?.takes ?? 0;
		const heldTakes = quote.held?.takesINR ?? 0;
		const moved = (a: number, b: number) => Math.round(a * 100) !== Math.round(b * 100);
		if (
			input.expected &&
			(moved(input.expected.total, quote.totals.total) ||
				moved(input.expected.walletTakes, walletTakes) ||
				moved(input.expected.heldTakes ?? 0, heldTakes))
		)
			throw new ConflictException(
				codedRefusal(
					'checkout_amount_changed',
					'The total changed; please check it and place it again',
					'payment',
					{
						totalBefore: input.expected.total,
						totalAfter: quote.totals.total,
						walletTakesBefore: input.expected.walletTakes,
						walletTakesAfter: walletTakes,
						inrPerUnitAfter: quote.wallet?.inrPerUnit ?? 0,
						heldTakesBefore: input.expected.heldTakes ?? 0,
						heldTakesAfter: heldTakes,
					},
				),
			);
		const walletShare = quote.wallet && quote.wallet.takesINR > 0 ? quote.wallet : null;
		const walletLedger =
			walletShare && this.ledger
				? await this.ledger.ensureRoleLedger(
						'customer_wallet',
						CUSTOMER_WALLET_LEDGER_NAME,
						'current_liabilities',
						actor.id,
					)
				: null;
		// With the wallet's share taken, a typed payment may cover only the rest (review B10): more would overpay the
		// order and spend the wallet for nothing.
		// Picture 4: so may it after the held money.
		const takenINR = (walletShare?.takesINR ?? 0) + heldTakes;
		if (
			takenINR > 0 &&
			input.payment.method === 'manual' &&
			Math.round(input.payment.payment.amountINR * 100) > Math.round((quote.totals.totalINR - takenINR) * 100)
		)
			throw new BadRequestException(
				codedRefusal('payment_over_rest', 'That is more than is due after the wallet', 'amountINR', {
					restINR: round2(quote.totals.totalINR - takenINR),
				}),
			);
		const lines = (await this.returnable?.onLines(sold)) ?? sold;
		const placedWith = method === 'manual' ? 'manual' : method === 'keepOpen' ? 'keepOpen' : method;
		const base: Omit<Order, 'id' | 'orderNumber'> = {
			userId: built.buyer.kind === 'person' ? built.buyer.customer.id : null,
			currency: quote.currency,
			lines,
			subtotalINR: quote.totals.goodsINR,
			subtotalPaid: round2(quote.lines.reduce((sum, line) => sum + line.lineTotal, 0)),
			shipping: {
				value: quote.shipping.charge,
				currency: quote.currency,
				chargeINR: quote.shipping.chargeINR,
				zone: quote.shipping.zone,
				deliveryCountry: built.delivery.countryCode ?? built.delivery.country,
				trace: quote.shipping.trace,
				ruleSets: quote.shipping.ruleSets.map((row) => ({ id: row.id, version: row.version, name: row.name })),
				pending: false,
				pieces: quote.shipping.pieces,
			},
			promotionsApplied: [],
			totalINR: quote.totals.totalINR,
			totalPaid: quote.totals.total,
			status: 'awaiting_payment',
			statusTimeline: [],
			channel: 'admin',
			createdBy: actor.id,
			buyer: this.buyerRecord(built),
			addresses: {
				billing: built.billing,
				delivery: built.delivery,
				billingSameAsDelivery: input.billing === null,
				addressInIndia: built.addressInIndia ? { ...built.addressInIndia, savedAddressId: null } : null,
				invoice: built.invoice,
			},
			currencyRecord: {
				code: quote.currency,
				rateFromINR: built.rate.rateFromINR,
				inrPerUnit: built.rate.rateFromINR > 0 ? round2(1 / built.rate.rateFromINR) : null,
				source: quote.currency === 'INR' ? 'home' : 'fetch',
				rateSetAt: null,
				markupPercent: built.rate.markupPercent,
				pricedAt: at,
			},
			zone: built.zone,
			coupons: quote.coupons,
			balance: orderBalance({
				lineTotalsINR: lines.map((line) => line.lineTotalINR),
				couponINR: quote.totals.couponINR,
				shippingINR: quote.totals.shippingINR,
				payments: [],
				wholeRupees: true,
			}),
			// The whole-rupee rule (owner, 19 Dec 2026): every order made here is placed under it.
			wholeRupees: true,
			paymentStatus: 'unpaid',
			placedWith,
			openedAt: method === 'keepOpen' ? at : null,
			closedAt: null,
			eInvoice: null,
			eWayBill: null,
			packTicks: [],
			parcelState: null,
			history: [
				historyEntry(actor, at, 'created', {
					comment: input.comment,
					detail: {
						method,
						items: linesSummary(lines),
						...(built.held ? { heldFrom: built.held.order.orderNumber } : {}),
					},
				}),
			],
			revision: 0,
			...(orderedOn ? { orderedOn } : {}),
			createdAt,
			updatedAt: at,
		};
		// On account: a person is refused above (notABusiness), and build() refuses a business without its customer terms.
		const onAccount =
			input.payment.method === 'onAccount'
				? {
						business: (built.buyer as Extract<Built['buyer'], { kind: 'business' }>).business,
						dueOn: onAccountDueDate(
							orderDay,
							(
								(built.buyer as Extract<Built['buyer'], { kind: 'business' }>).business.roles
									.customer as NonNullable<Business['roles']['customer']>
							).creditDays,
						),
						overrideReason: input.payment.creditOverrideReason,
					}
				: null;
		const { businessAccounts } = await this.settings.get();
		for (let attempt = 0; ; attempt += 1) {
			try {
				const placed = await this.transactions.withTransaction(async (context) => {
					// R1-28: the limit is asked again in the account's turn, so two orders at once never both pass on it.
					const limit =
						onAccount && quote.credit
							? await this.accountHold?.creditInTurn(
									onAccount.business.id,
									quote.credit.thisOrderINR,
									businessAccounts,
									context,
								)
							: null;
					if (limit?.refusal && !(limit.refusal === 'overLimit' && this.overrideAllowed(input, rights)))
						throw new ConflictException(
							codedRefusal('method_off', 'That payment method cannot be used here', 'payment', {
								reason: limit.refusal,
							}),
						);
					const orderNumber = await this.numbers.orderNumber(context, now, orderDay);
					let order: Order = { ...base, id: `ord_${randomUUID()}`, orderNumber };
					order = await this.stock.route(order, context, istDay(now));
					// Part 7 (§8, 8.3): kept at the location it ships from, only while that location holds them free.
					await this.stock.reserve(order, order.lines, actor.id, context, at, { guardLocation: true });
					const payments: OrderPayment[] = [];
					if (typed) {
						const collector = typed.method === 'cashOnDelivery' ? (typed.collector ?? 'staff') : null;
						// A-65: cash already in our staff's hands counts toward the limit on cash from one person.
						if (typed.received && collector === 'staff')
							await this.cashReceipts?.refuseOver(
								{
									day: typed.receivedOn,
									buyer: cashBuyerOf(order),
									cashINR: typed.amountINR,
									orders: [{ orderId: order.id, cashINR: typed.amountINR }],
								},
								context,
							);
						// Revision 11 (Q-b): picked where the payment was taken (never where the order ships from), as
						// Record payment does; checked again by Payment methods.
						const place = this.paymentMethods
							? await this.paymentMethods.placeOf(actor.id, typed.placeLocationId)
							: null;
						const methods = typed.methodId ? this.paymentMethods : null;
						const picked = methods
							? {
									methods,
									pick: await methods.resolve(
										'recordPayment',
										place?.locationId ?? undefined,
										typed.method,
										typed.methodId,
										typed.instrumentId,
									),
								}
							: null;
						const pick = picked?.pick;
						if (picked)
							await picked.methods.markUsed([picked.pick.methodId, picked.pick.instrumentId], context);
						const paymentId = `pay_${randomUUID()}`;
						const payment: OrderPayment = {
							id: paymentId,
							orderId: order.id,
							method: typed.method,
							state: typed.received ? 'received' : 'pending',
							amountINR: typed.amountINR,
							currency: 'INR',
							amount: typed.amountINR,
							reference: typed.reference,
							gateway: null,
							paypal: null,
							collector,
							collectedBy: collector ? (typed.collectedBy ?? null) : null,
							receivedOn: typed.received ? typed.receivedOn : null,
							// N4: money on a new order is an advance, so a receipt voucher, counted by the GST registration of
							// the place the order ships from, else of the place the money was taken.
							receiptNumber: typed.received
								? await this.numbers.issue(
										{ money: 'order', orderId: order.id },
										{
											date: now,
											locationId: order.shipsFromLocationId ?? place?.locationId ?? null,
											holder: { kind: 'payment', id: paymentId },
											by: actor.id,
										},
										context,
									)
								: null,
							note: typed.note,
							proofMediaId: typed.proofMediaId,
							...(pick
								? {
										methodId: pick.methodId,
										instrumentId: pick.instrumentId,
										methodName: pick.methodName,
										instrumentName: pick.instrumentName,
									}
								: {}),
							...(place ? { placeLocationId: place.locationId, placeName: place.name } : {}),
							recordedBy: actor.id,
							recordedAt: at,
						};
						payments.push(payment);
					}
					// The wallet's share: a payment of its own, made with the order (a tender, never a discount).
					if (walletShare && walletLedger) {
						const walletPaymentId = `pay_${randomUUID()}`;
						payments.push(
							walletPayment({
								id: walletPaymentId,
								order,
								share: walletShare,
								// N4: which paper wallet money takes is one entry of core `MONEY_PAPERS`.
								receiptNumber: await this.numbers.issue(
									{ money: 'walletSpend' },
									{
										date: now,
										locationId: order.shipsFromLocationId ?? null,
										holder: { kind: 'payment', id: walletPaymentId },
										by: actor.id,
									},
									context,
								),
								ledgerId: walletLedger,
								receivedOn: istDay(now),
								recordedBy: actor.id,
								at,
							}),
						);
					}
					// Picture 4: the held money's share, a payment of its own (it stays in Customer advances, now for this order).
					const heldPaymentId = `pay_${randomUUID()}`;
					const heldPayment =
						built.held && built.held.takesINR > 0
							? heldMoneyPayment({
									id: heldPaymentId,
									order,
									from: built.held.order,
									amountINR: built.held.takesINR,
									// N4: which paper held money takes is one entry of core `MONEY_PAPERS`.
									receiptNumber: await this.numbers.issue(
										{ money: 'heldMoney' },
										{
											date: now,
											locationId: order.shipsFromLocationId ?? null,
											holder: { kind: 'payment', id: heldPaymentId },
											by: actor.id,
										},
										context,
									),
									receivedOn: istDay(now),
									recordedBy: actor.id,
									at,
								})
							: null;
					if (heldPayment) payments.push(heldPayment);
					const balance = orderBalance({
						lineTotalsINR: order.lines.map((line) => line.lineTotalINR),
						couponINR: quote.totals.couponINR,
						shippingINR: quote.totals.shippingINR,
						payments,
						wholeRupees: true,
					});
					const paymentStatus = derivePaymentStatus({
						balance,
						cashOnDelivery: method === 'cashOnDelivery',
						onAccount: method === 'onAccount',
						activeRequest: false,
						pendingAtBank: payments.some((payment) => payment.state === 'pending'),
					});
					const status: Order['status'] =
						method === 'keepOpen' ? 'open' : isPlaceable(paymentStatus) ? 'placed' : 'awaiting_payment';
					order = {
						...order,
						balance,
						paymentStatus,
						status,
						statusTimeline: [{ status, at }],
						// Placed at once (paid, cash on delivery or on account): the customer is sent Order
						// confirmed once it is saved. A payment link sends the gateway's own request instead.
						// The history so far is its one "created" entry, which then lists Order confirmed.
						history:
							status === 'placed'
								? order.history.map((entry) => ({
										...entry,
										// Placed is the first status of its life, hence the place.
										messages: this.notices?.plan(order, ['order_confirmed'], false, '1') ?? [],
									}))
								: order.history,
						lines: order.lines.map((line) => ({ ...line, held: keepsStock(line) })),
						onAccountDueOn: onAccount?.dueOn ?? null,
						...(built.held?.sameParcel
							? {
									sameParcelAs: {
										orderId: built.held.order.id,
										orderNumber: built.held.order.orderNumber,
									},
								}
							: {}),
					};
					const saved = await this.orders.create(order, input.idempotencyKey, context, metaOf(order));
					for (const payment of payments) {
						await this.payments.save(payment, context);
						if (payment.method === 'wallet') await this.spend(saved, payment, actor.id, now, context);
						// In a month shut for receipts the books offer their first open day, taken once the person sends it back
						// (`bookOn`). It is the typed payment's alone, and so is its day: the wallet's share and held money are of
						// today.
						const own = payment.method === typed?.method;
						await this.books?.paymentReceived(payment, saved, context, actor.id, {
							keepCustomerPayment: true,
							mayPostWhenClosed: actor.mayPostWhenClosed,
							bookOn: own ? typed.bookOn : null,
							stamp: own ? moneyStamp : null,
							party: saved.buyer?.name,
						});
					}
					await takeCouponUses(this.couponRepo, saved, context);
					// Who keyed it and when, beside the day it was given: the row is this moment's own.
					if (orderedStamp)
						await auditOrdersChange(
							this.audit,
							actor.id,
							'order.ordered_on',
							'order',
							saved.id,
							stamped({ orderNumber: saved.orderNumber }, orderedStamp),
							context,
						);
					if (built.held && heldPayment)
						await this.useHeld(built.held.order, saved, heldPayment, actor, at, context);
					// The whole order is held and what the wallet or held money paid is given to the account (R1-02); held money
					// taken off a business's account for an order paid otherwise leaves the account the same way.
					if (onAccount)
						await this.accountHold?.goesOnAccount(
							saved,
							{ dueOn: onAccount.dueOn, note: onAccount.overrideReason },
							actor.id,
							at,
							context,
						);
					else await this.accountHold?.moneyFollows(saved, actor.id, at, context);
					await this.saveNewAddresses(input, built.buyer, actor.id);
					if (saved.status === 'placed') await this.notices?.wait(saved, ['order_confirmed'], {}, context);
					return saved;
				});
				if (placed.status === 'placed') await this.notices?.send(placed, ['order_confirmed']);
				return placed;
			} catch (error) {
				if (isOrderNumberClash(error) && attempt < 4) {
					// B-24: the next try takes another number (a counting format's counter is moved past this one).
					await this.numbers.skipOrderNumber(now, orderDay);
					continue;
				}
				if (error instanceof DuplicateOrderKeyError && error.key === 'idempotencyKey') {
					const first = await this.orders.findByIdempotencyKey(input.idempotencyKey);
					if (first) return first;
				}
				// B-11: its last use went to another order between this screen's price and Place order. Nothing is saved.
				if (error instanceof CouponUsedUpError)
					throw new ConflictException(
						codedRefusal('coupon_used_up', 'That coupon has no uses left for this order', 'couponCodes', {
							// Only the coupons this order was priced with take a use.
							coupon: (
								quote.coupons.find(
									(row) => row.couponId === error.couponId,
								) as (typeof quote.coupons)[number]
							).code,
							limit: error.limit,
						}),
					);
				throw error;
			}
		}
	}

	/**
	 * Date rules: the day of an order keyed later. It posts nothing, so only the books' start, today and a closed year
	 * limit it: a locked or filed month takes it, and its invoice and its money go by days of their own.
	 */
	private async checkOrderDay(day: string, actor: Actor, now: Date): Promise<DateStamp | null> {
		if (!this.dates) return null;
		return this.dates.check('order.orderedOn', day, {
			person: actor.dates ?? null,
			now,
			path: 'orderedOn',
		});
	}

	/**
	 * Picture 4: the order whose held money a new order of the same buyer uses. Refused when nothing is held there any
	 * more, when it is another buyer's money, or for an order not in rupees (held money is rupees).
	 */
	private async heldOrder(
		orderId: string,
		buyer: Built['buyer'],
		currency: string,
	): Promise<{ order: Order; availableINR: number; waitingPieces: number }> {
		const order = await this.orders.findById(orderId);
		// A cancelled order's money went back with its cancel. What is held is the rule's figure, never a stored one.
		const availableINR = order ? await this.heldNow(order) : 0;
		if (!order || availableINR <= 0)
			throw new ConflictException(
				codedRefusal('held_money_none', 'Nothing is held on that order any more', 'heldFrom'),
			);
		const same =
			buyer.kind === 'person'
				? order.buyer?.customerId === buyer.customer.id
				: order.buyer?.businessId === buyer.business.id;
		if (!same)
			throw new ConflictException(
				codedRefusal('held_money_other_buyer', 'That money is another buyer’s', 'heldFrom'),
			);
		if (currency !== 'INR')
			throw new ConflictException(
				codedRefusal('held_money_rupees_only', 'Held money can be used on a rupee order only', 'heldFrom'),
			);
		// OS-22: pieces of that order no parcel holds yet (a new order can travel only with those).
		const progress = shipmentProgress(order.lines, (await this.shipments?.listByOrder(order.id)) ?? []);
		return { order, availableINR, waitingPieces: progress.orderItems - progress.shippedItems };
	}

	/**
	 * Picture 4: what the new order used comes off what the first order holds, in the same transaction; it is settled once
	 * nothing is left, and a remainder stays held for the buyer to decide. Someone changing the first order meanwhile stops
	 * the new one.
	 *
	 * OS-07, OS-08: what the first order still holds is read by the order money rule inside this transaction, the new
	 * order is refused if it took more than that, and the first order's summary is worked out again with it. Copied
	 * values: `usedOn` keeps the new order's number and the amount as issued on purpose; the held amount and the summary
	 * follow the rule in this same transaction.
	 */
	private async useHeld(
		first: Order,
		used: Order,
		payment: OrderPayment,
		actor: Actor,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const left = first.moneyLeft as NonNullable<Order['moneyLeft']>;
		const heldINR = await this.heldNow(first);
		if (payment.amountINR > heldINR)
			throw new ConflictException(
				codedRefusal('held_money_none', 'Nothing is held on that order any more', 'heldFrom'),
			);
		const remaining = round2(heldINR - payment.amountINR);
		const spent: Order = {
			...first,
			moneyLeft: {
				...left,
				amountINR: remaining,
				choice: remaining > 0 ? left.choice : 'different_item',
				settledAt: remaining > 0 ? null : at,
				usedOn: [
					...(left.usedOn ?? []),
					{
						orderId: used.id,
						orderNumber: used.orderNumber,
						paymentId: payment.id,
						amountINR: payment.amountINR,
						at,
					},
				],
			},
			history: [
				...first.history,
				historyEntry(actor, at, 'moneyLeft', {
					detail: { amountINR: payment.amountINR, how: 'different_item', order: used.orderNumber },
				}),
			],
		};
		// The first order's summary (what it holds, what was used elsewhere) follows in this same transaction.
		const next: Order = { ...spent, ...((await this.orderMoney?.summary(spent, new Date(at))) ?? {}) };
		await refuseStale(
			() => this.orders.update(next, first.revision, context, metaOf(next)),
			'Someone else changed the first order meanwhile',
		);
	}

	/** The wallet's share comes off the customer's balance in the order's transaction; a balance spent meanwhile stops it. */
	private async spend(
		order: Order,
		payment: OrderPayment,
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		await (this.wallet as Pick<WalletService, 'move'>)
			.move(
				{
					customerId: walletOwner(order.buyer) as string,
					kind: 'spent',
					amountINR: payment.amountINR,
					order: { id: order.id, number: order.orderNumber },
					document: { type: 'payment', id: payment.id, number: payment.receiptNumber },
					by,
				},
				now,
				context,
			)
			.catch((error: Error) => {
				if (error.message !== 'wallet_balance_short') throw error;
				throw new ConflictException(
					codedRefusal('wallet_balance_changed', 'The wallet balance changed; please check again', 'payment'),
				);
			});
	}

	/** A card without a method from Settings › Payment methods (and so without its machine) can't be taken. */
	private cardRefused(payment: { methodId?: string | null }): boolean {
		return !payment.methodId || !this.paymentMethods;
	}

	private overrideAllowed(input: AdminOrderCreate, rights: CheckoutRights): boolean {
		return input.payment.method === 'onAccount' && rights.creditOverride && !!input.payment.creditOverrideReason;
	}

	private async build(input: AdminOrderCreate, rights: CheckoutRights, now: Date): Promise<Built> {
		const settings = await this.settings.get();
		const buyer = await this.buyer(input);
		const view = await this.cart.price(input.cart, now);
		const problems = view.lines.filter((line) => line.problem && line.problem !== 'limited');
		if (problems.length) {
			throw new ConflictException(
				codedRefusal('cart_problems', 'Some lines cannot be ordered as they are', 'lines', {
					skus: namesInWords(problems.map((line) => line.sku)),
				}),
			);
		}
		if (
			!rights.belowCost &&
			view.lines.some((line) => line.zonePrice?.kind === 'priced' && line.zonePrice.belowCost)
		) {
			throw new ForbiddenException(
				codedRefusal(
					'zone_price_below_cost',
					'A zone price is below cost; someone with the cost permission must place it',
					'lines',
				),
			);
		}
		const { zone } = await this.cart.buyerZone(input.cart.buyer);
		const delivery = await this.address(input.delivery, buyer, 'delivery');
		const billing = input.billing ? await this.address(input.billing, buyer, 'billing') : delivery;
		const addressInIndia = input.indianInvoiceAddress
			? await this.addressBook.check(input.indianInvoiceAddress)
			: null;
		const shippingSettings = (await this.shippingRules.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
		const decision = decideInvoiceAddress({
			policy: shippingSettings.abroadPolicy,
			homeCountry: shippingSettings.homeCountry,
			buyerGstin: buyer.kind === 'business' ? buyer.business.gstin : null,
			billing: { ...billing, country: billing.countryCode ?? billing.country },
			delivery: { ...delivery, country: delivery.countryCode ?? delivery.country },
			givenAtCheckout: addressInIndia,
			addedByStaff: null,
		});
		if (decision.status === 'notAllowed') {
			throw new ConflictException(
				codedRefusal('delivery_not_allowed', 'The shop does not send orders there', 'delivery', {
					reason: decision.reason,
				}),
			);
		}
		// Staff add an invoice address on the order page later, never here, so a ready one is the billing or the delivery
		// address, or the address in India given at checkout.
		const invoice: Built['invoice'] =
			decision.status === 'ready'
				? {
						source:
							decision.source === 'givenAtCheckout'
								? 'addressInIndia'
								: (decision.source as 'billing' | 'delivery'),
						address: {
							...(decision.source === 'billing'
								? billing
								: decision.source === 'delivery'
									? delivery
									: { ...(addressInIndia as CheckedPostalAddress), savedAddressId: null }),
						},
						needed: false,
						addedBy: null,
						confirmedHow: null,
						at: null,
					}
				: { source: 'none', address: null, needed: true, addedBy: null, confirmedHow: null, at: null };

		// Shipping from the live rule sets; a length of fabric is one unit.
		// What goes in the parcel: a set is weighed by its pieces, a product with free items by itself and them (E09).
		const parcel = parcelUnits(view.lines.map(treeLine));
		const shippingResult = await this.shipping.tryCart({
			lines: parcel.map(({ productId, variationId, quantity }) => ({ productId, variationId, quantity })),
			delivery: {
				country: delivery.countryCode ?? delivery.country,
				state: delivery.state ?? null,
				pincode: delivery.postalCode || null,
			},
			shopper: { signedIn: true, groups: [], firstOrder: false },
		});
		const rate = { currency: view.currency, rateFromINR: 1, markupPercent: view.markupPercent };
		if (view.currency !== 'INR') {
			const sample = await this.currency.convert(0, view.currency);
			rate.rateFromINR = sample.rateFromINR;
		}
		const convert = (amountINR: number) =>
			view.currency === 'INR' ? amountINR : round2(amountINR * rate.rateFromINR * (1 + rate.markupPercent / 100));

		// Coupons (OD4): sale lines left out unless included; zone lines only when the coupon allows them.
		const facts = await this.zones.factsFor(
			view.lines.map((line, index) => ({
				productId: line.productId,
				variantId: line.variationId,
				// The cart prices one line per line asked for, in order.
				quantity: (input.cart.lines[index] as (typeof input.cart.lines)[number]).quantity,
			})),
			now,
		);
		const couponLines: CouponLine[] = view.lines.map((line, index) => {
			// One fact per priced line, in order.
			const fact = facts[index] as (typeof facts)[number];
			return {
				lineId: line.lineId,
				productId: line.productId,
				categoryPaths: fact.facts.categoryPaths,
				tagIds: fact.product.tags,
				amountINR: line.lineTotalINR,
				// On sale when a sale set the line's price, never by reading the sales a second time.
				onSale: !line.zonePrice && (line.setOnSale || !!line.sale),
				zonePriced: line.zonePrice?.kind === 'priced' && line.zonePrice.rule.tier !== 'retail',
				isSet: Boolean(line.setHeading),
			};
		});
		const codes = [...new Set(input.couponCodes.map((code) => code.toUpperCase()))];
		const definitions: CouponDefinition[] = [];
		const contexts = new Map<string, CouponContext>();
		const refusedUnknown: Array<{ code: string; refusal: string }> = [];
		const buyerKey = this.buyerKey({ buyer } as Built);
		const firstOrder =
			buyer.kind === 'person' ? (await this.orders.countPlacedByCustomer(buyer.customer.id)) === 0 : false;
		// The same check as the shop's, on the order's customer, read live; a business has no switches.
		const offers =
			buyer.kind === 'person' && this.consents ? await this.consents.offersOf(buyer.customer.id) : undefined;
		for (const code of codes) {
			const coupon = await this.couponRepo.findByCode(code);
			if (!coupon) {
				refusedUnknown.push({ code, refusal: 'unknown' });
				continue;
			}
			definitions.push(coupon);
			contexts.set(coupon.id, {
				channel: 'admin',
				now: now.toISOString(),
				buyer:
					buyer.kind === 'person'
						? { kind: 'person', customerId: buyer.customer.id, isFirstOrder: firstOrder, offers }
						: { kind: 'business', businessId: buyer.business.id },
				usesByThisBuyer: await this.couponRepo.usesBy(coupon.id, buyerKey),
				usesInAll: coupon.usedCount ?? 0,
				deliveryINR: shippingResult.amountINR ?? 0,
			});
		}
		const run = applyCoupons(definitions, couponLines, contexts);
		const applied: AppliedCoupon[] = run.applied;
		const couponByLine = new Map<string, number>();
		for (const coupon of applied) {
			for (const line of coupon.lines)
				couponByLine.set(line.lineId, round2((couponByLine.get(line.lineId) ?? 0) + line.amountINR));
		}
		const goodsINR = view.subtotalINR;
		const couponINR = round2(applied.reduce((sum, row) => sum + row.amountINR, 0));
		const deliveryOffINR = round2(applied.reduce((sum, row) => sum + row.deliveryAmountINR, 0));
		// Order to Invoice brief, picture 4: money held on another order of this buyer is used first (rupees only), and the
		// new order goes in that order's parcel unless staff untick it, so delivery isn't charged twice.
		const heldOrder = input.heldFrom ? await this.heldOrder(input.heldFrom.orderId, buyer, view.currency) : null;
		// OS-22: free delivery "in the same parcel" is the server's to give, never the screen's: only while the first
		// order still has pieces in no parcel and both orders go to the same address.
		const sameParcelOpen =
			!!heldOrder &&
			sameParcelPossible({
				waitingPieces: heldOrder.waitingPieces,
				firstDelivery: heldOrder.order.addresses?.delivery,
				newDelivery: delivery,
			});
		const sameParcel = sameParcelOpen && input.heldFrom?.sameParcel === true;
		const shippingINR = sameParcel ? 0 : round2(Math.max(0, (shippingResult.amountINR ?? 0) - deliveryOffINR));
		// The whole-rupee rule (owner, 19 Dec 2026; picture 28): what the buyer is asked to pay is a whole rupee, half
		// up; the paise show as the Round off row. Held money, like the wallet, pays whole rupees unless it covers it all.
		const { totalINR, roundOffINR } = wholeRupees(round2(goodsINR - couponINR + shippingINR));
		const heldTakesINR = heldOrder ? balanceTake(heldOrder.availableINR, totalINR) : 0;

		// Payment methods this order can't use, with the reason.
		const methodsOff: AdminCheckoutQuote['methodsOff'] = [];
		for (const method of ['paymentLink', 'upi', 'bankTransfer', 'cashOnDelivery', 'onAccount'] as const) {
			if (!settings.adminPaymentMethods[method]) methodsOff.push({ method, reason: 'switchedOff' });
		}
		// "Keep the order open" (owner, 21 Nov: a sixth payment card): only while open orders are on, and
		// only for staff who may keep orders open. Placing it otherwise is refused like any method that is off.
		if (!settings.openOrders.enabled) methodsOff.push({ method: 'keepOpen', reason: 'switchedOff' });
		else if (!rights.keepOpen) methodsOff.push({ method: 'keepOpen', reason: 'noPermission' });
		if (view.currency !== 'INR') {
			for (const method of ['upi', 'bankTransfer', 'card', 'cashOnDelivery'] as const) {
				if (settings.manualPaymentCurrency === 'homeCurrencyOnly') continue;
				methodsOff.push({ method, reason: 'foreignCurrency' });
			}
		}
		const warnings: AdminCheckoutQuote['warnings'] = [];
		if (
			warnIndiaBillingForeignCurrency(billing.countryCode ?? billing.country, view.currency) &&
			settings.warnIndiaBillingForeignCurrency
		) {
			warnings.push('indiaBillingForeignCurrency');
		}

		// The customer's wallet (owner, 29 Nov): the person's or the business's own balance (developer, 30 Nov), taken
		// off when staff leave it ticked.
		const owner = buyer.kind === 'person' ? buyer.customer.id : buyer.business.id;
		const balanceINR = this.wallet ? await this.wallet.available(owner) : 0;
		const takesINR = input.useWallet ? walletTake(balanceINR, round2(totalINR - heldTakesINR)) : 0;
		const wallet: AdminCheckoutQuote['wallet'] =
			balanceINR > 0
				? {
						balanceINR,
						takesINR,
						takes: convert(takesINR),
						inrPerUnit:
							view.currency === 'INR'
								? null
								: round2(1 / (rate.rateFromINR * (1 + rate.markupPercent / 100))),
						toPay: round2(convert(totalINR) - convert(takesINR) - convert(heldTakesINR)),
						// Wallet brief W23 is the shop's checkout; staff see a held balance on the customer's own page.
						heldINR: 0,
						holds: [],
					}
				: null;

		let credit: AdminCheckoutQuote['credit'] = null;
		if (buyer.kind === 'business') {
			// buyer() has refused a business that doesn't buy from us, so its customer terms are here.
			const customer = buyer.business.roles.customer as NonNullable<Business['roles']['customer']>;
			if (!canOrderAtAll(customer.standing)) {
				throw new ConflictException(
					codedRefusal('business_blocked', 'This business cannot order now', 'buyer'),
				);
			}
			// R1-02: only what the order leaves to pay goes on the account. Held money of an order on account is on it already.
			const heldApartINR = heldOrder && !chargedToAccount(heldOrder.order) ? heldTakesINR : 0;
			const onAccountINR = round2(totalINR - takesINR - heldApartINR);
			const outstanding = Math.max(0, await this.ledgers.balance(buyer.business.id, 'receivable'));
			const check = checkCredit({
				standing: customer.standing,
				limitINR: customer.creditLimitINR,
				outstandingINR: outstanding,
				orderINR: onAccountINR,
				businessAccounts: settings.businessAccounts,
			});
			credit = {
				limitINR: customer.creditLimitINR,
				usedINR: outstanding,
				thisOrderINR: onAccountINR,
				availableINR: check.availableINR,
				dueOn: onAccountDueDate(input.orderedOn ?? istDay(now), customer.creditDays),
			};
			if (check.refusal) methodsOff.push({ method: 'onAccount', reason: check.refusal });
		} else {
			methodsOff.push({ method: 'onAccount', reason: 'notABusiness' });
		}

		const quote: AdminCheckoutQuote = {
			wallet,
			held: heldOrder
				? {
						orderId: heldOrder.order.id,
						orderNumber: heldOrder.order.orderNumber,
						availableINR: heldOrder.availableINR,
						takesINR: heldTakesINR,
						toPayINR: round2(totalINR - heldTakesINR - takesINR),
						sameParcel,
						sameParcelPossible: sameParcelOpen,
					}
				: null,
			currency: view.currency,
			lines: view.lines,
			coupons: applied,
			couponRefusals: [...refusedUnknown, ...run.refused],
			shipping: {
				chargeINR: shippingINR,
				charge: convert(shippingINR),
				zone: shippingResult.zone,
				trace: shippingResult.groups
					.flatMap((group) => group.trace.map((entry) => JSON.stringify(entry)))
					.slice(0, 40),
				ruleSets: shippingResult.groups.flatMap((group) =>
					group.ruleSetId && group.version
						? [{ id: group.ruleSetId, version: group.version, name: group.ruleSetName ?? '' }]
						: [],
				),
				cannotShip: shippingResult.lines.flatMap((line, index) => {
					if (line.route !== 'cantShip') return [];
					// The tester answers one line per parcel unit, in order, and each unit names its cart line.
					const unit = parcel[index] as (typeof parcel)[number];
					return [
						{
							lineId: (view.lines[unit.cartIndex] as (typeof view.lines)[number]).lineId,
							reason: 'cantShip',
						},
					];
				}),
				pieces: shippingResult.lines.map((line) => ({
					lineId: line.lineId,
					units: line.units,
					discounted: line.discounted,
				})),
			},
			totals: {
				goodsINR,
				couponINR,
				shippingINR,
				totalINR,
				total: convert(totalINR),
				...(roundOffINR ? { roundOffINR } : {}),
			},
			gateway: view.currency === 'INR' ? 'ccavenue' : 'paypal',
			warnings,
			invoiceAddress: { source: invoice.source, needed: invoice.needed },
			credit,
			methodsOff,
			linkValidDays: settings.paymentLinkDays,
			linkValidHours: view.currency === 'INR' ? null : settings.foreignLinkHours,
		};
		return {
			quote,
			buyer,
			delivery,
			billing,
			lines: view.lines,
			zone: zone ? { zoneId: zone.id, code: zone.code, name: zone.name, version: zone.version } : null,
			rate,
			couponByLine,
			invoice,
			addressInIndia,
			held: heldOrder ? { order: heldOrder.order, takesINR: heldTakesINR, sameParcel } : null,
		};
	}

	private orderLines(built: LineSource, at: string, actorId: string | null): OrderLine[] {
		const convert = (amountINR: number) =>
			built.rate.currency === 'INR'
				? amountINR
				: round2(amountINR * built.rate.rateFromINR * (1 + built.rate.markupPercent / 100));
		return built.lines.flatMap((line, index) => {
			const lineTotalINR = line.lineTotalINR;
			const zoneRule =
				line.zonePrice?.kind === 'priced' && line.zonePrice.rule.tier !== 'retail' ? line.zonePrice.rule : null;
			const own = {
				lineId: line.lineId,
				productId: line.productId,
				variationId: line.variationId,
				title: { en: line.title },
				sku: line.sku,
				quantity: line.quantity,
				...adminLineConfig(line),
				imageAssetId: line.imageAssetId ?? null,
				imageUrl: line.imageUrl,
				unitPriceINR: line.unitPriceINR,
				unitPricePaid: line.unitPrice,
				lineTotalINR,
				lineTotalPaid: convert(lineTotalINR),
				pricing: {
					...saleOnLine(
						line.sale,
						line.zonePrice?.kind === 'priced' ? line.zonePrice.retailUnitPriceINR : line.unitPriceINR,
					),
					mrpUnitINR: line.mrpINR !== null && line.mrpINR > line.unitPriceINR ? line.mrpINR : null,
					zoneRule,
					// The shipping try prices the lines in cart order, so its pieces line up by position.
					discounted: discountedOf(built, index),
					addOnsZonePriced: line.addOnsZonePriced,
				},
				couponINR: built.couponByLine.get(line.lineId) ?? 0,
				categoryIds: [],
				held: false,
				addedAt: at,
				addedBy: actorId,
				role: 'product',
				parentLineId: null,
				set: null,
			} as OrderLine;
			// A set becomes its own line and its pieces, free items and extras beneath it, as at the shop (E09).
			const tree = treeLine(line);
			const children = childLines(tree, own, convert, built.couponByLine.get(line.lineId) ?? 0, at).map(
				(row) => ({
					...row,
					addedBy: actorId,
				}),
			);
			return [...setLine(own, tree), ...children];
		});
	}

	private buyerRecord(built: Built): Order['buyer'] {
		if (built.buyer.kind === 'person') {
			const customer = built.buyer.customer;
			return {
				kind: 'person',
				customerId: customer.id,
				businessId: null,
				name: customer.displayName ?? built.billing.fullName,
				email: customer.email ?? null,
				mobile: built.billing.mobile ?? null,
				gstin: null,
				businessName: null,
				taxId: null,
			};
		}
		const business = built.buyer.business;
		const accounts = business.contacts.find((contact) => contact.isAccounts) ?? business.contacts[0];
		return {
			kind: 'business',
			customerId: null,
			businessId: business.id,
			name: business.legalName,
			email: accounts?.email ?? null,
			mobile: accounts?.mobile ?? built.billing.mobile ?? null,
			gstin: business.gstin,
			businessName: null,
			taxId: null,
		};
	}

	private buyerKey(built: Pick<Built, 'buyer'>): string {
		return built.buyer.kind === 'person'
			? `customer:${built.buyer.customer.id}`
			: `business:${built.buyer.business.id}`;
	}

	private async buyer(input: AdminOrderCreate): Promise<Built['buyer']> {
		const ref = input.cart.buyer;
		if (ref.kind === 'person') {
			const customer = await this.customers.findById(ref.customerId);
			if (!customer || customer.status === 'deleted') {
				throw new BadRequestException(
					codedRefusal('customer_missing', 'That customer does not exist', 'buyer'),
				);
			}
			return { kind: 'person', customer };
		}
		const business = await this.businesses.findById(ref.businessId);
		if (!business?.roles.customer) {
			throw new BadRequestException(
				codedRefusal('not_a_customer', 'This business does not buy from us', 'buyer'),
			);
		}
		return { kind: 'business', business };
	}

	/** A saved address (checked again) or a new one, saved to the customer's addresses when asked. */
	private async address(
		choice: AdminOrderAddressChoice,
		buyer: Built['buyer'],
		path: 'delivery' | 'billing',
	): Promise<OrderAddress & CheckedPostalAddress> {
		if (choice.kind === 'saved') {
			const rows: SavedAddressRow[] =
				buyer.kind === 'person'
					? (buyer.customer.addresses as unknown as SavedAddressRow[])
					: buyer.business.addresses;
			const row = rows.find((candidate) => candidate.id === choice.savedAddressId);
			if (!row)
				throw new BadRequestException(
					codedRefusal('address_missing', 'That saved address does not exist', path),
				);
			await this.addressBook.refuseNotOffered(row);
			return { ...(row as unknown as CheckedPostalAddress), savedAddressId: row.id };
		}
		const checked = await this.addressBook.check(choice.address);
		return { ...checked, savedAddressId: null };
	}

	/**
	 * "Save to the customer's addresses" (ad07) saves in the step that makes the order, never while the
	 * checkout is only being priced (a quote runs on every change). The order keeps its own copy as issued on purpose:
	 * the customer's saved address may change afterwards.
	 */
	private async saveNewAddresses(input: AdminOrderCreate, buyer: Built['buyer'], staff: string): Promise<void> {
		if (buyer.kind !== 'person') return;
		for (const choice of [input.delivery, input.billing]) {
			if (choice?.kind !== 'new' || !choice.saveAs) continue;
			await this.addressBook.add(
				buyer.customer.id,
				{ ...choice.address, label: choice.saveAs, isDefault: false },
				staff,
			);
		}
	}
}

/** A staff cart line as the order tree reads it. */
function treeLine(line: AdminCartLine): TreeLine {
	return {
		id: line.lineId,
		productId: line.productId,
		variationId: line.variationId,
		quantity: line.quantity,
		soldBy: line.soldBy,
		unitPriceINR: line.unitPriceINR,
		sale: line.sale,
		mrpINR: line.mrpINR,
		setHeading: line.setHeading,
		children: line.children,
	};
}

/** Whether a cart line counts as discounted for shipping: any of its parcel units does. */
function discountedOf(built: LineSource, cartIndex: number): boolean {
	const units = parcelUnits(built.lines.map(treeLine));
	return units.some((unit, index) => unit.cartIndex === cartIndex && built.quote.shipping.pieces[index]?.discounted);
}
