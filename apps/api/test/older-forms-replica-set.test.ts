import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoLegalPageRepository, MongoMediaAssetRepository } from '@saha-textile/adapters-db-mongo';
import {
	BlogCategoryUpdate,
	BlogPostUpdate,
	BlogPostWrite,
	BlogTagUpdate,
	closedWeek,
	ContentBlockUpdate,
	GiftCardDesignUpdate,
	GiftCardOccasionUpdate,
	LegalPageUpdate,
	PageSettingsUpdate,
	StoreLocationUpdate,
	UpdateBlockRequest,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BlogAdminService } from '../src/blog/blog-admin.service';
import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { LanguagesService } from '../src/languages/languages.service';
import { LegalPagesService } from '../src/legal/legal-pages.service';
import { ContentBlocksService } from '../src/media/content-blocks.service';
import { PageBlocksService } from '../src/page-builder/page-blocks.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { StoreLocationsAdminService } from '../src/stores/store-locations-admin.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';

/**
 * Two people open one record, on the whole API and the replica set: the first one's save is kept, and the second one's,
 * made from the copy before it, is refused. Of the blog, the legal pages, the Page Builder, Home's banners, the gift
 * card designs and the Stores page; an order of several is a form too.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_older_forms_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/older-forms-replica-set.test.ts
 */
const DATABASE = 'saha_textile_older_forms_test';
const LONG_AGO = '2026-11-15T00:00:00.000Z';

/** What a form was filled from: when its record was saved, or the order its rows stood in. */
type Copy = string | null | string[];
interface Form {
	copy: () => Promise<Copy>;
	save: (words: string, copy: never) => Promise<unknown>;
	/** What the last save left, as the same words. */
	now: () => Promise<unknown>;
}

