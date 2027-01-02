import type { PageSection } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	BuilderPageModel,
	CategoryModel,
	PageLayoutModel,
	PageLayoutRevisionModel,
	PreviewCodeModel,
	ProductTagModel,
	SavedBlockModel,
} from '../src/models/index';
import {
	MongoPageLayoutRepository,
	MongoSavedBlockRepository,
	sectionAssetIds,
} from '../src/repositories/page-layout.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

const common = {
	schemaVersion: 1,
	hidden: false,
	screens: { phone: true, tablet: true, computer: true },
	languages: 'all' as const,
	from: null,
	until: null,
	look: { spaceAbove: 'none', spaceBelow: 'm', width: 'page', align: 'start', background: 'none' } as const,
	block: null,
};
const picture = (desktop: string, phone: string | null = null) => ({
	images: { desktop, tablet: null, phone },
	localeImages: { bn: { desktop: `${desktop}_bn`, tablet: null, phone: null } },
	versions: {},
	containsText: false,
	heading: {},
	subheading: {},
	ctaLabel: {},
	spot: 'middle_start' as const,
	ink: 'brand_dark' as const,
	backing: 'none' as const,
	link: null,
	alt: { en: 'a', bn: 'b' },
	decorative: false,
	from: null,
	until: null,
});
const hero: PageSection = {
	...common,
	id: 'hero',
	type: 'banner_arrangement',
	arrangement: 'hero_full',
	phoneSides: 'below_side_by_side',
	pieces: [
		{
			name: 'main',
			pictures: [picture('med_pb_1', 'med_pb_1p'), picture('med_pb_2')],
			slider: { seconds: 6, controls: 'bottom_center', after: 'loop' },
		},
	],
};
const letter: PageSection = { ...common, id: 'news', type: 'newsletter', title: { en: 'Join' }, subtitle: {} };

describe('page layout pictures', () => {
	it('lists every photo a section shows, art per language included, once', () => {
		expect(sectionAssetIds([hero, letter, hero]).sort()).toEqual(
			['med_pb_1', 'med_pb_1_bn', 'med_pb_1p', 'med_pb_2', 'med_pb_2_bn'].sort(),
		);
	});
});

