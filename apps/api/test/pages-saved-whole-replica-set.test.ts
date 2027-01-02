import {
	BlogCategoryModel,
	BlogPostModel,
	BlogTagModel,
	connectMongo,
	disconnectMongo,
	getMongoose,
	LegalPageRevisionModel,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoBlogCategoryRepository,
	MongoBlogPostRepository,
	MongoBlogTagRepository,
	MongoContentBlockRepository,
	MongoLegalPageRepository,
	MongoMediaAssetRepository,
	MongoPageLayoutRepository,
	MongoProductTagRepository,
	MongoSavedBlockRepository,
	MongoSeoRedirectRepository,
	MongoSiteSettingsRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	type AdminBuilderPage,
	type BlogPost,
	BlogPostUpdate,
	BlogPostWrite,
	BlogTagWrite,
	EMPTY_PAGE_SETTINGS,
	type LegalPage,
	type LegalPageUpdate,
	LegalPageWrite,
	MediaAsset,
	MediaVersion,
	PageSection,
	PageSettings,
	type SavedBlock,
} from '@saha-textile/contracts';
import type { MediaJob } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlogAdminService } from '../src/blog/blog-admin.service';
import { ProductTagsService } from '../src/catalog/product-tags.service';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { LanguageStore } from '../src/languages/language-store';
import { LegalPagesService } from '../src/legal/legal-pages.service';
import { PageBlocksService } from '../src/page-builder/page-blocks.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { GO_LIVE_PERMISSION, PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { canRun } from './accuracy/boot';

