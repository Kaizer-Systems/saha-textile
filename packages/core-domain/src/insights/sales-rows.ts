import type { InsightMarket, Order, OrderLine, TaxRuleEntry } from '@saha-textile/contracts';

import { leftOutPaise } from '../orders/order-money';
import { leftOutOf } from '../orders/stock-out-notes';
import { billedUnits } from '../purchasing/purchase-entry-math';
import { hsnRateOn } from '../templates/law-values';
import { fyOf, fyQuarterOf, indiaHour, monthKey, weekdayOf, weekStart } from './periods';
import { chargesNoGst, type SaleTaxSetup } from './sale-tax';
import { continentOf, type InsightPlaceFacts, type InsightSalesPlace, type InsightShipTo, placeOf } from './places';
import { istDay } from '../days/days';

/**
 * The daily summaries behind every Insights figure: one row per
 * sold order line, carrying the day, everything a chart can group or filter by, and the summed
 * parts the number dictionary works from. Rebuilt from the order whenever it changes.
 */
export interface InsightSalesDims {
	orderId: string;
	lineId: string;
	customerId: string | null;
	customerType: 'new' | 'returning';
	productId: string;
	variantId: string | null;
	categoryId: string | null;
	categoryPath: string[];
	kindId: string | null;
	fabric: string | null;
	colour: string | null;
	occasion: string | null;
	state: string | null;
	stateName: string | null;
	city: string | null;
	postalCode: string | null;
	country: string;
	/** The order globe: the continent and the place (map State, city, postal code, position) it ships to. */
	continent: string | null;
	place: InsightSalesPlace;
	market: InsightMarket;
	channel: string;
	payment: string;
	gateway: string | null;
	currency: string;
	priceBand: string;
	saleEventId: string | null;
	coupons: string[];
	supplierId: string | null;
	/**
	 * The bill's salesman by name, as the bill keeps it (a counter bill names one; other orders none). A copy for the
	 * report builder's Salesman column, which follows its source by the queued refresh: the line is rebuilt from the
	 * order whenever the order changes, a changed salesman included. Lines written before this was kept have none
	 * until their order is next rebuilt.
	 */
	salesman?: string | null;
	/** Null for an order keyed after the day it was taken: its time isn't known, so it counts in no hour. */
	hour: number | null;
	weekday: number;
	week: string;
	month: string;
	quarter: string;
	fy: number;
}

export interface InsightSalesMetrics {
	sales: number;
	taxable: number;
	gst: number;
	coupon: number;
	saleDiscount: number;
	/** Pieces sold, as charts count them: a cut of fabric is one piece, whatever its length. */
	pieces: number;
	/** The quantity that is sent, as orders and stock keep it: pieces, or tenths of a metre. Never shown. */
	quantity: number;
	/**
	 * What was sold in the unit its price and its stock are read in: pieces, or metres of fabric. Every figure that sets
	 * sales beside stock (days left, sell-through, weeks of stock) or works out a price for one uses this.
	 */
	measured: number;
	cost: number;
	costKnown: number;
	/** The line's share of the delivery charged, GST included, and the GST inside it. */
	shipping: number;
	shippingGst: number;
	fees: number;
	markup: number;
}

export interface InsightSalesRow {
	key: string;
	date: string;
	dims: InsightSalesDims;
	metrics: InsightSalesMetrics;
}

export interface InsightRowContext {
	/** When the order was placed. */
	placedAt: Date;
	/** True when this is the customer's first paid order. */
	firstOrder: boolean;
	/** Category ids from the top of the tree down to this one. */
	categoryPath(categoryId: string): string[];
	/** Which level of the tree is a "kind" (1 = top). */
	kindLevel: number;
	product(productId: string): {
		soldBy: 'piece' | 'metre';
		categoryIds: string[];
		terms: Record<string, string>;
	} | null;
	/** The variant's chosen term per attribute code. */
	variantTerms(variantId: string): Record<string, string>;
	attributeRoles: { fabric: string | null; colour: string | null; occasion: string | null };
	supplierOf(variantId: string): string | null;
	averageCost(variantId: string): number | null;
	payment: { method: string; feesINR: number };
	/** A line's GST on its issued tax invoice, and what that invoice bills for it, tax included; null before one. */
	invoiced(lineId: string): { taxINR: number; totalINR: number } | null;
	/** Before the invoice: the shop's set-up, by which it will charge GST or none (`chargesNoGst`). */
	taxSetup: SaleTaxSetup;
	/** Before the invoice: the HSN the piece is sold under now (`hsnSoldUnder`), for a line that keeps none. */
	hsnOf(line: Pick<OrderLine, 'productId' | 'variationId'>): string | null;
	/**
	 * Owner lock (12 Dec 2026): RS-HSN-RATES as installed. A line with no invoice yet takes the rate in force on the
	 * order's day for its HSN and price (`hsnRateOn`); none known: no GST is taken out of it.
	 */
	gstRates: readonly TaxRuleEntry[];
	/** The order globe: what the postal-places reference knows about where it ships. */
	place?: (shipTo: InsightShipTo) => InsightPlaceFacts | null;
	/** The order globe: the store an order without a delivery address was sold from (a counter sale). */
	storeAddress?: (locationId: string | null) => InsightShipTo | null;
}

