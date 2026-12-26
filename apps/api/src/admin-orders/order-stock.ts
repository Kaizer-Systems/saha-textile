import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import type { Location, Order, OrderLine, OrderRoutingSettings, RoutingPlan } from '@saha-textile/contracts';
import {
	compositionRefuses,
	defaultStockLocation,
	istDay,
	type CompanyRepository,
	type GeoDataPort,
	lineFrom,
	type LocationRepository,
	orderLineKey,
	placeOfSupplyCode,
	type RoutingLine,
	type RoutingResult,
	travelGroup,
	withPlan,
	roundMoney,
	routeOrder,
	StockMovementRefusedError,
	type InventoryCostLayerRepository,
	type ProductVariantRepository,
	type ShippingRuleRepository,
	type StockMovementPort,
	type TransactionContext,
	websiteFreeToSell,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import {
	COMPANY_REPOSITORY,
	GEO_DATA_PORT,
	INVENTORY_COST_LAYER_REPOSITORY,
	LOCATION_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	STOCK_MOVEMENT,
} from '../infra/tokens';
import { OrderRoutingService } from '../routing/order-routing.service';
import { homeCountryOf } from '../shipping/home-country';

type Move = 'reserve' | 'release' | 'sell';

/** What a new hold on an order's pieces is checked against beside the item's own total (`OrderStock.reserve`). */
export interface ReserveGuards {
	guardLocation?: boolean;
	guardWebsite?: boolean;
}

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
 * to keep. Every move is a stock ledger row with the order number, inside the caller's transaction, where the
 * movement port also asks for the sets holding the piece to be worked out again (`FollowedStockMovement`).
 */
@Injectable()
export class OrderStock {
	constructor(
		@Inject(STOCK_MOVEMENT) private readonly stock: StockMovementPort,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: ProductVariantRepository,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY) private readonly layers: InventoryCostLayerRepository,
		// Named outright: a `| null` type is recorded as Object, which Nest can't resolve, so routing never ran (found
		// 25 Nov 2026 by the accounts run for each kind of business).
		@Optional() @Inject(OrderRoutingService) private readonly routing: OrderRoutingService | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration'> | null = null,
		@Optional() @Inject(GEO_DATA_PORT) private readonly geo: Pick<GeoDataPort, 'pin'> | null = null,
		/** The company's own country. Not optional where the app wires it. */
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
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
		const placeOfSupply =
			placeOfSupplyCode(delivery, await homeCountryOf(this.shippingRules)) ?? registration.stateCode;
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
	 * Where a new order goes from (accounts brief M2, D14; Order to Invoice brief, approved 2026-12-22): the order with
	 * Settings › Order routing's plan applied, its main place and, when it splits into two parcels, each line's own place;
	 * Not assigned when the plan leaves it to a manager. Read before the order's stock is kept, so each piece is kept at
	 * the place it goes from. Each place it goes from is checked against composition tax.
	 *
	 * Inside a transaction, give it its `context`: the free stock is then read there, at the moment `reserve` judges it.
	 * Read outside, a sale that lands between the two sends the order to a place just emptied, and `reserve` turns the
	 * buyer away although another place has the piece.
	 *
	 * `day` is the one whose tax scheme composition tax is judged by: the order's own, or today for an order keyed after
	 * the day it was taken, whose tax invoice is made from today on.
	 */
	async route(
		order: Order,
		context?: TransactionContext,
		day = istDay(order.createdAt ?? new Date()),
	): Promise<Order> {
		if (!this.locations) return withPlan(order, null);
		const locations = await this.locations.list();
		const assign = this.routing
			? (await this.plan(order, locations, await this.routing.get(), context)).assign
			: null;
		for (const place of assign?.places ?? [defaultStockLocation(locations)])
			await this.refuseOutsideComposition(order, place, day, locations);
		return withPlan(order, assign);
	}

	/**
	 * Order to Invoice brief, picture 11: the plan `route` would apply to these lines if the order were made now, with
	 * each of its places' names. It reads only: nothing is kept and no order is changed, and the plan an order really
	 * gets is still made by `route` inside the transaction that places it. Composition tax is checked there too (it
	 * needs the delivery address, which a cart doesn't have yet).
	 */
	async planNow(
		order: Pick<Order, 'lines' | 'addresses'>,
	): Promise<{ plan: RoutingPlan | null; names: Map<string, string> }> {
		if (!this.locations || !this.routing) return { plan: null, names: new Map() };
		const locations = await this.locations.list();
		const { assign } = await this.plan(order, locations, await this.routing.get());
		return { plan: assign, names: new Map(locations.map((place) => [place.id, place.name])) };
	}

	/** The order's stocked lines as routing reads them: a key, the variant, and the group it travels with. */
	async routingLines(order: Pick<Order, 'lines'>): Promise<RoutingLine[]> {
		const lines: RoutingLine[] = [];
		for (const line of order.lines) {
			if (line.madeToOrder || line.role === 'bundle') continue;
			const group = travelGroup(order.lines, line);
			lines.push({
				key: orderLineKey(line),
				variantId: await this.variantIdOf(line),
				quantity: line.quantity,
				group: group === orderLineKey(line) ? null : group,
			});
		}
		return lines;
	}

	/**
	 * Shipping places near the buyer, nearest first: the same city, then the same district (by PIN), then the same State.
	 * After the main warehouse, these go first when several places have every piece.
	 */
	async nearOf(order: Pick<Order, 'addresses'>, locations: readonly Location[]): Promise<string[]> {
		const to = order.addresses?.delivery;
		if (!to) return [];
		const districtOf = async (pin: string | undefined) =>
			pin && this.geo ? ((await this.geo.pin(pin))?.district ?? null) : null;
		const city = (name: string | undefined) => (name ?? '').trim().toLowerCase();
		const theirs = await districtOf(to.postalCode);
		const scored: { id: string; score: number }[] = [];
		for (const place of locations) {
			const score =
				city(place.city) && city(place.city) === city(to.city)
					? 0
					: theirs && (await districtOf(place.pin)) === theirs
						? 1
						: to.gstStateCode && place.stateCode === to.gstStateCode
							? 2
							: 3;
			if (score < 3) scored.push({ id: place.id, score });
		}
		return scored.sort((a, b) => a.score - b.score).map((place) => place.id);
	}

	/** M2: what routing makes of the order's stocked pieces, from free stock at every place that ships online. */
	private async plan(
		order: Pick<Order, 'lines' | 'addresses'>,
		locations: Awaited<ReturnType<Pick<LocationRepository, 'list'>['list']>>,
		settings: Pick<OrderRoutingSettings, 'mode'>,
		context?: TransactionContext,
	): Promise<RoutingResult> {
		const lines = await this.routingLines(order);
		const shipping = locations.filter((l) => l.active && l.warehouse && l.shipsOnline);
		return routeOrder(
			{
				lines,
				stock: lines.length
					? await this.stock.locationStock(
							lines.map((line) => line.variantId),
							context,
						)
					: [],
				shippingLocationIds: shipping.map((l) => l.id),
				defaultLocationId: defaultStockLocation(locations),
				nearLocationIds: await this.nearOf(order, shipping),
			},
			settings,
		);
	}

	/**
	 * `guardLocation` (part 7, locations brief §8, approved 7 Dec 2026): a counter sale, and an admin order with a
	 * ships-from location, keep their pieces only where that location itself holds them free, so two orders can't take
	 * the same last piece there. A piece with no place yet (Not assigned: a manager decides) is kept at the default stock
	 * location, and has to be free among the pieces the website may sell, as Create order counts them.
	 *
	 * `guardWebsite`: a shop order. Every piece has to be the website's to sell as well as free at its own place, so a
	 * piece a store keeps for its counter is never sold online, and the last online piece is sold once.
	 */
	reserve(
		order: Order,
		lines: readonly OrderLine[],
		actorId: string | null,
		context: TransactionContext,
		at: string,
		options: ReserveGuards = {},
	) {
		return this.move('reserve', order, lines, actorId, context, at, options);
	}

	/**
	 * A shop order whose hold had ended keeps its pieces again (Pay pressed again, or a payment that landed late), and is
	 * answered as it goes from now. It stays where it was routed, or where a manager sent it, while those places still
	 * have its pieces. When one of them has run out, routing decides again, as for a new order: another place that ships
	 * may have them, and a paid order is not refunded for want of a piece the shop has. Refused when the website has too
	 * few in all.
	 */
	async keepAgain(order: Order, actorId: string | null, context: TransactionContext, at: string): Promise<Order> {
		const placed = (await this.placesHaveThem(order, context)) ? order : await this.route(order, context);
		await this.reserve(placed, placed.lines, actorId, context, at, { guardLocation: true, guardWebsite: true });
		return placed;
	}

	/** Whether each place the order goes from has its pieces free now; pieces with no place yet ask nothing of one. */
	private async placesHaveThem(order: Order, context: TransactionContext): Promise<boolean> {
		const wanted = new Map<string, { variantId: string; locationId: string; quantity: number }>();
		for (const line of order.lines) {
			const locationId = lineFrom(order, line);
			if (line.madeToOrder || line.role === 'bundle' || !locationId) continue;
			const variantId = await this.variantIdOf(line);
			const key = `${variantId}:${locationId}`;
			const before = wanted.get(key)?.quantity ?? 0;
			wanted.set(key, { variantId, locationId, quantity: before + line.quantity });
		}
		const rows = [...wanted.values()];
		const free = new Map(
			(rows.length
				? await this.stock.locationStock([...new Set(rows.map((row) => row.variantId))], context)
				: []
			).map((row) => [`${row.variantId}:${row.locationId}`, row.onHand - row.held - row.reserved]),
		);
		for (const [key, { variantId, quantity }] of wanted) {
			if ((free.get(key) ?? 0) >= quantity) continue;
			// Stock that isn't tracked has no limit anywhere.
			if ((await this.variants.findById(variantId, 'admin'))?.stock.tracked !== false) return false;
		}
		return true;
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
		await this.move('sell', order, lines, actorId, context, at, {}, on);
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
				costs.set(line.lineId, roundMoney(value / units));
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
		guards: ReserveGuards = {},
		on?: string,
	): Promise<void> {
		// Released and sold where the order's own ledger rows kept them, never at whichever location is the default by
		// then (relayed by the droplet scaling chat, 19 Dec 2026): a cancel after the default changed must not leave the
		// old warehouse holding pieces the new one shows as reserved below nought.
		const kept = kind === 'reserve' ? null : await this.keptAt(order, context);
		for (const line of lines) {
			// A set's own line has no stock: its pieces, free items and extras are held one by one (brief E08).
			if (line.madeToOrder || line.role === 'bundle') continue;
			// Only pieces this order actually keeps are released or sold.
			if (kind !== 'reserve' && !line.held) continue;
			const variantId = await this.variantIdOf(line);
			// Each line at its own place on an order that goes from several (Order to Invoice brief), else the order's.
			const from = lineFrom(order, line);
			const parts = kept
				? takeKept(kept, variantId, line.quantity, from)
				: [{ locationId: from, quantity: line.quantity }];
			for (const part of parts)
				await this.movePart(kind, order, line, variantId, part, actorId, context, at, guards, on);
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
		guards: ReserveGuards,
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
					// The guard is each line's own: at its place on an order that goes from several, else the order's.
					...(guards.guardLocation && part.locationId ? { guardLocation: true } : {}),
					...(guards.guardWebsite || (guards.guardLocation && !part.locationId)
						? { guardWebsite: true }
						: {}),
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
			throw new ConflictException(
				codedRefusal('variant_missing', `No stock record for ${line.sku}`, 'lines', { sku: line.sku }),
			);
		}
		return base.id;
	}
}
