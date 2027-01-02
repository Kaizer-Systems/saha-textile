import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	Optional,
	NotFoundException,
} from '@nestjs/common';
import {
	AdminCategoryRow,
	AttributeDefinition,
	Category,
	CategoryPlacement,
	type AdminAttributeWrite,
	type AdminCategorySaved,
	type AdminCategoryUpdate,
	type AdminCategoryWrite,
	type CategoryHsnImpact,
} from '@saha-textile/contracts';
import {
	categoryPlaces,
	followAttributePart,
	placesToCorrect,
	type AttributeChangeRepository,
	type AttributeDefinitionRepository,
	type CategoryPlacementRepository,
	type CategoryRepository,
	type CategoryUse,
	type ProductRepository,
	type SearchOutboxRepository,
	type TransactionContext,
	valueCorrections,
} from '@saha-textile/core-domain';

import { codedRefusal, namesInWords, refuseOlderCopy } from '../common/coded-refusal';
import { SearchVocabularyService } from './search-vocabulary.service';
import { CatalogPublicService } from './catalog-public.service';
import { CatalogService } from './catalog.service';
import { HsnRateCheck } from './hsn-rate-check.service';
import {
	ATTRIBUTE_CHANGE_REPOSITORY,
	ATTRIBUTE_DEFINITION_REPOSITORY,
	CATEGORY_PLACEMENT_REPOSITORY,
	CATEGORY_REPOSITORY,
	PRODUCT_REPOSITORY,
	SEARCH_OUTBOX,
} from '../infra/tokens';

const collectionPath = (placement: CategoryPlacement): string => `/collections/${placement.pathSlugs.join('/')}`;

/** As much of one name as a refusal's list shows: `namesInWords` cuts between names, never inside one. */
const NAME_SHOWN = 100;
const shortened = (name: string): string => (name.length > NAME_SHOWN ? `${name.slice(0, NAME_SHOWN - 1)}…` : name);

/**
 * What still names a category that was to be deleted, for the screen's own words: one issue for each kind of thing with
 * the names of those, the ones not in use at present (`resting`) apart, and the layouts by the page they arrange.
 */
function useIssues(uses: readonly CategoryUse[]) {
	const groups = new Map<string, Omit<CategoryUse, 'name'> & { names: string[] }>();
	for (const { name, ...use } of uses) {
		const key = [use.kind, use.inUse, use.pageType].join();
		const names = groups.get(key)?.names ?? [];
		groups.set(key, { ...use, names: name === null ? names : [...names, shortened(name)] });
	}
	return [...groups.values()].flatMap(({ kind, inUse, pageType, names: all }) => {
		const names = namesInWords(all);
		const params = { kind, names, resting: inUse ? 0 : 1, ...(pageType ? { pageType } : {}) };
		return codedRefusal('category_in_use', `Still named by ${kind}: ${names}`, 'id', params).issues;
	});
}

/** Products read a page at a time when a renamed category's search entries are refreshed (copy check 8). */
const PRODUCT_PAGE = 200;

/** Whether two names say the same in every language (a name added, changed or dropped in one counts). */
function sameNames(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
	const languages = new Set([...Object.keys(a), ...Object.keys(b)]);
	return [...languages].every((language) => a[language] === b[language]);
}

/** Undefined leaves an image alone, and null clears it. A category stored without one may hold null for it. */
function imageChange(key: 'bannerImage' | 'iconImage', id: string | null | undefined, existing: Category | null) {
	const kept = id === undefined ? existing?.media?.[key] : id;
	return { [key]: kept ?? undefined };
}

/**
 * A category's pictures and the version each shows (R4-1; media step 4d): a picture left out is kept with its
 * version; only the category's own pictures keep one.
 */
function categoryMedia(body: AdminCategoryWrite, existing: Category | null): NonNullable<Category['media']> {
	const media = {
		...existing?.media,
		...imageChange('bannerImage', body.imageId, existing),
		...imageChange('iconImage', body.iconId, existing),
	};
	const own = [media.bannerImage, media.iconImage].filter((id): id is string => !!id);
	const versions = Object.fromEntries(
		Object.entries({ ...existing?.media?.versions, ...body.imageVersions }).filter(([assetId]) =>
			own.includes(assetId),
		),
	);
	const { versions: _old, ...rest } = media;
	return Object.keys(versions).length ? { ...rest, versions } : rest;
}

