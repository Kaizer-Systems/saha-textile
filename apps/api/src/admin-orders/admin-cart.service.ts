import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	gstStateName,
	RETAIL_ZONE_ID,
	type AdminCardStock,
	type AdminCartLine,
	type AdminCartView,
	type AdminCartWrite,
	type AdminOrderBuyerRef,
	type AdminProductCard,
	type AdminProductCardQuery,
	type AdminVariantChoiceQuery,
	type AdminVariantChoices,
	type CatalogProductPage,
	type Location,
	type LocationStock,
	type PriceZone,
	type ProductVariant,
	type ZoneLinePrice,
} from '@saha-textile/contracts';
import {
	cartLineTotalINR,
	defaultStockLocation,
	foreignAmountFromINR,
	priceCartLine,
	roundMoney,
	SHOP_LOW_STOCK_THRESHOLD,
	stockShowsOnWebsite,
	websiteFreeToSell,
	zoneAddOnPrice,
	type BusinessRepository,
	type LocationRepository,
	type PriceZoneRepository,
	type PricedCartLine,
	type ProductRepository,
	type ProductVariantRepository,
	type PurchaseOrderRepository,
	type StockMovementPort,
	type StockReadRepository,
	type TransactionContext,
	type TransferRepository,
	type ZoneForPricing,
} from '@saha-textile/core-domain';