/**
 * Where an order ships to: its delivery address, never the billing or invoice address (owner, 2 Dec 2026);
 * without one (a counter sale), the store it was sold from.
 */
export function shipToOf(order: Order, ctx: Pick<InsightRowContext, 'storeAddress'>): InsightShipTo | null {
	const delivery = order.addresses?.delivery;
	if (!delivery) return ctx.storeAddress?.(order.shipsFromLocationId ?? null) ?? null;
	return {
		country: (delivery.countryCode ?? order.shipping?.deliveryCountry ?? 'IN').toUpperCase(),
		postalCode: delivery.postalCode || null,
		city: delivery.city || null,
		subdivisionCode: delivery.subdivisionCode ?? null,
	};
}

/**
 * `INSIGHT_PRICE_BANDS` of the contracts, repeated because core takes only types from there (gate
 * G-CORE-CONTRACTS); `insights-sales-rows.test.ts` holds the two equal. Upper bound exclusive.
 */
export const INSIGHT_PRICE_BAND_LIMITS: ReadonlyArray<{ key: string; below: number | null }> = [
	{ key: 'under_1500', below: 1500 },
	{ key: '1500_3000', below: 3000 },
	{ key: '3000_5000', below: 5000 },
	{ key: '5000_8000', below: 8000 },
	{ key: 'over_8000', below: null },
];

/** The price band a piece, or a metre of fabric, sold (or offered) at this price falls in. */
export function priceBandOf(piecePrice: number): string {
	// The last band has no upper bound, so a band is always found.
	const band = INSIGHT_PRICE_BAND_LIMITS.find((item) => item.below === null || piecePrice < item.below) as {
		key: string;
	};
	return band.key;
}

/** What a line sells for after its coupon, without the pieces a stock-out note left out (the order money rule's share). */
function lineNet(line: OrderLine): number {
	const paise = Math.round(line.lineTotalINR * 100) - Math.round(line.couponINR * 100) - leftOutPaise(line);
	return Math.max(0, paise) / 100;
}

/**
 * The GST inside what a line sold for: what its issued tax invoice charges, in proportion when the invoice also bills
 * pieces cancelled since. Before the invoice, what it will charge: none when it charges none, else the tax the line
 * keeps, else the rate it keeps or the dated rate list's (`dataRate`), else none.
 */
function gstOf(
	line: OrderLine,
	net: number,
	invoiced: ReturnType<InsightRowContext['invoiced']>,
	chargesNone: () => boolean,
	dataRate: () => number | null,
): number {
	if (invoiced) return invoiced.totalINR > 0 ? (invoiced.taxINR * net) / invoiced.totalINR : 0;
	if (chargesNone()) return 0;
	if (typeof line.tax?.taxINR === 'number') return line.tax.taxINR;
	const rate = line.tax?.ratePercent ?? dataRate() ?? 0;
	return (net * rate) / (100 + rate);
}

/** Who bought: the customer, else the signed-in user, else the business; one key across all rows. */
export function insightCustomerKey(order: Order): string | null {
	if (order.buyer?.customerId) return order.buyer.customerId;
	if (order.userId) return order.userId;
	return order.buyer?.businessId ? `business:${order.buyer.businessId}` : null;
}

const NO_PLACE: InsightSalesPlace = { state: null, city: null, postal: null, at: null, cityAt: null };

/**
 * Rows for one paid order. A set's own line holds no money (its pieces do), so it gives no row. Pieces a stock-out note
 * left out stay on their line but are never invoiced or sent, so they are no sale; a line left out whole gives no row.
 */