describe.runIf(hasMongoEnv())('Page Builder persistence (rs0)', () => {
	const layouts = new MongoPageLayoutRepository();
	const blocks = new MongoSavedBlockRepository();
	const at = (minute: number) => `2026-11-17T06:${String(minute).padStart(2, '0')}:00.000Z`;
	const LAYOUT = 'lay_pb_test';

	const clean = async () => {
		await PageLayoutModel.deleteMany({ _id: /^lay_pb_test/ }).exec();
		await PageLayoutRevisionModel.deleteMany({ layoutId: /^lay_pb_test/ }).exec();
		await BuilderPageModel.deleteMany({ _id: { $in: ['home:pb_test_target', 'pb_test:page'] } }).exec();
		await SavedBlockModel.deleteMany({ _id: /^blk_pb_test/ }).exec();
		await CategoryModel.deleteMany({ _id: /^cat_pb_test/ }).exec();
		await ProductTagModel.deleteMany({ _id: /^tag_pb_test/ }).exec();
		await PreviewCodeModel.deleteMany({ _id: /^h_pb_test/ }).exec();
	};

	beforeAll(async () => {
		await connectMongo();
		await clean();
	});
	beforeEach(clean);
	afterAll(async () => {
		await clean();
		await disconnectMongo();
	});

	const create = () =>
		layouts.createLayout({
			id: LAYOUT,
			pageType: 'home',
			target: 'pb_test_target',
			name: 'Winter weddings',
			template: null,
			draftRevisionId: null,
			lastLiveRevisionId: null,
			createdAt: at(0),
			updatedAt: at(0),
			updatedBy: 'adm_1',
			reviewRequest: null,
		});

	it('writes revisions append-only, numbered, and refuses a save over a newer draft', async () => {
		await create();
		const first = await layouts.saveDraft({
			layoutId: LAYOUT,
			sections: [hero],
			expectedDraftId: null,
			by: 'adm_1',
			at: at(1),
		});
		expect(first).toMatchObject({ layoutId: LAYOUT, number: 1, createdBy: 'adm_1', wentLiveAt: null });
		const second = await layouts.saveDraft({
			layoutId: LAYOUT,
			sections: [hero, letter],
			expectedDraftId: first?.id ?? null,
			by: 'adm_2',
			at: at(2),
		});
		expect(second?.number).toBe(2);
		// Another tab still holds revision 1: its save is refused, nothing is written.
		const stale = await layouts.saveDraft({
			layoutId: LAYOUT,
			sections: [letter],
			expectedDraftId: first?.id ?? null,
			by: 'adm_1',
			at: at(3),
		});
		expect(stale).toBeNull();
		expect((await layouts.revisions(LAYOUT, 10)).map((revision) => revision.number)).toEqual([2, 1]);
		expect((await layouts.layout(LAYOUT))?.draftRevisionId).toBe(second?.id);
		// The first revision is unchanged by everything after it.
		expect((await layouts.revision(first?.id ?? ''))?.sections).toEqual([hero]);
		// Media sees the pictures of every revision.
		const doc = await PageLayoutRevisionModel.findById(first?.id).lean().exec();
		expect(doc?.assetIds.sort()).toEqual(sectionAssetIds([hero]).sort());
	});

	it('goes live in one step: the schedule, the revision and the layout together', async () => {
		await create();
		const draft = await layouts.saveDraft({
			layoutId: LAYOUT,
			sections: [hero],
			expectedDraftId: null,
			by: null,
			at: at(1),
		});
		const id = draft?.id ?? '';
		await layouts.goLive({
			pageType: 'home',
			target: 'pb_test_target',
			entry: { revisionId: id, layoutId: LAYOUT, from: at(5), until: null, by: 'adm_1' },
			at: at(4),
		});
		expect((await layouts.page('home', 'pb_test_target'))?.schedule).toEqual([
			{ revisionId: id, layoutId: LAYOUT, from: at(5), until: null, by: 'adm_1' },
		]);
		expect((await layouts.revision(id))?.wentLiveAt).toBe(at(4));
		expect((await layouts.layout(LAYOUT))?.lastLiveRevisionId).toBe(id);
		await layouts.setSchedule('home', 'pb_test_target', [], at(6));
		expect((await layouts.page('home', 'pb_test_target'))?.schedule).toEqual([]);
	});

	it('gives the editing lock to one admin at a time, keeps it on a heartbeat, and frees it when the beats stop (E4)', async () => {
		await create();
		const stale = (minute: number) => new Date(Date.parse(at(minute)) - 120_000).toISOString();
		expect(await layouts.lock({ layoutId: LAYOUT, by: 'adm_1', at: at(1), staleBefore: stale(1) })).toEqual({
			holder: 'adm_1',
			since: at(1),
			heartbeatAt: at(1),
		});
		// Another admin while the first is beating: still the first's.
		expect((await layouts.lock({ layoutId: LAYOUT, by: 'adm_2', at: at(2), staleBefore: stale(2) }))?.holder).toBe(
			'adm_1',
		);
		expect(await layouts.lock({ layoutId: LAYOUT, by: 'adm_1', at: at(2), staleBefore: stale(2) })).toMatchObject({
			since: at(1),
			heartbeatAt: at(2),
		});
		expect((await layouts.currentLock(LAYOUT, stale(3)))?.holder).toBe('adm_1');
		// The first stops beating for more than two minutes: the second takes it.
		expect(await layouts.currentLock(LAYOUT, stale(9))).toBeNull();
		expect(await layouts.lock({ layoutId: LAYOUT, by: 'adm_2', at: at(9), staleBefore: stale(9) })).toMatchObject({
			holder: 'adm_2',
			since: at(9),
		});
		await layouts.unlock(LAYOUT, 'adm_1');
		expect((await layouts.currentLock(LAYOUT, stale(9)))?.holder).toBe('adm_2');
		await layouts.unlock(LAYOUT, 'adm_2');
		expect(await layouts.currentLock(LAYOUT, stale(9))).toBeNull();
		expect(
			await layouts.lock({ layoutId: 'lay_pb_test_none', by: 'adm_1', at: at(9), staleBefore: stale(9) }),
		).toBeNull();
	});

	it('uses a preview code once within its minute, and opens a session that lasts until it expires (step 6, FX-5)', async () => {
		await create();
		await layouts.createCode({ codeHash: 'h_code', layoutId: LAYOUT, by: 'adm_1', expiresAt: at(2) });
		expect(await layouts.useCode('h_code', at(3))).toBeNull();
		await layouts.createCode({ codeHash: 'h_code2', layoutId: LAYOUT, by: 'adm_1', expiresAt: at(5) });
		expect(await layouts.useCode('h_code2', at(4))).toEqual({ layoutId: LAYOUT, revisionId: null });
		expect(await layouts.useCode('h_code2', at(4))).toBeNull();
		await layouts.createSession({ tokenHash: 'h_session', layoutId: LAYOUT, expiresAt: at(40) });
		expect(await layouts.findSession('h_session', at(10))).toEqual({ layoutId: LAYOUT, revisionId: null });
		expect(await layouts.findSession('h_session', at(41))).toBeNull();
		expect(await layouts.findSession('h_code2', at(10))).toBeNull();
		// History's Look (E3): a code for one saved revision opens a session for that revision.
		await layouts.createCode({
			codeHash: 'h_look',
			layoutId: LAYOUT,
			revisionId: 'rev_1',
			by: 'adm_1',
			expiresAt: at(5),
		});
		expect(await layouts.useCode('h_look', at(4))).toEqual({ layoutId: LAYOUT, revisionId: 'rev_1' });
		await layouts.createSession({
			tokenHash: 'h_look_s',
			layoutId: LAYOUT,
			revisionId: 'rev_1',
			expiresAt: at(40),
		});
		expect(await layouts.findSession('h_look_s', at(10))).toEqual({ layoutId: LAYOUT, revisionId: 'rev_1' });
	});

	it('keeps a bundle builder code in the database, used once by one of two copies swapping it at once', async () => {
		await PreviewCodeModel.syncIndexes();
		const expiresAt = new Date(Date.now() + 60_000).toISOString();
		await layouts.createTargetCode({ codeHash: 'h_pb_test_b1', target: 'bundle:prd_set', by: 'adm_1', expiresAt });
		const now = new Date().toISOString();
		const swaps = await Promise.all([
			layouts.useTargetCode('h_pb_test_b1', now),
			layouts.useTargetCode('h_pb_test_b1', now),
		]);
		expect(swaps.filter((swap) => swap !== null)).toEqual([{ target: 'bundle:prd_set' }]);
		expect(await layouts.useTargetCode('h_pb_test_b1', now)).toBeNull();
		await layouts.createTargetCode({
			codeHash: 'h_pb_test_b2',
			target: 'bundle:prd_set',
			by: null,
			expiresAt: at(2),
		});
		expect(await layouts.useTargetCode('h_pb_test_b2', at(3))).toBeNull();
		expect(await layouts.useTargetCode('h_pb_test_none', at(1))).toBeNull();
		// The database removes a code once its minute is over.
		const ttl = (await PreviewCodeModel.collection.indexes()).find(
			(index) => index.expireAfterSeconds !== undefined,
		);
		expect(ttl).toMatchObject({ key: { expiresAt: 1 }, expireAfterSeconds: 0 });
	});

	it("keeps a page's own settings beside its schedule, empty words included, and reads back defaults before (P3)", async () => {
		await layouts.setSchedule('home', 'pb_test_target', [], at(1));
		expect((await layouts.page('home', 'pb_test_target'))?.settings).toEqual({
			title: {},
			description: {},
			heading: {},
			headingShown: false,
			shareImage: null,
		});
		const settings = {
			title: { en: 'Sarees from Kolkata', bn: 'কলকাতার শাড়ি' },
			description: { en: 'Woven by hand.' },
			heading: {},
			headingShown: true,
			shareImage: { assetId: 'med_share', versionId: 'link_preview_1_91x1.blur' },
		};
		await layouts.saveSettings('home', 'pb_test_target', settings, at(2));
		const page = await layouts.page('home', 'pb_test_target');
		expect(page?.settings).toEqual(settings);
		expect(page?.schedule).toEqual([]);
		expect(page?.updatedAt).toBe(at(2));
		expect(page?.settingsUpdatedAt).toBe(at(2));
		// The schedule moves the page on, and leaves its settings' own time.
		await layouts.setSchedule('home', 'pb_test_target', [], at(3));
		expect(await layouts.page('home', 'pb_test_target')).toMatchObject({
			settingsUpdatedAt: at(2),
			updatedAt: at(3),
		});
	});

	it('keeps safe mode and the Go Lives waiting for pictures on the page, and drops a waiting row that no longer reads (SG-15, E5)', async () => {
		await layouts.setSchedule('home', 'pb_test_target', [], at(1));
		expect(await layouts.page('home', 'pb_test_target')).toMatchObject({
			safeMode: null,
			pending: [],
			settingsUpdatedAt: null,
		});
		await layouts.setSafeMode('home', 'pb_test_target', { by: 'adm_1', at: at(2) }, at(2));
		const waiting = {
			entry: { revisionId: 'rev_1', layoutId: LAYOUT, from: at(5), until: null, by: 'adm_1' },
			handBack: null,
			requestedAt: at(3),
		};
		await layouts.setPending('home', 'pb_test_target', [waiting], at(3));
		let page = await layouts.page('home', 'pb_test_target');
		expect(page?.safeMode).toEqual({ by: 'adm_1', at: at(2) });
		expect(page?.pending).toEqual([waiting]);
		await BuilderPageModel.updateOne(
			{ _id: 'home:pb_test_target' },
			{ $push: { pending: { entry: 'broken' } } },
		).exec();
		expect((await layouts.page('home', 'pb_test_target'))?.pending).toEqual([waiting]);
		await layouts.setSafeMode('home', 'pb_test_target', null, at(4));
		await layouts.setPending('home', 'pb_test_target', [], at(4));
		page = await layouts.page('home', 'pb_test_target');
		expect(page).toMatchObject({ safeMode: null, pending: [] });
	});

	it('stores a second page type in the same collections, with nothing made for it (PG-8)', async () => {
		await layouts.createLayout({
			id: `${LAYOUT}_type`,
			pageType: 'pb_test',
			target: 'page',
			name: 'Test page type',
			template: null,
			draftRevisionId: null,
			lastLiveRevisionId: null,
			createdAt: at(0),
			updatedAt: at(0),
			updatedBy: null,
			reviewRequest: null,
		});
		const revision = await layouts.saveDraft({
			layoutId: `${LAYOUT}_type`,
			sections: [hero],
			expectedDraftId: null,
			by: null,
			at: at(1),
		});
		const entry = {
			revisionId: revision?.id ?? '',
			layoutId: `${LAYOUT}_type`,
			from: at(2),
			until: null,
			by: null,
		};
		await layouts.goLive({ pageType: 'pb_test', target: 'page', entry, at: at(2) });
		expect((await layouts.page('pb_test', 'page'))?.schedule).toEqual([entry]);
		expect((await layouts.layouts('pb_test', 'page')).map((layout) => layout.id)).toEqual([`${LAYOUT}_type`]);
		expect((await layouts.layouts('home', 'page')).some((layout) => layout.id === `${LAYOUT}_type`)).toBe(false);
	});

	it('keeps who asked for a review of a layout, lists those waiting newest first, and clears it (SG-18)', async () => {
		await create();
		expect((await layouts.layout(LAYOUT))?.reviewRequest).toBeNull();
		await layouts.setReviewRequest(LAYOUT, { by: 'adm_2', at: at(4), note: 'Puja banners ready' });
		expect((await layouts.layout(LAYOUT))?.reviewRequest).toEqual({
			by: 'adm_2',
			at: at(4),
			note: 'Puja banners ready',
		});
		expect((await layouts.reviewRequests()).map((layout) => layout.id)).toContain(LAYOUT);
		await layouts.setReviewRequest(LAYOUT, null);
		expect((await layouts.reviewRequests()).map((layout) => layout.id)).not.toContain(LAYOUT);
	});

	it('keeps the last Go Live revisions and recent drafts, and never what a schedule or layout points at (Q12)', async () => {
		await create();
		let previous: string | null = null;
		const ids: string[] = [];
		for (let minute = 1; minute <= 5; minute++) {
			const revision = await layouts.saveDraft({
				layoutId: LAYOUT,
				sections: [letter],
				expectedDraftId: previous,
				by: null,
				at: at(minute),
			});
			previous = revision?.id ?? null;
			ids.push(previous ?? '');
		}
		// Revisions 1–3 went live; revision 1 is still on the schedule.
		for (const [index, id] of ids.slice(0, 3).entries()) {
			await layouts.goLive({
				pageType: 'home',
				target: 'pb_test_target',
				entry: { revisionId: id, layoutId: LAYOUT, from: at(10 + index), until: null, by: null },
				at: at(10 + index),
			});
		}
		await layouts.setSchedule(
			'home',
			'pb_test_target',
			[{ revisionId: ids[0] ?? '', layoutId: LAYOUT, from: at(10), until: null, by: null }],
			at(20),
		);
		// Keep 1 Go Live revision, and drafts written after minute 5 (so revision 4 is old).
		await layouts.prune({ keepGoLive: 1, draftsAfter: at(5) });
		const left = (await layouts.revisions(LAYOUT, 10)).map((revision) => revision.number);
		// 5: the draft pointer · 3: the newest Go Live · 1: on the schedule. 2 (older Go Live) and 4 (old draft) go.
		expect(left).toEqual([5, 3, 1]);
	});

	it('saves, lists and removes saved blocks', async () => {
		await blocks.save({
			id: 'blk_pb_test_1',
			name: 'Durga Puja promo pair',
			section: hero,
			createdAt: at(1),
			updatedAt: at(1),
			updatedBy: 'adm_1',
		});
		await blocks.save({
			id: 'blk_pb_test_1',
			name: 'Durga Puja promos',
			section: hero,
			createdAt: at(9),
			updatedAt: at(2),
			updatedBy: 'adm_2',
		});
		const found = await blocks.find('blk_pb_test_1');
		expect(found).toMatchObject({
			name: 'Durga Puja promos',
			createdAt: at(1),
			updatedAt: at(2),
			updatedBy: 'adm_2',
		});
		expect((await SavedBlockModel.findById('blk_pb_test_1').lean().exec())?.assetIds.length).toBe(5);
		await blocks.remove('blk_pb_test_1');
		expect(await blocks.find('blk_pb_test_1')).toBeNull();
	});

	it('holds each category whose products a saved draft, a Go Live or a block shows, and saves without one that is gone', async () => {
		const [own, linked] = ['cat_pb_test_own', 'cat_pb_test_linked'];
		await CategoryModel.collection.insertMany([own, linked].map((_id) => ({ _id, slug: _id })) as never[]);
		const held = async () => {
			const rows = await CategoryModel.find({ _id: /^cat_pb_test/ })
				.sort({ _id: -1 })
				.lean<Array<{ claims?: number }>>()
				.exec();
			return rows.map((row) => row.claims ?? 0);
		};
		const row = (id: string, source: 'category' | 'tag', sourceIds: string[]): PageSection => ({
			...common,
			id,
			type: 'product_row',
			title: {},
			source,
			sourceIds,
			cards: 8,
			leaveOutSoldOut: true,
		});
		const block = {
			id: 'blk_pb_test_row',
			name: 'Row',
			section: row('row', 'category', [linked]),
			createdAt: at(1),
			updatedAt: at(1),
			updatedBy: null,
		};
		await blocks.save(block);
		expect(await held()).toEqual([0, 1]);
		await create();
		const save = (sections: PageSection[], expectedDraftId: string | null, minute: number) =>
			layouts.saveDraft({ layoutId: LAYOUT, sections, expectedDraftId, by: null, at: at(minute) });
		// The copy in the layout still shows what the block did when it was put there.
		const copy: PageSection = { ...row('row', 'tag', [linked]), block: { id: block.id, linked: true } };
		const first = await save([row('own', 'category', [own, 'cat_pb_test_gone']), copy], null, 2);
		expect(first?.number).toBe(1);
		expect(await held()).toEqual([1, 2]);
		await save([letter], first?.id ?? null, 3);
		expect(await held()).toEqual([1, 2]);
		// An older version put back names what only History still held.
		const entry = { revisionId: first?.id ?? '', layoutId: LAYOUT, from: at(5), until: null, by: null };
		await layouts.goLive({ pageType: 'home', target: 'pb_test_target', entry, at: at(4) });
		expect(await held()).toEqual([2, 3]);
	});

	it('holds each product tag whose products a draft, a Go Live or a block shows, as it does a category', async () => {
		const tag = 'tag_pb_test_puja';
		await ProductTagModel.create({ _id: tag, name: tag, nameKey: tag, description: '', revision: 1 });
		const held = async () => (await ProductTagModel.findById(tag).lean<{ claims?: number }>().exec())?.claims ?? 0;
		const row: PageSection = {
			...common,
			id: 'row',
			type: 'product_row',
			title: {},
			source: 'tag',
			sourceIds: [tag, 'tag_pb_test_gone'],
			cards: 8,
			leaveOutSoldOut: true,
		};
		await blocks.save({
			id: 'blk_pb_test_tag',
			name: 'Puja',
			section: row,
			createdAt: at(1),
			updatedAt: at(1),
			updatedBy: null,
		});
		expect(await held()).toBe(1);
		await create();
		const draft = await layouts.saveDraft({
			layoutId: LAYOUT,
			sections: [row],
			expectedDraftId: null,
			by: null,
			at: at(2),
		});
		expect(await held()).toBe(2);
		const entry = { revisionId: draft?.id ?? '', layoutId: LAYOUT, from: at(5), until: null, by: null };
		await layouts.goLive({ pageType: 'home', target: 'pb_test_target', entry, at: at(4) });
		expect(await held()).toBe(3);
	});

	it('joins the step that is running: a page, its layout and a block are read and saved in it, or not at all', async () => {
		await create();
		const block = {
			id: 'blk_pb_test_1',
			name: 'Join us',
			section: letter,
			createdAt: at(1),
			updatedAt: at(1),
			updatedBy: null,
		};
		await blocks.save(block);
		const settings = {
			title: {},
			description: {},
			heading: { en: 'Winter' },
			headingShown: true,
			shareImage: null,
		};
		const asked = { by: 'adm_2', at: at(3), note: 'Please look' };
		const stopped = new MongoTransactionManager().withTransaction(async () => {
			const draft = await layouts.saveDraft({
				layoutId: LAYOUT,
				sections: [letter],
				expectedDraftId: null,
				by: null,
				at: at(2),
			});
			const entry = { revisionId: draft?.id ?? '', layoutId: LAYOUT, from: at(3), until: null, by: null };
			await layouts.goLive({ pageType: 'home', target: 'pb_test_target', entry, at: at(3) });
			await layouts.setPending('home', 'pb_test_target', [{ entry, handBack: null, requestedAt: at(3) }], at(3));
			await layouts.saveSettings('home', 'pb_test_target', settings, at(3));
			await layouts.setSafeMode('home', 'pb_test_target', { by: 'adm_1', at: at(3) }, at(3));
			await layouts.setReviewRequest(LAYOUT, asked);
			await layouts.renameLayout(LAYOUT, 'Winter', null, 'adm_1', at(3));
			expect(await layouts.revision(draft?.id ?? '')).toMatchObject({ number: 1, wentLiveAt: at(3) });
			expect(await layouts.layout(LAYOUT)).toMatchObject({ name: 'Winter', reviewRequest: asked });
			expect(await layouts.layouts('home', 'pb_test_target')).toHaveLength(1);
			expect(await layouts.currentLock(LAYOUT, at(0))).toBeNull();
			expect(await layouts.page('home', 'pb_test_target')).toMatchObject({
				schedule: [{ revisionId: draft?.id }],
				pending: [{ requestedAt: at(3) }],
				settings,
				safeMode: { by: 'adm_1' },
			});
			await layouts.setSchedule('home', 'pb_test_target', [], at(4));
			await blocks.save({ ...block, name: 'Join the list' });
			expect((await blocks.find(block.id))?.name).toBe('Join the list');
			await blocks.remove(block.id);
			throw new Error('the step did not finish');
		});
		await expect(stopped).rejects.toThrow('the step did not finish');
		expect(await layouts.page('home', 'pb_test_target')).toBeNull();
		expect(await layouts.revisions(LAYOUT, 10)).toEqual([]);
		expect(await layouts.layout(LAYOUT)).toMatchObject({
			name: 'Winter weddings',
			draftRevisionId: null,
			lastLiveRevisionId: null,
			reviewRequest: null,
		});
		expect((await blocks.find(block.id))?.name).toBe('Join us');
	});
});
