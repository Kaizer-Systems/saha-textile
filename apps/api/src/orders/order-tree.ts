import type { CartViewChild, OrderLine, PriceSale } from '@saha-textile/contracts';
import {
	type OrderChildMoney,
	billedUnits,
	childrenPaid,
	orderChildMoney,
	roundMoney,
} from '@saha-textile/core-domain';

import { saleOnLine } from './sale-on-line';

/**
 * A cart line as an order's line tree (bundle builder brief E05–E09, approved 2026-11-22), shared by the shop
 * checkout and staff orders: a set's own line holds no money, stock or tax; its pieces at their shares, their free
 * items at ₹0 and its extras carry them; a product's free items sit under the product.
 */
export interface TreeLine {
	/** The cart line's id; child lines are named `${id}~${childKey}`. */
	id: string;
	productId: string;
	variationId: string | null;
	quantity: number;
	soldBy?: 'piece' | 'metre';
	unitPriceINR: number;
	/** The running sale that set the price; for a set, the one that lowered the set itself. */
	sale?: PriceSale;
	mrpINR: number | null;
	setHeading?: 'components' | 'choose' | null;
	children?: readonly CartViewChild[];
}

/** Whether a line keeps pieces in stock: a set's own line never does (its pieces do), nor made-to-order work. */
export function keepsStock(line: OrderLine): boolean {
	return line.role !== 'bundle' && !line.madeToOrder;
}

/** What goes in the parcel, line by line, with the cart line each came from. */
export function parcelUnits(lines: readonly TreeLine[]) {
	return lines.flatMap((line, cartIndex) => {
		const per = line.soldBy === 'metre' ? 1 : Math.min(99, line.quantity);
		const own = line.setHeading
			? []
			: [{ cartIndex, productId: line.productId, variationId: line.variationId, quantity: per }];
		// Lines read before sets existed carry no children.
		const children = (line.children ?? []).map((child) => ({
			cartIndex,
			productId: child.productId,
			variationId: child.variantId,
			quantity: Math.min(99, child.quantity * per),
		}));
		return [...own, ...children];
	});
}

/**
 * A set's own line (bundle builder brief E05–E08): its name, picture and quantity, with no money of its own; the
 * set price and what its pieces cost separately ride along for the order pages' "You save", with the sale event that
 * lowered the set (a copied value, kept as sold on purpose, as `saleOnLine` says). Other lines pass as they are.
 */
export function setLine(own: OrderLine, line: TreeLine): OrderLine[] {
	if (!line.setHeading) return [own];
	return [
		{
			...own,
			role: 'bundle',
			unitPriceINR: 0,
			unitPricePaid: 0,
			lineTotalINR: 0,
			lineTotalPaid: 0,
			couponINR: 0,
			...(own.promoINR === undefined ? {} : { promoINR: 0 }),
			pricing: undefined,
			set: {
				heading: line.setHeading,
				priceINR: line.unitPriceINR,
				separatelyINR: line.mrpINR,
				...(line.sale ? { saleEventId: line.sale.eventId } : {}),
			},
		},
	];
}

/**
 * The children under a line: a set's pieces, their free items and its extras, or a product's own free items. A set's
 * coupon share, and the part of it promotional money paid on an order that used any (`promoINR`), are spread over them.
 */
export function childLines(
	line: TreeLine,
	parent: OrderLine,
	convert: (amountINR: number) => number,
	couponINR: number,
	at: string,
	promoINR?: number,
): OrderLine[] {
	if (!line.children?.length) return [];
	const idOf = (key: string) => `${line.id}~${key}`;
	const sold = line.children.map(({ role, key, quantity, soldBy, priceINR }) => ({
		role,
		key,
		quantity,
		soldBy,
		priceINR,
	}));
	const money = orderChildMoney(sold, line.quantity, line.setHeading ? couponINR : 0);
	// Its promotional part is spread as the share it belongs to.
	const promo = promoINR === undefined ? null : orderChildMoney(sold, line.quantity, line.setHeading ? promoINR : 0);
	// In the currency paid they add up to the set converted whole, as the buyer was shown it.
	const paid = childrenPaid(
		money.map((row) => row.lineTotalINR),
		convert,
	);
	return line.children.map((child, at2) => {
		// orderChildMoney returns one row per child, in order, so the row is always there.
		const row = money[at2] as OrderChildMoney;
		const { unitPriceINR, lineTotalINR } = row;
		// The cart keeps a piece's sale for one set; the line keeps it for one piece or metre, as its price.
		const units = billedUnits(row.quantity, child.soldBy ?? 'piece');
		const perUnit = (perSetINR: number) => roundMoney((perSetINR * line.quantity) / units);
		const sale = child.sale && {
			eventId: child.sale.eventId,
			regularINR: perUnit(child.sale.regularINR),
			saleINR: unitPriceINR,
		};
		return {
			lineId: idOf(child.key),
			productId: child.productId,
			variationId: child.variantId,
			title: { en: child.title },
			sku: child.sku || child.productId,
			quantity: row.quantity,
			attributes: (child.variantLabel ? { Variation: child.variantLabel } : {}) as Record<string, string>,
			addons: [],
			imageAssetId: child.image?.assetId ?? null,
			imageUrl: child.image?.roles['card']?.[0]?.url ?? null,
			unitPriceINR,
			unitPricePaid: convert(unitPriceINR),
			lineTotalINR,
			lineTotalPaid: paid[at2] as number,
			pricing: {
				...saleOnLine(sale, unitPriceINR),
				mrpUnitINR: child.mrpINR !== null && child.mrpINR > unitPriceINR ? child.mrpINR : null,
				zoneRule: null,
				discounted: false,
				addOnsZonePriced: false,
			},
			couponINR: row.couponINR,
			...(promo ? { promoINR: (promo[at2] as OrderChildMoney).couponINR } : {}),
			categoryIds: [],
			held: false,
			addedAt: at,
			addedBy: null,
			role: child.role,
			// A free item sits under the piece it comes with; everything else under the line itself.
			parentLineId: child.parentKey ? idOf(child.parentKey) : (parent.lineId ?? null),
			set: null,
		};
	});
}
