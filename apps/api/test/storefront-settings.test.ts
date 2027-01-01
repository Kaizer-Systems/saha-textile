import { describe, expect, it, vi } from 'vitest';

import { StorefrontSettingsService } from '../src/catalog/storefront-settings.service';

const EARLIER = '2026-12-30T10:00:00.000Z';
const LATER = '2026-12-31T10:00:00.000Z';
const SEARCH = { showFirstCategoryIds: ['cat_sarees'] };
const YOUTUBE = { channelHandle: '@SahaTextile', displayCount: 8, railPlacements: ['home'] };
const SHARE = { onProductPages: true, xHandle: '', hashtags: true, apps: [] };
const WRITE = { search: SEARCH, youtube: YOUTUBE, share: SHARE, expectedUpdatedAt: null };

function setup(moments: { share?: string; brand?: string } = {}, change: unknown = null) {
	const step = { step: 1 };
	const order: string[] = [];
	const settings = {
		stored: vi.fn(async (key: string) => ({
			value: null,
			updatedAt: (key === 'brand' ? moments.brand : moments.share) ?? null,
		})),
	};
	const terms = {
		getSearchSettings: vi.fn(async () => SEARCH),
		newShowFirst: vi.fn(async () => change),
		saveShowFirst: vi.fn(async () => void order.push('search')),
		showFirstSaved: vi.fn(),
	};
	const youtube = {
		getSettings: vi.fn(async () => ({ ...YOUTUBE, channelId: 'UC1', uploadsPlaylistId: 'UU1' })),
		updateSettings: vi.fn(async () => void order.push('youtube')),
	};
	const share = { get: vi.fn(async () => SHARE), save: vi.fn(async () => void order.push('share')) };
	const brand = { changed: vi.fn(async () => undefined) };
	const steps = { withTransaction: vi.fn(async (work: (context: unknown) => Promise<unknown>) => work(step)) };
	const service = new StorefrontSettingsService(
		settings as never,
		steps as never,
		terms as never,
		youtube as never,
		share as never,
		brand as never,
	);
	return { service, settings, terms, youtube, share, brand, order, step };
}

describe('Storefront settings', () => {
	it('reads the three tabs, without what the daily refresh keeps beside them', async () => {
		const { service } = setup();
		expect(await service.view()).toEqual({ search: SEARCH, youtube: YOUTUBE, share: SHARE, updatedAt: null });
	});

	it.each([
		[{ share: EARLIER }, EARLIER],
		[{ brand: EARLIER }, EARLIER],
		[{ share: EARLIER, brand: LATER }, LATER],
		[{ share: LATER, brand: EARLIER }, LATER],
	])('names the later of its own save and the Brand Kit’s: %o', async (moments, updatedAt) => {
		expect((await setup(moments).service.view()).updatedAt).toBe(updatedAt);
	});

	it('saves the tabs in one step, and then has every copy of the API read them again', async () => {
		const change = { settings: SEARCH, products: ['prd_1'] };
		const { service, terms, youtube, share, brand, order, step, settings } = setup({ share: EARLIER }, change);
		const saved = await service.save({ ...WRITE, expectedUpdatedAt: EARLIER }, 'a1');
		expect(saved).toEqual({ search: SEARCH, youtube: YOUTUBE, share: SHARE, updatedAt: EARLIER });
		expect(order).toEqual(['search', 'youtube', 'share']);
		expect(terms.saveShowFirst).toHaveBeenCalledWith(change, 'a1', step);
		expect(youtube.updateSettings).toHaveBeenCalledWith(YOUTUBE, 'a1');
		expect(share.save).toHaveBeenCalledWith(SHARE, 'a1');
		expect(settings.stored).toHaveBeenCalledWith('storefront.share', step);
		expect([terms.showFirstSaved.mock.calls.length, brand.changed.mock.calls.length]).toEqual([1, 1]);
	});

	it('leaves the order of search alone when its list stays as it is', async () => {
		const { service, terms, order } = setup();
		await service.save(WRITE as never, null);
		expect(order).toEqual(['youtube', 'share']);
		expect(terms.showFirstSaved).not.toHaveBeenCalled();
	});

	it('refuses an older page and saves no tab', async () => {
		const { service, order, brand } = setup({ share: LATER });
		await expect(service.save({ ...WRITE, expectedUpdatedAt: EARLIER }, 'a1')).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision', path: ['expectedUpdatedAt'] }] },
		});
		expect([order, brand.changed.mock.calls.length]).toEqual([[], 0]);
	});
});