/**
 * Every save of the shop's pages, the blog and the legal pages is saved whole with its line in the edit log, once, and
 * never over what somebody else saved beside it: the shipping services and the stores' own rows on the replica set. Each
 * save is stopped as its line is written, sent again, and sent twice at the same moment.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_pages_whole_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/pages-saved-whole-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_pages_whole_test';
const ACTOR = 'adm_1';
const OWNER = [GO_LIVE_PERMISSION];
const LONG_AGO = '2026-10-01T00:00:00.000Z';
const at = (minute: number) => new Date(Date.parse('2026-12-01T06:00:00.000Z') + minute * 60_000);

const section = (fields: Record<string, unknown>) => PageSection.parse(fields);
const letter = section({ id: 'news', type: 'newsletter', title: { en: 'Join us', bn: 'যোগ দিন' } });
const row = (id: string, over: Record<string, unknown> = {}) =>
	section({ id, type: 'product_row', title: { en: 'New', bn: 'নতুন' }, ...over });
const banner = (assetId: string) =>
	section({
		id: 'hero',
		type: 'banner_arrangement',
		pieces: [
			{
				name: 'main',
				pictures: [
					{
						images: { desktop: assetId },
						versions: { [assetId]: 'banner.as_is' },
						alt: { en: 'A red saree', bn: 'লাল শাড়ি' },
					},
				],
			},
		],
	});

describe.skipIf(!canRun())('a save of the shop’s pages and blog is whole, and there once', { timeout: 60_000 }, () => {
	const layouts = new MongoPageLayoutRepository();
	const savedBlocks = new MongoSavedBlockRepository();
	const legal = new MongoLegalPageRepository();
	const posts = new MongoBlogPostRepository();
	const categories = new MongoBlogCategoryRepository();
	const tags = new MongoBlogTagRepository();
	const productTags = new MongoProductTagRepository();
	const assets = new MongoMediaAssetRepository();
	const settings = new MongoSiteSettingsRepository();
	const admins = new MongoAdminUserRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();
	const languages = LanguageStore.fixed(['en', 'bn']);
	const storage = { getUrl: (key: string) => `https://cdn.example.test/${key}` } as never;
	let jobs: MediaJob[] = [];
	const queue = { enqueue: async (job: MediaJob) => void jobs.push(job) };

	const builder = new PageBuilderService(
		layouts,
		languages,
		admins,
		assets,
		storage,
		settings,
		new MongoContentBlockRepository(),
		audit,
		queue,
		null,
		null,
		transactions,
		new WaitingMediaJobs(new WaitingMessages(new MongoWaitingMessageRepository()), queue, assets),
	);
	/** One server's own copy of the service. */
	const onServer = () =>
		new PageGoLiveService(
			layouts,
			savedBlocks,
			builder,
			languages,
			settings,
			{ findBySlug: async () => null },
			posts,
			{ findByKey: async () => null },
			{ findActive: async () => null },
			null,
			null,
			{ isAdministrator: async () => true },
		);
	const goLive = onServer();
	const blocks = new PageBlocksService(savedBlocks, layouts, admins, audit, transactions);
	const legalPages = new LegalPagesService(legal, languages, admins, assets, storage, audit, transactions);
	const blog = new BlogAdminService(
		posts,
		categories,
		tags,
		assets,
		new MongoSeoRedirectRepository(),
		storage,
		languages,
		audit,
		null,
		null,
		transactions,
	);
	const labels = new ProductTagsService(productTags, {} as never, transactions, {} as never, audit);

	/** The line in the edit log, where a save is stopped; `after` so many lines that are still written. */
	const append = MongoAuditLogRepository.prototype.append;
	const line = vi.spyOn(MongoAuditLogRepository.prototype, 'append');
	const stopped = (after = 0) => {
		for (let told = 0; told < after; told += 1)
			line.mockImplementationOnce((...entry) => append.apply(audit, entry));
		line.mockRejectedValueOnce(new Error('the server stopped'));
	};
	const lines = async (action: string) =>
		(await audit.list({ page: 1, pageSize: 200 })).items.filter((entry) => entry.action === action);
	const both = async (press: (index: number) => Promise<unknown>) =>
		(await Promise.allSettled([press(0), press(1)])).map((one) => one.status).sort();

	const saved = async (): Promise<string> => {
		const db = getMongoose().connection.db;
		const names = (await db?.listCollections().toArray())?.map(({ name }) => name).sort() ?? [];
		const rows: [string, unknown[]][] = [];
		for (const name of names) {
			const found = (await db?.collection(name).find().sort({ _id: 1 }).toArray()) ?? [];
			if (found.length) rows.push([name, found]);
		}
		return JSON.stringify(rows);
	};

	/**
	 * Stops `method` of a store in the middle of somebody's save, once: `reached` resolves there, and `goOn` lets it run
	 * on. What the test does in between is done by another person.
	 */
	const pausedAt = <S extends object, K extends keyof S>(store: S, method: K, when: 'before' | 'after') => {
		let reached = () => {};
		let goOn = () => {};
		const there = new Promise<void>((resolve) => (reached = resolve));
		const further = new Promise<void>((resolve) => (goOn = resolve));
		const prototype = Object.getPrototypeOf(store) as Record<PropertyKey, (...args: never[]) => Promise<unknown>>;
		const own = prototype[method as PropertyKey] as (...args: never[]) => Promise<unknown>;
		const spy = vi.spyOn(prototype, method as string).mockImplementationOnce(async function (
			this: unknown,
			...args: never[]
		) {
			const pause = async () => {
				reached();
				await further;
			};
			if (when === 'before') await pause();
			const answer = await own.apply(this, args);
			if (when === 'after') await pause();
			return answer;
		});
		return { there, goOn: () => goOn(), restore: () => spy.mockRestore() };
	};

	// ── What stands in the shop before a press ─────────────────────────────────────────────────────────

	const filled = PageSettings.parse({
		title: { en: 'Sarees', bn: 'শাড়ি' },
		description: { en: 'Woven', bn: 'বোনা' },
		heading: { en: 'Saha Textile', bn: 'সাহা টেক্সটাইল' },
	});
	const layout = async (name: string, sections: PageSection[] = [letter]) => {
		const request = { name, start: 'blank', copyOf: null, template: null, bringPictures: false } as const;
		const { layout: made } = await builder.createLayout(ACTOR, 'home', request, at(0));
		const { draft } = await builder.saveDraft(ACTOR, made.id, { sections, expectedDraftId: null }, at(0));
		return { id: made.id, draft: draft?.id ?? '' };
	};
	const asked = (draft: string, over: Record<string, unknown> = {}) => ({
		expectedDraftId: draft,
		from: null,
		until: null,
		handBackTo: null,
		whenReady: false,
		...over,
	});
	const home = async () => (await layouts.page('home', 'page')) ?? { schedule: [], pending: [], safeMode: null };
	/** Everyday went live, then Puja: Puja shows, and Everyday can be put back. */
	const twoLive = async () => {
		const everyday = await layout('Everyday');
		const puja = await layout('Puja', [row('new'), letter]);
		await goLive.goLive(ACTOR, everyday.id, asked(everyday.draft), OWNER, at(1));
		await goLive.goLive(ACTOR, puja.id, asked(puja.draft), OWNER, at(2));
		return { everyday, puja };
	};
	const photo = async (id: string, profileKey: string, state: 'ready' | 'making', role: string) => {
		await assets.create(
			MediaAsset.parse({
				id,
				kind: 'image',
				purpose: 'banner',
				visibility: 'public',
				originalFormat: 'image/jpeg',
				originalStorageKey: `media/${id}/original.jpg`,
				originalByteSize: 1000,
				slug: id.replaceAll('_', '-'),
				displayName: `${id}.jpg`,
				width: 3380,
				height: 1000,
				text: { alt: { en: 'A red saree', bn: 'লাল শাড়ি' } },
				versions: [
					MediaVersion.parse({
						id: `${profileKey}.as_is`,
						profileKey,
						fill: 'as_is',
						profileVersion: 1,
						state,
						error: null,
						createdAt: LONG_AGO,
					}),
				],
				derivatives: [
					{
						role,
						storageKey: `media/${id}/${role}-1690w-0a1b2c3d.webp`,
						width: 1690,
						height: 500,
						byteSize: 10,
						format: 'image/webp',
						roleVersion: 1,
						versionId: `${profileKey}.as_is`,
					},
				],
				processing: { state: 'ready', attempts: 1, error: null, processedAt: LONG_AGO },
			}),
		);
		return id;
	};
	const pictureReady = async (id: string) => {
		const versions = ((await assets.findById(id)) as MediaAsset).versions?.map((one) => ({
			...one,
			state: 'ready' as const,
		}));
		await assets.change(id, { versions });
	};
	/** A layout that waits to go live until its banner is made. */
	const waiting = async (name: string, minute: number) => {
		const picture = await photo(`med_${name.toLowerCase()}`, 'banner', 'making', 'banner');
		const made = await layout(name, [banner(picture)]);
		await goLive.goLive(ACTOR, made.id, asked(made.draft, { whenReady: true }), OWNER, at(minute));
		return { ...made, picture };
	};
	const legalWrite = (content: string) =>
		LegalPageWrite.parse({
			title: { en: 'Shipping Policy', bn: 'শিপিং নীতি' },
			content: { en: `<p>${content}</p>`, bn: '<p>বাংলা</p>' },
		});
	const legalPage: LegalPage = {
		...legalWrite('First'),
		slug: 'shipping-policy',
		version: 1,
		updatedAt: LONG_AGO,
		updatedBy: null,
	};
	/** The form of the legal page, filled from the page as it is now. */
	const legalEdit = async (content: string): Promise<LegalPageUpdate> => ({
		...legalWrite(content),
		expectedUpdatedAt: (await legal.find('shipping-policy'))?.updatedAt ?? null,
	});
	const words = (en: string) => ({ en, bn: 'আসল বেনারসি' });
	const post = (over: Record<string, unknown> = {}) =>
		BlogPostWrite.parse({
			title: words('A real Banarasi'),
			excerpt: words('How to tell'),
			content: words('<p>Look at the back</p>'),
			author: words('Saha Textile'),
			seoTitle: words('A real Banarasi'),
			seoDescription: words('How to tell'),
			coverAssetId: 'med_cover',
			categoryIds: ['bcat_1'],
			tagIds: ['btag_1'],
			...over,
		});
	const term = (id: string) => ({ id, slug: id.replace('_', '-'), name: words('Guides'), description: {} });
	const blogStands = async (status?: 'live') => {
		await photo('med_cover', 'blog_cover_2x1', 'ready', 'blog');
		await categories.save({ ...term('bcat_1'), status: 'live', displayOrder: 1 });
		await tags.save({ ...term('btag_1'), status: 'live' });
		const { id } = (await blog.create(post(), ACTOR)).post;
		if (status) expect(await blog.goLive(id, ACTOR)).toEqual({ live: true, gaps: [] });
		return id;
	};
	const stored = async (id: string) => (await posts.findById(id)) as BlogPost;
	/** The form of a saved post, filled from the post as it is now. */
	const edited = async (id: string, over: Record<string, unknown> = {}) =>
		BlogPostUpdate.parse({ ...post(over), expectedUpdatedAt: (await stored(id)).updatedAt });

	beforeAll(async () => {
		await connectMongo({ dbName: DATABASE, autoIndex: false });
	});
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		await Promise.all([BlogPostModel.syncIndexes(), BlogCategoryModel.syncIndexes(), BlogTagModel.syncIndexes()]);
		await layouts.saveSettings('home', 'page', filled, at(0).toISOString());
		await legal.createIfMissing(legalPage);
		jobs = [];
	});
	afterEach(() => void line.mockReset().mockImplementation((...entry) => append.apply(audit, entry)));
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	/** One press: the line it leaves, what stands before it, the press, and how many lines go before that line. */
	type Press = [
		what: string,
		action: string,
		before: () => Promise<unknown>,
		press: (made: never) => Promise<unknown>,
		after?: number,
	];
	type Made = { id: string; draft: string };
	const presses: Press[] = [
		[
			'the settings of a page',
			'page_builder.settings.save',
			() => builder.page('home'),
			({ settingsUpdatedAt: expectedUpdatedAt }: AdminBuilderPage) =>
				builder.saveSettings(ACTOR, 'home', { ...filled, headingShown: true, expectedUpdatedAt }, at(3)),
		],
		[
			'a draft',
			'page_layout.save_draft',
			() => builder.createLayout(ACTOR, 'home', { name: 'Puja', start: 'blank' } as never, at(0)),
			({ layout: { id } }: { layout: Made }) =>
				builder.saveDraft(ACTOR, id, { sections: [letter], expectedDraftId: null }, at(3)),
		],
		[
			'the name of a layout',
			'page_layout.rename',
			() => layout('Puja'),
			({ id }: Made) => builder.rename(ACTOR, id, { name: 'Winter' }, at(3)),
		],
		[
			'an earlier version brought back',
			'page_layout.bring_back',
			async () => {
				const first = await layout('Puja');
				const sections = [row('new'), letter];
				const next = { sections, expectedDraftId: first.draft };
				const { draft } = await builder.saveDraft(ACTOR, first.id, next, at(1));
				return { id: first.id, earlier: first.draft, draft: draft?.id };
			},
			({ id, earlier, draft }: Made & { earlier: string }) =>
				goLive.bringBack(ACTOR, id, { revisionId: earlier, expectedDraftId: draft }, at(3)),
			1,
		],
		[
			'a Go Live with its review answered',
			'page_layout.go_live',
			async () => {
				const made = await layout('Puja');
				await goLive.askReview('adm_2', made.id, 'Please look', at(1));
				return made;
			},
			({ id, draft }: Made) => goLive.goLive(ACTOR, id, asked(draft), OWNER, at(3)),
		],
		[
			'a Go Live that draws a linked block into a version of its own',
			'page_layout.go_live',
			async () => {
				const { block } = await blocks.create(ACTOR, { name: 'Join us', section: letter }, at(0));
				const words = { en: 'Join the list', bn: 'যোগ দিন' };
				await blocks.update(ACTOR, block.id, {
					name: 'Join us',
					section: { ...letter, title: words } as never,
					expectedUpdatedAt: block.updatedAt,
				});
				return layout('Puja', [{ ...letter, block: { id: block.id, linked: true } } as PageSection]);
			},
			({ id, draft }: Made) => goLive.goLive(ACTOR, id, asked(draft), OWNER, at(3)),
		],
		[
			'a Go Live that waits for its pictures',
			'page_layout.go_live_waiting',
			async () => layout('Puja', [banner(await photo('med_puja', 'banner', 'making', 'banner'))]),
			({ id, draft }: Made) => goLive.goLive(ACTOR, id, asked(draft, { whenReady: true }), OWNER, at(3)),
		],
		[
			'a waiting Go Live taken off',
			'page_layout.go_live_cancelled',
			() => waiting('Puja', 1),
			({ id }: Made) => goLive.cancelWaiting(ACTOR, 'home', id, at(3)),
		],
		[
			'a waiting Go Live that goes by itself',
			'page_layout.go_live',
			async () => pictureReady((await waiting('Puja', 1)).picture),
			() => goLive.settleWaiting(at(3)),
		],
		[
			'a waiting Go Live that can’t go any more',
			'page_layout.go_live_dropped',
			async () => {
				await waiting('Puja', 1);
				await layouts.saveSettings('home', 'page', EMPTY_PAGE_SETTINGS, at(2).toISOString());
			},
			() => goLive.settleWaiting(at(3)),
		],
		[
			'a switch taken off the schedule',
			'page_layout.cancel_switch',
			async () => {
				const made = await layout('Puja');
				const from = at(60).toISOString();
				await goLive.goLive(ACTOR, made.id, asked(made.draft, { from }), OWNER, at(1));
				return { revisionId: made.draft, from };
			},
			(off: { revisionId: string; from: string }) => goLive.cancelSwitch(ACTOR, 'home', off, at(3)),
		],
		[
			'a layout put back',
			'page_layout.put_back',
			twoLive,
			({ everyday }: { everyday: Made }) => goLive.putBack(ACTOR, 'home', { revisionId: everyday.draft }, at(3)),
		],
		[
			'safe mode',
			'page_builder.safe_mode_on',
			async () => undefined,
			() => goLive.safeMode(ACTOR, 'home', true, at(3)),
		],
		[
			'a review asked for',
			'page_layout.ask_review',
			() => layout('Puja'),
			({ id }: Made) => goLive.askReview(ACTOR, id, 'Please look', at(3)),
		],
		[
			'a review closed',
			'page_layout.review_closed',
			async () => {
				const made = await layout('Puja');
				await goLive.askReview('adm_2', made.id, '', at(1));
				return made;
			},
			({ id }: Made) => goLive.closeReview(ACTOR, id, OWNER),
		],
		[
			'a saved block',
			'page_block.update',
			() => blocks.create(ACTOR, { name: 'Join us', section: letter }, at(0)),
			({ block: { id, updatedAt: expectedUpdatedAt } }: { block: SavedBlock }) =>
				blocks.update(ACTOR, id, { name: 'Join the list', section: letter, expectedUpdatedAt }, at(3)),
		],
		[
			'a saved block deleted',
			'page_block.delete',
			() => blocks.create(ACTOR, { name: 'Join us', section: letter }, at(0)),
			({ block: { id } }: { block: Made }) => blocks.remove(ACTOR, id),
		],
		[
			'a legal page with the version it replaces',
			'legal_page.save',
			() => legalEdit('Second'),
			(write: LegalPageUpdate) => legalPages.save(ACTOR, 'shipping-policy', write, at(3)),
		],
		[
			'a new blog post with its cover’s words',
			'blog.post.create',
			() => blogStands(),
			() =>
				blog.create(post({ slug: 'second', coverText: { alt: words('Red'), title: {}, caption: {} } }), ACTOR),
		],
		[
			'a blog post at another address with its cover’s words',
			'blog.post.save',
			() => blogStands('live'),
			async (id: string) => {
				const coverText = { alt: words('Red'), title: {}, caption: {} };
				return blog.update(id, await edited(id, { slug: 'real-banarasi', coverText }), ACTOR);
			},
		],
		['a blog post that goes live', 'blog.post.go-live', () => blogStands(), (id: string) => blog.goLive(id, ACTOR)],
		[
			'a blog post taken down',
			'blog.post.take-down',
			() => blogStands('live'),
			(id: string) => blog.takeDown(id, ACTOR),
		],
		[
			'a blog post deleted, its address kept as gone',
			'blog.post.delete',
			() => blogStands('live'),
			(id: string) => blog.remove(id, ACTOR),
		],
		[
			'a new blog tag',
			'blog.tag.save',
			async () => undefined,
			() => blog.saveTerm('tag', null, BlogTagWrite.parse({ name: words('Silk'), slug: 'silk' }), ACTOR),
		],
		[
			'a blog tag deleted, off every post',
			'blog.tag.delete',
			() => blogStands(),
			() => blog.removeTerm('tag', 'btag_1', ACTOR),
		],
	] as never;

	it.each(presses)(
		'%s: nothing is saved without its line, and sent again it is there once',
		async (_what, action, before, press, after = 0) => {
			const made = (await before()) as never;
			const was = await saved();
			const told = (await lines(action)).length;
			stopped(after);
			await expect(press(made)).rejects.toThrow('the server stopped');
			expect(await saved()).toBe(was);
			await press(made);
			expect(await saved()).not.toBe(was);
			expect(await lines(action)).toHaveLength(told + 1);
		},
	);

	it('asks for the shop’s page only once what shows is saved', async () => {
		const made = await layout('Puja');
		jobs = [];
		stopped();
		await expect(goLive.goLive(ACTOR, made.id, asked(made.draft), OWNER, at(3))).rejects.toThrow();
		expect(jobs).toEqual([]);
		await goLive.goLive(ACTOR, made.id, asked(made.draft), OWNER, at(3));
		expect(jobs).toMatchObject([{ type: 'page-warm', pageType: 'home' }]);
	});

	describe('two presses at the same moment', () => {
		it('put one switch on the schedule, with one line', async () => {
			const made = await layout('Puja');
			expect(await both(() => goLive.goLive(ACTOR, made.id, asked(made.draft), OWNER, at(3)))).toEqual([
				'fulfilled',
				'fulfilled',
			]);
			expect((await home()).schedule).toHaveLength(1);
			expect(await lines('page_layout.go_live')).toHaveLength(1);
		});

		it('put one layout back, and the one it took over from does not return', async () => {
			const { everyday } = await twoLive();
			const offered = { revisionId: everyday.draft };
			// Two clocks a little apart: whichever is saved first, the other one finds it done.
			await both((index) => goLive.putBack(ACTOR, 'home', offered, at(3 + index)));
			const { schedule } = await home();
			expect(schedule).toHaveLength(3);
			expect(schedule.at(-1)?.layoutId).toBe(everyday.id);
			expect(await lines('page_layout.put_back')).toHaveLength(1);
		});

		it('let one waiting Go Live go once, from two servers', async () => {
			const made = await waiting('Puja', 1);
			await pictureReady(made.picture);
			const went = await Promise.all([goLive.settleWaiting(at(3)), onServer().settleWaiting(at(3))]);
			expect(went[0] + went[1]).toBe(1);
			expect(await home()).toMatchObject({ pending: [], schedule: [{ layoutId: made.id }] });
			expect((await home()).schedule).toHaveLength(1);
			expect(await lines('page_layout.go_live')).toHaveLength(1);
		});

		it('keep two Go Lives that start to wait, and two switches that go on the schedule', async () => {
			const first = await layout('Puja', [banner(await photo('med_puja', 'banner', 'making', 'banner'))]);
			const second = await layout('Winter', [banner(await photo('med_winter', 'banner', 'making', 'banner'))]);
			await both((index) => {
				const { id, draft } = index ? first : second;
				return goLive.goLive(ACTOR, id, asked(draft, { whenReady: true }), OWNER, at(3));
			});
			const ids = (await home()).pending.map(({ entry }) => entry.layoutId).sort();
			expect(ids).toEqual([first.id, second.id].sort());
		});

		it('save a legal page from one copy as one version, and refuse the other, with the one it replaced kept', async () => {
			const forms = [await legalEdit('Theirs'), await legalEdit('Ours')];
			const ended = await both((index) =>
				legalPages.save(`adm_${index}`, 'shipping-policy', forms[index] as LegalPageUpdate, at(3)),
			);
			expect(ended).toEqual(['fulfilled', 'rejected']);
			expect((await legal.find('shipping-policy'))?.version).toBe(2);
			const kept = await LegalPageRevisionModel.find().lean().exec();
			expect(kept.map(({ version, content }) => [version, content['en']])).toEqual([[1, '<p>First</p>']]);
		});

		it('give two posts of one title each an address of its own', async () => {
			await blogStands();
			await both(() => blog.create(post({ title: words('Winter care') }), ACTOR));
			const slugs = (await posts.list({ page: 1, pageSize: 10 })).items.map(({ slug }) => slug).sort();
			expect(slugs).toEqual(['a-real-banarasi', 'winter-care', 'winter-care-2']);
		});
	});

	describe('what somebody else saves in the middle of it', () => {
		it('a Go Live asked for while the worker checks the waiting ones still waits', async () => {
			const first = await waiting('Puja', 1);
			await pictureReady(first.picture);
			const pause = pausedAt(layouts, 'revision', 'before');
			const worker = goLive.settleWaiting(at(3));
			await pause.there;
			const second = await waiting('Winter', 2);
			pause.goOn();
			expect(await worker).toBe(1);
			pause.restore();
			const page = await home();
			expect(page.pending.map(({ entry }) => entry.layoutId)).toEqual([second.id]);
			expect(page.schedule.map(({ layoutId }) => layoutId)).toEqual([first.id]);
		});

		it('a switch put on the schedule while another is taken off stays on it', async () => {
			const first = await layout('Puja');
			const second = await layout('Winter');
			const from = at(60).toISOString();
			await goLive.goLive(ACTOR, first.id, asked(first.draft, { from }), OWNER, at(1));
			const pause = pausedAt(layouts, 'setSchedule', 'before');
			const cancelling = goLive.cancelSwitch(ACTOR, 'home', { revisionId: first.draft, from }, at(3));
			await pause.there;
			await goLive.goLive(ACTOR, second.id, asked(second.draft, { from: at(90).toISOString() }), OWNER, at(3));
			pause.goOn();
			await cancelling;
			pause.restore();
			expect((await home()).schedule.map(({ layoutId }) => layoutId)).toEqual([second.id]);
		});

		it('a draft saved while Go Live was being checked is not put live unread: Go Live is refused', async () => {
			const made = await layout('Puja');
			const pause = pausedAt(settings, 'get', 'before');
			const going = goLive.goLive(ACTOR, made.id, asked(made.draft), OWNER, at(3)).catch((error) => error);
			await pause.there;
			const next = { sections: [row('new'), letter], expectedDraftId: made.draft };
			await builder.saveDraft('adm_2', made.id, next, at(3));
			pause.goOn();
			expect(await going).toMatchObject({ status: 409, response: { issues: [{ code: 'layout_moved_on' }] } });
			pause.restore();
			expect((await home()).schedule).toEqual([]);
		});

		it('a product tag that a draft starts to name while it is being deleted is not deleted', async () => {
			await productTags.save({ id: 'tag_1', name: 'Puja', description: '', revision: 0 } as never, null);
			const made = await layout('Puja');
			const pause = pausedAt(productTags, 'uses', 'after');
			const deleting = labels.remove('tag_1', ACTOR).catch((error) => error);
			await pause.there;
			const named = [row('puja', { source: 'tag', sourceIds: ['tag_1'] }), letter];
			await builder.saveDraft('adm_2', made.id, { sections: named, expectedDraftId: made.draft }, at(3));
			pause.goOn();
			expect(await deleting).toMatchObject({ response: { issues: [{ code: 'product_tag_in_use' }] } });
			pause.restore();
			expect(await productTags.findById('tag_1')).not.toBeNull();
		});

		it('a blog tag that a post starts to name while it is being deleted is taken off that post too', async () => {
			const id = await blogStands();
			await blog.update(id, await edited(id, { tagIds: [] }), ACTOR);
			const naming = await edited(id);
			const pause = pausedAt(posts, 'detachTerm', 'after');
			const deleting = blog.removeTerm('tag', 'btag_1', ACTOR);
			await pause.there;
			await blog.update(id, naming, 'adm_2');
			pause.goOn();
			await deleting;
			pause.restore();
			expect((await stored(id)).tagIds).toEqual([]);
			expect(await tags.findById('btag_1')).toBeNull();
		});

		it('a post taken down while it is being saved stays down: its form is older now, and is refused', async () => {
			const id = await blogStands('live');
			const form = await edited(id, { title: words('A true Banarasi') });
			const pause = pausedAt(posts, 'save', 'before');
			const saving = blog.update(id, form, ACTOR).catch((error) => error);
			await pause.there;
			await blog.takeDown(id, 'adm_2');
			pause.goOn();
			expect(await saving).toMatchObject({ status: 409, response: { issues: [{ code: 'stale_revision' }] } });
			pause.restore();
			expect(await stored(id)).toMatchObject({ status: 'draft', title: { en: 'A real Banarasi' } });
			await blog.update(id, await edited(id, { title: words('A true Banarasi') }), ACTOR);
			expect(await stored(id)).toMatchObject({ status: 'draft', title: { en: 'A true Banarasi' } });
		});
	});
});
