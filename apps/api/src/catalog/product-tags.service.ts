import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type AdminProductTagList,
	type AdminProductTagListQuery,
	type AdminProductTagRow,
	type AuditLog,
	type Product,
	type ProductBulkRow,
	ProductBulkTagsResult,
	type ProductBulkTagsWrite,
	type ProductTag,
	type ProductTagOption,
	type ProductTagRemoved,
	type ProductTagUse,
	type ProductTagWrite,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	ProductRepository,
	ProductTagRepository,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { AUDIT_LOG_REPOSITORY, PRODUCT_REPOSITORY, PRODUCT_TAG_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { CatalogService } from './catalog.service';

const noSuchTag = (): NotFoundException =>
	new NotFoundException(codedRefusal('product_tag_not_found', 'No such tag', 'id'));

/** A delete refused because something still chooses its items by the tag; the first use is named, with its way there. */
const inUse = (tag: ProductTag, uses: readonly ProductTagUse[]): ConflictException => {
	const [first] = uses as readonly [ProductTagUse, ...ProductTagUse[]];
	const params: Record<string, string | number> = {
		tag: tag.name,
		use: first.name,
		kind: first.kind,
		useId: first.id,
		others: uses.length - 1,
	};
	if (first.pageType) params['pageType'] = first.pageType;
	return new ConflictException(codedRefusal('product_tag_in_use', `${first.name} uses ${tag.name}`, 'id', params));
};

/**
 * Staff's tags on products (owner, 2026-12-25): the Tags page, and tags for many products at once. Names for grouping
 * products that no category gives, for staff alone: the shop never receives one.
 *
 * A tag is stored once and everything else holds its id, so a new name shows everywhere at once. A tag that a sale, a
 * launch, a coupon or a page's product row still chooses its items by is not deleted.
 */
@Injectable()
export class ProductTagsService {
	private readonly logger = new Logger(ProductTagsService.name);

	constructor(
		@Inject(PRODUCT_TAG_REPOSITORY) private readonly tags: ProductTagRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly catalog: CatalogService,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
	) {}

	async list(query: AdminProductTagListQuery): Promise<AdminProductTagList> {
		const page = await this.tags.list(query);
		return { ...page, items: await this.rows(page.items) };
	}

	options(): Promise<ProductTagOption[]> {
		return this.tags.options();
	}

	async detail(id: string): Promise<AdminProductTagRow> {
		const tag = await this.tags.findById(id);
		if (!tag) throw noSuchTag();
		const [row] = await this.rows([tag]);
		return row as AdminProductTagRow;
	}

	/** How many products have each tag, and what uses it: counted when asked, never kept on the tag. */
	private async rows(tags: readonly ProductTag[]): Promise<AdminProductTagRow[]> {
		const ids = tags.map((tag) => tag.id);
		const [counts, uses] = await Promise.all([this.tags.productCounts(ids), this.tags.uses(ids, new Date())]);
		return tags.map((tag) => ({ ...tag, products: counts.get(tag.id) ?? 0, usedIn: uses.get(tag.id) ?? [] }));
	}

	/**
	 * Adds a tag, or writes over the version the form was opened on, in one step with its line in the edit log. A second
	 * tag of the same name, whatever its case and spaces, is refused by a unique index, so two people adding it at once
	 * make one.
	 */
	async save(id: string | null, body: ProductTagWrite, actorUserId: string | null): Promise<ProductTag> {
		const existing = id ? await this.tags.findById(id) : null;
		if (id && !existing) throw noSuchTag();
		const tag: ProductTag = {
			id: existing?.id ?? `ptag_${randomUUID()}`,
			name: body.name,
			description: body.description,
			revision: body.revision,
		};
		return this.transactions.withTransaction(async (context) => {
			const written = await this.tags.save(tag, existing ? body.revision : null);
			// Thrown inside the step: a name taken by another tag has ended its transaction.
			if (!written.saved)
				throw new ConflictException(
					written.reason === 'stale'
						? codedRefusal('product_tag_changed', 'Someone else changed this tag first', 'revision')
						: codedRefusal('product_tag_name_taken', `There is a tag "${tag.name}" already`, 'name', {
								name: tag.name,
							}),
				);
			await this.record(
				actorUserId,
				existing ? 'catalog.product_tag.save' : 'catalog.product_tag.create',
				tag.id,
				{ name: tag.name, ...(existing && existing.name !== tag.name ? { from: existing.name } : {}) },
				context,
			);
			return written.tag;
		});
	}

	/**
	 * Deletes a tag and takes it off its products, in one transaction with the look for what still uses it. Something
	 * that starts to use it at the same moment holds the tag in its own save, so one of the two runs again and is refused.
	 */
	async remove(id: string, actorUserId: string | null): Promise<ProductTagRemoved> {
		const tag = await this.tags.findById(id);
		if (!tag) throw noSuchTag();
		const products = await this.transactions.withTransaction(async (context) => {
			const uses = (await this.tags.uses([id], new Date())).get(id);
			if (uses) throw inUse(tag, uses);
			const taken = await this.tags.remove(id);
			await this.record(
				actorUserId,
				'catalog.product_tag.delete',
				id,
				{ name: tag.name, products: taken },
				context,
			);
			return taken;
		});
		return { products };
	}

	/**
	 * Puts tags on up to 200 products and takes others off, all in one transaction. Pressed twice, the second finds
	 * every product as asked and skips it. A dry run changes nothing; it also tells which tags the products have, which
	 * is what the screen offers to take off.
	 */
	async change(body: ProductBulkTagsWrite, actorUserId: string | null): Promise<ProductBulkTagsResult> {
		const found = new Map<string, Product>();
		for (const id of body.ids) {
			const product = await this.products.findById(id, 'admin');
			if (product) found.set(id, product);
		}
		const tagsOnThem = [...new Set([...found.values()].flatMap((product) => product.tags))];
		const changed = body.dryRun ? null : await this.write(body, [...found.keys()], actorUserId);
		const rows = body.ids.map((id): ProductBulkRow => {
			const blank = { id, title: '', gaps: [], copyId: null, copySku: null };
			const product = found.get(id);
			if (!product) return { ...blank, outcome: 'refused', reason: 'not_found' };
			const does = changed
				? changed.has(id)
				: body.putOn.some((tag) => !product.tags.includes(tag)) ||
					body.takeOff.some((tag) => product.tags.includes(tag));
			return {
				...blank,
				title: product.title['en'] || product.sku,
				outcome: does ? 'done' : 'skipped',
				reason: does ? null : 'tags_same',
			};
		});
		if (changed?.size) await this.pricesFollow([...changed], [...body.putOn, ...body.takeOff]);
		return ProductBulkTagsResult.parse({ dryRun: body.dryRun, rows, tagsOnThem });
	}

	/** The products the change reached. The tags put on are held first: one deleted meanwhile refuses the whole change. */
	private write(
		body: ProductBulkTagsWrite,
		productIds: readonly string[],
		actorUserId: string | null,
	): Promise<Set<string>> {
		return this.transactions.withTransaction(async (context) => {
			const held = await this.tags.hold(body.putOn);
			if (held.length < new Set(body.putOn).size)
				throw new BadRequestException(
					codedRefusal('product_tag_missing', 'One of these tags was deleted', 'putOn'),
				);
			const changed = new Set<string>();
			for (const id of productIds) if (await this.tags.changeOnProduct(id, body)) changed.add(id);
			// Copied value: a search entry holds the price of a sale that reaches its product by a tag. It follows the
			// tags by the search change queue, asked for in this same transaction, whatever uses the tags today.
			if (changed.size) {
				await this.catalog.askForSearch([...changed]);
				await this.record(
					actorUserId,
					'catalog.product_tag.bulk',
					null,
					{ products: [...changed], putOn: body.putOn, takeOff: body.takeOff },
					context,
				);
			}
			return changed;
		});
	}

	/** Products that joined or left a sale by these tags: every copy prices them again, and search takes the new price. */
	private async pricesFollow(productIds: readonly string[], tagIds: readonly string[]): Promise<void> {
		const uses = [...(await this.tags.uses(tagIds, new Date())).values()].flat();
		if (!uses.some((use) => use.kind === 'sale')) return;
		await this.catalog.pricesMoved(productIds);
		this.logger.log(`Sale prices read again for ${productIds.length} products after a tag change`);
	}

	private async record(
		actorUserId: string | null,
		action: string,
		entityId: string | null,
		metadata: Record<string, unknown>,
		context: TransactionContext,
	): Promise<void> {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'product_tag',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
