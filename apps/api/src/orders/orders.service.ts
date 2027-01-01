import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Order, ShopOrderPage, ShopOrderView, TaxInvoice } from '@saha-textile/contracts';
import {
	type GiftCardRepository,
	type OrderRepository,
	type PageQuery,
	type PaymentRequestRepository,
	roundMoney,
	type ShipmentRepository,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { PayLinks } from '../admin-orders/pay-links';
import { APP_CONFIG } from '../config/app-config';
import { OrderPictures } from './order-pictures';
import { type OpenPayRequest, type OrderGiftCardMoney, shopOrderSummary, shopOrderView } from './shop-order-view';
import {
	GIFT_CARD_REPOSITORY,
	ORDER_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	SHIPMENT_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';

/**
 * The shopper's own orders, as the shop shows them (My orders and one order's page).
 *
 * The routes this service once also served are gone, on the owner's written word of 23 Dec 2026 ("Yes, remove
 * them"; audit D-12 and B-19): the old "create an order from a bag" (no address, no tax, no stock hold; checkout
 * makes orders), the old "set any status" for staff (no status rules, stock, refund or audit; the admin's own order
 * routes move an order), and the two reads beside them that nothing called. They are listed in the end-of-project
 * clean-up record.
 */
@Injectable()
export class OrdersService {
	constructor(
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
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
		/** Order to Invoice brief, pictures 6 and 10: the order's tax invoices, for the buyer to see and download. */
		@Optional()
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly taxInvoices: Pick<TaxInvoiceRepository, 'listForOrder'> | null = null,
		/** Our pay links are worked out, never stored (`PayLinks`): the open request's Pay button needs one; last. */
		@Optional()
		@Inject(APP_CONFIG)
		private readonly payLinkConfig: ConstructorParameters<typeof PayLinks>[0] | null = null,
		/** The pictures of the lines by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today' | 'todayOf'> | null = null,
	) {}

	/** A shopper's own orders, newest first, in the shape the shop shows (brief E06). */
	async shopList(userId: string, query: PageQuery): Promise<ShopOrderPage> {
		const page = await this.orders.listByUser(userId, query);
		return {
			// OD11: a shipped order's parcels, for "2 of 5 items shipped" on a split one.
			items: await Promise.all(
				((await this.pictures?.todayOf(page.items)) ?? page.items).map(async (order) =>
					shopOrderSummary(
						order,
						['shipped', 'out_for_delivery', 'delivered', 'not_delivered'].includes(order.status)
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
		const own = await this.own(userId, orderNumber);
		return shopOrderView(
			(await this.pictures?.today(own)) ?? own,
			(await this.shipments?.listByOrder(own.id)) ?? [],
			await this.openRequest(own),
			await this.giftCardMoney(own.id),
			(await this.taxInvoices?.listForOrder(own.id)) ?? [],
		);
	}

	/**
	 * The shopper's own order by its number; another's, or none, is "not found". The one ownership check of every
	 * route under `/orders/mine/:orderNumber` (the page, and a tax invoice's download).
	 */
	async own(userId: string, orderNumber: string): Promise<Order> {
		// Shop addresses are lower case ("/account/order/details/st-2611-482190"); order numbers are kept upper case.
		const typed = orderNumber.trim();
		const order =
			(await this.orders.findByOrderNumber(typed)) ?? (await this.orders.findByOrderNumber(typed.toUpperCase()));
		return ownOrder(order, userId);
	}

	/**
	 * Pictures 6 and 10: one of the tax invoices in force of the shopper's own order, to download. An invoice of
	 * another order, a cancelled one, or any invoice of someone else's order is "not found".
	 */
	async ownInvoice(userId: string, orderNumber: string, invoiceId: string): Promise<TaxInvoice> {
		const order = await this.own(userId, orderNumber);
		const invoice = ((await this.taxInvoices?.listForOrder(order.id)) ?? []).find(
			(row) => row.id === invoiceId && row.status === 'issued',
		);
		if (!invoice) throw new NotFoundException('Invoice not found');
		return invoice;
	}

	/** The order's gift card spends (one line per payment, with its cards) and the refunds back to the balance. */
	private async giftCardMoney(orderId: string): Promise<OrderGiftCardMoney> {
		const entries = (await this.giftCards?.entriesOfOrder(orderId)) ?? [];
		const paid = new Map<string, { amountINR: number; last4s: string[] }>();
		for (const entry of entries.filter((e) => e.kind === 'spent')) {
			const key = entry.document?.id ?? orderId;
			const row = paid.get(key) ?? { amountINR: 0, last4s: [] };
			row.amountINR = roundMoney(row.amountINR + Math.abs(entry.amountINR));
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
	 * carry) and what it asks for. None when nothing is due, or the request has no link of ours. The link is built
	 * again from the request's id for the order's own buyer, who is signed in here; it is never stored.
	 */
	private async openRequest(order: Order): Promise<OpenPayRequest | null> {
		if (!order.balance?.dueINR) return null;
		const now = Date.now();
		const requests = (await this.paymentRequests?.listByOrder(order.id)) ?? [];
		const links = requests.length && this.payLinkConfig ? new PayLinks(this.payLinkConfig) : null;
		const open = requests
			.flatMap((request) => {
				const url = links?.linkOf(request) ?? null;
				return request.status === 'active' && url && Date.parse(request.expiresAt) > now
					? [
							{
								url,
								amount: request.amount,
								amountINR: request.amountINR,
								currency: request.currency,
								at: request.createdAt,
							},
						]
					: [];
			})
			.sort((a, b) => b.at.localeCompare(a.at))[0];
		return open ? { url: open.url, amount: open.amount, amountINR: open.amountINR, currency: open.currency } : null;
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
