import type {
	Order,
	Shipment,
	ShopOrderLine,
	ShopOrderSummary,
	ShopOrderView,
	StockOutReason,
	TaxInvoice,
} from '@saha-textile/contracts';
import {
	inCurrencyPaid,
	invoicedPieces,
	invoicedTotalINR,
	itemsIn,
	type LineTrailRow,
	lineTrail,
	piecesOf,
	replacedByNewerOrder,
	replacedByOrders,
	roundMoney,
	shipmentProgress,
	shipmentStatusOf,
	trailOf,
} from '@saha-textile/core-domain';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** A set's line shows what its children cost together, in the currency paid (its own line holds no money). */
function setTotal(order: Order, lineId: string | undefined): number {
	return round2(
		order.lines
			.filter((row) => lineId && row.parentLineId === lineId)
			.reduce((sum, row) => sum + row.lineTotalPaid, 0),
	);
}

function titleOf(row: Order['lines'][number]): string {
	return row.title['en'] ?? Object.values(row.title)[0] ?? row.sku;
}

/**
 * Why a piece couldn't be sent, as the buyer is told (Order to Invoice brief, picture 6: "couldn't be sent: damaged").
 * Staff's five reasons become three plain ones; "other" says nothing, since its meaning is in staff's own comment,
 * which stays in the admin.
 */
const BUYER_REASON: Record<StockOutReason, 'damaged' | 'stained' | 'unavailable' | null> = {
	damaged: 'damaged',
	stained: 'stained',
	missing: 'unavailable',
	wrong_item: 'unavailable',
	other: null,
};

type ShopTrailRow = NonNullable<ShopOrderLine['trail']>[number];

/** A line's rows for the buyer, when some of its pieces couldn't be sent; none when every piece goes. */
function buyerTrail(rows: readonly LineTrailRow[]): { trail: ShopTrailRow[] } | Record<string, never> {
	if (!rows.some((row) => row.part === 'left_out')) return {};
	return {
		trail: rows.map((row) => ({
			part: row.part,
			quantity: row.quantity,
			ofOrdered: row.ofOrdered,
			total: row.totalPaid,
			reasons: [
				...new Set(row.leftOut.flatMap((piece) => BUYER_REASON[piece.reason] ?? [])),
			] as ShopTrailRow['reasons'],
		})),
	};
}

function line(order: Order, row: Order['lines'][number], trail: readonly LineTrailRow[] = []): ShopOrderLine {
	const isSet = row.role === 'bundle';
	const total = isSet ? setTotal(order, row.lineId) : row.lineTotalPaid;
	const rupees = order.currency === 'INR';
	const saved =
		isSet && rupees && row.set?.separatelyINR != null
			? round2(Math.max(0, row.set.separatelyINR * row.quantity - total))
			: null;
	return {
		lineId: row.lineId ?? row.sku,
		parentLineId: row.parentLineId,
		role: row.role,
		title: titleOf(row),
		details: [
			...Object.values(row.attributes ?? {}),
			...(row.addons ?? []).map((addon) => `${addon.label ?? addon.code}: ${addon.value}`),
		],
		quantity: row.quantity,
		...(row.soldBy ? { soldBy: row.soldBy } : {}),
		unitPrice: isSet ? round2(total / row.quantity) : row.unitPricePaid,
		lineTotal: total,
		mrp: row.role === 'free' && rupees ? (row.pricing?.mrpUnitINR ?? null) : null,
		imageUrl: row.imageUrl ?? null,
		set: isSet && row.set ? { heading: row.set.heading, saved: saved && saved > 0 ? saved : null } : null,
		...buyerTrail(trailOf(trail, row)),
	};
}

/** How many pieces these lines are; a cut of cloth is one, whatever its length. */
function piecesOn(lines: Order['lines']): number {
	return lines.reduce((sum, row) => sum + (row.soldBy === 'metre' ? 1 : row.quantity), 0);
}

