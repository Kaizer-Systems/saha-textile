import { randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoAuditLogRepository, MongoMediaAssetRepository } from '@saha-textile/adapters-db-mongo';
import {
	type AuditLog,
	ContentBlockUpdate,
	DocumentFormatWrite,
	EDocKeysWrite,
	EDocSettingsWrite,
	GiftCardArt,
	GiftCardDesignWrite,
	GiftCardOccasionWrite,
	GiftCardSettingsWrite,
	HomeHeroLayout,
	LocationUpdate,
	LocationWrite,
	OrderRoutingSettingsWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { everyPage } from '../src/common/every-page';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { EDocsService } from '../src/edocs/edocs.service';
import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { InsightsStoreService } from '../src/insights/insights-store.service';
import { LocationsService } from '../src/locations/locations.service';
import { BrandService } from '../src/media/brand.service';
import { ContentBlocksService } from '../src/media/content-blocks.service';
import { YouTubeService } from '../src/media/youtube.service';
import { OrderRoutingService } from '../src/routing/order-routing.service';
import { bootOn, canRun, owner, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * The settings that wrote no line in the edit log until 31 December 2026, on the whole API and a real database: the
 * Brand Kit, e-invoice and e-way bill, locations, order routing, document formats, gift cards, Home's banners and
 * layout, YouTube and Insights. Of each: who changed what, from what to what; a save that changed nothing leaves no
 * line; a save whose line can't be written is not saved; two saves of one moment leave a line each, or one is refused.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_settings_log_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/settings-log-replica-set.test.ts
 */
const DATABASE = 'saha_textile_settings_log_test';

/** One setting's save: `n` picks its value, and `now` reads the value as it is stored. */
interface Setting {
	action: string;
	entityType: string;
	/** The field that changes, as the line names it. */
	field: string;
	value: (n: number) => unknown;
	save: (n: number) => Promise<unknown>;
	now: () => Promise<unknown>;
}

describe.skipIf(!canRun())('the edit log of the settings', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';

	beforeAll(async () => {
		// A server that can keep the portals' keys, with a key of this run only.
		vi.stubEnv('EDOC_KEYS_KEY', randomBytes(32).toString('base64'));
		app = await bootOn(DATABASE);
		({ storeId } = await oneStore(app, '2026-04-01'));
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.unstubAllEnvs();
		await shutDown(app);
	});

	const trail = new MongoAuditLogRepository();
	/** Every line of one kind of setting, the newest first. */
	const lines = (entityType: string): Promise<AuditLog[]> =>
		everyPage((page) => trail.list({ entityType, audience: 'admin', ...page }));
	/** The next line can't be written: the server stops between the save and its line. */
	const trailAway = () =>
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValueOnce(new Error('the server stopped'));
	const added = async (entityType: string, act: () => Promise<unknown>) => {
		const before = new Set((await lines(entityType)).map(({ id }) => id));
		await act();
		return (await lines(entityType)).filter(({ id }) => !before.has(id));
	};
	const of = <T>(list: readonly T[], n: number): T => list[n % list.length] as T;

	const brand = () => service(app, BrandService);
	const edocs = () => service(app, EDocsService);
	const formats = () => service(app, DocumentFormatsService);
	const gifts = () => service(app, GiftCardCatalogueService);
	const content = () => service(app, ContentBlocksService);
	const insights = () => service(app, InsightsStoreService);
	const places = () => service(app, LocationsService);
	const routing = () => service(app, OrderRoutingService);
	const youtube = () => service(app, YouTubeService);

	const store = async () => (await places().list(owner)).find(({ id }) => id === storeId) as { name: string };
	const challan = async () => {
		const all = (await formats().view()).groups.flatMap(({ documents }) => documents.flatMap((doc) => doc.formats));
		return all.find((row) => row.doc === 'deliveryChallan' && row.active) ?? Promise.reject(new Error('no format'));
	};
	/** The form of Home's first banner, filled from the one that stands there now. */
	const banner = async (n: number) =>
		ContentBlockUpdate.parse({
			expectedUpdatedAt: (await content().list({ ownerType: 'home' }))[0]?.updatedAt ?? null,
			ownerType: 'home',
			position: 'hero',
			slot: 'main',
			images: { desktop: 'med_banner' },
			heading: { en: `Edit ${n}` },
		});
	/** The banner's picture is in the library, made and ready. */
	const pictureReady = () =>
		vi.spyOn(MongoMediaAssetRepository.prototype, 'findManyByIds').mockResolvedValue([
			{
				id: 'med_banner',
				purpose: 'banner',
				deletedAt: null,
				processing: { state: 'ready' },
				derivatives: [],
			},
		] as never);

	const SETTINGS: Record<string, Setting> = {
		'Brand Kit': {
			action: 'settings.brand.update',
			entityType: 'brand_kit',
			field: 'socials.instagram',
			value: (n) => `https://instagram.com/shop${n}`,
			save: async (n) => {
				const { loaderUrls: _urls, updatedAt, ...kit } = await brand().adminView();
				const socials = { ...kit.socials, instagram: `https://instagram.com/shop${n}` };
				return brand().save({ ...kit, socials, expectedUpdatedAt: updatedAt }, OWNER_ID);
			},
			now: async () => (await brand().settingsValue()).socials.instagram,
		},
		'e-invoice and e-way bill': {
			action: 'settings.edocs.update',
			entityType: 'edoc_settings',
			field: 'eWayBillThresholdINR',
			value: (n) => 50_000 + n,
			save: async (n) => {
				const { settings } = await edocs().view();
				const write = EDocSettingsWrite.parse({ ...settings, eWayBillThresholdINR: 50_000 + n });
				return edocs().saveSettings(write, settings?.updatedAt ?? null, OWNER_ID, owner);
			},
			now: async () => (await edocs().settingsFor((await edocs().gstin()) ?? '')).eWayBillThresholdINR,
		},
		locations: {
			action: 'settings.location.update',
			entityType: 'location',
			field: 'name',
			value: (n) => `Shop ${n}`,
			save: async (n) => {
				const { updatedAt, ...now } = (await store()) as { name: string; updatedAt?: string };
				const write = LocationUpdate.parse({ ...now, name: `Shop ${n}`, expectedUpdatedAt: updatedAt });
				return places().update(storeId, write, OWNER_ID);
			},
			now: async () => (await store()).name,
		},
		'order routing': {
			action: 'settings.order_routing.update',
			entityType: 'order_routing',
			field: 'mode',
			value: (n) => of(['auto', 'manual', 'auto_no_split'], n),
			save: async (n) => {
				const { updatedAt } = await routing().get();
				const mode = of(['auto', 'manual', 'auto_no_split'], n);
				return routing().save(
					OrderRoutingSettingsWrite.parse({ mode, expectedUpdatedAt: updatedAt }),
					OWNER_ID,
				);
			},
			now: async () => (await routing().get()).mode,
		},
		'document formats': {
			action: 'settings.document_format.update',
			entityType: 'document_format',
			field: 'about',
			value: (n) => `Version ${n}`,
			save: async (n) => {
				const format = await challan();
				const write = DocumentFormatWrite.parse({ ...format, about: `Version ${n}` });
				return formats().update(format.id, write, OWNER_ID);
			},
			now: async () => (await challan()).about,
		},
		'gift cards': {
			action: 'settings.gift_card.update',
			entityType: 'gift_card_settings',
			field: 'maxINR',
			value: (n) => 60_000 + 100 * n,
			save: async (n) => {
				const now = await gifts().settings();
				return gifts().saveSettings(
					GiftCardSettingsWrite.parse({
						...now,
						maxINR: 60_000 + 100 * n,
						expectedUpdatedAt: now.updatedAt,
					}),
					OWNER_ID,
				);
			},
			now: async () => (await gifts().settings()).maxINR,
		},
		'Home’s banners': {
			action: 'settings.banner.save',
			entityType: 'banner',
			field: 'heading.en',
			value: (n) => `Edit ${n}`,
			save: async (n) => {
				pictureReady();
				return content().upsert(await banner(n), OWNER_ID);
			},
			now: async () =>
				(await getMongoose().connection.collection('contentBlocks').findOne({ key: 'home:-:hero:main' }))?.[
					'heading'
				]?.en,
		},
		'Home’s layout': {
			action: 'settings.home_layout.update',
			entityType: 'home_page',
			field: 'heroLayout',
			value: (n) => of(HomeHeroLayout.options, n),
			save: (n) => content().setHeroLayout(of(HomeHeroLayout.options, n), OWNER_ID),
			now: () => content().heroLayout(),
		},
		YouTube: {
			action: 'settings.youtube.update',
			entityType: 'youtube_settings',
			field: 'displayCount',
			value: (n) => 1 + n,
			save: (n) => youtube().updateSettings({ displayCount: 1 + n }, OWNER_ID),
			now: async () => (await youtube().getSettings()).displayCount,
		},
		Insights: {
			action: 'settings.insights.update',
			entityType: 'insights_settings',
			field: 'packingPerOrder',
			value: (n) => 20 + n,
			save: async (n) => {
				const { settings } = await insights().access(owner);
				return insights().saveSettings(owner, { ...settings, packingPerOrder: 20 + n });
			},
			now: async () => (await insights().access(owner)).settings.packingPerOrder,
		},
	};

	describe.each(Object.entries(SETTINGS))('%s', (_name, setting) => {
		const diffOf = (row: AuditLog | undefined) => row?.diffs.find(({ field }) => field === setting.field);

		it('writes who changed what, from what to what, and nothing for a save that changed nothing', async () => {
			await setting.save(1);
			const [line, ...more] = await added(setting.entityType, () => setting.save(2));
			expect(more).toEqual([]);
			expect(line).toMatchObject({ action: setting.action, actorUserId: OWNER_ID });
			expect(line?.diffs).toEqual([{ field: setting.field, before: setting.value(1), after: setting.value(2) }]);
			expect(await added(setting.entityType, () => setting.save(2))).toEqual([]);
		});

		it('is not saved when its line can’t be written', async () => {
			const before = await setting.now();
			trailAway();
			const rows = await added(setting.entityType, () =>
				expect(setting.save(3)).rejects.toThrow('the server stopped'),
			);
			expect([rows, await setting.now()]).toEqual([[], before]);
		});

		it('leaves a line for each of two saves of one moment, or refuses one of them', async () => {
			const before = await setting.now();
			let saved = 0;
			const rows = await added(setting.entityType, async () => {
				saved = (await raceAtOnce(2, (index) => setting.save(3 + index))).filter(({ ok }) => ok).length;
			});
			const stored = await setting.now();
			const last = rows.find((row) => diffOf(row)?.after === stored);
			const first = rows.find((row) => row !== last) ?? last;
			expect([saved > 0, rows.length]).toEqual([true, saved]);
			// The second one's "from" is what the first one saved.
			expect([diffOf(first)?.before, diffOf(last)?.before]).toEqual([
				before,
				first === last ? before : diffOf(first)?.after,
			]);
		});
	});

	const KEYS = {
		path: 'irpDirect',
		provider: 'irisIrp',
		environment: 'sandbox',
		baseUrl: 'https://portal.test',
		userName: 'portal-user-name',
		password: 'portal-pass-1',
		clientId: 'portal-client-id-1234',
		clientSecret: 'portal-client-secret',
		publicKeyPem: 'portal-public-key',
	};
	const keysRow = async () => getMongoose().connection.collection('edocKeys').findOne({});

	it('names the portals’ keys and never shows one', async () => {
		const save = async (over: Partial<typeof KEYS>) => {
			const expectedUpdatedAt = (await edocs().view()).settings?.keys[0]?.savedAt ?? null;
			return edocs().saveKeys(EDocKeysWrite.parse({ ...KEYS, ...over, expectedUpdatedAt }), OWNER_ID);
		};
		const [first] = await added('edoc_keys', () => save({}));
		expect(first).toMatchObject({
			action: 'settings.edocs.keys_save',
			actorUserId: OWNER_ID,
			entityId: 'irpDirect',
		});
		expect(first?.diffs).toEqual([
			{ field: 'provider', before: null, after: 'irisIrp' },
			{ field: 'environment', before: null, after: 'sandbox' },
			{ field: 'baseUrl', before: null, after: 'https://portal.test' },
			...['userName', 'password', 'clientId', 'clientSecret', 'publicKeyPem'].map((field) => ({
				field,
				before: null,
				after: 'set',
			})),
		]);
		const kept = { password: undefined, clientId: undefined, clientSecret: undefined, publicKeyPem: undefined };
		const [second] = await added('edoc_keys', () => save({ ...kept, password: 'portal-pass-2' }));
		expect(second?.diffs).toEqual([{ field: 'password', before: 'set', after: 'changed' }]);
		// Sent again as they are: nothing changed, so nothing is written.
		expect(await added('edoc_keys', () => save(kept))).toEqual([]);

		const sealed = await keysRow();
		trailAway();
		await expect(save({ ...kept, password: 'portal-pass-3' })).rejects.toThrow('the server stopped');
		trailAway();
		await expect(edocs().removeKeys('irpDirect', OWNER_ID)).rejects.toThrow('the server stopped');
		expect(await keysRow()).toEqual(sealed);

		const [removed] = await added('edoc_keys', () => edocs().removeKeys('irpDirect', OWNER_ID));
		expect(removed).toMatchObject({ action: 'settings.edocs.keys_remove', entityId: 'irpDirect' });
		expect(removed?.diffs).toEqual([
			{ field: 'provider', before: 'irisIrp', after: null },
			{ field: 'environment', before: 'sandbox', after: null },
			{ field: 'baseUrl', before: 'https://portal.test', after: null },
			...['userName', 'password', 'clientId', 'clientSecret', 'publicKeyPem'].map((field) => ({
				field,
				before: 'set',
				after: null,
			})),
		]);
		expect(await keysRow()).toBeNull();
		const written = JSON.stringify(await lines('edoc_keys'));
		for (const value of ['portal-user-name', 'portal-pass', 'portal-client', 'portal-public-key', '1234'])
			expect(written).not.toContain(value);
	});

	it('names a new location, and one switched off', async () => {
		const write = LocationWrite.parse({
			name: 'Second shop',
			shortCode: 'TWO',
			store: true,
			address: '5 Rashbehari Avenue',
			pin: '700019',
			stateCode: '19',
			city: 'Kolkata',
		});
		trailAway();
		await expect(places().create(write, OWNER_ID)).rejects.toThrow('the server stopped');
		expect((await places().list(owner)).some(({ shortCode }) => shortCode === 'TWO')).toBe(false);

		const [made] = await added('location', () => places().create(write, OWNER_ID));
		expect(made).toMatchObject({
			action: 'settings.location.create',
			actorUserId: OWNER_ID,
			metadata: { name: 'Second shop', shortCode: 'TWO' },
		});
		expect(made?.diffs).toContainEqual({ field: 'pin', before: null, after: '700019' });
		const [off] = await added('location', () => places().setActive(made?.entityId ?? '', false, OWNER_ID));
		expect(off).toMatchObject({ action: 'settings.location.update', entityId: made?.entityId });
		expect(off?.diffs).toEqual([{ field: 'active', before: true, after: false }]);
	});

	it('names a document format made, switched on and deleted', async () => {
		const ours = await challan();
		const create = () =>
			formats().create({ doc: 'deliveryChallan', from: 'ours', name: 'Festive challan' }, OWNER_ID);
		trailAway();
		await expect(create()).rejects.toThrow('the server stopped');
		const [made] = await added('document_format', create);
		expect(made).toMatchObject({
			action: 'settings.document_format.create',
			metadata: { doc: 'deliveryChallan', name: 'Festive challan' },
		});
		const id = made?.entityId ?? '';

		trailAway();
		await expect(formats().switchOn(id, OWNER_ID)).rejects.toThrow('the server stopped');
		expect((await challan()).id).toBe(ours.id);
		const [on] = await added('document_format', () => formats().switchOn(id, OWNER_ID));
		expect(on).toMatchObject({ action: 'settings.document_format.switch_on', actorUserId: OWNER_ID, entityId: id });
		expect(on?.diffs).toEqual([{ field: 'active', before: ours.name, after: 'Festive challan' }]);
		expect(await added('document_format', () => formats().switchOn(id, OWNER_ID))).toEqual([]);

		await formats().switchOn(ours.id, OWNER_ID);
		trailAway();
		await expect(formats().remove(id, OWNER_ID)).rejects.toThrow('the server stopped');
		expect((await formats().one(id)).name).toBe('Festive challan');
		const [gone] = await added('document_format', () => formats().remove(id, OWNER_ID));
		expect(gone).toMatchObject({ action: 'settings.document_format.remove', actorUserId: OWNER_ID });
		expect(gone?.diffs).toContainEqual({ field: 'name', before: 'Festive challan', after: null });
		expect(await refusal(formats().remove(id, OWNER_ID))).toBe('document_format_not_found');
	});

	it('names a banner that was removed', async () => {
		pictureReady();
		await content().upsert(await banner(9), OWNER_ID);
		trailAway();
		await expect(content().remove('home:-:hero:main', OWNER_ID)).rejects.toThrow('the server stopped');
		const [gone] = await added('banner', () => content().remove('home:-:hero:main', OWNER_ID));
		expect(gone).toMatchObject({ action: 'settings.banner.remove', entityId: 'home:-:hero:main' });
		expect(gone?.diffs).toContainEqual({ field: 'heading', before: { en: 'Edit 9' }, after: null });
	});

	it('names a gift card occasion and its designs: made, changed, their picture and their order', async () => {
		const occasionOf = (name: string) =>
			GiftCardOccasionWrite.parse({ name: { en: name }, kind: 'festival', live: true });
		const puja = await gifts().addOccasion(occasionOf('Puja'), OWNER_ID);
		const [wedding] = await added('gift_card_occasion', () => gifts().addOccasion(occasionOf('Wedding'), OWNER_ID));
		expect(wedding).toMatchObject({
			action: 'settings.gift_card_occasion.create',
			actorUserId: OWNER_ID,
			metadata: { name: 'Wedding' },
		});
		const [renamed] = await added('gift_card_occasion', () =>
			gifts().updateOccasion(
				puja.id,
				{ ...occasionOf('Durga Puja'), expectedUpdatedAt: puja.updatedAt },
				OWNER_ID,
			),
		);
		expect(renamed?.diffs).toEqual([{ field: 'name.en', before: 'Puja', after: 'Durga Puja' }]);
		const ids = [wedding?.entityId ?? '', puja.id];
		const order = { ids, expectedIds: [...ids].reverse() };
		const [moved] = await added('gift_card_occasion', () => gifts().reorderOccasions(order, OWNER_ID));
		expect(moved).toMatchObject({
			action: 'settings.gift_card_occasion.order',
			diffs: [{ field: 'order', before: ['Durga Puja', 'Wedding'], after: ['Wedding', 'Durga Puja'] }],
		});

		const designOf = (name: string) =>
			GiftCardDesignWrite.parse({ occasionId: puja.id, name: { en: name }, textTone: 'light', live: true });
		const red = await gifts().addDesign(designOf('Red'), OWNER_ID);
		const gold = await gifts().addDesign(designOf('Gold'), OWNER_ID);
		const { version: _given, ...art } = GiftCardArt.parse({
			version: 1,
			assetId: 'med_art',
			masterKey: 'gift-cards/art/1',
			width: 2048,
			height: 1292,
			at: '2026-12-31T00:00:00.000Z',
		});
		/** The design's form, filled from what is stored now, with a new picture. */
		const change = async (name: string) => {
			const { updatedAt } = await gifts().design(red.id);
			const write = { ...designOf(name), expectedUpdatedAt: updatedAt };
			return gifts().updateDesign(red.id, write, OWNER_ID, new Date(), art);
		};
		const [line, ...more] = await added('gift_card_design', () => change('Crimson'));
		expect(more).toEqual([]);
		expect(line).toMatchObject({ action: 'settings.gift_card_design.update', metadata: { name: 'Crimson' } });
		expect(line?.diffs).toHaveLength(2);
		expect(line?.diffs).toEqual(
			expect.arrayContaining([
				{ field: 'name.en', before: 'Red', after: 'Crimson' },
				{ field: 'art', before: null, after: 1 },
			]),
		);
		trailAway();
		await expect(change('Scarlet')).rejects.toThrow('the server stopped');
		expect(await gifts().design(red.id)).toMatchObject({
			name: { en: 'Crimson' },
			art: { version: 1 },
			history: [],
		});
		const swapped = { ids: [gold.id, red.id], expectedIds: [red.id, gold.id] };
		const [placed] = await added('gift_card_design', () => gifts().reorderDesigns(swapped, OWNER_ID));
		expect(placed?.diffs).toEqual([{ field: 'order', before: ['Crimson', 'Gold'], after: ['Gold', 'Crimson'] }]);
	});

	it('finds them all in the audit trail under Settings', async () => {
		const { items } = await trail.list({ module: 'settings', audience: 'admin', page: 1, pageSize: 200 });
		expect(new Set(items.map(({ entityType }) => entityType)).size).toBe(13);
		expect(
			items.every(({ action, actorUserId }) => action.startsWith('settings.') && actorUserId === OWNER_ID),
		).toBe(true);
	});
});
