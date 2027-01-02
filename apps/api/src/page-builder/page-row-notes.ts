import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CatalogHome, PageSection, RowMissing, RowNote, RowNotDrawn } from '@saha-textile/contracts';
import {
	isShownOnShop,
	type CategoryPlacementRepository,
	type CategoryRepository,
	type ProductRepository,
	type ProductTagRepository,
} from '@saha-textile/core-domain';

import { CatalogPublicService } from '../catalog/catalog-public.service';
import {
	CATEGORY_PLACEMENT_REPOSITORY,
	CATEGORY_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_TAG_REPOSITORY,
} from '../infra/tokens';

type ProductRow = Extract<PageSection, { type: 'product_row' }>;

/** The rows every page shares, by the home row that holds them; the shop's row reads the same ones. */
const HOME_ROWS: Readonly<Partial<Record<ProductRow['source'], keyof CatalogHome>>> = {
	new_arrivals: 'newArrivals',
	bestsellers: 'bestsellers',
	on_sale: 'sale',
	featured: 'featured',
};

/** Reads once, however many rows ask. */
const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
	let kept: Promise<T> | null = null;
	return () => (kept ??= read());
};

/** What several rows of one layout may need, each read once. */
interface RowReads {
	home: () => Promise<CatalogHome>;
	categories: () => Promise<
		[
			Awaited<ReturnType<CategoryRepository['tree']>>,
			Awaited<ReturnType<CategoryPlacementRepository['listCanonicalLive']>>,
		]
	>;
	tags: () => Promise<Awaited<ReturnType<ProductTagRepository['options']>>>;
}

/**
 * What the builder says of a layout's product rows (Page Builder brief: "Not drawn; the outline says why", and for a
 * picked product deleted or hidden "a to-do in the builder"): why the shop draws none of a row now, and which of the
 * things it names are gone or off the shop. It is worked out at each read, kept nowhere, and never holds Go Live.
 */
@Injectable()
export class PageRowNotes {
	private readonly logger = new Logger(PageRowNotes.name);

	constructor(
		@Inject(CatalogPublicService) private readonly catalog: Pick<CatalogPublicService, 'home' | 'rowCards'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'list'>,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: Pick<CategoryRepository, 'tree'>,
		@Inject(CATEGORY_PLACEMENT_REPOSITORY)
		private readonly placements: Pick<CategoryPlacementRepository, 'listCanonicalLive'>,
		@Inject(PRODUCT_TAG_REPOSITORY) private readonly tags: Pick<ProductTagRepository, 'options'>,
	) {}

	/** One note for each row with something to say. A hidden row says nothing, and neither does one that can't be read. */
	async of(sections: readonly PageSection[]): Promise<RowNote[]> {
		const read = {
			home: once(() => this.catalog.home()),
			categories: once(() => Promise.all([this.categories.tree(), this.placements.listCanonicalLive()])),
			tags: once(() => this.tags.options()),
		};
		const notes = await Promise.all(
			sections.map(async (section): Promise<RowNote[]> => {
				if (section.type !== 'product_row' || section.hidden) return [];
				try {
					const missing = await this.missing(section, read);
					const notDrawn = await this.whyNotDrawn(section, missing, read);
					return notDrawn || missing.length ? [{ sectionId: section.id, notDrawn, missing }] : [];
				} catch (error) {
					this.logger.warn(`No note on product row ${section.id}: ${String(error)}`);
					return [];
				}
			}),
		);
		return notes.flat();
	}

	private async missing(row: ProductRow, read: RowReads): Promise<RowMissing[]> {
		const ids = [...new Set(row.sourceIds)];
		if (HOME_ROWS[row.source] || !ids.length) return [];
		const known = new Map<string, { name: string; onShop: boolean }>();
		if (row.source === 'picked') {
			const { items } = await this.products.list({ audience: 'admin', ids, page: 1, pageSize: ids.length });
			for (const product of items)
				known.set(product.id, { name: product.title.en || product.sku, onShop: isShownOnShop(product) });
		} else if (row.source === 'category') {
			const [tree, live] = await read.categories();
			const open = new Set(live.map((placement) => placement.categoryId));
			for (const { id, name, slug } of tree) known.set(id, { name: name.en || slug, onShop: open.has(id) });
		} else {
			for (const { id, name } of await read.tags()) known.set(id, { name, onShop: true });
		}
		return ids.flatMap((id): RowMissing[] => {
			const found = known.get(id);
			if (!found) return [{ id, name: null, why: 'gone' }];
			return found.onShop ? [] : [{ id, name: found.name, why: 'off_shop' }];
		});
	}

	/** Asked as the shop asks: null when it has a card to draw. */
	private async whyNotDrawn(
		row: ProductRow,
		missing: readonly RowMissing[],
		read: RowReads,
	): Promise<RowNotDrawn | null> {
		const rail = HOME_ROWS[row.source];
		const cards = async (asked: ProductRow) =>
			rail
				? (await read.home())[rail].filter((card) => card.inStock || !asked.leaveOutSoldOut)
				: this.catalog.rowCards(asked);
		const named = new Set(row.sourceIds).size;
		if (!rail && !named) return 'nothing_chosen';
		if ((await cards(row)).length) return null;
		if (!rail && missing.length === named && missing.every(({ why }) => why === 'gone')) return 'gone';
		if (row.leaveOutSoldOut && (await cards({ ...row, leaveOutSoldOut: false })).length) return 'sold_out';
		return row.source === 'bestsellers' ? 'no_orders' : 'nothing_on_shop';
	}
}
