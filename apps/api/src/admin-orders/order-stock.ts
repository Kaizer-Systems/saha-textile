import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import type { Order, OrderLine } from '@saha-textile/contracts';
import {
	compositionRefuses,
	defaultStockLocation,
	istDay,
	type CompanyRepository,
	type LocationRepository,
	routeOrder,
	StockMovementRefusedError,
	type InventoryCostLayerRepository,
	type ProductVariantRepository,
	type StockMovementPort,
	type TransactionContext,
	websiteFreeToSell,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import type { BundleStockService } from '../catalog/bundles/bundle-stock.service';
import {
	BUNDLE_STOCK,
	COMPANY_REPOSITORY,
	INVENTORY_COST_LAYER_REPOSITORY,
	LOCATION_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	STOCK_MOVEMENT,
} from '../infra/tokens';
import { OrderRoutingService } from '../routing/order-routing.service';

type Move = 'reserve' | 'release' | 'sell';

const SOURCE: Record<Move, string> = {
	reserve: 'reservation',
	release: 'reservation_released',
	sell: 'order_placed',
};

/** An order's pieces still kept: variant → location (null: kept before the business had a location) → pieces. */
type Kept = Map<string, Map<string | null, number>>;

/**
 * Where a line's pieces are let go of or sold: the places the order kept that variant, the ships-from location first,
 * then the others in a fixed order, each up to what it still keeps (taken off as it goes, so two lines of one variant
 * don't count the same pieces twice). Pieces the ledger doesn't account for (rows from before it named the order) go
 * where they always did: the ships-from location, else the default stock location.
 */
export function takeKept(
	kept: Kept,
	variantId: string,
	quantity: number,
	shipsFrom: string | null,
): { locationId: string | null; quantity: number }[] {
	const places = kept.get(variantId) ?? new Map<string | null, number>();
	const rank = (id: string | null) => (id === shipsFrom ? '0' : `1${id ?? ''}`);
	const order = [...places.keys()].sort((a, b) => rank(a).localeCompare(rank(b)));
	const parts: { locationId: string | null; quantity: number }[] = [];
	let left = quantity;
	for (const locationId of order) {
		const take = Math.min(places.get(locationId) as number, left);
		if (take <= 0) continue;
		parts.push({ locationId, quantity: take });
		places.set(locationId, (places.get(locationId) as number) - take);
		left -= take;
	}
	if (left > 0) parts.push({ locationId: shipsFrom, quantity: left });
	return parts;
}

/**
 * An order's pieces in stock (`DEC-STOCK-RESERVE`; K7, owner 2026-11-20: an admin order holds its
 * pieces from the moment it is saved, paid or not, until a line is removed or the order cancelled).
 * Kept pieces leave free-to-sell at once, so a one-of-a-kind saree can't sell in the shop meanwhile;
 * at Shipped they leave on-hand, drawn from the oldest cost layers. Made-to-order lines have no stock
 * to keep. Every move is a stock ledger row with the order number, inside the caller's transaction.
 */
@Injectable()
export class OrderStock {
	constructor(
		@Inject(STOCK_MOVEMENT) private readonly stock: StockMovementPort,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY) private readonly layers: InventoryCostLayerRepository,
		@Optional() @Inject(BUNDLE_STOCK) private readonly bundleStock: BundleStockService | null = null,
		// Named outright: a `| null` type is recorded as Object, which Nest can't resolve, so routing never ran (found
		// 25 Nov 2026 by the accounts run for each kind of business).
		@Optional() @Inject(OrderRoutingService) private readonly routing: OrderRoutingService | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration'> | null = null,
	) {}

	/**
	 * G2: a location whose GSTIN pays composition tax can't sell outside its State (s.10(2)(c)): checkout and Create
	 * order are refused before anything is kept. The shop's words name the delivery, never GST.
	 */
	private async refuseOutsideComposition(
		order: Order,
		locationId: string | null,
		day: string,
		locations: Awaited<ReturnType<Pick<LocationRepository, 'list'>['list']>>,
	): Promise<void> {
		const delivery = order.addresses?.delivery;
		if (!this.company || !locationId || !delivery) return;
		const location = locations.find((l) => l.id === locationId);
		if (!location?.gstRegistrationId) return;
		const registration = await this.company.getRegistration(location.gstRegistrationId);
		if (!registration) return;
		const abroad = !!delivery.country && !['IN', 'India'].includes(delivery.country);
		const placeOfSupply = abroad ? '96' : (delivery.gstStateCode ?? registration.stateCode);
		if (compositionRefuses(registration, day, placeOfSupply))
			throw new ConflictException(
				codedRefusal(
					'delivery_outside_state',
					'We can deliver this order only within our own State',
					'delivery',
				),
			);
	}

	/**
	 * Where a new order ships from (accounts brief M2, D14): with "assign by itself", the one shipping location that
	 * holds every stocked piece free (the default first when several do); otherwise null, Not assigned, for a
	 * manager. Read before the order's stock is kept, so the pieces are kept at that location.
	 */
	async route(order: Order): Promise<string | null> {
		if (!this.locations) return null;
		const locations = await this.locations.list();
		const assign = this.routing ? await this.assign(order, locations, this.routing) : null;
		await this.refuseOutsideComposition(
			order,
			assign ?? defaultStockLocation(locations),
			istDay(order.createdAt ?? new Date()),
			locations,
		);
		return assign;
	}

	/** M2: the location "assign by itself" picks for the order's stocked pieces, or null. */
	private async assign(
		order: Order,
		locations: Awaited<ReturnType<Pick<LocationRepository, 'list'>['list']>>,
		routing: OrderRoutingService,
	): Promise<string | null> {
		const settings = await routing.get();
		const lines: { variantId: string; quantity: number }[] = [];
		for (const line of order.lines) {
			if (line.madeToOrder || line.role === 'bundle') continue;
			lines.push({ variantId: await this.variantIdOf(line), quantity: line.quantity });
		}
		if (!lines.length) return null;
		return routeOrder(
			{
				lines,
				stock: await this.stock.locationStock(lines.map((line) => line.variantId)),
				shippingLocationIds: locations.filter((l) => l.active && l.warehouse && l.shipsOnline).map((l) => l.id),
				defaultLocationId: defaultStockLocation(locations),
			},
			settings,
		).assign;
	}

	/**
	 * `guardLocation` (part 7, locations brief §8, approved 7 Dec 2026): a counter sale, and an admin order with a
	 * ships-from location, keep their pieces only where that location itself holds them free, so two orders can't take
	 * the same last piece there. Without a ships-from location the default stock location keeps them, as before.
	 */
	reserve(
		order: Order,
		lines: readonly OrderLine[],
		actorId: string | null,
		context: TransactionContext,
		at: string,
		options: { guardLocation?: boolean } = {},
	) {
		return this.move('reserve', order, lines, actorId, context, at, !!options.guardLocation);
	}

	release(
		order: Order,
		lines: readonly OrderLine[],
		actorId: string | null,
		context: TransactionContext,
		at: string,
	) {
		return this.move('release', order, lines, actorId, context, at);
	}

	/**
	 * Shipped: kept pieces leave on-hand; returns each line's cost from the layers it drew on. `on` (audit V-11): the
	 * day the books date the sale by (the parcel's invoice day); left out, the India day of `at`.
	 */
	async sell(
		order: Order,
		lines: readonly OrderLine[],
		actorId: string | null,
		context: TransactionContext,
		at: string,
		on?: string,
	) {
		await this.move('sell', order, lines, actorId, context, at, false, on);
		const costs = new Map<string, number>();
		for (const line of lines) {
			if (!line.held || line.madeToOrder || line.role === 'bundle') continue;
			const variantId = await this.variantIdOf(line);
			const drawn = await this.layers
				.consumeFifo({ variantId, quantity: line.quantity, on }, context)
				.catch((error: unknown) => {
					// Fewer costed pieces than are shipping: the purchases module refuses rather than cost them at ₹0.
					if (error instanceof Error && error.message.startsWith('insufficient FIFO cost layers')) {
						throw new ConflictException(
							codedRefusal(
								'cost_layers_missing',
								`${line.sku} has stock with no recorded cost`,
								'lines',
								{
									sku: line.sku,
								},
							),
						);
					}
					throw error;
				});
			const units = drawn.reduce((sum, row) => sum + row.quantity, 0);
			if (units > 0 && line.lineId) {
				const value = drawn.reduce((sum, row) => sum + row.quantity * row.unitCostINR, 0);
				costs.set(line.lineId, Math.round((value / units) * 100) / 100);
			}
		}
		return costs;
	}

	/**
	 * The lines whose pieces are no longer free to sell on the website (a late payment, OD1). Read-only; quantities of
	 * the same variant on several lines are added up. Untracked stock and made-to-order lines are free.
	 */
	async unavailableLines(order: Order): Promise<string[]> {
		const wanted = new Map<string, { quantity: number; lineIds: string[] }>();
		for (const line of order.lines) {
			if (line.madeToOrder || line.role === 'bundle') continue;
			const variantId = await this.variantIdOf(line);
			const entry = wanted.get(variantId) ?? { quantity: 0, lineIds: [] };
			entry.quantity += line.quantity;
			entry.lineIds.push(line.lineId ?? line.sku);
			wanted.set(variantId, entry);
		}
		const out: string[] = [];
		for (const [variantId, entry] of wanted) {
			const variant = await this.variants.findById(variantId, 'admin');
			const stock = variant?.stock;
			if (!stock) {
				out.push(...entry.lineIds);
				continue;
			}
			if (!stock.tracked) continue;
			// A shop order's pieces: free on the website (brief "Locations, refunds and money from abroad" §2, decision 4).
			if (websiteFreeToSell(stock) < entry.quantity) out.push(...entry.lineIds);
		}
		return out;
	}

	private async move(
		kind: Move,
		order: Order,
		lines: readonly OrderLine[],
		actorId: string | null,
		context: TransactionContext,
		at: string,
		guardLocation = false,
		on?: string,
	): Promise<void> {
		// Bundles holding these pieces work out their stock again once the order's transaction has settled (V3).
		if (this.bundleStock && lines.length) {
			const ids = lines.map((line) => line.productId);
			setTimeout(() => void this.bundleStock?.refreshContaining(ids), 1500).unref();
		}
		// Released and sold where the order's own ledger rows kept them, never at whichever location is the default by
		// then (relayed by the droplet scaling chat, 19 Dec 2026): a cancel after the default changed must not leave the
		// old warehouse holding pieces the new one shows as reserved below nought.
		const kept = kind === 'reserve' ? null : await this.keptAt(order, context);
		const shipsFrom = order.shipsFromLocationId ?? null;
		for (const line of lines) {
			// A set's own line has no stock: its pieces, free items and extras are held one by one (brief E08).
			if (line.madeToOrder || line.role === 'bundle') continue;
			// Only pieces this order actually keeps are released or sold.
			if (kind !== 'reserve' && !line.held) continue;
			const variantId = await this.variantIdOf(line);
			const parts = kept
				? takeKept(kept, variantId, line.quantity, shipsFrom)
				: [{ locationId: shipsFrom, quantity: line.quantity }];
			for (const part of parts)
				await this.movePart(kind, order, line, variantId, part, actorId, context, at, guardLocation, on);
		}
	}

	/** What the order still keeps, per variant and location, from its own stock ledger rows. */
	private async keptAt(order: Order, context: TransactionContext): Promise<Kept> {
		const kept: Kept = new Map();
		for (const row of await this.stock.reservedFor('order', order.id, context)) {
			if (row.reserved <= 0) continue;
			const places = kept.get(row.variantId) ?? new Map<string | null, number>();
			places.set(row.locationId, row.reserved);
			kept.set(row.variantId, places);
		}
		return kept;
	}

	private async movePart(
		kind: Move,
		order: Order,
		line: OrderLine,
		variantId: string,
		part: { locationId: string | null; quantity: number },
		actorId: string | null,
		context: TransactionContext,
		at: string,
		guardLocation: boolean,
		on: string | undefined,
	): Promise<void> {
		const delta = kind === 'reserve' ? part.quantity : -part.quantity;
		try {
			await this.stock.move(
				{
					variantId,
					productId: line.productId,
					quantityDelta: kind === 'sell' ? -part.quantity : 0,
					heldDelta: 0,
					reservedDelta: delta,
					source: SOURCE[kind],
					reasonCode: null,
					note: `Order ${order.orderNumber}`,
					referenceType: 'order',
					referenceId: order.id,
					referenceNumber: order.orderNumber,
					actorUserId: actorId,
					approverUserId: null,
					at,
					on,
					// Kept at the order's ships-from location (not assigned → the default stock location); released and
					// sold where they were kept.
					locationId: part.locationId,
					// Only a shop checkout sets a hold time: letting go of it while the order still waits for
					// payment never starts Back in stock (owner, 2026-12-05).
					checkoutHoldEnded: kind === 'release' && order.status === 'awaiting_payment' && !!order.holdUntil,
					...(guardLocation && order.shipsFromLocationId ? { guardLocation: true } : {}),
				},
				context,
			);
		} catch (error) {
			if (error instanceof StockMovementRefusedError) {
				throw new ConflictException(
					codedRefusal('out_of_stock', `Not enough free stock for ${line.sku}`, 'lines', {
						sku: line.sku,
					}),
				);
			}
			throw error;
		}
	}

	/** The variant a line holds stock on (its option, or the product's base variant). */
	async variantIdOf(line: OrderLine): Promise<string> {
		if (line.variationId) return line.variationId;
		const rows = await this.variants.listForProduct(line.productId, 'admin');
		const base = rows.find((row) => row.isBaseVariant) ?? rows[0];
		if (!base) {
			throw new ConflictException(codedRefusal('variant_missing', `No stock record for ${line.sku}`, 'lines'));
		}
		return base.id;
	}
}
