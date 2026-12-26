import type { Order, OrderLine } from '@saha-textile/contracts';
import {
	childrenPaid,
	fromPaise,
	inOrderCurrency,
	orderTotals,
	type OrderTotals,
	StaleRevisionError,
	toPaise,
} from '@saha-textile/core-domain';

import { OrderModel } from '../models/order.model';
import { MongoAdminOrderRepository } from '../repositories/orders-build.repository';

const NAMED = 50;
/** Tries at an order somebody else saves at the same moment. */
const TRIES = 5;

/**
 * Migration 0130 (25 Dec 2026). An order kept open for a buyer who collects pieces over weeks had three faults, each
 * put right for orders from now on, and here for the orders stored before:
 *
 * - its own totals (`subtotalINR`, `subtotalPaid`, `totalINR`, `totalPaid`) stayed at what it was opened with, while
 *   every piece added or removed, and the delivery at closing, moved only its balance. The orders list, the shop's order
 *   page, the dashboard and the customer's page read those totals;
 * - in another currency, each piece added was saved with its rupee price under that currency's name;
 * - in another currency, the delivery at closing was saved in rupees.
 *
 * Each figure is worked out again from what the order itself holds: its lines and balance in rupees, which were always
 * right and do not change, at the rate and mark-up it was opened at. No amount asked, paid, due or owed back changes, and
 * no invoice, credit note, voucher or payment is read or touched: an order's own totals are no issued document, so an
 * invoiced order's are put right too.
 *
 * The totals are the balance's own, less any extra delivery charged since for a parcel sent separately, which every
 * screen shows beside them. An order closed with the right totals whose pieces were cancelled afterwards keeps them, as
 * an order placed in one go does.
 *
 * Copied values: the four totals follow the order's lines and balance from now on (core `orderTotals`), and the order's
 * Insights rows are listed for their refresh in the same write (`MongoAdminOrderRepository.update`).
 *
 * Safe to run twice, and by two runners at once: an order whose figures are right is left alone, and each is saved over
 * the revision it was read at. The answer names each order with its total before and after.
 */
export async function bringOpenedOrdersToTheirOwnFigures(): Promise<string> {
	const orders = new MongoAdminOrderRepository();
	// `openedAt` is kept beside the declared fields and strictQuery is on (the connection's setting), so the query says so
	// here, and the loop checks the order again.
	const opened = await OrderModel.find({ openedAt: { $type: 'string' } }, { _id: 1 })
		.setOptions({ strictQuery: false })
		.sort({ _id: 1 })
		.lean<{ _id: string }[]>()
		.exec();
	const right: string[] = [];
	const unread: string[] = [];
	for (const { _id } of opened)
		for (let tries = 1; ; tries += 1) {
			const order = await orders.findById(String(_id));
			if (!order?.openedAt) break;
			if (order.currency !== 'INR' && !order.currencyRecord) {
				unread.push(order.orderNumber);
				break;
			}
			const own = ownFigures(order);
			if (!own) break;
			try {
				await orders.update({ ...order, ...own }, order.revision);
				right.push(named(order, own));
				break;
			} catch (error) {
				if (!(error instanceof StaleRevisionError) || tries >= TRIES) throw error;
			}
		}
	const answer = right.length
		? `${right.length === 1 ? '1 order reads' : `${right.length} orders read`} its own figures now: ${listed(right)}`
		: 'every order that was kept open reads its own figures';
	return unread.length
		? `${answer}. In another currency with no rate of its own, left as it is, for a person to look at: ${listed(unread)}`
		: answer;
}

const listed = (names: readonly string[]): string =>
	`${names.slice(0, NAMED).join('; ')}${names.length > NAMED ? `; and ${names.length - NAMED} more` : ''}`;

const named = (order: Order, own: OrderTotals): string => {
	const rupees = `₹${order.totalINR} → ₹${own.totalINR}`;
	return order.currency === 'INR'
		? `${order.orderNumber} (${rupees})`
		: `${order.orderNumber} (${rupees}, ${order.currency} ${order.totalPaid} → ${own.totalPaid})`;
};

type OwnFigures = OrderTotals & Pick<Order, 'lines' | 'shipping'>;

/** What the order should say of itself, or null when it does. */
function ownFigures(order: Order): OwnFigures | null {
	const { balance, shipping } = order;
	if (!balance) return null;
	const convert = inOrderCurrency(order);
	const lines = linesInOwnCurrency(order.lines, convert);
	const chargeINR = shipping?.chargeINR;
	const delivery =
		shipping && chargeINR !== undefined && shipping.currency !== order.currency
			? { ...shipping, value: convert(chargeINR), currency: order.currency }
			: shipping;
	const own = { lines, shipping: delivery };
	// An extra delivery charged for a parcel sent separately is in the balance's delivery, never in the order's own.
	const extra = chargeINR === undefined ? 0 : Math.max(0, toPaise(balance.shippingINR) - toPaise(chargeINR));
	const totals = orderTotals(
		{ ...order, lines },
		{ goodsINR: balance.goodsINR, totalINR: fromPaise(toPaise(balance.totalINR) - extra) },
	);
	const cancelled = cancelledSinceClosing(order);
	const keeps = cancelled > 0 && Math.abs(toPaise(order.totalINR) - toPaise(totals.totalINR) - cancelled) < 100;
	const stale =
		!keeps &&
		(lines !== order.lines || order.totalINR !== totals.totalINR || order.subtotalINR !== totals.subtotalINR);
	if (stale) return { ...own, ...totals };
	if (lines === order.lines && delivery === shipping) return null;
	const { subtotalINR, subtotalPaid, totalINR, totalPaid } = order;
	return { ...own, subtotalINR, subtotalPaid, totalINR, totalPaid };
}

/** The lines, with those saved in rupees under another currency's name worked out at the order's own rate. */
function linesInOwnCurrency(lines: OrderLine[], convert: (amountINR: number) => number): OrderLine[] {
	const inRupees = (line: OrderLine) =>
		line.lineTotalINR > 0 &&
		line.lineTotalPaid === line.lineTotalINR &&
		line.lineTotalPaid !== convert(line.lineTotalINR);
	const wrong = lines.filter(inRupees);
	if (!wrong.length) return lines;
	const paid = new Map<OrderLine, number>();
	// A set's children together, so they add up to the set converted whole; every other line on its own.
	for (const parent of new Set(wrong.map((line) => line.parentLineId ?? null))) {
		const group = wrong.filter((line) => (line.parentLineId ?? null) === parent);
		const amounts = group.map((line) => line.lineTotalINR);
		const own = parent === null ? amounts.map(convert) : childrenPaid(amounts, convert);
		group.forEach((line, at) => paid.set(line, own[at] as number));
	}
	return lines.map((line) => {
		const lineTotalPaid = paid.get(line);
		return lineTotalPaid === undefined
			? line
			: { ...line, unitPricePaid: convert(line.unitPriceINR), lineTotalPaid };
	});
}

/** What pieces cancelled after the order was closed came to, in paise: they left its lines, never its totals. */
function cancelledSinceClosing(order: Order): number {
	return order.history
		.filter((entry) => entry.kind === 'lineRemoved' && entry.detail['waiting'] === true)
		.reduce((sum, entry) => sum + toPaise(Number(entry.detail['amountINR'] ?? 0)), 0);
}