/** Categories and attributes: the helpers the product form picks from. */
@Injectable()
export class TaxonomyService {
	private readonly logger = new Logger(TaxonomyService.name);

	constructor(
		private readonly catalog: CatalogService,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(CATEGORY_PLACEMENT_REPOSITORY) private readonly placements: CategoryPlacementRepository,
		@Inject(ATTRIBUTE_DEFINITION_REPOSITORY) private readonly attributes: AttributeDefinitionRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(ATTRIBUTE_CHANGE_REPOSITORY) private readonly attributeChanges: AttributeChangeRepository,
		private readonly publicCatalog: CatalogPublicService,
		@Optional() @Inject(SearchVocabularyService) private readonly vocabulary: SearchVocabularyService | null = null,
		/** Copy check 8: a renamed category's products wait in the search change queue, as a saved product does. */
		@Optional()
		@Inject(SEARCH_OUTBOX)
		private readonly searchOutbox: Pick<SearchOutboxRepository, 'request'> | null = null,
		/** Whether the category's HSN gives a GST rate today. Not optional where the app wires it. */
		@Inject(HsnRateCheck) private readonly hsnRates: Pick<HsnRateCheck, 'categoryNote'> | null = null,
	) {}

	async listCategories(): Promise<AdminCategoryRow[]> {
		const categories = await this.categories.tree();
		const images = await this.publicCatalog.categoryImages(
			categories.flatMap((category) =>
				[category.media?.bannerImage ?? [], category.media?.iconImage ?? []].flat(),
			),
			Object.assign({}, ...categories.map((category) => category.media?.versions ?? {})),
		);
		return Promise.all(categories.map((category) => this.categoryRow(category, images)));
	}

	private async categoryRow(category: Category, images: ReadonlyMap<string, string>): Promise<AdminCategoryRow> {
		const shown = (id: string | undefined) => {
			const url = id ? images.get(id) : undefined;
			return id && url ? { id, url } : null;
		};
		const placements = await this.placements.listForCategory(category.id);
		const canonical = placements.find((row) => row.isCanonical) ?? null;
		const { total } = await this.products.list({
			audience: 'admin',
			categoryId: category.id,
			page: 1,
			pageSize: 1,
		});
		return AdminCategoryRow.parse({
			id: category.id,
			name: category.name,
			description: category.description,
			seoTitle: category.seo?.title ?? {},
			seoDescription: category.seo?.description ?? {},
			slug: category.slug,
			parentId: category.parentId,
			alsoUnder: placements.flatMap((row) =>
				!row.isCanonical && row.parentCategoryId ? [row.parentCategoryId] : [],
			),
			path: canonical ? canonical.pathSlugs.join('/') : null,
			productCount: total,
			image: shown(category.media?.bannerImage),
			icon: shown(category.media?.iconImage),
			imageVersions: category.media?.versions ?? {},
			hsnCode: category.hsnCode ?? null,
			returnable: category.returnable,
			shipping: category.shipping ?? null,
			updatedAt: category.updatedAt ?? null,
		});
	}

	/**
	 * F03: products whose main category this is follow its HSN when theirs is the category's
	 * code or empty; any other code is the product's own and stays.
	 */
	async hsnImpact(id: string): Promise<CategoryHsnImpact> {
		const category = await this.categories.findById(id);
		if (!category)
			throw new NotFoundException(codedRefusal('category_not_found', 'Category not found', 'category'));
		const products = await this.products.listByMainCategory(id);
		const follows = (code: string | null) => code === null || code === (category.hsnCode ?? null);
		return {
			categoryHsn: category.hsnCode ?? null,
			using: products.filter((product) => follows(product.hsnCode)).length,
			own: products
				.filter((product) => !follows(product.hsnCode))
				.map((product) => ({
					id: product.id,
					sku: product.sku,
					title: product.title.en,
					hsnCode: product.hsnCode ?? '',
				})),
		};
	}