export function buildSalesRows(order: Order, ctx: InsightRowContext): InsightSalesRow[] {
	const lines = order.lines.filter((line) => line.role !== 'bundle' && line.quantity > leftOutOf(line));
	const nets = lines.map(lineNet);
	const orderNet = nets.reduce((total, net) => total + net, 0);
	const day = istDay(ctx.placedAt);
	const delivery = order.addresses?.delivery;
	const shipTo = shipToOf(order, ctx);
	const place = shipTo ? placeOf(shipTo, ctx.place?.(shipTo) ?? null) : NO_PLACE;
	const country = shipTo?.country ?? (order.shipping?.deliveryCountry ?? 'IN').toUpperCase();
	// A counter sale has no delivery address: its State, city and PIN are the store's. An address naming its State
	// only in words takes the code the PIN or city reference knows, so "West Bengal" and "WB" are one State (brief
	// "Dropdowns, alerts and screen polish", ins-d30); the words stay only when nothing else is known.
	const known = place.state?.replace(/^[A-Z]{2}-/, '') ?? null;
	const rawState = delivery ? (delivery.subdivisionCode ?? known ?? delivery.state ?? null) : known;
	const markupPercent = order.currency !== 'INR' ? (order.currencyRecord?.markupPercent ?? 0) : 0;
	const shippingINR = order.shipping?.chargeINR ?? 0;

	const rows = lines.map((line, index): InsightSalesRow => {
		const net = nets[index] as number;
		const share = orderNet > 0 ? net / orderNet : 1 / lines.length;
		const product = ctx.product(line.productId);
		const soldBy = product?.soldBy ?? 'piece';
		// A price, a rate band and stock are all read per piece, or per metre of fabric (a metre line's quantity, always
		// above nought, is in tenths).
		const quantity = line.quantity - leftOutOf(line);
		const measured = billedUnits(quantity, soldBy);
		const gst = gstOf(
			line,
			net,
			line.lineId ? ctx.invoiced(line.lineId) : null,
			() => chargesNoGst(order, line, day, ctx.taxSetup),
			() => hsnRateOn(ctx.gstRates, line.tax?.hsn || ctx.hsnOf(line), net / measured, day),
		);
		const categoryId = line.mainCategoryId ?? line.categoryIds[0] ?? product?.categoryIds[0] ?? null;
		const categoryPath = categoryId ? ctx.categoryPath(categoryId) : [];
		const kindId = categoryPath.length
			? (categoryPath[Math.min(ctx.kindLevel, categoryPath.length) - 1] as string)
			: null;
		const variantTerms = line.variationId ? ctx.variantTerms(line.variationId) : {};
		const termFor = (code: string | null): string | null =>
			code ? (variantTerms[code] ?? product?.terms[code] ?? null) : null;
		const knownCost = line.unitCostINR ?? null;
		const averageCost = knownCost === null && line.variationId ? ctx.averageCost(line.variationId) : null;
		const unitCost = knownCost ?? averageCost ?? 0;
		const regular = line.pricing?.regularUnitINR ?? line.unitPriceINR;
		// A sale's own price where one set it: stitching and the like added to the line are no part of the sale.
		const charged = line.pricing?.saleUnitINR ?? line.unitPriceINR;
		const lineId = line.lineId ?? String(index);

		return {
			key: `${order.id}:${lineId}`,
			date: day,
			dims: {
				orderId: order.id,
				lineId,
				customerId: insightCustomerKey(order),
				customerType: ctx.firstOrder ? 'new' : 'returning',
				productId: line.productId,
				variantId: line.variationId,
				categoryId,
				categoryPath,
				kindId,
				fabric: termFor(ctx.attributeRoles.fabric),
				colour: termFor(ctx.attributeRoles.colour),
				occasion: termFor(ctx.attributeRoles.occasion),
				state: rawState ? rawState.toUpperCase().replace(/^IN-/, '') : null,
				stateName: delivery?.state ?? null,
				city: delivery?.city ?? place.city,
				postalCode: delivery?.postalCode ?? shipTo?.postalCode ?? null,
				country,
				continent: continentOf(country),
				place,
				market: country === 'IN' ? 'india' : 'abroad',
				channel: order.channel,
				payment: ctx.payment.method,
				gateway: order.gateway ?? null,
				currency: order.currency,
				priceBand: priceBandOf(net / measured), // a line always has a quantity
				saleEventId: line.pricing?.saleEventId ?? null,
				coupons: order.coupons.map((coupon) => coupon.code),
				supplierId: line.variationId ? ctx.supplierOf(line.variationId) : null,
				salesman: order.salesman?.name ?? null,
				hour: order.orderedOn ? null : indiaHour(ctx.placedAt),
				weekday: weekdayOf(day),
				week: weekStart(day),
				month: monthKey(day),
				quarter: fyQuarterOf(day),
				fy: fyOf(day),
			},
			metrics: {
				sales: net,
				taxable: net - gst,
				gst,
				coupon: (line.couponINR * quantity) / line.quantity,
				saleDiscount: Math.max(0, regular - charged) * measured,
				pieces: soldBy === 'metre' ? 1 : quantity,
				quantity,
				measured,
				cost: unitCost * quantity,
				costKnown: knownCost === null ? 0 : 1,
				shipping: shippingINR * share,
				shippingGst: 0,
				fees: ctx.payment.feesINR * share,
				markup: (net * markupPercent) / 100,
			},
		};
	});
	// Delivery is taxed as the invoice taxes it: at the highest rate among the goods it carries.
	const rate = Math.max(0, ...rows.map(({ metrics }) => (metrics.taxable > 0 ? metrics.gst / metrics.taxable : 0)));
	for (const { metrics } of rows) metrics.shippingGst = (metrics.shipping * rate) / (1 + rate);
	return rows;
}
