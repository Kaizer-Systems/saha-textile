import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	getMongoose,
	MongoSiteSettingsRepository,
	SiteSettingModel,
} from '@saha-textile/adapters-db-mongo';
import type { BrandKitView, GiftCardSettings, StorefrontSettingsView } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { StorefrontSettingsService } from '../src/catalog/storefront-settings.service';
import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { BrandService } from '../src/media/brand.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * Settings that two people have open at once, on the whole API and a real database: Settings › Gift cards, the Brand Kit
 * and Store Front › Storefront settings, whose three tabs are one Save. A save goes through only from the settings its
 * form was filled from.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/settings-forms-replica-set.test.ts
 */
const DATABASE = 'saha_textile_settings_forms_test';
const OLDER = { response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] } };

describe.skipIf(!canRun())('settings two people have open', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const settings = new MongoSiteSettingsRepository();

	const gifts = () => service(app, GiftCardCatalogueService);
	const brand = () => service(app, BrandService);
	const page = () => service(app, StorefrontSettingsService);

	const saveGifts = ({ updatedAt, updatedBy: _by, ...form }: GiftCardSettings, typed: Partial<GiftCardSettings>) =>
		gifts().saveSettings({ ...form, ...typed, expectedUpdatedAt: updatedAt }, OWNER_ID);
	const saveKit = ({ updatedAt, loaderUrls: _urls, ...form }: BrandKitView, typed: Partial<BrandKitView>) =>
		brand().save({ ...form, ...typed, expectedUpdatedAt: updatedAt }, OWNER_ID);
	const savePage = ({ updatedAt, ...form }: StorefrontSettingsView, typed: Partial<StorefrontSettingsView>) =>
		page().save({ ...form, ...typed, expectedUpdatedAt: updatedAt }, OWNER_ID);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	beforeEach(async () => {
		await SiteSettingModel.deleteMany({});
		await getMongoose().connection.collection('giftCardSettings').deleteMany({});
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	/** One form: what it opens with, its save with the `n`th value typed, the value as it is stored, and its line. */
	interface Form<Opened> {
		open: () => Promise<Opened>;
		save: (opened: Opened, n: number) => Promise<unknown>;
		now: () => Promise<unknown>;
		value: (n: number) => unknown;
		line: string;
	}
	const form = <Opened>(one: Form<Opened>) => one as Form<unknown>;

	const FORMS: Record<string, Form<unknown>> = {
		'Gift cards': form({
			open: () => gifts().settings(),
			save: (opened, n) => saveGifts(opened, { maxINR: 60_000 + 100 * n }),
			now: async () => (await gifts().settings()).maxINR,
			value: (n) => 60_000 + 100 * n,
			line: 'settings.gift_card.update',
		}),
		'the Brand Kit': form({
			open: () => brand().adminView(),
			save: (opened, n) => saveKit(opened, { shopName: `Saha Textile ${n}` }),
			now: async () => (await brand().adminView()).shopName,
			value: (n) => `Saha Textile ${n}`,
			line: 'settings.brand.update',
		}),
		'Storefront settings': form({
			open: () => page().view(),
			save: (opened, n) =>
				savePage(opened, {
					youtube: { ...opened.youtube, displayCount: 1 + n },
					share: { ...opened.share, xHandle: `shop_${n}` },
				}),
			now: async () => {
				const { youtube, share } = await page().view();
				return [youtube.displayCount, share.xHandle];
			},
			value: (n) => [1 + n, `shop_${n}`],
			line: 'storefront.settings.share',
		}),
	};

	describe.each(Object.entries(FORMS))('%s', (_name, { open, save, now, value, line }) => {
		const lines = () => AuditLogModel.countDocuments({ action: line });

		it('keeps what the first one saved, when the second one saves the form opened before', async () => {
			await save(await open(), 1);
			const [first, second] = [await open(), await open()];
			const had = await lines();
			await save(first, 2);
			await expect(save(second, 3)).rejects.toMatchObject(OLDER);
			expect([await now(), await lines()]).toEqual([value(2), had + 1]);
			// The first one's own form, sent once more after its answer was lost, writes nothing either.
			await expect(save(first, 2)).rejects.toMatchObject(OLDER);
			expect(await lines()).toBe(had + 1);
			// Opened again, the second one's goes in.
			await save(await open(), 3);
			expect(await now()).toEqual(value(3));
		});

		it('takes one of two saves of the same moment, the first save there is among them', async () => {
			for (let round = 0; round < 5; round += 1) {
				const opened = await open();
				const typed = [10 + 2 * round, 11 + 2 * round];
				const had = await lines();
				const saves = await raceAtOnce(2, (index) => save(opened, typed[index] as number));
				const won = saves.filter(({ ok }) => ok);
				expect(won).toHaveLength(1);
				expect(saves.flatMap((one) => (one.ok ? [] : [one.error]))).toMatchObject([OLDER]);
				expect([await now(), await lines()]).toEqual([value(typed[won[0]?.index ?? 0] as number), had + 1]);
			}
		});

		it('is saved whole with its line, or not at all', async () => {
			const opened = await open();
			await oneWithItsLine(line, () => save(opened, 4));
			expect(await now()).toEqual(value(4));
		});
	});

	it('answers a save with the copy the next one names', async () => {
		const kit = await saveKit(await brand().adminView(), { shopName: 'Saha Textile' });
		expect(kit).toEqual(await brand().adminView());
		await saveKit(kit, { shopName: 'Saha Textile, Kolkata' });
		const first = await savePage(await page().view(), {});
		expect(first).toEqual(await page().view());
		await savePage(first, { search: { showFirstCategoryIds: [] } });
	});

	it('saves no tab when one is refused', async () => {
		const opened = await page().view();
		await expect(
			savePage(opened, {
				search: { showFirstCategoryIds: ['cat_gone'] },
				youtube: { ...opened.youtube, displayCount: 24 },
				share: { ...opened.share, xHandle: 'another_shop' },
			}),
		).rejects.toMatchObject({ response: { issues: [{ code: 'picked_category_not_found' }] } });
		expect(await page().view()).toEqual(opened);
	});

	it('keeps an X account changed on the other screen, whichever of the two was open', async () => {
		const [kit, shown] = [await brand().adminView(), await page().view()];
		const x = 'https://x.com/saha_textile';
		const saved = await saveKit(kit, { socials: { ...kit.socials, x } });
		await expect(savePage(shown, { share: { ...shown.share, hashtags: false } })).rejects.toMatchObject(OLDER);
		expect((await page().view()).share).toMatchObject({ xHandle: 'saha_textile', hashtags: true });

		const again = await page().view();
		await savePage(again, { share: { ...again.share, xHandle: 'shop_of_kolkata' } });
		await expect(saveKit(saved, { shopName: 'Another name' })).rejects.toMatchObject(OLDER);
		expect((await brand().adminView()).socials.x).toBe('https://x.com/shop_of_kolkata');
		// A Save that leaves the account as it is leaves the kit's copy as well.
		const open = await brand().adminView();
		await savePage(await page().view(), {});
		await saveKit(open, { shopName: 'Saha Textile' });
	});

	it('goes through after the daily refresh kept the channel’s own ids, and keeps them', async () => {
		const opened = await savePage(await page().view(), {});
		const stored = await settings.get('youtube');
		if (!stored) throw new Error('the page’s Save keeps the YouTube tab');
		await settings.set('youtube', { ...stored, channelId: 'UC1', uploadsPlaylistId: 'UU1' });
		await savePage(opened, { youtube: { ...opened.youtube, displayCount: 9 } });
		expect(await settings.get('youtube')).toMatchObject({
			...{ channelId: 'UC1', uploadsPlaylistId: 'UU1', displayCount: 9 },
		});
	});
});