/** What the list shows of one order; a split order says how many of its items have shipped (OD11). */
export function shopOrderSummary(order: Order, shipments: readonly Shipment[] = []): ShopOrderSummary {
	const progress = shipmentProgress(order.lines, shipments);
	const split = shipments.length > 1 || (shipments.length > 0 && !progress.allShipped);
	const first = order.lines.find((row) => !row.parentLineId);
	const count = (role: string) => order.lines.filter((row) => row.role === role).length;
	const newer = replacedByNewerOrder(order);
	return {
		orderNumber: order.orderNumber,
		placedAt: order.createdAt ?? null,
		status: order.status,
		currency: order.currency,
		total: order.totalPaid,
		sets: count('bundle'),
		products: order.lines.filter((row) => row.role === 'product').length,
		pieces: piecesOn(order.lines.filter((row) => row.role !== 'bundle')),
		freeItems: piecesOn(order.lines.filter((row) => row.role === 'free')),
		firstTitle: first ? (first.title['en'] ?? first.sku) : '',
		firstImageUrl: first?.imageUrl ?? null,
		thumbs: thumbs(order),
		statusAt: order.statusTimeline.findLast((event) => event.status === order.status)?.at ?? null,
		split: split ? { shipped: progress.shippedItems, total: progress.orderItems } : null,
		replacedByOrder: newer?.orderNumber ?? null,
		remadeInRupees: newer?.inRupees ?? false,
	};
}

/** One picture per line of its own (a set without its own picture shows its first piece's), at most four, no repeats. */
function thumbs(order: Order): string[] {
	const out: string[] = [];
	for (const row of order.lines.filter((line) => !line.parentLineId)) {
		const image = row.imageUrl ?? order.lines.find((line) => line.parentLineId === row.lineId)?.imageUrl ?? null;
		if (image && !out.includes(image)) out.push(image);
		if (out.length === 4) break;
	}
	return out;
}

/**
 * Why the shop cancelled the order itself (owner, 2026-11-27): not paid in time, or a payment that came in after pieces
 * had sold and went back in full (OD1), on the cancel itself or after a not-paid one. A person's reasons stay theirs.
 */
function cancelledBecause(order: Order): Pick<ShopOrderView, 'cancelReason' | 'soldTitles'> {
	if (order.status !== 'cancelled') return { cancelReason: null, soldTitles: [] };
	const cancel = order.history.findLast((entry) => entry.kind === 'status' && entry.to === 'cancelled');
	const refund =
		order.history.findLast((entry) => entry.kind === 'payment' && 'soldOutLines' in entry.detail) ??
		(cancel?.detail['reason'] === 'soldOutBeforePayment' ? cancel : undefined);
	if (refund) {
		const ids = String(refund.detail['soldOutLines'] ?? '').split(',');
		return {
			cancelReason: 'soldOutBeforePayment',
			soldTitles: order.lines.filter((row) => ids.includes(row.lineId ?? row.sku)).map(titleOf),
		};
	}
	// A payment that landed after the cancel was given back: "nothing was charged" would no longer be true.
	const givenBack = order.history.some((entry) => entry.kind === 'payment' && 'refund' in entry.detail);
	const notPaid = cancel?.detail['reason'] === 'notPaid' && !replacedByNewerOrder(order) && !givenBack;
	return { cancelReason: notPaid ? 'notPaid' : null, soldTitles: [] };
}

/**
 * SC4: what is still to pay, in the currency paid. While a link asks for all of it in that currency, it is the link's
 * own amount, priced when the link was sent (£/$ links brief, owner 1 Dec), so it matches the Pay button; otherwise
 * the order's own rate.
 */
function stillToPay(order: Order, money: (inr: number) => number, open: OpenPayRequest | null): number {
	if (!order.balance) return 0;
	const whole = open && open.currency === order.currency && open.amountINR === order.balance.dueINR;
	return whole ? open.amount : money(order.balance.dueINR);
}

/**
 * SC4: a split's extra delivery charge is kept on the parcel that left when staff split the order, and pays for the
 * next one to leave: the charge on parcel 1 reads "Extra delivery, parcel 2".
 */
