import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoAddonTemplateRepository,
	MongoLegalPageRepository,
	MongoMediaAssetRepository,
	MongoMediaProfileRepository,
	MongoMediaRoleRepository,
	MongoNotificationTemplateRepository,
	MongoSeoRedirectRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AddonTemplateWrite,
	AdminCategoryUpdate,
	AdminCategoryWrite,
	BlogCategoryUpdate,
	BlogPostUpdate,
	BlogPostWrite,
	BlogTagUpdate,
	closedWeek,
	ContentBlockUpdate,
	FaqEntry,
	FaqUpdate,
	GiftCardDesignUpdate,
	GiftCardOccasionUpdate,
	LegalPageUpdate,
	MediaAsset,
	MediaAssetTextUpdate,
	MediaProfileUpdate,
	MediaProfileWrite,
	MediaRoleUpdate,
	messageSavedAt,
	NotificationMessageUpsertRequest,
	NotificationTemplateUpsertRequest,
	PageSettingsUpdate,
	SeoRedirectWrite,
	StoreLocationUpdate,
	UpdateBlockRequest,
} from '@saha-textile/contracts';
import { SEEDED_MEDIA_ROLES } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { BlogAdminService } from '../src/blog/blog-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { ContentService } from '../src/catalog/content.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { LanguagesService } from '../src/languages/languages.service';
import { LegalPagesService } from '../src/legal/legal-pages.service';
import { ContentBlocksService } from '../src/media/content-blocks.service';
import { MediaProfilesService } from '../src/media/media-profiles.service';
import { MediaService } from '../src/media/media.service';
import { PageBlocksService } from '../src/page-builder/page-blocks.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { StoreLocationsAdminService } from '../src/stores/store-locations-admin.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';

/**
 * Two people open one record, on the whole API and the replica set: the first one's save is kept, and the second one's,
 * made from the copy before it, is refused. Of the blog, the legal pages, the Page Builder, Home's banners, the gift
 * card designs, the Stores page, the catalogue's categories, questions, add-on templates and old addresses, a photo's words
 * and web name, the image profiles and the messages; an order of several is a form too.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_older_forms_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/older-forms-replica-set.test.ts
 */
const DATABASE = 'saha_textile_older_forms_test';
const LONG_AGO = '2026-11-15T00:00:00.000Z';

