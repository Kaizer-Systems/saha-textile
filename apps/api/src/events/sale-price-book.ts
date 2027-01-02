import { Logger } from '@nestjs/common';
import type { Category, PriceSale, Product, ProductVariant, SetSaleRule, ShopEvent } from '@saha-textile/contracts';
import {
	endMoment,
	resolveSaleRule,
	salePriceINR,
	sellingPriceINR,
	type CategoryRepository,
	type ProductRepository,
	type SaleCandidate,
	type SaleGroups,
	type ShopEventRepository,
} from '@saha-textile/core-domain';

import { type ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { errorText } from '../infra/cluster/cluster-config';

/** The change record every copy follows for the published sales (N-11). */
export const SALE_PRICE_BOOK_TOPIC = 'sale-price-book';
/** The longest a copy prices from an old book, even if every change signal were lost. */
export const SALE_BOOK_MAX_AGE_MS = 60_000;
const PAGE = 500;

/**
 * A product row as the shop prices it now. `sale` is there only while a running sale set its price: the event comes
 * with the price, from the one answer of the book, and is never saved to a product.
 */
export type ShopPricedVariant = ProductVariant & { sale?: PriceSale };

interface BookEntry {
	eventId: string;
	startsAt: number;
	endsAt: number;
	candidates: SaleCandidate[];
	/** The event's sets switch: only then does it lower a set's own price. */
	includeSets: boolean;
}

/** The categories under each category, itself included, from one read of the tree. */
export function descendants(tree: readonly Category[]): Map<string, Set<string>> {
	const below = new Map<string, Set<string>>();
	for (const node of tree) {
		for (const id of node.path.length ? node.path : [node.id]) {
			const set = below.get(id) ?? new Set<string>();
			set.add(node.id);
			below.set(id, set);
		}
	}
	return below;
}

/** What a sale asks of one product: whether it is in a category (or one under it), and whether it has a tag. */
export function saleGroupsOf(
	product: Pick<Product, 'categoryIds' | 'tags'>,
	below: ReadonlyMap<string, ReadonlySet<string>>,
): SaleGroups {
	return {
		inCategory: (categoryId) => product.categoryIds.some((id) => below.get(categoryId)?.has(id)),
		hasTag: (tagId) => product.tags.includes(tagId),
	};
}

/** What one sale says of one product, or null when it doesn't reach it. */
function entryOf(
	event: ShopEvent,
	productId: string,
	filedIn: Pick<Product, 'categoryIds' | 'tags'>,
	below: ReadonlyMap<string, ReadonlySet<string>>,
): BookEntry | null {
	const resolution = resolveSaleRule(event.sale, productId, saleGroupsOf(filedIn, below));
	if (!resolution?.candidates.length) return null;
	return {
		eventId: event.id,
		startsAt: Date.parse(event.startsAt as string),
		endsAt: endMoment(event.endsAt as string).getTime(),
		candidates: resolution.candidates,
		includeSets: event.sale.includeSets,
	};
}

const salesAmong = (published: readonly ShopEvent[]): ShopEvent[] =>
	published.filter((event) => event.type === 'sale' && event.startsAt && event.endsAt);

const runningAt = (entries: readonly BookEntry[] | undefined, at: number): BookEntry[] =>
	(entries ?? []).filter((entry) => entry.startsAt <= at && at < entry.endsAt);

type PricedRow = Pick<ProductVariant, 'productId' | 'sku' | 'priceINR' | 'salePriceINR'>;
type RunningPrice = { saleINR: number; eventId: string; endsAt: string };

/** The lowest price these running sales give a SKU, or null when none lowers it. */
function lowestOf(running: readonly BookEntry[], row: PricedRow): RunningPrice | null {
	const normal = sellingPriceINR(row.priceINR, row.salePriceINR);
	let best: RunningPrice | null = null;
	for (const entry of running) {
		const price = salePriceINR(entry.candidates, normal, row.sku);
		if (price !== null && (best === null || price < best.saleINR))
			best = { saleINR: price, eventId: entry.eventId, endsAt: new Date(entry.endsAt).toISOString() };
	}
	return best;
}

/** A row with a sale's price laid over its own; as it is without one. */
function laidOver(row: ProductVariant, sale: RunningPrice | null): ShopPricedVariant {
	if (!sale) return row;
	const { eventId, saleINR } = sale;
	const regularINR = sellingPriceINR(row.priceINR, row.salePriceINR);
	return { ...row, salePriceINR: saleINR, sale: { eventId, regularINR, saleINR } };
}

/** Lays the running sales' prices over a row, as the shop sees it. */
export interface SaleOverlay {
	overlay(row: ProductVariant, now?: Date): ShopPricedVariant;
}

/**
 * The published sales as they are now, for whoever has the products in hand: the worker, which writes their prices into
 * search a batch at a time. What a sale says of a product is worked out from the product itself, so a batch takes as
 * long in a shop of thirty thousand products as in a small one. A read that fails fails: going on without the sales
 * would write normal prices.
 */
export async function publishedSales(
	events: Pick<ShopEventRepository, 'listPublished'>,
	tree: readonly Category[],
): Promise<(products: readonly Product[]) => SaleOverlay> {
	const sales = salesAmong(await events.listPublished());
	const below = descendants(tree);
	return (products) => {
		const byProduct = new Map(
			products.map((product) => [
				product.id,
				sales.flatMap((event) => entryOf(event, product.id, product, below) ?? []),
			]),
		);
		return {
			overlay: (row, now = new Date()) =>
				laidOver(row, lowestOf(runningAt(byProduct.get(row.productId), now.getTime()), row)),
		};
	};
}

/**
 * Every published sale's rules, per product, held in memory so pricing never waits on a read.
 *
 * Prices follow the clock: an entry applies from its start to its end whatever the event's
 * stored status says, so the price changes on the exact second even before the clock writes
 * the new state. Nothing here is ever saved back to a product.
 *
 * With any number of API copies (N-11): a sale saved, cancelled or ended in one copy raises the
 * change record `sale-price-book`, and every copy reads the book again at once, so the bag and the
 * checkout never price the same item differently by copy. A copy that missed every signal reads
 * it again on the first price after `SALE_BOOK_MAX_AGE_MS`, which is also the longest a product takes to
 * join or leave a sale after its categories or tags change. Prices are read synchronously, so each
 * copy keeps the last book it read beside the signalled, single-flight read.
 */
export class SalePriceBook {
	private readonly logger = new Logger('SalePriceBook');
	/** One read at a time, dropped by the change record, never older than its maximum age. */
	private readonly loads: SignalledCache<Map<string, BookEntry[]>>;
	/** The last book read, for synchronous pricing. */
	private byProduct = new Map<string, BookEntry[]>();

	constructor(
		private readonly events: ShopEventRepository,
		private readonly products: ProductRepository,
		private readonly categories: CategoryRepository,
		private readonly signals: ChangeSignals | null = null,
	) {
		const read = () => this.read();
		this.loads = signals
			? signals.cache(SALE_PRICE_BOOK_TOPIC, read, { maxAgeMs: SALE_BOOK_MAX_AGE_MS })
			: new SignalledValue(read, SALE_BOOK_MAX_AGE_MS);
		// Another copy changed a sale: read the book again now, not on the next price.
		signals?.onChange(SALE_PRICE_BOOK_TOPIC, () => void this.remember());
	}

	/** Reads every published sale now. A failed read keeps the last good book. */
	async refresh(): Promise<void> {
		this.loads.invalidate();
		await this.remember();
	}

	/** After a sale changed in this copy: read the book here and tell every other copy. */
	async changed(): Promise<void> {
		await this.refresh();
		await this.signals?.bump(SALE_PRICE_BOOK_TOPIC);
	}

	private async read(): Promise<Map<string, BookEntry[]>> {
		const sales = salesAmong(await this.events.listPublished());
		const next = new Map<string, BookEntry[]>();
		if (sales.length) {
			const below = descendants(await this.categories.tree());
			for (const event of sales) await this.add(next, event, below);
		}
		return next;
	}

	/** Takes the current book (held while fresh, read otherwise); a failed read keeps the last good one. */
	private async remember(): Promise<void> {
		try {
			this.byProduct = await this.loads.get();
		} catch (error) {
			this.logger.warn(`Sale prices could not be re-read: ${errorText(error)}`);
		}
	}

	private async add(into: Map<string, BookEntry[]>, event: ShopEvent, below: Map<string, Set<string>>) {
		const categoryIds = [
			...new Set(event.sale.categories.flatMap((line) => [...(below.get(line.categoryId) ?? [])])),
		];
		const tagIds = event.sale.tags.map((line) => line.tagId);
		const members = new Map<string, Pick<Product, 'categoryIds' | 'tags'>>();
		for (const filter of [
			...(categoryIds.length ? [{ categoryIds }] : []),
			...(tagIds.length ? [{ tagIds }] : []),
		]) {
			for (let page = 1; ; page += 1) {
				const { items, total } = await this.products.list({
					audience: 'admin',
					...filter,
					page,
					pageSize: PAGE,
				});
				for (const product of items) members.set(product.id, product);
				if (!items.length || page * PAGE >= total) break;
			}
		}
		const productIds = new Set([...members.keys(), ...event.sale.products.map((line) => line.productId)]);
		for (const productId of productIds) {
			// One the sale names by itself needs no groups: its own rule wins.
			const entry = entryOf(event, productId, members.get(productId) ?? { categoryIds: [], tags: [] }, below);
			if (entry) into.set(productId, [...(into.get(productId) ?? []), entry]);
		}
	}

	private running(productId: string, at: number): BookEntry[] {
		// A book past its age (or dropped by a change) is read again behind this price.
		void this.remember();
		return runningAt(this.byProduct.get(productId), at);
	}

	/** The sale price this SKU sells at now, or null when no sale lowers it. */
	priceFor(row: Pick<ProductVariant, 'productId' | 'sku' | 'priceINR' | 'salePriceINR'>, now = new Date()) {
		return lowestOf(this.running(row.productId, now.getTime()), row);
	}

	/**
	 * The rules of the sales running now that include sets and reach this set, each with its event; the set's quote
	 * applies the lowest and names whose it is. Empty for a set no such sale reaches.
	 */
	setRules(productId: string, now = new Date()): SetSaleRule[] {
		return this.running(productId, now.getTime())
			.filter((entry) => entry.includeSets)
			.flatMap(({ candidates, eventId }) => candidates.map(({ rule }) => ({ ...rule, eventId })));
	}

	/** The row as the shop sees it now: while a sale lowers it, the sale price in `salePriceINR` and the sale itself. */
	overlay(row: ProductVariant, now = new Date()): ShopPricedVariant {
		return laidOver(row, this.priceFor(row, now));
	}

	/**
	 * When the soonest-ending running sale on this product ends, for the product page timer. A set counts only the
	 * sales that include sets, the only ones that lower its price.
	 */
	endsAtFor(productId: string, now = new Date(), options: { isSet?: boolean } = {}): string | null {
		const ends = this.running(productId, now.getTime())
			.filter((entry) => !options.isSet || entry.includeSets)
			.map((entry) => entry.endsAt);
		return ends.length ? new Date(Math.min(...ends)).toISOString() : null;
	}

	/**
	 * Every product this sale reaches as the shop stands now, read afresh: whether it is published yet or not, and
	 * whatever this copy's book holds. A failed read fails, so a sale never changes without its products being known.
	 */
	async reachedBy(sale: ShopEvent): Promise<string[]> {
		const reached = new Map<string, BookEntry[]>();
		await this.add(reached, sale, descendants(await this.categories.tree()));
		return [...reached.keys()];
	}

	/** Every product a sale touches by the book held now, for search right after a start or a change. */
	productsIn(eventId: string): string[] {
		return [...this.byProduct].flatMap(([productId, entries]) =>
			entries.some((entry) => entry.eventId === eventId) ? [productId] : [],
		);
	}
}
