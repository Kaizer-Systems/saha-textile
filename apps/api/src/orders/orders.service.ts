import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
	type AppliedPromotion,
	type Order,
	type ShopOrderPage,
	type ShopOrderView,
	type OrderLineInput,
	type OrderStatus,
	Order as OrderSchema,
} from '@saha-textile/contracts';
import {
	type CurrencyRepository,
	type GiftCardRepository,
	type OrderRepository,
	type PageQuery,
	type Paginated,
	type PaymentRequestRepository,
	type ProductRepository,
	type PromotionRepository,
	type ShipmentRepository,
	type TransactionManagerPort,
	applyDiscountINR,
	convertFromINR,
	discountAmountINR,
	roundMoney,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CartService } from '../cart/cart.service';
import { type OpenPayRequest, type OrderGiftCardMoney, shopOrderSummary, shopOrderView } from './shop-order-view';
import {
	CURRENCY_REPOSITORY,
	GIFT_CARD_REPOSITORY,
	ORDER_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	PRODUCT_REPOSITORY,
	PROMOTION_REPOSITORY,
	SHIPMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

export interface CreateOrderInput {
	cartId: string;
	currency?: string;
	gateway?: 'ccavenue' | 'paypal';
	couponCode?: string;
	principal: AuthenticatedPrincipal;
	guestToken?: string | null;
	/** The page language the order was placed from (BN-13). */
	locale?: string;
}

@Injectable()
export class OrdersService {
	constructor(
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(CURRENCY_REPOSITORY) private readonly currencies: CurrencyRepository,
		@Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly carts: CartService,
		/** OD11: the order's parcels, for the shopper's tracking. */
		@Optional()
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listByOrder'> | null = null,
		/** Q2 (delivery charges brief): the order's payment requests, for the Pay button while one is open. */
		@Optional()
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly paymentRequests: Pick<PaymentRequestRepository, 'listByOrder'> | null = null,
		/** Gift cards (7 Dec 2026): what the gift card balance paid on the order and what refunds gave back to it. */
		@Optional()
		@Inject(GIFT_CARD_REPOSITORY)
		private readonly giftCards: Pick<GiftCardRepository, 'entriesOfOrder'> | null = null,
	) {}

	/**
	 * Creates an order from a cart inside one Mongo transaction (order save + cart
	 * consumption). Ownership/adoption is enforced before any write.
	 *
	 * Idempotency keys are a Chunk G seam: without one, a client retry after a commit
	 * that lost its response can create a second order. Atomicity here prevents the
	 * worse half-state (order saved, cart still present) — it does not dedupe retries.
	 */
	async createFromCart(input: CreateOrderInput): Promise<Order> {
		const cart = await this.carts.getCartForOrder(input.cartId, {
			principal: input.principal,
			guestToken: input.guestToken,
		});
		if (cart.lines.length === 0) throw new BadRequestException('Cannot create an order from an empty cart');

		const currencyCode = (input.currency ?? cart.currency ?? 'INR').toUpperCase();
		const rateFromINR = await this.resolveRate(currencyCode);

		const lines: OrderLineInput[] = [];
		for (const cartLine of cart.lines) {
			const product = await this.products.findById(cartLine.productId);
			if (!product) throw new BadRequestException(`Product not found: ${cartLine.productId}`);

			const variation = cartLine.variationId
				? product.variations.find((v) => v.id === cartLine.variationId)
				: undefined;
			if (cartLine.variationId && !variation) {
				throw new BadRequestException(`Variation not found: ${cartLine.variationId}`);
			}

			const unitPriceINR = variation ? (variation.salePriceINR ?? variation.priceINR) : product.basePriceINR;
			const lineTotalINR = roundMoney(unitPriceINR * cartLine.quantity);

			lines.push({
				productId: product.id,
				variationId: cartLine.variationId ?? null,
				title: product.title,
				sku: variation?.sku ?? product.sku,
				quantity: cartLine.quantity,
				attributes: variation?.attributes ?? {},
				addons: cartLine.addons.map((a) => ({ code: a.code, value: a.value })),
				unitPriceINR,
				unitPricePaid: roundMoney(convertFromINR(unitPriceINR, rateFromINR)),
				lineTotalINR,
				lineTotalPaid: roundMoney(convertFromINR(lineTotalINR, rateFromINR)),
			});
		}

		const subtotalINR = roundMoney(lines.reduce((sum, l) => sum + l.lineTotalINR, 0));
		const { totalINR, promotionsApplied } = await this.applyCoupon(subtotalINR, input.couponCode);

		const order = OrderSchema.parse({
			id: `order_${randomUUID()}`,
			orderNumber: this.generateOrderNumber(),
			userId: input.principal.userId,
			currency: currencyCode,
			locale: input.locale ?? 'en',
			lines,
			subtotalINR,
			subtotalPaid: roundMoney(convertFromINR(subtotalINR, rateFromINR)),
			promotionsApplied,
			totalINR,
			totalPaid: roundMoney(convertFromINR(totalINR, rateFromINR)),
			gateway: input.gateway,
			status: 'awaiting_payment',
			statusTimeline: [{ status: 'awaiting_payment', at: new Date().toISOString() }],
		});

		return this.transactions.withTransaction(async (context) => {
			const saved = await this.orders.save(order, context);
			await this.carts.consumeCart(cart.id, context);
			return saved;
		});
	}

	async getOrder(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(`Order not found: ${id}`);
		return order;
	}

	/** A shopper's own orders, newest first, in the shape the shop shows (brief E06). */
	async shopList(userId: string, query: PageQuery): Promise<ShopOrderPage> {
		const page = await this.orders.listByUser(userId, query);
		return {
			// OD11: a shipped order's parcels, for "2 of 5 items shipped" on a split one.
			items: await Promise.all(
				page.items.map(async (order) =>
					shopOrderSummary(
						order,
						['shipped', 'out_for_delivery', 'delivered'].includes(order.status)
							? ((await this.shipments?.listByOrder(order.id)) ?? [])
							: [],
					),
				),
			),
			total: page.total,
			page: page.page,
			pageSize: page.pageSize,
		};
	}

	/** One of the shopper's own orders by its number (E05); another's is "not found", never "forbidden". */
	async shopView(userId: string, orderNumber: string): Promise<ShopOrderView> {
		// Shop addresses are lower case ("/account/order/details/st-2611-482190"); order numbers are kept upper case.
		const typed = orderNumber.trim();
		const order =
			(await this.orders.findByOrderNumber(typed)) ?? (await this.orders.findByOrderNumber(typed.toUpperCase()));
		const own = ownOrder(order, userId);
		return shopOrderView(
			own,
			(await this.shipments?.listByOrder(own.id)) ?? [],
			await this.openRequest(own),
			await this.giftCardMoney(own.id),
		);
	}

	/** The order's gift card spends (one line per payment, with its cards) and the refunds back to the balance. */
	private async giftCardMoney(orderId: string): Promise<OrderGiftCardMoney> {
		const entries = (await this.giftCards?.entriesOfOrder(orderId)) ?? [];
		const paid = new Map<string, { amountINR: number; last4s: string[] }>();
		for (const entry of entries.filter((e) => e.kind === 'spent')) {
			const key = entry.document?.id ?? orderId;
			const row = paid.get(key) ?? { amountINR: 0, last4s: [] };
			row.amountINR = Math.round((row.amountINR + Math.abs(entry.amountINR)) * 100) / 100;
			if (!row.last4s.includes(entry.last4)) row.last4s.push(entry.last4);
			paid.set(key, row);
		}
		const back = entries
			.filter((e) => e.kind === 'refund' && e.until)
			.map((e) => ({ amountINR: e.amountINR, until: e.until as string }));
		return { paid: [...paid.values()], back };
	}

	/**
	 * Q2: the payment request open now on the shopper's own order, newest first: its pay page (the link its email and SMS
	 * carry) and what it asks for. None when nothing is due, or the request has no link of ours.
	 */
	private async openRequest(order: Order): Promise<OpenPayRequest | null> {
		if (!order.balance?.dueINR) return null;
		const now = Date.now();
		const open = ((await this.paymentRequests?.listByOrder(order.id)) ?? [])
			.flatMap((request) =>
				request.status === 'active' && request.ourUrl && Date.parse(request.expiresAt) > now
					? [
							{
								url: request.ourUrl,
								amount: request.amount,
								amountINR: request.amountINR,
								currency: request.currency,
								at: request.createdAt,
							},
						]
					: [],
			)
			.sort((a, b) => b.at.localeCompare(a.at))[0];
		return open ? { url: open.url, amount: open.amount, amountINR: open.amountINR, currency: open.currency } : null;
	}

	listByUser(userId: string, query: PageQuery): Promise<Paginated<Order>> {
		return this.orders.listByUser(userId, query);
	}

	/**
	 * Advances an order's status.
	 *
	 * The repository throws a bare `Error` for an id it cannot find, which reached the client
	 * as a **500** — an operator mistyping an order reference was told the server had broken.
	 * A missing order is a 404: the caller's request was about something that is not there,
	 * which is their problem to correct rather than an incident to page somebody about.
	 *
	 * Narrow on purpose. Any OTHER repository failure still propagates as a 500, because a
	 * write that failed for a reason nobody has anticipated must not be reported as "no such
	 * order" — that would turn a genuine outage into a message telling the operator to check
	 * their typing.
	 */
	async updateStatus(id: string, status: OrderStatus, note?: string): Promise<Order> {
		try {
			return await this.orders.updateStatus(id, status, note);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Order not found')) {
				throw new NotFoundException('Order not found');
			}
			throw error;
		}
	}

	private async resolveRate(currencyCode: string): Promise<number> {
		if (currencyCode === 'INR') return 1;
		const currency = await this.currencies.findByCode(currencyCode);
		if (!currency || !currency.enabled) throw new BadRequestException(`Unsupported currency: ${currencyCode}`);
		return currency.rateFromINR;
	}

	private async applyCoupon(
		subtotalINR: number,
		couponCode?: string,
	): Promise<{ totalINR: number; promotionsApplied: AppliedPromotion[] }> {
		if (!couponCode) return { totalINR: subtotalINR, promotionsApplied: [] };

		const promo = await this.promotions.findByCouponCode(couponCode.trim().toUpperCase());
		if (!promo) throw new BadRequestException(`Invalid coupon: ${couponCode}`);
		if (subtotalINR < promo.conditions.minCartINR) {
			throw new BadRequestException(`Cart subtotal below the minimum for coupon ${couponCode}`);
		}

		const amountINR = roundMoney(discountAmountINR(subtotalINR, promo));
		const totalINR = roundMoney(applyDiscountINR(subtotalINR, promo));
		return {
			totalINR,
			promotionsApplied: [{ promotionId: promo.id, code: promo.couponCode, amountINR }],
		};
	}

	private generateOrderNumber(): string {
		const now = new Date();
		const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
		const rand = randomUUID().slice(0, 6).toUpperCase();
		return `SAHA-TEXTILE-${stamp}-${rand}`;
	}
}

/**
 * The shopper's own order as the shop shows it; anyone else's is "not found". Kept out of the async method: V8
 * counted the else of an if-throw right after an await as never run (or less than never).
 */
function ownOrder(order: Order | null, userId: string): Order {
	if (!order || order.userId !== userId) throw new NotFoundException('Order not found');
	return order;
}