function extraDeliveryOf(
	shipments: readonly Shipment[],
	money: (inr: number) => number,
): ShopOrderView['extraDelivery'] {
	return shipments.flatMap((shipment, index) =>
		shipment.extraDeliveryINR > 0 ? [{ parcel: index + 2, amount: money(shipment.extraDeliveryINR) }] : [],
	);
}

/** The payment request open now, with the rupees it asks for (kept off the shopper's view). */
export type OpenPayRequest = NonNullable<ShopOrderView['payRequest']> & { amountINR?: number };

/** One order as its shopper sees it (E05): the tree, the money, the steps so far and where it is going. */
/** What the gift card balance paid on an order and what refunds gave back to it (brief "Gift cards", 7 Dec 2026). */
export interface OrderGiftCardMoney {
	paid: { amountINR: number; last4s: string[] }[];
	back: { amountINR: number; until: string }[];
}

/**
 * Order to Invoice brief, picture 6: what the pieces that couldn't be sent came to, and where the money for them
 * went. The figures are the order's own: the order money rule's "left out" (kept on the order in the same transaction
 * as every event that moves it), `moneyLeft` for what is held and what other orders used, and the History's own
 * "given back" rows for the rest. None for an order with nothing left out, or a cancelled one (its cancel gives
 * everything back).
 */
function notSentOf(order: Order, money: (inr: number) => number): Pick<ShopOrderView, 'notSent'> {
	const leftOutINR = order.balance?.leftOutINR ?? 0;
	if (leftOutINR <= 0 || order.status === 'cancelled') return {};
	const left = order.moneyLeft ?? null;
	return {
		notSent: {
			amount: money(leftOutINR),
			held: left && !left.settledAt ? money(left.amountINR) : 0,
			replacedBy: replacedByOrders(order).map((other) => other.orderNumber),
			usedOn: (left?.usedOn ?? []).map((use) => ({
				orderNumber: use.orderNumber,
				amount: money(use.amountINR),
				at: use.at,
			})),
			givenBack: order.history.flatMap((entry) => {
				const amountINR = entry.detail['amountINR'];
				const how = entry.detail['how'];
				return entry.kind === 'moneyLeft' && how !== 'different_item' && typeof amountINR === 'number'
					? [
							{
								how: how === 'wallet' ? ('wallet' as const) : ('refund' as const),
								amount: money(amountINR),
								at: entry.at,
							},
						]
					: [];
			}),
		},
	};
}

/**
 * Pictures 6 and 10: the order's tax invoices in force for the buyer to download, oldest first, what they come to
 * together and how many of our shops they come from. None until one is issued.
 */
function invoicesOf(invoices: readonly TaxInvoice[]): Pick<ShopOrderView, 'invoices' | 'invoiceShops' | 'invoicedINR'> {
	const issued = invoices
		.filter((invoice) => invoice.status === 'issued')
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const total = invoicedTotalINR(issued);
	if (!issued.length || total === null) return {};
	return {
		invoices: issued.map((invoice) => ({
			id: invoice.id,
			number: invoice.number,
			items: [...new Set(invoice.lines.map((row) => row.title))],
			totalINR: invoice.totalINR,
		})),
		invoiceShops: new Set(issued.map((invoice) => invoice.locationId)).size,
		invoicedINR: total,
	};
}

/**
 * Picture 26: the Summary's "Round off" row, for an order in rupees placed under the whole-rupee rule: the order money
 * rule's figure, kept on the order in the same transaction as every event that moves it. None when nothing was
 * rounded, and none for an order paid in another currency (its amount was converted from the whole-rupee total, to
 * the cent).
 */
function roundOffOf(order: Order): Pick<ShopOrderView, 'roundOff'> {
	const roundOff = order.currency === 'INR' && order.wholeRupees ? (order.balance?.roundOffINR ?? 0) : 0;
	return roundOff ? { roundOff } : {};
}

/**
 * What the coupons took off, in the currency paid. Coupons are kept in rupees; in the currency paid they are what the
 * goods, delivery and gift cards came to less the total. A rupee order placed under the whole-rupee rule reads its own
 * coupon figure instead: its total also carries the round off, which is no coupon. An order without a coupon took
 * nothing off: a cent between its parts, each converted on its own, and its total, converted whole, is no coupon either.
 */