	/** Adds a category (no id), or saves one over the copy its form was filled from: an older one is refused. */
	saveCategory(id: null, body: AdminCategoryWrite, actorUserId: string | null): Promise<AdminCategorySaved>;
	saveCategory(id: string, body: AdminCategoryUpdate, actorUserId: string | null): Promise<AdminCategorySaved>;
	async saveCategory(
		id: string | null,
		body: AdminCategoryWrite,
		actorUserId: string | null,
	): Promise<AdminCategorySaved> {
		if (!body.name['en']?.trim())
			throw new BadRequestException(
				codedRefusal('english_name_needed', 'A category needs an English name', 'name'),
			);
		const notThere = () =>
			new NotFoundException(codedRefusal('category_not_found', `Category not found: ${id}`, 'id'));
		const existing = id ? await this.categories.findById(id) : null;
		if (id && !existing) throw notThere();
		const taken = await this.categories.findBySlug(body.slug);
		if (taken && taken.id !== id)
			throw new BadRequestException(codedRefusal('web_address_taken', 'That address is already taken', 'slug'));
		const categoryId = id ?? `cat_${randomUUID()}`;
		const written = {
			...existing,
			id: categoryId,
			name: { ...body.name, en: body.name['en'] },
			slug: body.slug,
			parentId: body.parentId,
			displayOrder: body.displayOrder ?? existing?.displayOrder ?? 0,
			description: body.description,
			seo: { title: body.seoTitle, description: body.seoDescription },
			media: categoryMedia(body, existing),
			hsnCode: body.hsnCode === undefined ? (existing?.hsnCode ?? null) : body.hsnCode,
			returnable: body.returnable ?? existing?.returnable ?? true,
			shipping: body.shipping === undefined ? existing?.shipping : body.shipping,
		};
		const oldHsn = existing?.hsnCode ?? null;
		const hsnChanged = Boolean(existing) && written.hsnCode !== oldHsn;
		const followers =
			hsnChanged && body.updateProductsHsn
				? (await this.products.listByMainCategory(categoryId)).filter(
						(product) => product.hsnCode === null || product.hsnCode === oldHsn,
					)
				: [];
		const renamed = existing && !sameNames(existing.name, written.name) ? [categoryId] : [];
		const { category, moved, inSearch } = await this.catalog.inTransaction(async (context) => {
			// Read in the step, so a parent moved at the same moment is read where it stands after its move.
			const tree = await this.categories.tree(context);
			if (existing) {
				// The row read before the step is the one it stands on now: both are the copy the form was filled from.
				const stored = tree.find((row) => row.id === id);
				if (!stored) throw notThere();
				refuseOlderCopy((body as AdminCategoryUpdate).expectedUpdatedAt, stored.updatedAt ?? null);
			}
			if (body.parentId && !tree.some((row) => row.id === body.parentId))
				throw new BadRequestException(
					codedRefusal('picked_category_not_found', 'The parent category does not exist', 'parentId'),
				);
			const alsoUnder = await this.secondParents(categoryId, body.alsoUnder, tree);
			const { places } = categoryPlaces([...tree.filter((row) => row.id !== categoryId), written]);
			const place = places.get(categoryId);
			const also = alsoUnder.flatMap((parentId) => places.get(parentId)?.path ?? []);
			if (!place || also.includes(categoryId))
				throw new BadRequestException(
					codedRefusal('category_under_itself', 'A category may never sit under itself', 'parentId'),
				);
			const category = Category.parse({ ...written, ...place });
			const moved = placesToCorrect(tree, places).filter((row) => row.path.includes(categoryId));
			await this.categories.hold([...new Set([...place.ancestors, ...also])], context);
			await this.categories.save(category);
			// Copied value: where the categories under it stand follows it in this same transaction, and with it the
			// delivery charges, zone prices, sales and coupons, which read the tree as it is.
			await this.categories.savePlaces(moved, context);
			// The addresses as this step found them, and after it: a category and its old addresses are saved together.
			const before = new Map((await this.places(categoryId)).map((row) => [row.id, collectionPath(row)]));
			await this.syncPlacements(category, alsoUnder);
			await this.followPlaces(categoryId, before, actorUserId, context);
			const updated: string[] = [];
			for (const product of followers) {
				const hsnCode = category.hsnCode ?? null;
				// One given a code of its own since it was read follows the category no longer.
				const still = { while: { hsnCode: product.hsnCode }, context };
				if (await this.products.change(product, { ...product, hsnCode }, still)) updated.push(product.sku);
			}
			// Copied values (copy check 8): each product's search entry holds its categories' names, and the search words,
			// "show first" and sale price that reach it from the categories above. They follow a new name or a new place by
			// the search queue: asked for here (what is saved is never missing from the queue), then sent at once.
			const inSearch = await this.productsIn([...new Set([...renamed, ...moved.map((row) => row.id)])]);
			if (inSearch.length) await this.searchOutbox?.request(inSearch, new Date());
			await this.catalog.record(
				actorUserId,
				'catalog.category.save',
				categoryId,
				{
					slug: body.slug,
					...(hsnChanged
						? {
								hsnFrom: oldHsn,
								hsnTo: category.hsnCode,
								productsUpdated: updated,
							}
						: {}),
					...(existing && existing.returnable !== category.returnable
						? { returnableFrom: existing.returnable, returnableTo: category.returnable }
						: {}),
				},
				undefined,
				context,
			);
			return { category, moved, inSearch };
		});
		// Every copy's search words are read again now the tree is saved, before the entries are written with them.
		this.vocabulary?.invalidate();
		if (moved.length) await this.catalog.pricesMoved(inSearch);
		else if (inSearch.length) await this.catalog.searchNow(inSearch);
		const hsnWithoutRate = await this.hsnRates?.categoryNote(category);
		return { id: categoryId, ...(hsnWithoutRate ? { hsnWithoutRate } : {}) };
	}

