import { Inject, Injectable, Optional } from '@nestjs/common';
import type { MoneyHeldRow, Order, OrderPayment, WorklistRow } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type OrderPaymentRepository,
	placesOf,
	type TaxInvoiceRepository,
	walletOwner,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { ADMIN_ORDER_REPOSITORY, ORDER_PAYMENT_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { listReach, seeListOr } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';
import { OrderRoutingService } from '../routing/order-routing.service';

/** At most this many unsent tax invoices on credit reach the Worklist at once (the earliest due first). */
const UNSENT_ROWS = 50;
/** At most this many waiting orders reach the Worklist at once (the oldest first). */
const WAITING_ROWS = 100;

/** "2,100" or "1,850.50": rupees with Indian grouping, English digits in every language (BN rules). */
const amountWords = (rupees: number) =>
	rupees.toLocaleString('en-IN', {
		minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2,
		maximumFractionDigits: 2,
	});

/**
 * An order is in a person's reach when it goes from one of their locations (any of them, for an order split between
 * locations), or has no location yet and they have at least one. Null reach is every location; an empty one is none.
 */
const inReach = (order: Pick<Order, 'shipsFromLocationId' | 'lines'>, reach: readonly string[] | null) => {
	if (!reach) return true;
	if (!reach.length) return false;
	const places = placesOf(order);
	return !places.length || places.some((id) => reach.includes(id));
};

/** Held money as the order page's Held card tests it: above ₹0, not settled, the order not cancelled. */
export function heldOf(order: Order): NonNullable<Order['moneyLeft']> | null {
	const left = order.moneyLeft;
	return left && order.status !== 'cancelled' && !left.settledAt && left.amountINR > 0 ? left : null;
}

/** The pieces that couldn't go, from the lines' left-out records. */
function piecesOf(order: Order): MoneyHeldRow['pieces'] {
	return order.lines.flatMap((line) =>
		(line.leftOut ?? []).map((out) => ({
			title: line.title['en'] ?? Object.values(line.title)[0] ?? line.sku,
			quantity: out.quantity,
			reason: out.reason,
			comment: out.comment,
		})),
	);
}

/** How the buyer paid last (the refund icon's name), as the order page's Held card words it. */
export function viaOf(payments: readonly OrderPayment[]): string | null {
	const last = [...payments].reverse().find((payment) => payment.state === 'received');
	if (!last) return null;
	if (last.method === 'gateway') return last.gateway?.id === 'paypal' ? 'paypal' : 'inr_gateway';
	return last.method;
}

/**
 * Where held money waits (Order to Invoice brief, round 4, pictures 29-32, approved 23 Dec 2026): the customer's page and
 * a business account's page list each of their orders holding money; the Worklist gives each such order a row, and each
 * paid order still waiting for a manager to choose where it goes from. Everything is worked out from the orders at each
 * read: nothing is copied or stored, so the rows follow every change at once, on any number of API copies.
 */
@Injectable()
export class MoneyHeldService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'listMoneyHeld' | 'listWaitingForPlace'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'scope'>,
		/** Why a waiting order waits: a manager decides every order, or no one place has every piece. */
		@Optional()
		@Inject(OrderRoutingService)
		private readonly routing: Pick<OrderRoutingService, 'get'> | null = null,
		/** Tax invoices on credit that nobody has sent to their buyer (their payment reminders start with that). */
		@Optional()
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly taxInvoices: Pick<TaxInvoiceRepository, 'listOnCredit'> | null = null,
	) {}

	/** One customer's or business account's orders holding money, in the signed-in person's reach, oldest first. */
	async forOwner(ownerId: string, principal: AuthenticatedPrincipal | undefined): Promise<MoneyHeldRow[]> {
		if (!this.orders.listMoneyHeld) return [];
		// A read: the orders of every location the person may see, look-only ones included.
		const reach = seeListOr(principal, listReach(await this.locations.scope(principal)));
		const rows: MoneyHeldRow[] = [];
		for (const order of await this.orders.listMoneyHeld({ ownerId })) {
			const left = heldOf(order);
			if (!left || walletOwner(order.buyer) !== ownerId || !inReach(order, reach)) continue;
			rows.push({
				orderId: order.id,
				orderNumber: order.orderNumber,
				buyerName: order.buyer?.name ?? order.addresses?.delivery?.fullName ?? '',
				amountINR: left.amountINR,
				since: left.since,
				usedOn: (left.usedOn ?? []).map(({ orderId, orderNumber, amountINR, at }) => ({
					orderId,
					orderNumber,
					amountINR,
					at,
				})),
				pieces: piecesOf(order),
				via: viaOf(await this.payments.listByOrder(order.id)),
			});
		}
		return rows;
	}

	/**
	 * The Worklist's Orders rows (picture 32). Money held: for those who may give it back (See orders and Give money
	 * back, exactly what the give-back route asks: `POST /admin/orders/:id/money-left/refund`), orders from the
	 * locations they work at. An order waiting for a manager: for those who may choose its place (Edit orders).
	 * Nobody asked for either, so neither is under "Asked by me"; the eye opens the order.
	 */
	async worklistRows(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		const may = (code: string) => !!principal?.permissions.includes(code);
		const rows: WorklistRow[] = [];
		if (may('order.index') && may('refund.action') && this.orders.listMoneyHeld) {
			const reach = listReach(await this.locations.scope(principal));
			for (const order of await this.orders.listMoneyHeld({})) {
				const left = heldOf(order);
				if (!left || !inReach(order, reach)) continue;
				const used = left.usedOn ?? [];
				const usedINR = used.reduce((sum, u) => sum + Math.round(u.amountINR * 100), 0) / 100;
				rows.push({
					id: `money_held:${order.id}`,
					kind: 'money_held',
					needs: 'check',
					area: 'orders',
					params: {
						amount: amountWords(left.amountINR),
						name: order.buyer?.name ?? order.addresses?.delivery?.fullName ?? '',
						orderNumber: order.orderNumber,
						pieces: piecesOf(order)
							.map((p) => p.title)
							.join(', '),
						used: used.length ? amountWords(usedINR) : '',
						usedOn: used.map((u) => u.orderNumber).join(', '),
					},
					askedBy: null,
					since: left.since,
					open: { path: ['/order/details', order.id], query: { show: 'held' } },
					answerable: false,
				});
			}
		}
		if (may('order.edit') && this.orders.listWaitingForPlace) {
			const why = (await this.routing?.get())?.mode === 'manual' ? 'every_order' : 'no_one_place';
			for (const order of await this.orders.listWaitingForPlace(WAITING_ROWS))
				rows.push({
					id: `order_waiting:${order.id}`,
					kind: 'order_waiting',
					needs: 'approve',
					area: 'orders',
					params: { orderNumber: order.orderNumber, why },
					askedBy: null,
					since: order.createdAt ?? new Date(0).toISOString(),
					open: { path: ['/order/details', order.id], query: {} },
					answerable: false,
				});
		}
		// A tax invoice on credit nobody has sent, and not yet found paid: no reminder goes for it until someone presses
		// "Send tax invoice", so it is named here for those who may send it (See orders and Ask for online payment, which its route asks for), at
		// the locations they work at.
		if (may('order.index') && may('order.send') && this.taxInvoices) {
			const reach = listReach(await this.locations.scope(principal));
			for (const invoice of await this.taxInvoices.listOnCredit({
				sent: false,
				locationIds: reach,
				limit: UNSENT_ROWS,
			}))
				rows.push({
					id: `invoice_not_sent:${invoice.id}`,
					kind: 'invoice_not_sent',
					needs: 'check',
					area: 'orders',
					params: {
						invoiceNumber: invoice.number,
						orderNumber: invoice.orderNumber,
						name: invoice.buyer.name,
						dueOn: invoice.credit?.dueOn ?? '',
					},
					askedBy: null,
					since: invoice.createdAt,
					open: { path: ['/order/details', invoice.orderId], query: {} },
					answerable: false,
				});
		}
		return rows;
	}
}