describe.skipIf(!canRun())('a form filled before somebody else saved', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const both = (words: string) => ({ en: words, bn: words });

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// The first reading of the languages writes the ones the shop starts with.
		await at(LanguagesService).settings();
		vi.spyOn(MongoMediaAssetRepository.prototype, 'findManyByIds').mockResolvedValue([
			{ id: 'med_banner', purpose: 'banner', deletedAt: null, processing: { state: 'ready' }, derivatives: [] },
		] as never);
	}, 240_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		await shutDown(app);
	});

	const store = (name: string) => ({
		name: both(name),
		address: both('10 Sample Street'),
		landmark: {},
		pinCode: '700124',
		mapUrl: 'https://maps.google.com/?cid=1',
		phone: '033 2552 1595',
		hours: closedWeek().map(({ day }) => ({ day, open: false })),
	});
	const addStore = async (name: string) =>
		(
			await at(StoreLocationsAdminService).create(
				StoreLocationUpdate.parse({ ...store(name), expectedUpdatedAt: null }),
				OWNER_ID,
			)
		).id;
	const occasion = (name: string) => ({ name: { en: name }, kind: 'festival' as const, season: null, live: true });
	const addOccasion = async (name: string) =>
		(await at(GiftCardCatalogueService).addOccasion(occasion(name), OWNER_ID)).id;
	const design = (occasionId: string, name: string) => ({
		...{ occasionId, name: { en: name } },
		...({ textTone: 'light', wordsSide: 'left', live: true } as const),
	});
	const addDesign = async (occasionId: string, name: string) =>
		(await at(GiftCardCatalogueService).addDesign(design(occasionId, name), OWNER_ID)).id;

	/** Three rows that each form puts in an order of its own, and where they stand, named by the words that order has. */
	const ordered = (
		ids: readonly [string, string, string],
		stands: () => Promise<string[]>,
		save: (order: { ids: string[]; expectedIds: string[] }) => Promise<unknown>,
	): Form => {
		const [a, b, c] = ids;
		const orders: Record<string, string[]> = { Mine: [b, a, c], Theirs: [c, a, b] };
		const now = async () => (await stands()).filter((id) => ids.includes(id));
		return {
			copy: now,
			save: (words, expectedIds) => save({ ids: orders[words] as string[], expectedIds }),
			now: async () => {
				const order = (await now()).join();
				return Object.keys(orders).find((words) => orders[words]?.join() === order);
			},
		};
	};

	let made = 0;
	const FORMS: [what: string, form: () => Promise<Form>][] = [
		[
			'a blog post',
			async () => {
				const blog = at(BlogAdminService);
				const { id } = (await blog.create(BlogPostWrite.parse({ title: { en: 'Winter care' } }), OWNER_ID))
					.post;
				const post = async () => (await blog.detail(id)).post;
				return {
					copy: async () => (await post()).updatedAt ?? null,
					save: (words, expectedUpdatedAt) =>
						blog.update(id, BlogPostUpdate.parse({ title: { en: words }, expectedUpdatedAt }), OWNER_ID),
					now: async () => (await post()).title['en'],
				};
			},
		],
		...(['category', 'tag'] as const).map((kind): [string, () => Promise<Form>] => [
			`a blog ${kind}`,
			async () => {
				const blog = at(BlogAdminService);
				const schema = kind === 'tag' ? BlogTagUpdate : BlogCategoryUpdate;
				const slug = `weaving-${(made += 1)}`;
				const write = (words: string, expectedUpdatedAt: string | null) =>
					schema.parse({ name: { en: words }, slug, expectedUpdatedAt });
				const { id } = await blog.saveTerm(kind, null, write('Weaving', null), OWNER_ID);
				const term = async () => (await blog.listTerms(kind)).find((row) => row.id === id);
				return {
					copy: async () => (await term())?.updatedAt ?? null,
					save: (words, expected) => blog.saveTerm(kind, id, write(words, expected), OWNER_ID),
					now: async () => (await term())?.name['en'],
				};
			},
		]),
		[
			'a legal page',
			async () => {
				const pages = at(LegalPagesService);
				const write = (words: string) => ({ title: both('Shipping'), content: both(`<p>${words}</p>`) });
				await new MongoLegalPageRepository().createIfMissing({
					...LegalPageUpdate.parse({ ...write('First'), expectedUpdatedAt: null }),
					...{ slug: 'shipping-policy', version: 1, updatedAt: LONG_AGO, updatedBy: null },
				});
				const page = async () => (await pages.get('shipping-policy')).page;
				return {
					copy: async () => (await page()).updatedAt,
					save: (words, expectedUpdatedAt) =>
						pages.save(
							OWNER_ID,
							'shipping-policy',
							LegalPageUpdate.parse({ ...write(words), expectedUpdatedAt }),
						),
					now: async () => (await page()).content['en']?.replace(/<\/?p>/g, ''),
				};
			},
		],
		[
			'a saved block',
			async () => {
				const blocks = at(PageBlocksService);
				const section = { id: 'news', type: 'newsletter', title: both('Join us') };
				const write = (name: string, expectedUpdatedAt: string | null) =>
					UpdateBlockRequest.parse({ name, section, expectedUpdatedAt });
				const { id } = (await blocks.create(OWNER_ID, write('First', null))).block;
				const block = async () => (await blocks.one(id)).block;
				return {
					copy: async () => (await block()).updatedAt,
					save: (words, expected) => blocks.update(OWNER_ID, id, write(words, expected)),
					now: async () => (await block()).name,
				};
			},
		],
		[
			'the settings of a page',
			async () => {
				const builder = at(PageBuilderService);
				return {
					copy: async () => (await builder.page('home')).settingsUpdatedAt,
					save: (words, expectedUpdatedAt) => {
						const [title, description, heading] = [both(words), both('Woven'), both('Saha Textile')];
						const write = { title, description, heading, expectedUpdatedAt };
						return builder.saveSettings(OWNER_ID, 'home', PageSettingsUpdate.parse(write));
					},
					now: async () => (await builder.page('home')).settings.title['en'],
				};
			},
		],
		[
			'a banner of Home',
			async () => {
				const content = at(ContentBlocksService);
				const banner = async () => (await content.list({ ownerType: 'home' }))[0];
				return {
					copy: async () => (await banner())?.updatedAt ?? null,
					save: (words, expectedUpdatedAt) => {
						const slot = { ownerType: 'home', position: 'hero', slot: 'main' };
						const write = { ...slot, images: { desktop: 'med_banner' }, heading: { en: words } };
						return content.upsert(ContentBlockUpdate.parse({ ...write, expectedUpdatedAt }), OWNER_ID);
					},
					now: async () => (await banner())?.heading['en'],
				};
			},
		],
		[
			'a gift card occasion',
			async () => {
				const gifts = at(GiftCardCatalogueService);
				const id = await addOccasion('Puja');
				const row = async () => (await gifts.listOccasions()).find((one) => one.id === id);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save: (words, expectedUpdatedAt) => {
						const write = GiftCardOccasionUpdate.parse({ ...occasion(words), expectedUpdatedAt });
						return gifts.updateOccasion(id, write, OWNER_ID);
					},
					now: async () => (await row())?.name['en'],
				};
			},
		],
		[
			'a gift card design',
			async () => {
				const gifts = at(GiftCardCatalogueService);
				const occasionId = await addOccasion('Wedding');
				const id = await addDesign(occasionId, 'Red');
				return {
					copy: async () => (await gifts.design(id)).updatedAt,
					save: (words, expectedUpdatedAt) => {
						const write = GiftCardDesignUpdate.parse({ ...design(occasionId, words), expectedUpdatedAt });
						return gifts.updateDesign(id, write, OWNER_ID);
					},
					now: async () => (await gifts.design(id)).name['en'],
				};
			},
		],
		[
			'the order of the gift card occasions',
			async () => {
				const gifts = at(GiftCardCatalogueService);
				return ordered(
					[await addOccasion('One'), await addOccasion('Two'), await addOccasion('Three')],
					async () => (await gifts.listOccasions()).map(({ id }) => id),
					(order) => gifts.reorderOccasions(order, OWNER_ID),
				);
			},
		],
		[
			'the order of an occasion’s designs',
			async () => {
				const gifts = at(GiftCardCatalogueService);
				const of = await addOccasion('New Year');
				return ordered(
					[await addDesign(of, 'One'), await addDesign(of, 'Two'), await addDesign(of, 'Three')],
					async () => (await gifts.listDesigns()).map(({ id }) => id),
					(order) => gifts.reorderDesigns(order, OWNER_ID),
				);
			},
		],
		[
			'a store on the Stores page',
			async () => {
				const stores = at(StoreLocationsAdminService);
				const id = await addStore('Barasat');
				const row = async () => (await stores.detail(id)).store;
				return {
					copy: async () => (await row()).updatedAt ?? null,
					save: (words, expectedUpdatedAt) => {
						const write = StoreLocationUpdate.parse({ ...store(words), expectedUpdatedAt });
						return stores.update(id, write, OWNER_ID);
					},
					now: async () => (await row()).name['en'],
				};
			},
		],
		[
			'the order of the stores',
			async () => {
				const stores = at(StoreLocationsAdminService);
				return ordered(
					[await addStore('One'), await addStore('Two'), await addStore('Three')],
					async () => (await stores.list()).map((row) => row.store.id),
					(order) => stores.reorder(order, OWNER_ID),
				);
			},
		],
	];

	const older = {
		status: 409,
		response: { issues: [{ path: 'expectedUpdatedAt', code: 'stale_revision' }] },
	};

	describe.each(FORMS)('%s', (_what, form) => {
		it('is refused, and what they saved stays; the newest copy is saved', async () => {
			const { copy, save, now } = await form();
			const opened = (await copy()) as never;
			await save('Mine', opened);
			await expect(save('Theirs', opened)).rejects.toMatchObject(older);
			expect(await now()).toBe('Mine');
			await save('Theirs', (await copy()) as never);
			expect(await now()).toBe('Theirs');
		});

		it('sent at the same moment as theirs: one is saved, the other refused', async () => {
			const { copy, save, now } = await form();
			const opened = (await copy()) as never;
			const words = ['Mine', 'Theirs'];
			const ended = await raceAtOnce(2, (index) => save(words[index] as string, opened));
			expect(ended.filter(({ ok }) => !ok)).toMatchObject([{ error: older }]);
			expect(await now()).toBe(words[ended.find(({ ok }) => ok)?.index ?? -1]);
		});
	});

	it('the settings of a page are saved after somebody put the page in safe mode: that is not on their form', async () => {
		const builder = at(PageBuilderService);
		const { settingsUpdatedAt: expectedUpdatedAt } = await builder.page('home');
		await at(PageGoLiveService).safeMode(OWNER_ID, 'home', true);
		const words = { title: both('Sarees'), description: both('Woven'), heading: both('Saha Textile') };
		const saved = await builder.saveSettings(
			OWNER_ID,
			'home',
			PageSettingsUpdate.parse({ ...words, expectedUpdatedAt }),
		);
		expect(saved).toMatchObject({ safeMode: { by: OWNER_ID }, settings: { title: { en: 'Sarees' } } });
	});

	it('a store is saved after somebody moved it in the list: its place is not on the form, and stays', async () => {
		const stores = at(StoreLocationsAdminService);
		const [first, second] = [await addStore('Hatibagan'), await addStore('Gariahat')];
		const { updatedAt: expectedUpdatedAt } = (await stores.detail(first)).store;
		await stores.reorder({ ids: [second, first], expectedIds: [first, second] }, OWNER_ID);
		await stores.update(first, StoreLocationUpdate.parse({ ...store('Shyambazar'), expectedUpdatedAt }), OWNER_ID);
		const rows = (await stores.list()).filter((row) => [first, second].includes(row.store.id));
		expect(rows.map((row) => row.store.name['en'])).toEqual(['Gariahat', 'Shyambazar']);
	});
});