	/** Every product filed in one of the categories (any status), read a page at a time: their ids alone are kept. */
	private async productsIn(categoryIds: string[]): Promise<string[]> {
		const found: string[] = [];
		if (!categoryIds.length) return found;
		for (let page = 1; ; page += 1) {
			const { items } = await this.products.list({
				audience: 'admin',
				categoryIds,
				page,
				pageSize: PRODUCT_PAGE,
			});
			found.push(...items.map((product) => product.id));
			if (items.length < PRODUCT_PAGE) return found;
		}
	}

	/**
	 * The categories it also appears under, as this save leaves them. One that is not there refuses the save that adds it;
	 * a place left behind under one deleted earlier is taken away by the next save, for its form still names it.
	 */
	private async secondParents(categoryId: string, asked: readonly string[], tree: readonly Category[]) {
		const there = new Set(tree.map((row) => row.id));
		const gone = asked.filter((parentId) => !there.has(parentId));
		if (gone.length) {
			const now = new Set((await this.placements.listForCategory(categoryId)).map((row) => row.parentCategoryId));
			if (gone.some((parentId) => !now.has(parentId)))
				throw new BadRequestException(
					codedRefusal('picked_category_not_found', 'The parent category does not exist', 'alsoUnder'),
				);
		}
		return asked.filter((parentId) => there.has(parentId));
	}

	/**
	 * Puts the category's places in the menu where its form says: the main one under its parent, with everything under
	 * it, and one more under each other parent. Each is compared with the place itself, so one that stands wrong is put
	 * right by the next save.
	 */
	private async syncPlacements(category: Category, alsoUnder: readonly string[]) {
		const others = new Set(alsoUnder.filter((parentId) => parentId !== category.parentId));
		const second = (await this.placements.listForCategory(category.id)).filter((row) => !row.isCanonical);
		// The places that go first, each with the second places under it: the main one may move to where one of them was.
		for (const row of second) {
			if (others.has(row.parentCategoryId as string)) continue;
			for (const under of await this.placements.listSubtree(row.id, 'admin')) {
				const below = row.pathCategoryIds.every((step, index) => under.pathCategoryIds[index] === step);
				if (below && !under.isCanonical) await this.placements.deleteById(under.id);
			}
		}
		const main = await this.placements.findCanonical(category.id);
		if (!main) {
			await this.placements.save(await this.newPlacement(category, category.parentId, true));
		} else {
			if (main.parentCategoryId !== category.parentId) {
				const rows = await this.placements.moveSubtree({
					placementId: main.id,
					newParentCategoryId: category.parentId,
				});
				// One of its new parents also stands under it, in a second place that moved along.
				if (rows.some((row) => new Set(row.pathCategoryIds).size < row.pathCategoryIds.length))
					throw new BadRequestException(
						codedRefusal('category_under_itself', 'A category may never sit under itself', 'alsoUnder'),
					);
			}
			if (main.pathSlugs.at(-1) !== category.slug) await this.renameInPaths(category, main.id);
		}
		const held = new Set(second.map((row) => row.parentCategoryId));
		for (const parentId of others) {
			if (!held.has(parentId)) await this.placements.save(await this.newPlacement(category, parentId, false));
		}
	}

	/** Every place of a category and of all that stands under it, read in the running step. */
	private async places(categoryId: string): Promise<CategoryPlacement[]> {
		const main = await this.placements.findCanonical(categoryId);
		return main ? this.placements.listSubtree(main.id, 'admin') : [];
	}