/** What a form was filled from: when its record was saved, the order its rows stood in, or the words themselves. */
type Copy = string | null | string[] | Record<string, string>;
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
	/** A photo whose sizes are not made yet, so nothing is asked of the image worker. */
	const addPhoto = async () => {
		const id = `med_form_${(made += 1)}`;
		await new MongoMediaAssetRepository().create(
			MediaAsset.parse({
				...{ id, kind: 'image', purpose: 'product', slug: 'red-saree', displayName: 'Red saree.jpg' },
				...{ originalStorageKey: `originals/${id}.jpg`, originalFormat: 'image/jpeg', originalByteSize: 5 },
				...{ width: 3000, height: 4000, processing: { state: 'queued' }, status: 'live' },
				uploadedBy: { type: 'admin', id: OWNER_ID },
			}),
		);
		return id;
	};
	const photo = async (id: string) => (await new MongoMediaAssetRepository().findById(id)) as MediaAsset;
	const addProfile = async (name: string) =>
		(
			await at(MediaProfilesService).create(
				OWNER_ID,
				MediaProfileWrite.parse({
					...{ name, shape: { width: 2, height: 3 }, widths: { any: [400, 800] }, quality: null },
					...{
						fills: ['white'],
						minSize: null,
						maxBytes: 20 * 1024 * 1024,
						accepts: ['image/jpeg'],
						enabled: true,
					},
				}),
			)
		).key;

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
		[
			'a category',
			async () => {
				const taxonomy = at(TaxonomyService);
				const slug = `silk-${(made += 1)}`;
				const write = (words: string) => ({
					...{ name: { en: words }, description: {}, seoTitle: {}, seoDescription: {} },
					...{ slug, parentId: null, alsoUnder: [] },
				});
				const { id } = await taxonomy.saveCategory(null, AdminCategoryWrite.parse(write('Silk')), OWNER_ID);
				const row = async () => (await taxonomy.listCategories()).find((one) => one.id === id);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save: (words, expectedUpdatedAt) => {
						const form = AdminCategoryUpdate.parse({ ...write(words), expectedUpdatedAt });
						return taxonomy.saveCategory(id, form, OWNER_ID);
					},
					now: async () => (await row())?.name['en'],
				};
			},
		],
		[
			'a question of the FAQ',
			async () => {
				const content = at(ContentService);
				const write = (words: string) => ({ question: { en: words }, answer: { en: 'Yes.' }, scope: 'global' });
				const first = FaqEntry.parse({ ...write('Do you ship?'), id: `faq_${(made += 1)}` });
				const { id } = await content.addFaq(first, OWNER_ID);
				const row = async () => (await content.adminFaq()).items.find((one) => one.id === id);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save: (words, expectedUpdatedAt) =>
						content.saveFaq(id, FaqUpdate.parse({ ...write(words), expectedUpdatedAt }), OWNER_ID),
					now: async () => (await row())?.question.en,
				};
			},
		],
		[
			'an add-on template',
			async () => {
				const catalog = at(CatalogService);
				const code = `blouse-${(made += 1)}`;
				const save = (words: string, expectedUpdatedAt: string | null) => {
					const write = { code, label: { en: words }, priceINR: 500, expectedUpdatedAt };
					return catalog.saveAddonTemplate(AddonTemplateWrite.parse(write), OWNER_ID);
				};
				await save('Blouse', null);
				const row = () => new MongoAddonTemplateRepository().findByCode(code);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save,
					now: async () => (await row())?.label['en'],
				};
			},
		],
		[
			'an old address',
			async () => {
				const sourcePath = `/old-${(made += 1)}`;
				const save = (words: string, expectedUpdatedAt: string | null) => {
					const write = { sourcePath, targetPath: `/${words}`, statusCode: 301, reason: 'manual' };
					const form = SeoRedirectWrite.parse({ ...write, expectedUpdatedAt });
					return at(CatalogService).saveRedirect(form, OWNER_ID);
				};
				await save('first', null);
				const row = () => new MongoSeoRedirectRepository().findBySource(sourcePath);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save,
					now: async () => (await row())?.targetPath?.slice(1),
				};
			},
		],
		...(['alt', 'title', 'caption'] as const).map((field): [string, () => Promise<Form>] => [
			`the ${field} of a photo`,
			async () => {
				const id = await addPhoto();
				return {
					copy: async () => (await photo(id)).text[field],
					save: (words, read) => {
						const write = { [field]: { en: words }, asRead: { [field]: read } };
						return at(MediaService).updateText(OWNER_ID, id, MediaAssetTextUpdate.parse(write));
					},
					now: async () => (await photo(id)).text[field]['en'],
				};
			},
		]),
		[
			'the web file name of a photo',
			async () => {
				const id = await addPhoto();
				return {
					copy: async () => (await photo(id)).slug,
					save: (words, slug) => {
						const write = { slug: words.toLowerCase(), asRead: { slug } };
						return at(MediaService).updateText(OWNER_ID, id, MediaAssetTextUpdate.parse(write));
					},
					now: async () => ({ mine: 'Mine', theirs: 'Theirs' })[(await photo(id)).slug ?? ''],
				};
			},
		],
		[
			'an image profile',
			async () => {
				const key = await addProfile(`Saree ${(made += 1)}`);
				const row = () => new MongoMediaProfileRepository().findByKey(key);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save: (name, expectedUpdatedAt) => {
						const write = MediaProfileUpdate.parse({ name, enabled: true, expectedUpdatedAt });
						return at(MediaProfilesService).update(OWNER_ID, key, write);
					},
					now: async () => (await row())?.name,
				};
			},
		],
		[
			'the sizes of a role',
			async () => {
				const roles = new MongoMediaRoleRepository();
				const role = { ...SEEDED_MEDIA_ROLES[0], key: `role_${(made += 1)}` } as never;
				const { key } = await roles.save(role);
				return {
					copy: async () => (await roles.findByKey(key))?.updatedAt ?? null,
					save: (label, expectedUpdatedAt) =>
						at(MediaService).updateRole(OWNER_ID, key, MediaRoleUpdate.parse({ label, expectedUpdatedAt })),
					now: async () => (await roles.findByKey(key))?.label,
				};
			},
		],
		[
			'a message with its channels',
			async () => {
				const key = `order_form_${(made += 1)}`;
				const rows = () =>
					Promise.all(
						(['sms', 'email', 'whatsapp'] as const).map((channel) =>
							new MongoNotificationTemplateRepository().findByKey(key, channel),
						),
					);
				const sms = { status: 'draft', dltHeaderId: null, dltTemplateId: null, msg91SmsTemplateId: null };
				const email = { status: 'draft', emailTemplateId: null };
				const save = (name: string, expectedUpdatedAt: string | null) => {
					const message = { key, name, category: 'transactional', sms, email, whatsappTemplateId: null };
					const form = NotificationMessageUpsertRequest.parse({ ...message, expectedUpdatedAt });
					return at(AdminNotificationsService).upsertMessage(OWNER_ID, form, null);
				};
				await save('Order packed', null);
				return {
					copy: async () => messageSavedAt(await rows()),
					save,
					now: async () => (await rows())[0]?.name,
				};
			},
		],
		[
			'the text of a message in one channel',
			async () => {
				const key = `order_row_${(made += 1)}`;
				const row = () => new MongoNotificationTemplateRepository().findByKey(key, 'email');
				const save = (name: string, expectedUpdatedAt: string | null) => {
					const write = { key, channel: 'email', category: 'transactional', name, expectedUpdatedAt };
					const form = NotificationTemplateUpsertRequest.parse(write);
					return at(AdminNotificationsService).upsertTemplate(OWNER_ID, form, null);
				};
				await save('Order packed', null);
				return {
					copy: async () => (await row())?.updatedAt ?? null,
					save,
					now: async () => (await row())?.name,
				};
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

	it('a new add-on template or old address never takes the place of one that is there', async () => {
		const catalog = at(CatalogService);
		const blouse = { code: 'blouse-of-two', label: { en: 'Blouse' }, priceINR: 500, expectedUpdatedAt: null };
		const old = { sourcePath: '/old-of-two', targetPath: '/first', statusCode: 301, reason: 'manual' };
		const adds: (() => Promise<unknown>)[] = [
			() => catalog.saveAddonTemplate(AddonTemplateWrite.parse(blouse), OWNER_ID),
			() => catalog.saveRedirect(SeoRedirectWrite.parse({ ...old, expectedUpdatedAt: null }), OWNER_ID),
		];
		for (const add of adds) {
			const ended = await raceAtOnce(2, add);
			expect(ended.filter(({ ok }) => !ok)).toMatchObject([{ error: older }]);
		}
	});

	it('a photo’s words are saved after its sizes were made and it got another name: neither is on their form', async () => {
		const id = await addPhoto();
		const assets = new MongoMediaAssetRepository();
		await assets.rename(id, 'Front.jpg');
		const write = MediaAssetTextUpdate.parse({ alt: { en: 'A red saree' }, asRead: { alt: {} } });
		await at(MediaService).updateText(OWNER_ID, id, write);
		expect(await photo(id)).toMatchObject({ displayName: 'Front.jpg', text: { alt: { en: 'A red saree' } } });
	});

	it('the Status switch of an image profile is taken after somebody saved its form, whose change stays', async () => {
		const key = await addProfile('Saree of two');
		const profiles = at(MediaProfilesService);
		const expectedUpdatedAt = (await profiles.get(key)).profile.updatedAt ?? null;
		const change = (write: object) =>
			profiles.update(OWNER_ID, key, MediaProfileUpdate.parse({ ...write, expectedUpdatedAt }));
		await change({ quality: 78 });
		expect(await change({ enabled: false })).toMatchObject({ quality: 78, enabled: false });
	});

	it('a new message never takes the place of one that is there', async () => {
		const notifications = at(AdminNotificationsService);
		const message = {
			key: 'order_of_two',
			name: 'First',
			category: 'transactional',
			sms: null,
			whatsappTemplateId: null,
		};
		const add = () =>
			notifications.upsertMessage(
				OWNER_ID,
				NotificationMessageUpsertRequest.parse({
					...{ ...message, email: { status: 'draft', emailTemplateId: null } },
					expectedUpdatedAt: null,
				}),
				null,
			);
		const ended = await raceAtOnce(2, add);
		expect(ended.filter(({ ok }) => !ok)).toMatchObject([{ error: older }]);
	});

	it('an add-on template is saved after a product came to name it: that is not on its form', async () => {
		const templates = new MongoAddonTemplateRepository();
		const write = { code: 'blouse-named', label: { en: 'Blouse' }, priceINR: 500 };
		const { updatedAt } = await at(CatalogService).saveAddonTemplate(
			AddonTemplateWrite.parse({ ...write, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await templates.claim(write.code);
		await at(CatalogService).saveAddonTemplate(
			AddonTemplateWrite.parse({ ...write, priceINR: 700, expectedUpdatedAt: updatedAt }),
			OWNER_ID,
		);
		expect((await templates.findByCode(write.code))?.priceINR).toBe(700);
	});
});