function couponOf(order: Order, parts: { goods: number; shipping: number; cards: number }): number {
	if (order.currency === 'INR' && order.wholeRupees && order.balance) return order.balance.couponINR;
	if (order.balance?.couponINR === 0) return 0;
	return round2(Math.max(0, parts.goods + parts.shipping + parts.cards - order.totalPaid));
}

export function shopOrderView(
	order: Order,
	shipments: readonly Shipment[] = [],
	payRequest: OpenPayRequest | null = null,
	giftCardMoney: OrderGiftCardMoney = { paid: [], back: [] },
	invoices: readonly TaxInvoice[] = [],
): ShopOrderView {
	const progress = shipmentProgress(order.lines, shipments);
	const delivery = order.addresses?.delivery ?? null;
	const phone = delivery?.mobile ? `+${delivery.mobile.countryCallingCode} ${delivery.mobile.number}` : null;
	const goods = round2(order.lines.reduce((sum, row) => sum + row.lineTotalPaid, 0));
	const shipping = order.shipping?.value ?? 0;
	// Gift cards bought on the order: in its total, never goods (in the currency paid, as bought).
	const cards = round2((order.giftCards ?? []).reduce((sum, card) => sum + card.amount, 0));
	const money = inCurrencyPaid(order);
	// Picture 6: a line with pieces that couldn't be sent is shown in two rows, by the rule the admin's page reads.
	const trail = lineTrail(order, invoicedPieces(invoices));
	return {
		...shopOrderSummary(order, shipments),
		lines: order.lines.map((row) => line(order, row, trail)),
		goods,
		coupon: couponOf(order, { goods, shipping, cards }),
		shipping,
		steps: order.statusTimeline.map((event) => ({ status: event.status, at: event.at })),
		delivery: delivery
			? {
					name: delivery.fullName,
					address: [delivery.line1, delivery.line2, delivery.city, delivery.state, delivery.postalCode]
						.filter((part) => part && part.trim())
						.join(', '),
					phone,
				}
			: null,
		business: order.buyer?.businessName
			? { name: order.buyer.businessName, gstin: order.buyer.gstin ?? null, taxId: order.buyer.taxId ?? null }
			: null,
		...cancelledBecause(order),
		// OD11: every parcel with its own status and tracking, and "2 of 5 items shipped".
		parcels: shipments.map((shipment) => ({
			number: shipment.number,
			status: shipmentStatusOf(shipment),
			courierName: shipment.courierName,
			trackingNumber: shipment.trackingNumber,
			trackingUrl: shipment.trackingUrl,
			shippedOn: shipment.shippedOn,
			deliveredOn: shipment.deliveredOn,
			endedOn: shipment.endedOn,
			items: itemsIn(order.lines, shipment),
			pieces: piecesOf(order.lines, shipment),
		})),
		orderItems: progress.orderItems,
		shippedItems: progress.shippedItems,
		deliveredItems: progress.deliveredItems,
		// SC4 + Q2: the extra delivery, what is paid and still to pay, and the pay page of a request open now.
		extraDelivery: extraDeliveryOf(shipments, money),
		paid: order.balance ? money(order.balance.paidINR) : null,
		stillToPay: stillToPay(order, money, payRequest),
		payRequest: payRequest
			? { url: payRequest.url, amount: payRequest.amount, currency: payRequest.currency }
			: null,
		...(order.giftCards?.length
			? {
					giftCards: order.giftCards.map((card) => ({
						designName: card.designName[order.locale ?? 'en'] || card.designName['en'] || '',
						amount: card.amount,
						recipientName: card.recipientName,
						delivery: card.delivery,
						sendAt: card.sendAt,
						refunded: !!card.refundedAt,
					})),
				}
			: {}),
		...(giftCardMoney.paid.length ? { giftCardPaid: giftCardMoney.paid } : {}),
		...(giftCardMoney.back.length ? { giftCardBack: giftCardMoney.back } : {}),
		...invoicesOf(invoices),
		...notSentOf(order, money),
		...roundOffOf(order),
	};
}