	/**
	 * Leaves each address the save changed a row to the new one, for the category and all that moved with it. The shop
	 * shows a category at its main place only, so only that address is a page again; a save that changes no address
	 * takes no turn among the saves of old addresses.
	 */
	private async followPlaces(
		categoryId: string,
		before: ReadonlyMap<string, string>,
		actorUserId: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const changed = (await this.places(categoryId))
			.map((row) => ({ row, from: before.get(row.id), to: collectionPath(row) }))
			.filter(({ from, to }) => from !== to);
		await this.catalog.followAddresses(
			{
				moves: changed.flatMap(({ from, to }) => (from === undefined ? [] : [{ from, to }])),
				live: changed.filter(({ row }) => row.isCanonical && row.status === 'live').map(({ to }) => to),
				about: { reason: 'category_move', entityType: 'category', entityId: categoryId },
			},
			actorUserId,
			context,
		);
	}

	private async renameInPaths(category: Category, placementId: string) {
		for (const row of await this.placements.listSubtree(placementId, 'admin')) {
			const index = row.pathCategoryIds.indexOf(category.id);
			const pathSlugs = row.pathSlugs.map((slug, position) => (position === index ? category.slug : slug));
			await this.placements.save({ ...row, pathSlugs });
		}
	}

	private async newPlacement(category: Category, parentId: string | null, isCanonical: boolean) {
		const parent = parentId ? await this.placements.findCanonical(parentId) : null;
		if (parentId && !parent)
			throw new BadRequestException(
				codedRefusal('category_parent_has_no_address', 'The parent category has no address yet', 'parentId'),
			);
		const name = category.name.en;
		return CategoryPlacement.parse({
			id: `plc_${randomUUID()}`,
			categoryId: category.id,
			parentCategoryId: parentId,
			pathCategoryIds: [...(parent?.pathCategoryIds ?? []), category.id],
			pathSlugs: [...(parent?.pathSlugs ?? []), category.slug],
			// Kept as made on purpose: the shop shows today's names of `pathCategoryIds`, and this only for one that is gone.
			pathLabel: parent ? `${parent.pathLabel} / ${name}` : name,
			depth: parent ? parent.depth + 1 : 0,
			isCanonical,
			displayOrder: category.displayOrder,
			status: 'live',
		});
	}

	/**
	 * Takes an empty category out, with its places in the menu, and writes its line in the edit log, all in one step.
	 * What stands under it and what else names it (`uses`: a sale, a coupon, a rule, a set, a page) is read inside the
	 * step, and a save that puts a category under it, files a product in it or comes to name it holds it (`hold`): at the
	 * same moment the two meet on its record, so the later one runs again with what the other saved, and is refused.
	 */
	async deleteCategory(id: string, actorUserId: string | null) {
		await this.catalog.inTransaction(async (context) => {
			const tree = await this.categories.tree(context);
			const row = tree.find((category) => category.id === id);
			if (!row)
				throw new NotFoundException(codedRefusal('category_not_found', `Category not found: ${id}`, 'id'));
			if (tree.some((category) => category.parentId === id))
				throw new BadRequestException(
					codedRefusal('category_has_children', 'Move or delete its child categories first', 'id'),
				);
			// Not among its child categories: their main parent is another one.
			const second = (await this.placements.listChildren(id, 'admin')).filter((place) => !place.isCanonical);
			const names = namesInWords(
				tree.flatMap(({ id: other, name }) =>
					second.some((place) => place.categoryId === other) ? [name.en] : [],
				),
			);
			if (names)
				throw new BadRequestException(
					codedRefusal('category_is_second_parent', `Also appears under this category: ${names}`, 'id', {
						names,
					}),
				);
			if (await this.products.anyInCategory(id, context))
				throw new BadRequestException(
					codedRefusal('category_has_products', 'Move its products to another category first', 'id'),
				);
			const uses = await this.categories.uses(id, new Date(), context);
			if (uses.length) throw new ConflictException({ message: 'Validation failed', issues: useIssues(uses) });
			const places = await this.placements.listForCategory(id);
			for (const place of places) await this.placements.deleteById(place.id, context);
			await this.catalog.leaveCollections(places.map(collectionPath), context);
			await this.categories.deleteById(id);
			await this.catalog.record(
				actorUserId,
				'catalog.category.delete',
				id,
				{ slug: row.slug },
				undefined,
				context,
			);
		});
		this.vocabulary?.invalidate();
	}

