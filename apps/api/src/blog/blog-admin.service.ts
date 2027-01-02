import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	type AdminBlogImage,
	type AdminBlogListQuery,
	type AdminBlogListResponse,
	type AdminBlogPostRow,
	type AuditLog,
	BlogCategory,
	type BlogCategoryUpdate,
	type BlogCategoryWrite,
	type BlogCoverText,
	BlogPost,
	type BlogPostUpdate,
	type BlogPostWrite,
	BlogTag,
	type BlogTagUpdate,
	type BlogTagWrite,
	DEFAULT_BLOG_AUTHOR,
	GoLiveResult,
	type MediaAsset,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type BlogCategoryRepository,
	type BlogPostRepository,
	type BlogTagRepository,
	type MediaAssetRepository,
	type SeoRedirectRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
	blogGoLiveGaps,
	blogSlugFrom,
	blogTermGaps,
	resolveImage,
	sanitizeArticleHtml,
	servesProfile,
} from '@saha-textile/core-domain';
import { istDay } from '@saha-textile/core-domain/days';

import { type AddressChange, followAddresses, saveOldAddress, typedRowsGone } from '../catalog/old-addresses';
import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { LanguageStore } from '../languages/language-store';
import {
	AUDIT_LOG_REPOSITORY,
	BLOG_CATEGORY_REPOSITORY,
	BLOG_POST_REPOSITORY,
	BLOG_TAG_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	SEO_REDIRECT_REPOSITORY,
	STORAGE_PORT,
	LANGUAGE_COVERAGE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import type { LanguageCoverageRepository } from '@saha-textile/core-domain';
import { missingFilter } from '../languages/missing-filter';
import { addingOnce } from '../common/once/adding-once';

const PREVIEW_ROLES = ['blog'];

/** Trimmed text per language, empty languages dropped. */
const clean = (values: Readonly<Record<string, string>>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(values)
			.map(([locale, value]) => [locale, value.trim()] as const)
			.filter(([, value]) => value.length > 0),
	);

const cleanHtml = (values: Readonly<Record<string, string>>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(values)
			.map(([locale, html]) => [locale, sanitizeArticleHtml(html)] as const)
			.filter(([, html]) => html.length > 0),
	);

/** The words of a post's cover that are written to its photo. */
const COVER_WORDS = ['alt', 'title', 'caption'] as const;

/** What saving a category or a tag answers. */
type SavedTerm = { id: string; gaps: GoLiveResult['gaps'] };

const postPath = (slug: string): string => `/blog/${slug}`;

/**
 * A save refused because a live post or term would lose a language. The gaps travel as field
 * issues (`[field, locale]`), the one part of an error body the API filter passes to the client.
 */
const gapRefusal = (gaps: GoLiveResult['gaps']): BadRequestException =>
	new BadRequestException({
		message: 'go_live_blocked',
		issues: gaps.map((gap) => ({
			path: [gap.field, gap.locale ?? ''],
			message: 'go_live_blocked',
			code: 'go_live_blocked',
		})),
	});

type TermKind = 'category' | 'tag';

/**
 * The admin side of the blog: posts, categories and tags, their Go Live checks, the redirect an
 * address change leaves behind, and an audit record for every write.
 */
@Injectable()
export class BlogAdminService {
	constructor(
		@Inject(BLOG_POST_REPOSITORY) private readonly posts: BlogPostRepository,
		@Inject(BLOG_CATEGORY_REPOSITORY) private readonly categories: BlogCategoryRepository,
		@Inject(BLOG_TAG_REPOSITORY) private readonly tags: BlogTagRepository,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: MediaAssetRepository,
		@Inject(SEO_REDIRECT_REPOSITORY) private readonly redirects: SeoRedirectRepository,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		private readonly languages: LanguageStore,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(LANGUAGE_COVERAGE_REPOSITORY)
		private readonly coverage: LanguageCoverageRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/**
	 * One step for what one press saves: a post or a term, the old addresses it leaves (a post takes its turn among all
	 * saves of old addresses, `OLD_ADDRESSES_TURN`), its cover's words and the line in the edit log. What the step
	 * decides on is read in it.
	 */
	private inTransaction<T>(write: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(write) : write();
	}

	/**
	 * The old addresses follow a post that moved or went live, by the same rules as a product's (`followAddresses`). A
	 * row somebody typed that goes for it is named in the edit log, with where it led.
	 */
	private async followAddresses(
		change: Pick<AddressChange, 'moves' | 'live'>,
		postId: string,
		actorUserId: string | null,
		context?: TransactionContext,
	): Promise<void> {
		const about = { reason: 'slug_change', entityType: 'blog_post', entityId: postId } as const;
		for (const row of typedRowsGone(await followAddresses(this.redirects, { ...change, about }, context)))
			await this.record(actorUserId, 'catalog.redirect.remove', row.sourcePath, row, context);
	}

	// ── Posts ──────────────────────────────────────────────────────────────────

	async list(query: AdminBlogListQuery): Promise<AdminBlogListResponse> {
		const page = await this.posts.list({
			...(await missingFilter(this.coverage, 'blog_posts', query.missing)),
			status: query.status,
			search: query.search,
			searchLocales: this.languages.shop(),
			page: query.page,
			pageSize: query.pageSize,
		});
		const assets = await this.assetMap(page.items.flatMap((post) => [post.coverAssetId, post.shareImageAssetId]));
		return {
			items: page.items.map((post) => this.row(post, assets)),
			total: page.total,
			page: page.page,
			pageSize: page.pageSize,
		};
	}

	async detail(id: string): Promise<AdminBlogPostRow> {
		const post = await this.requirePost(id);
		return this.row(post, await this.assetMap([post.coverAssetId, post.shareImageAssetId]));
	}

	/** A new post is a draft. Its address comes from the English title unless one is given. */
	async create(body: BlogPostWrite, actorUserId: string | null): Promise<AdminBlogPostRow> {
		const english = body.title['en']?.trim();
		if (!english)
			throw new BadRequestException(
				codedRefusal('english_title_needed', 'A post needs an English title', 'title'),
			);
		await this.checkDay(body.publishedAt, null);
		const id = `blg_${randomUUID()}`;
		await addingOnce(
			this.transactions,
			'blogPost',
			async (context) => {
				const slug = await this.freeSlug(body.slug ?? blogSlugFrom(english), null);
				await this.posts.save(
					BlogPost.parse({
						id,
						slug,
						status: 'draft',
						publishedAt: body.publishedAt ?? null,
						...(await this.fields(body)),
					}),
				);
				await this.writeCoverText(body);
				await this.record(actorUserId, 'blog.post.create', id, { slug }, context);
			},
			() => ({ id }),
		);
		return this.detail(id);
	}

	/**
	 * Saves the form, over the copy it was filled from: an older one is refused. A changed address leaves a permanent
	 * redirect from the old one.
	 */
	async update(id: string, body: BlogPostUpdate, actorUserId: string | null): Promise<AdminBlogPostRow> {
		const seen = await this.requirePost(id);
		if (!body.title['en']?.trim())
			throw new BadRequestException(
				codedRefusal('english_title_needed', 'A post needs an English title', 'title'),
			);
		await this.checkDay(body.publishedAt, seen.publishedAt);
		await this.inTransaction(async (context) => {
			// The post as it is now: one taken down meanwhile stays down, and an address somebody gave it leaves its row.
			const current = await this.requirePost(seen.id);
			refuseOlderCopy(body.expectedUpdatedAt, current.updatedAt ?? null);
			const slug =
				body.slug && body.slug !== current.slug ? await this.freeSlug(body.slug, current.id) : current.slug;
			const next = BlogPost.parse({
				...current,
				...(await this.fields(body)),
				slug,
				publishedAt: body.publishedAt === undefined ? current.publishedAt : body.publishedAt,
			});
			// A live post keeps every language complete: an edit that empties one is refused.
			if (next.status === 'live') {
				const gaps = await this.gaps(next);
				if (gaps.length) throw gapRefusal(gaps);
			}
			const saved = await this.posts.save(next);
			const [from, to] = [postPath(current.slug), postPath(slug)];
			if (from !== to)
				await this.followAddresses(
					{ moves: [{ from, to }], live: next.status === 'live' ? [to] : [] },
					current.id,
					actorUserId,
					context,
				);
			await this.writeCoverText(body, body.coverTextRead);
			await this.record(
				actorUserId,
				'blog.post.save',
				current.id,
				{ slug, status: saved.status, ...(slug !== current.slug ? { previousSlug: current.slug } : {}) },
				context,
			);
		});
		return this.detail(seen.id);
	}

	/** The one check behind Go Live, from the form and from the list. */
	async goLive(id: string, actorUserId: string | null): Promise<GoLiveResult> {
		return this.inTransaction(async (context) => {
			const post = await this.requirePost(id);
			const gaps = await this.gaps(post);
			if (gaps.length) return GoLiveResult.parse({ live: false, gaps });
			if (post.status !== 'live') {
				await this.posts.save({
					...post,
					status: 'live',
					publishedAt: post.publishedAt ?? new Date().toISOString(),
				});
				// Its address is a page now: an old address of another post, or a row somebody typed, ends here.
				await this.followAddresses({ moves: [], live: [postPath(post.slug)] }, post.id, actorUserId, context);
				await this.record(actorUserId, 'blog.post.go-live', post.id, { slug: post.slug }, context);
			}
			return GoLiveResult.parse({ live: true, gaps: [] });
		});
	}

	/** Takes a post off the shop. Its address answers "not found" until it is live again. */
	async takeDown(id: string, actorUserId: string | null): Promise<void> {
		await this.inTransaction(async (context) => {
			const post = await this.requirePost(id);
			if (post.status === 'draft') return;
			await this.posts.save({ ...post, status: 'draft' });
			await this.record(actorUserId, 'blog.post.take-down', post.id, { slug: post.slug }, context);
		});
	}

	/** Deletes a post. One that was ever published leaves its address answering "gone" (410). */
	async remove(id: string, actorUserId: string | null): Promise<void> {
		await this.inTransaction(async (context) => {
			const post = await this.requirePost(id);
			await this.posts.remove(post.id);
			if (post.publishedAt)
				await saveOldAddress(
					this.redirects,
					{
						sourcePath: postPath(post.slug),
						statusCode: 410,
						reason: 'manual',
						entityType: 'blog_post',
						entityId: post.id,
					},
					context,
				);
			await this.record(actorUserId, 'blog.post.delete', post.id, { slug: post.slug }, context);
		});
	}

	/** The day a post carries: any past one, and one to come no further ahead than plans go. An unchanged one stays. */
	private async checkDay(sent: string | null | undefined, saved: string | null): Promise<void> {
		if (!sent) return;
		await this.dates?.check('blogPost.publishedAt', istDay(sent), { person: null, saved: saved && istDay(saved) });
	}

	private async gaps(post: BlogPost) {
		const cover = post.coverAssetId ? await this.assets.findById(post.coverAssetId) : null;
		const usable = cover && !cover.deletedAt ? cover : null;
		// One read after the other: they are part of the step that saves the post.
		const categories = await this.categories.findManyByIds(post.categoryIds);
		const tags = await this.tags.findManyByIds(post.tagIds);
		return blogGoLiveGaps({
			post,
			locales: this.languages.shop(),
			coverAlt: usable ? usable.text.alt : null,
			coverReady:
				!!usable &&
				usable.processing.state === 'ready' &&
				usable.derivatives.some((row) => row.role === 'blog'),
			categories,
			tags,
		});
	}

	/**
	 * The stored fields of a write: text cleaned, the article sanitised, pictures and terms checked. The terms are held
	 * in the running step, so one deleted at the same moment is taken off this post too.
	 */
	private async fields(body: BlogPostWrite) {
		await this.requireBlogPicture(body.coverAssetId);
		await this.requireBlogPicture(body.shareImageAssetId);
		const categoryIds = [...new Set(body.categoryIds)];
		const tagIds = [...new Set(body.tagIds)];
		if ((await this.categories.hold(categoryIds)).length !== categoryIds.length) {
			throw new BadRequestException(
				codedRefusal('picked_blog_category_not_found', 'Unknown blog category', 'categoryIds'),
			);
		}
		if ((await this.tags.hold(tagIds)).length !== tagIds.length) {
			throw new BadRequestException(codedRefusal('picked_blog_tag_not_found', 'Unknown blog tag', 'tagIds'));
		}
		const author = clean(body.author);
		return {
			title: clean(body.title),
			excerpt: clean(body.excerpt),
			content: cleanHtml(body.content),
			coverAssetId: body.coverAssetId,
			shareImageAssetId: body.shareImageAssetId,
			// Only the post's own pictures keep a stored version.
			imageVersions: Object.fromEntries(
				Object.entries(body.imageVersions ?? {}).filter(
					([assetId]) => assetId === body.coverAssetId || assetId === body.shareImageAssetId,
				),
			),
			categoryIds,
			tagIds,
			featured: body.featured,
			sticky: body.sticky,
			author: Object.keys(author).length ? author : { ...DEFAULT_BLOG_AUTHOR },
			seoTitle: clean(body.seoTitle),
			seoDescription: clean(body.seoDescription),
		};
	}

	private async requireBlogPicture(assetId: string | null): Promise<void> {
		if (!assetId) return;
		const asset = await this.assets.findById(assetId);
		if (!asset || asset.deletedAt)
			throw new BadRequestException(
				codedRefusal('picked_picture_not_found', 'That picture is not in the media library', 'coverAssetId'),
			);
		// A photo with a ready Blog cover version, whatever it was first uploaded for (media step 4d).
		if (!servesProfile(asset, ['blog_cover_2x1']))
			throw new BadRequestException(
				codedRefusal('blog_picture_needs_cover', 'Blog pictures need a Blog cover 2:1 version', 'coverAssetId'),
			);
	}

	/** The cover's alt, title and caption live on the picture, so every place it shows reads them. */
	private async writeCoverText(body: BlogPostWrite, read?: BlogCoverText): Promise<void> {
		const words = body.coverText;
		if (!body.coverAssetId || !words || !COVER_WORDS.some((field) => Object.keys(words[field]).length)) return;
		// fields() has already refused a cover that is not in the media library.
		const asset = (await this.assets.findById(body.coverAssetId)) as MediaAsset;
		// The photo's words are changed on other pages too: the ones to write still say what the form read.
		if (read)
			for (const field of COVER_WORDS)
				for (const locale of Object.keys(words[field]))
					refuseOlderCopy(read[field][locale] ?? '', asset.text[field][locale] ?? '');
		const merge = (stored: Record<string, string>, typed: Record<string, string>) => ({
			...stored,
			...Object.fromEntries(Object.entries(typed).map(([locale, value]) => [locale, value.trim()])),
		});
		await this.assets.change(asset.id, {
			text: {
				alt: merge(asset.text.alt, words.alt),
				title: merge(asset.text.title, words.title),
				caption: merge(asset.text.caption, words.caption),
			},
		});
	}

	private async freeSlug(base: string, ownId: string | null): Promise<string> {
		const root = blogSlugFrom(base);
		if (!root)
			throw new BadRequestException(
				codedRefusal(
					'web_address_needs_english',
					'A post needs an address made of English letters or digits',
					'slug',
				),
			);
		for (let attempt = 1; ; attempt += 1) {
			const slug = attempt === 1 ? root : `${root}-${attempt}`;
			const taken = await this.posts.findBySlug(slug);
			if (!taken || taken.id === ownId) return slug;
		}
	}

	private async requirePost(id: string): Promise<BlogPost> {
		return foundPost((await this.posts.findById(id)) ?? (await this.posts.findBySlug(id)));
	}

	private row(post: BlogPost, assets: Map<string, MediaAsset>): AdminBlogPostRow {
		return {
			post,
			cover: this.image(post.coverAssetId, assets),
			shareImage: this.image(post.shareImageAssetId, assets),
		};
	}

	private image(id: string | null, assets: Map<string, MediaAsset>): AdminBlogImage | null {
		const asset = id ? assets.get(id) : undefined;
		if (!asset) return null;
		const resolved = resolveImage({
			asset,
			getUrl: (key) => this.storage.getUrl(key),
			locale: 'en',
			fallbackLocale: 'en',
			roles: PREVIEW_ROLES,
		});
		const sources = resolved?.roles['blog'] ?? [];
		const preview = sources.find((source) => source.width >= 800) ?? sources.at(-1);
		return {
			id: asset.id,
			url: preview?.url ?? '',
			alt: asset.text.alt,
			title: asset.text.title,
			caption: asset.text.caption,
		};
	}

	private async assetMap(ids: readonly (string | null)[]): Promise<Map<string, MediaAsset>> {
		const wanted = [...new Set(ids.filter((id): id is string => !!id))];
		if (!wanted.length) return new Map();
		return new Map((await this.assets.findManyByIds(wanted)).map((asset) => [asset.id, asset]));
	}

	// ── Categories and tags ────────────────────────────────────────────────────

	listTerms(kind: TermKind): Promise<BlogCategory[] | BlogTag[]> {
		return kind === 'category' ? this.categories.list() : this.tags.list();
	}

	/**
	 * Adds a category or tag (no id), or saves one over the copy its form was filled from: an older one is refused. Live
	 * needs a name in every language; otherwise nothing is saved and the gaps come back, the same answer Go Live gives.
	 */
	saveTerm(
		kind: TermKind,
		id: null,
		body: BlogCategoryWrite | BlogTagWrite,
		actorUserId: string | null,
	): Promise<SavedTerm>;
	saveTerm(
		kind: TermKind,
		id: string,
		body: BlogCategoryUpdate | BlogTagUpdate,
		actorUserId: string | null,
	): Promise<SavedTerm>;
	async saveTerm(
		kind: TermKind,
		id: string | null,
		body: BlogCategoryWrite | BlogTagWrite,
		actorUserId: string | null,
	): Promise<SavedTerm> {
		const name = clean(body.name);
		if (!name['en'])
			throw new BadRequestException(codedRefusal('english_name_needed', 'A name in English is required', 'name'));
		const gaps = body.status === 'live' ? blogTermGaps({ name }, this.languages.shop()) : [];
		if (gaps.length) throw gapRefusal(gaps);
		const repository = this.termRepository(kind);
		return this.inTransaction(async (context) => {
			const existing = id ? await repository.findById(id) : null;
			if (id && !existing) throw termNotFound(kind);
			if (existing) refuseOlderCopy((body as BlogTagUpdate).expectedUpdatedAt, existing.updatedAt ?? null);
			const sameSlug = await repository.findBySlug(body.slug);
			if (sameSlug && sameSlug.id !== id)
				throw new BadRequestException(
					codedRefusal('web_address_taken', 'That address is already taken', 'slug'),
				);
			const termId = existing?.id ?? `${kind === 'category' ? 'bcat' : 'btag'}_${randomUUID()}`;
			const base = {
				id: termId,
				slug: body.slug,
				name,
				description: clean(body.description),
				status: body.status,
			};
			const term =
				kind === 'category'
					? BlogCategory.parse({
							...base,
							displayOrder:
								(body as BlogCategoryWrite).displayOrder ??
								(existing as BlogCategory | null)?.displayOrder ??
								0,
						})
					: BlogTag.parse(base);
			await (repository as BlogCategoryRepository | BlogTagRepository).save(term as never);
			// A term taken off the shop takes no live post with it: the posts keep the term, and the
			// shop lists only live terms.
			await this.record(
				actorUserId,
				`blog.${kind}.save`,
				termId,
				{ slug: body.slug, status: body.status },
				context,
			);
			return { id: termId, gaps: [] };
		});
	}

	async removeTerm(kind: TermKind, id: string, actorUserId: string | null): Promise<void> {
		const repository = this.termRepository(kind);
		await this.inTransaction(async (context) => {
			const term = await repository.findById(id);
			if (!term) throw termNotFound(kind);
			await this.posts.detachTerm(kind, id);
			await repository.remove(id);
			await this.record(actorUserId, `blog.${kind}.delete`, id, { slug: term.slug }, context);
		});
	}

	private termRepository(kind: TermKind): BlogCategoryRepository | BlogTagRepository {
		return kind === 'category' ? this.categories : this.tags;
	}

	private async record(
		actorUserId: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		/** The step's own transaction, so that the step and its line are saved together. */
		context?: TransactionContext,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'blog',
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

/** A blog category or tag that is not there: another person deleted it while its page was open. */
const termNotFound = (kind: TermKind): NotFoundException =>
	new NotFoundException(
		kind === 'category'
			? codedRefusal('blog_category_not_found', 'No such blog category', 'category')
			: codedRefusal('blog_tag_not_found', 'No such blog tag', 'tag'),
	);

/**
 * The post asked for, or "No such post". Kept out of the async method: V8 counted the branches of a check right
 * after an await as never run (or less than never).
 */
function foundPost(post: BlogPost | null): BlogPost {
	if (!post) throw new NotFoundException(codedRefusal('blog_post_not_found', 'No such post', 'post'));
	return post;
}