import { imageOf as childImage } from '../cart/cart-lines.service';
import { CatalogPublicService } from '../catalog/catalog-public.service';
import { codedRefusal } from '../common/coded-refusal';
import { CurrencyService } from '../currency/currency.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { readEach } from '../infra/read-each';
import {
	BUSINESS_REPOSITORY,
	LOCATION_REPOSITORY,
	PRICE_ZONE_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { LocationsService } from '../locations/locations.service';
import { ZonePricingService, retailUnitINR } from '../orders-setup/zone-pricing.service';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/** The zone that prices a buyer: RETAIL for a shop customer or a business on RETAIL. */
export interface BuyerZone {
	zone: PriceZone | null;
	pricing: ZoneForPricing;
}

interface Rate {
	currency: string;
	rateFromINR: number;
	markupPercent: number;
}

/** Problems that keep a line out of the subtotal. */
const UNSELLABLE = new Set<AdminCartLine['problem']>(['unavailable', 'out_of_stock', 'noZonePrice']);

/** Free at a location: on hand less held pieces and pieces kept for orders there. */
const freeOf = (row: LocationStock | undefined): number => (row ? row.onHand - row.held - row.reserved : 0);

/** §8: a counter line's variant, when it has one (kept apart from the read, so coverage counts the check once). */
const placeVariant = (variantOf: Map<string, string>, key: string, id: string | null): void => {
	if (id) variantOf.set(key, id);
};

/** A variant's low-stock level: its own, else its product's, else the shop's (as All Stock reads it). */
const lowLevelOf = (variant: ProductVariant, productLevel: number | null | undefined): number =>
	variant.stock.lowStockThreshold ?? productLevel ?? SHOP_LOW_STOCK_THRESHOLD;

/**
 * Part 7 (locations brief §8, approved 7 Dec 2026): what a card counts. At a counter, the store's own free stock and
 * every other location's beside it; on an online order, the website's (free at the locations that ship online orders),
 * the free stock sitting at the other locations beside it, and the shipping location it would go from.
 */
export interface CardCount {
	stock: number;
	low: boolean;
	elsewhere: number;
	onTheWay: number;
	shipsFrom: string | null;
}

/**
 * The create-order screen's cart and product cards (brief oc01–oc03; owner 2026-11-20: zone cards).
 * Lines are priced exactly as the shop prices them (the same core `priceCartLine`); for a business on
 * a live zone the zone's rules then price the piece itself, and add-ons such as stitching keep their
 * listed price. The currency can be switched at any time: amounts convert at the stored rate plus the
 * PayPal markup, while payments taken by hand stay in rupees at rupee prices (K3).
 */
@Injectable()
export class AdminCartService {
	constructor(
		private readonly catalog: CatalogPublicService,
		private readonly zones: ZonePricingService,
		private readonly currency: CurrencyService,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(PRICE_ZONE_REPOSITORY) private readonly priceZones: PriceZoneRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		// Part 7 (§8): stock by location for counter cards, online cards and Stock in every location.
		@Optional()
		@Inject(STOCK_MOVEMENT)
		private readonly stockSplit: Pick<StockMovementPort, 'locationStock'> | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Optional()
		@Inject(TRANSFER_REPOSITORY)
		private readonly transfers: Pick<TransferRepository, 'onTheWayTo'> | null = null,
		@Optional()
		@Inject(PRODUCT_VARIANT_REPOSITORY)
		private readonly variants: Pick<ProductVariantRepository, 'listForProduct'> | null = null,
		@Optional()
		@Inject(STOCK_READ_REPOSITORY)
		private readonly stockRead: Pick<StockReadRepository, 'items'> | null = null,
		@Optional()
		@Inject(LocationsService)
		private readonly reach: Pick<LocationsService, 'scope'> | null = null,
		// co-hover (19 Dec 2026): the hover panel says what is still to come from suppliers.
		@Optional()
		@Inject(PURCHASE_ORDER_REPOSITORY)
		private readonly purchaseOrders: Pick<PurchaseOrderRepository, 'stillToCome'> | null = null,
	) {}

	async buyerZone(buyer: AdminOrderBuyerRef | null): Promise<BuyerZone> {
		const retail: BuyerZone = { zone: null, pricing: { retail: true, live: true, rules: [] } };
		if (!buyer || buyer.kind === 'person') return retail;
		const business = await this.businesses.findById(buyer.businessId);
		if (!business)
			throw new NotFoundException(codedRefusal('business_missing', 'That business does not exist', 'buyer'));
		const zoneId = business.roles.customer?.zoneId ?? RETAIL_ZONE_ID;
		const zone = zoneId === RETAIL_ZONE_ID ? null : await this.priceZones.findById(zoneId);
		if (!zone || zone.system) return retail;
		return { zone, pricing: { retail: false, live: zone.status === 'live', rules: zone.rules } };
	}

	/**
	 * `at`: a counter sale at that store (part 7, locations brief §8, approved 7 Dec 2026): each line counts only the
	 * store's own free stock. Left out, an online order (8.3): the website's free stock, at the locations that ship
	 * online orders, as the shop counts it. `sold`: the lines of a paper leaf, whose items may be off sale by now.
	 * `context`: the step the counter sale is a part of; the store's pieces are counted as that step sees them.
	 */
	async price(
		input: AdminCartWrite,
		now = new Date(),
		at: string | null = null,
		sold = false,
		context?: TransactionContext,
	): Promise<AdminCartView> {
		const rate = await this.rate(input.currency);
		const { pricing } = await this.buyerZone(input.buyer);
		// A counter reads every location's stock for what can be sold at all, then narrows it to the store below.
		const reads = await readEach(
			input.lines,
			(line) =>
				sold
					? this.catalog.soldRead(line.productId)
					: this.catalog.cartRead(line.productId, at ? 'everywhere' : 'website'),
			!!context,
		);
		const priced = input.lines.map((line, index) => {
			const page = reads[index]?.page ?? null;
			const result = page ? priceCartLine(page, line, sold) : null;
			const row = result?.ok ? result.line : null;
			// Only what is on sale has a page: at a counter, an item with none free at any location is out of stock, and
			// keeps its price, since a sale written on a paper leaf is entered all the same.
			const soldOut = !!at && !!row && row.available !== null && row.available <= 0;
			return { line, page, title: reads[index]?.title ?? '', row, soldOut };
		});
		if (at) await this.narrowToStore(at, priced, context);
		// A set keeps its own price method; zone prices apply to products sold on their own.
		const zoned = pricing.retail ? [] : priced.filter((entry) => entry.row && !entry.page?.bundle);
		const facts = zoned.length
			? await this.zones.factsFor(
					zoned.map(({ line, row }) => ({
						productId: line.productId,
						variantId: (row as PricedCartLine).variationId,
						quantity: (row as PricedCartLine).soldBy === 'metre' ? line.quantity / 10 : line.quantity,
					})),
					now,
				)
			: [];
		const factsByIndex = new Map(zoned.map((entry, index) => [entry, facts[index]]));
		const lines: AdminCartLine[] = priced.map((entry) => {
			const { line, page, row } = entry;
			const base = {
				lineId: `line_${randomUUID()}`,
				productId: line.productId,
				variationId: row?.variationId ?? line.variationId,
				title: entry.title,
				sku: row?.sku ?? '',
				quantity: line.quantity,
				soldBy: row?.soldBy ?? page?.soldBy ?? 'piece',
				...pictureOf(page && row ? page : null, row?.galleryIndex ?? null),
				measurements: (row?.measurements ?? []).map((field) => ({
					code: field.code,
					label: field.label,
					value: `${field.value} ${field.unit}`,
				})),
				// A set's pieces, free items and extras, or a product's free items, as the shop cart shows them (E09).
				children: page
					? (row?.children ?? []).map((child) => ({
							role: child.role,
							key: child.key,
							parentKey: child.parentKey,
							level: child.level,
							productId: child.productId,
							title: child.title,
							sku: child.sku,
							image: childImage(page, child.productId),
							variantId: child.variantId,
							variantLabel: child.variantLabel,
							quantity: child.quantity,
							...(child.soldBy ? { soldBy: child.soldBy } : {}),
							priceINR: child.priceINR,
							...(child.sale ? { sale: child.sale } : {}),
							mrpINR: child.mrpINR,
						}))
					: [],
				setHeading: page?.bundle?.heading ?? null,
				setOnSale: row?.setOnSale ?? false,
			};
			if (!row || !(row.buyable || entry.soldOut)) {
				return {
					...base,
					unitPriceINR: 0,
					unitPrice: 0,
					lineTotal: 0,
					lineTotalINR: 0,
					zonePrice: null,
					problem: 'unavailable',
					mrpINR: null,
					options: [],
					addOnsZonePriced: false,
				};
			}
			const fact = factsByIndex.get(entry);
			const zonePrice: ZoneLinePrice | null = fact ? this.zones.price(pricing, fact.facts, now).price : null;
			if (zonePrice?.kind === 'noPrice') {
				return {
					...base,
					unitPriceINR: 0,
					unitPrice: 0,
					lineTotal: 0,
					lineTotalINR: 0,
					zonePrice,
					problem: 'noZonePrice',
					mrpINR: null,
					options: [],
					addOnsZonePriced: false,
				};
			}
			// The zone prices the piece; stitching and add-ons keep their listed price unless the rule's
			// "Also apply to stitching and add-ons" is on with a % off or ₹ off (DEC-B2B-ZONES).
			const adjust = zonePrice?.kind === 'priced' ? zonePrice.addOns : null;
			const options = row.options.map((option) => ({
				...option,
				priceDeltaINR: zoneAddOnPrice(option.priceDeltaINR, adjust),
			}));
			const addOns = options.reduce((sum, option) => sum + option.priceDeltaINR, 0);
			const pieceINR = zonePrice?.kind === 'priced' ? zonePrice.unitPriceINR : row.basePriceINR;
			// The sale is named by the reading that set the price: the page's, or, for a business that pays the shop's
			// price, the zone's own. A zone rule's price is no sale price, whatever it was worked out from.
			const zoneSale = fact?.sale;
			const byShopPrice = zonePrice?.kind === 'priced' && zonePrice.rule.tier === 'retail';
			const sale = zonePrice === null ? row.sale : byShopPrice ? zoneSale : undefined;
			const effective: PricedCartLine = {
				...row,
				options,
				basePriceINR: pieceINR,
				unitPriceINR: round2(pieceINR + addOns),
			};
			const addOnsZonePriced =
				!!adjust && options.some((option, index) => option.priceDeltaINR !== row.options[index]?.priceDeltaINR);
			const lineTotalINR = round2(cartLineTotalINR(effective, line.quantity));
			const problem: AdminCartLine['problem'] =
				row.available !== null && row.available <= 0
					? 'out_of_stock'
					: row.available !== null && line.quantity > row.available
						? 'limited'
						: null;
			return {
				...base,
				unitPriceINR: effective.unitPriceINR,
				...(sale ? { sale } : {}),
				unitPrice: this.convert(effective.unitPriceINR, rate),
				lineTotal: this.convert(lineTotalINR, rate),
				lineTotalINR,
				zonePrice,
				problem,
				mrpINR: row.mrpINR,
				options: options.map((option, index) => ({
					code: option.code,
					group: option.group,
					value: option.value,
					priceINR: option.priceDeltaINR,
					// `options` is mapped one for one from the row's own options.
					listedPriceINR: (row.options[index] as PricedCartLine['options'][number]).priceDeltaINR,
				})),
				addOnsZonePriced,
			};
		});
		const counted = lines.filter((line) => !UNSELLABLE.has(line.problem));
		const subtotalINR = round2(counted.reduce((sum, line) => sum + line.lineTotalINR, 0));
		return {
			currency: rate.currency,
			markupPercent: rate.markupPercent,
			lines,
			subtotal: round2(counted.reduce((sum, line) => sum + line.lineTotal, 0)),
			subtotalINR,
		};
	}

	/**
	 * Product cards priced for the chosen buyer; a product the zone doesn't price is greyed. Part 7 (§8): with `at`, a
	 * counter's cards (that store's stock); without, an online order's (the website's stock).
	 */
	async cards(
		query: AdminProductCardQuery,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<{ items: AdminProductCard[]; total: number }> {
		const at = query.at ? await this.storeInReach(query.at, principal) : null;
		const rate = await this.rate(query.currency);
		const { pricing } = await this.buyerZone(
			query.businessId ? { kind: 'business', businessId: query.businessId } : null,
		);
		const page = await this.products.list({
			audience: 'public',
			search: query.q,
			categoryIds: query.categoryId ? [query.categoryId] : undefined,
			page: query.page,
			pageSize: query.pageSize,
		});
		const cards = new Map(
			(await this.catalog.cardsForIds(page.items.map((product) => product.id))).map((card) => [card.id, card]),
		);
		const facts = await this.zones.factsFor(
			page.items.map((product) => ({ productId: product.id, variantId: null, quantity: 1 })),
			now,
		);
		// Sets keep their own price and worked-out stock (E09): read from their page.
		const sets = new Map(
			await Promise.all(
				page.items
					.filter((product) => product.type === 'bundle')
					.map(
						async (product) =>
							[
								product.id,
								(await this.catalog.cartRead(product.id, at ? 'everywhere' : 'website'))?.page
									?.bundle ?? null,
							] as const,
					),
			),
		);
		// Part 7 (§8): the stock each card counts, for the products without variants.
		const single = page.items.flatMap((product, index) => {
			const fact = facts[index];
			return !sets.has(product.id) && fact && fact.variant.isBaseVariant !== false
				? [{ product, variant: fact.variant }]
				: [];
		});
		const counts = await this.counts(single, at);
		const items = page.items.map((product, index) => {
			const set = sets.get(product.id) ?? null;
			if (set) {
				const card = cards.get(product.id);
				return {
					productId: product.id,
					title: card?.title ?? product.title.en,
					imageUrl: card?.image?.roles['card']?.[0]?.url ?? null,
					categoryIds: product.categoryIds,
					hasVariants: false,
					soldBy: 'piece' as const,
					shortestCutTenths: null,
					stock: set.stock.setsPossible,
					retailINR: set.priceINR,
					price: this.convert(set.priceINR, rate),
					zonePrice: null,
					isBundle: true,
					setsPossible: set.stock.setsPossible,
					variantId: null,
					low: false,
					elsewhere: 0,
					onTheWay: 0,
					shipsFrom: null,
				};
			}
			const fact = facts[index];
			const card = cards.get(product.id);
			const retailINR = fact ? retailUnitINR(fact.facts) : 0;
			const zonePrice = pricing.retail || !fact ? null : this.zones.price(pricing, fact.facts, now).price;
			const priceINR = zonePrice ? (zonePrice.kind === 'priced' ? zonePrice.unitPriceINR : null) : retailINR;
			const hasVariants = (fact?.variant.isBaseVariant ?? true) === false;
			const count = fact && !hasVariants ? counts.get(fact.variant.id) : undefined;
			return {
				productId: product.id,
				title: card?.title ?? product.title.en,
				imageUrl: card?.image?.roles['card']?.[0]?.url ?? null,
				categoryIds: product.categoryIds,
				hasVariants,
				soldBy: product.soldBy,
				shortestCutTenths: product.shortestCutTenths ?? null,
				stock: count ? count.stock : fact ? Math.max(0, this.onlineFree(fact.variant)) : null,
				retailINR,
				price: priceINR === null ? null : this.convert(priceINR, rate),
				zonePrice,
				isBundle: false,
				setsPossible: null,
				variantId: fact && !hasVariants ? fact.variant.id : null,
				low: count?.low ?? false,
				elsewhere: count?.elsewhere ?? 0,
				onTheWay: count?.onTheWay ?? 0,
				shipsFrom: count?.shipsFrom ?? null,
			};
		});
		return { items, total: page.total };
	}

	/** The website's free stock of a variant (8.3: an online order counts what the shop counts). */
	private onlineFree(variant: ProductVariant): number {
		return websiteFreeToSell(variant.stock);
	}

	/** §8: a counter's store must be an active location the reader works at. */
	private async storeInReach(at: string, principal: AuthenticatedPrincipal | undefined): Promise<string> {
		const all = (await this.locations?.list()) ?? [];
		if (!all.some((l) => l.id === at && l.active && l.warehouse))
			throw new BadRequestException(codedRefusal('location_unknown', 'Pick a location that holds stock', 'at'));
		const scope = this.reach ? await this.reach.scope(principal) : null;
		if (scope && !scope.all && !scope.ids.includes(at))
			throw new ForbiddenException(codedRefusal('location_out_of_scope', 'You do not work there', 'at'));
		return at;
	}

	/** The active locations that hold stock (§8 reads only these). */
	private async stockPlaces(): Promise<Location[]> {
		return ((await this.locations?.list()) ?? []).filter((l) => l.active && l.warehouse);
	}

	/**
	 * §8: what each card counts. At a counter: free at the store, free at every other location, and what is on its way
	 * there. Online: the website's free stock, the free stock at locations that don't ship online, and the shipping
	 * location it would go from (the one with free stock, the default location first, else the one with most).
	 */
	async counts(
		items: readonly { product: { lowStockThreshold?: number | null }; variant: ProductVariant }[],
		at: string | null,
	): Promise<Map<string, CardCount>> {
		const out = new Map<string, CardCount>();
		if (!items.length || !this.stockSplit) return out;
		const ids = items.map((item) => item.variant.id);
		const [rows, places, coming] = await Promise.all([
			this.stockSplit.locationStock(ids),
			this.stockPlaces(),
			at && this.transfers ? this.transfers.onTheWayTo(at, ids) : Promise.resolve({} as Record<string, number>),
		]);
		const home = defaultStockLocation(places);
		for (const { product, variant } of items) {
			const freeAt = (id: string) =>
				freeOf(rows.find((row) => row.variantId === variant.id && row.locationId === id));
			const level = lowLevelOf(variant, product.lowStockThreshold);
			if (at) {
				const stock = Math.max(0, freeAt(at));
				const elsewhere = places
					.filter((l) => l.id !== at)
					.reduce((sum, l) => sum + Math.max(0, freeAt(l.id)), 0);
				out.set(variant.id, {
					stock,
					low: stock > 0 && stock <= level,
					elsewhere,
					onTheWay: coming[variant.id] ?? 0,
					shipsFrom: null,
				});
				continue;
			}
			const stock = Math.max(0, this.onlineFree(variant));
			const shipping = places
				.filter((l) => stockShowsOnWebsite(l) && freeAt(l.id) > 0)
				.sort((a, b) => Number(b.id === home) - Number(a.id === home) || freeAt(b.id) - freeAt(a.id));
			out.set(variant.id, {
				stock,
				low: stock > 0 && stock <= level,
				elsewhere: places
					.filter((l) => !stockShowsOnWebsite(l))
					.reduce((sum, l) => sum + Math.max(0, freeAt(l.id)), 0),
				onTheWay: 0,
				shipsFrom: stock > 0 ? (shipping[0]?.name ?? null) : null,
			});
		}
		return out;
	}

	/**
	 * §8, a counter sale: each priced line can take only what the store holds free. A product's own piece and its free
	 * items, or every piece, free item and extra of a set (whole sets only), are read at the store; made to order has
	 * no limit.
	 */
	private async narrowToStore(
		at: string,
		priced: { line: { productId: string }; page: CatalogProductPage | null; row: PricedCartLine | null }[],
		context?: TransactionContext,
	): Promise<void> {
		if (!this.stockSplit) return;
		const key = (productId: string, variantId: string | null) => `${productId}:${variantId ?? ''}`;
		const wanted = new Map<string, { productId: string; variantId: string | null }>();
		for (const { line, page, row } of priced) {
			if (!row || row.available === null) continue;
			if (!page?.bundle)
				wanted.set(key(line.productId, row.variationId), {
					productId: line.productId,
					variantId: row.variationId,
				});
			for (const child of row.children)
				wanted.set(key(child.productId, child.variantId), {
					productId: child.productId,
					variantId: child.variantId,
				});
		}
		if (!wanted.size) return;
		const variantOf = new Map<string, string>();
		for (const [k, { productId, variantId }] of wanted)
			placeVariant(variantOf, k, variantId ?? (await this.baseVariantOf(productId)));
		const rows = await this.stockSplit.locationStock([...new Set(variantOf.values())], context);
		const freeHere = (productId: string, variantId: string | null): number => {
			const id = variantOf.get(key(productId, variantId));
			return id ? Math.max(0, freeOf(rows.find((r) => r.variantId === id && r.locationId === at))) : 0;
		};
		for (const entry of priced) {
			const row = entry.row;
			if (!row || row.available === null) continue;
			const limits = row.children.map((child) =>
				Math.floor(freeHere(child.productId, child.variantId) / Math.max(1, child.quantity)),
			);
			if (!entry.page?.bundle) limits.push(freeHere(entry.line.productId, row.variationId));
			entry.row = { ...row, available: limits.length ? Math.min(...limits) : 0 };
		}
	}

	/** A product's base variant, the one its stock sits on when it has no options. */
	private async baseVariantOf(productId: string): Promise<string | null> {
		const rows = (await this.variants?.listForProduct(productId, 'admin')) ?? [];
		return (rows.find((row) => row.isBaseVariant) ?? rows[0])?.id ?? null;
	}

	/**
	 * §8 "Stock in every location" (read-only): each active location that holds stock, with each variant's free, held
	 * and in-order pieces there. `at` is the counter's store, and a request from it asks stock for that store. On an
	 * online order (Order to Invoice brief, picture 11) a request asks stock for a place that ships online orders, since
	 * only those can send the order: the main warehouse first, then the others by name, among the places the reader
	 * works at; none when the reader works at no shipping place. The header's location does not change it.
	 */
	async cardStock(
		productId: string,
		atId: string | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<AdminCardStock> {
		const at = atId ? await this.storeInReach(atId, principal) : null;
		const product = await this.products.findById(productId, 'admin');
		if (!product || product.type === 'bundle')
			throw new NotFoundException(codedRefusal('product_missing', 'That product does not exist', 'productId'));
		const all = (await this.variants?.listForProduct(productId, 'admin')) ?? [];
		const options = all.filter((row) => row.isBaseVariant === false);
		const variants = options.length ? options : all.filter((row) => row.isBaseVariant).slice(0, 1);
		const ids = variants.map((row) => row.id);
		const [facts, rows, places, scope, toCome] = await Promise.all([
			this.stockRead ? this.stockRead.items(ids) : Promise.resolve(new Map()),
			this.stockSplit ? this.stockSplit.locationStock(ids) : Promise.resolve([] as LocationStock[]),
			this.stockPlaces(),
			this.reach ? this.reach.scope(principal) : Promise.resolve(null),
			this.purchaseOrders ? this.purchaseOrders.stillToCome(ids) : Promise.resolve(new Map<string, number>()),
		]);
		const inReach = (id: string) => !scope || scope.all || scope.ids.includes(id);
		const home = defaultStockLocation(places);
		const requestFor =
			at ??
			places
				.filter((l) => stockShowsOnWebsite(l) && inReach(l.id))
				.sort((a, b) => Number(b.id === home) - Number(a.id === home) || a.name.localeCompare(b.name))[0]?.id ??
			null;
		const forState = places.find((l) => l.id === requestFor)?.stateCode ?? null;
		return {
			productId,
			title: product.title['en'] ?? Object.values(product.title)[0] ?? productId,
			soldBy: product.soldBy,
			at,
			requestFor,
			variants: variants.map((row) => ({
				variantId: row.id,
				sku: row.sku,
				label: facts.get(row.id)?.optionsLabel ?? '',
			})),
			locations: [...places]
				.sort((a, b) => Number(b.id === at) - Number(a.id === at) || a.name.localeCompare(b.name))
				.map((l) => ({
					id: l.id,
					name: l.name,
					store: l.store,
					shipsOnline: stockShowsOnWebsite(l),
					otherState:
						forState && l.stateCode !== forState ? (gstStateName(l.stateCode) ?? l.stateCode) : null,
					inReach: inReach(l.id),
				})),
			stock: rows
				.filter((row) => places.some((l) => l.id === row.locationId))
				.map((row) => ({
					variantId: row.variantId,
					locationId: row.locationId,
					free: freeOf(row),
					held: Math.max(0, row.held),
					inOrders: Math.max(0, row.reserved),
				})),
			onOrder: [...toCome].map(([variantId, quantity]) => ({ variantId, quantity })),
		};
	}

	/**
	 * A product's variants (its colours, designs or sizes) priced for the buyer, for the variant
	 * picker on Create order. Only variants the shop could sell are listed.
	 */
	async variantChoices(
		productId: string,
		query: AdminVariantChoiceQuery,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<AdminVariantChoices> {
		const at = query.at ? await this.storeInReach(query.at, principal) : null;
		const rate = await this.rate(query.currency);
		const { pricing } = await this.buyerZone(
			query.businessId ? { kind: 'business', businessId: query.businessId } : null,
		);
		const read = await this.catalog.cartRead(productId, at ? 'everywhere' : 'website');
		const page = read?.page;
		if (!read || !page) {
			throw new NotFoundException(codedRefusal('product_missing', 'That product is not on sale', 'productId'));
		}
		const variants = page.variants.filter((variant) => variant.buyable);
		const facts = variants.length
			? await this.zones.factsFor(
					variants.map((variant) => ({ productId, variantId: variant.id, quantity: 1 })),
					now,
				)
			: [];
		// Part 7 (§8): a counter counts each variant at its store; an online order, the website's stock.
		const counts = await this.counts(
			facts.map((fact) => ({ product: fact.product, variant: fact.variant })),
			at,
		);
		const termLabel = (group: string, term: string): string =>
			page.optionGroups.find((row) => row.code === group)?.terms.find((row) => row.code === term)?.label ?? term;
		const items = variants.map((variant, index) => {
			const fact = facts[index];
			const retailINR = fact ? retailUnitINR(fact.facts) : variant.sellingINR;
			const zonePrice = pricing.retail || !fact ? null : this.zones.price(pricing, fact.facts, now).price;
			const priceINR = zonePrice ? (zonePrice.kind === 'priced' ? zonePrice.unitPriceINR : null) : retailINR;
			return {
				variationId: variant.id,
				sku: variant.sku,
				label:
					Object.entries(variant.selections)
						.map(([group, term]) => termLabel(group, term))
						.join(' · ') || variant.sku,
				imageUrl: pictureOf(page, variant.galleryIndex).imageUrl,
				stock: fact?.variant
					? (counts.get(fact.variant.id)?.stock ?? Math.max(0, this.onlineFree(fact.variant)))
					: variant.quantity,
				retailINR,
				price: priceINR === null ? null : this.convert(priceINR, rate),
				zonePrice,
			};
		});
		return { productId, title: read.title, soldBy: page.soldBy, items };
	}

	private async rate(code: string): Promise<Rate> {
		const sample = await this.currency.convert(0, code).catch(() => {
			throw new BadRequestException(
				codedRefusal('currency_unknown', 'That currency is not set up', 'currency', { currency: code }),
			);
		});
		return { currency: sample.currency, rateFromINR: sample.rateFromINR, markupPercent: sample.markupPercent };
	}

	private convert(amountINR: number, rate: Rate): number {
		return rate.currency === 'INR'
			? round2(amountINR)
			: foreignAmountFromINR(amountINR, rate.rateFromINR, rate.markupPercent);
	}
}

function pictureOf(
	page: CatalogProductPage | null,
	index: number | null,
): { imageAssetId: string | null; imageUrl: string | null } {
	const image = page?.gallery[index ?? 0] ?? page?.gallery[0];
	return {
		imageAssetId: image?.assetId ?? null,
		imageUrl: image?.roles['card']?.[0]?.url ?? image?.roles['gallery']?.[0]?.url ?? null,
	};
}