	listAttributes(): Promise<AttributeDefinition[]> {
		return this.attributes.listAll();
	}

	/**
	 * Adds an attribute or changes one. `held` is the signed-in person's permissions when a person is saving (the
	 * route passes them): a code that is not stored yet needs Add attributes, a stored one needs Edit attributes. A
	 * caller that is not a person passes none and is not asked. The form is saved from the attribute it was filled from:
	 * an older one is refused in the step, and so is a new attribute whose code somebody else's has.
	 */
	async saveAttribute(body: AdminAttributeWrite, actorUserId: string | null, held?: readonly string[]) {
		if (!body.label['en']?.trim())
			throw new BadRequestException(
				codedRefusal('english_name_needed', 'An attribute needs an English name', 'label'),
			);
		const { saved, forWorker } = await this.catalog.inTransaction(async (context) => {
			const existing = await this.attributes.findByCode(body.code, context);
			if (held && !held.includes(existing ? 'attribute.edit' : 'attribute.create'))
				throw new ForbiddenException('Insufficient permissions');
			refuseOlderCopy(body.expectedUpdatedAt, existing?.updatedAt ?? null);
			const kept = new Set(body.terms.map((term) => term.code));
			const removed = (await this.products.valuesOffered(body.code, context)).filter((code) => !kept.has(code));
			if (removed.length) {
				throw new BadRequestException(
					codedRefusal(
						'attribute_values_in_use',
						'These values are used by a product, so hide them instead',
						'terms',
						{ values: namesInWords(removed) },
					),
				);
			}
			const saved = await this.attributes.save(
				AttributeDefinition.parse({ ...body, id: existing?.id ?? `attr_${body.code}` }),
				context,
			);
			// Copied values: a product holds the names of the values it offers, and their shade, picture and second line as
			// they were picked. They follow part by part after this step (`followAttributePart`), except what a product chose
			// itself, each part with the request for its search entries, which hold the names and the search words. The
			// change is written down here, so however many products there are, none is forgotten once this is saved.
			const corrections = valueCorrections(existing?.terms ?? [], saved.terms);
			await this.attributeChanges.ask(saved.code, corrections, new Date(), context);
			await this.catalog.record(
				actorUserId,
				'catalog.attribute.save',
				saved.id,
				{ code: saved.code },
				undefined,
				context,
			);
			// A default picture replaced by a new cut or another picture: the old cut goes once nothing uses it. One that a
			// product still to follow shows stays, and the nightly sweep of unused cuts takes it afterwards.
			const forWorker = await this.catalog.keepLeftBehindSwatches(
				(existing?.terms ?? []).map((term) => term.swatchAssetId),
				saved.terms.map((term) => term.swatchAssetId),
				context,
			);
			return { saved, forWorker };
		});
		await this.followNow(saved.code);
		await this.catalog.sendMediaJobs(forWorker);
		return saved;
	}

	/**
	 * The first products of a saved change follow it at once, and go to search: of a small shop that is all of them. The
	 * worker takes up the rest within half a minute, and everything when this is cut short, so the save itself stands.
	 */
	private async followNow(code: string): Promise<void> {
		try {
			const written = await followAttributePart(
				{
					changes: this.attributeChanges,
					attributes: this.attributes,
					products: this.products,
					transactions: { withTransaction: (work) => this.catalog.inTransaction(work) },
					askForSearch: (productIds) => this.catalog.askForSearch(productIds),
				},
				code,
			);
			await this.catalog.searchNow(written ?? []);
		} catch (error) {
			this.logger.warn(
				`The products of attribute ${code} follow it with the worker's next pass: ${String(error)}`,
			);
		}
	}

	async deleteAttribute(code: string, actorUserId: string | null) {
		await this.catalog.inTransaction(async (context) => {
			if (!(await this.attributes.findByCode(code, context)))
				throw new NotFoundException(codedRefusal('attribute_not_found', 'Attribute not found', 'attribute'));
			if (await this.products.anyOffering(code, context)) {
				throw new BadRequestException(
					codedRefusal(
						'attribute_in_use',
						'A product uses this attribute, so it cannot be deleted',
						'attribute',
					),
				);
			}
			await this.attributes.deleteByCode(code, context);
			await this.attributeChanges.endAll(code, context);
			await this.catalog.record(actorUserId, 'catalog.attribute.delete', code, { code }, undefined, context);
		});
	}
}
