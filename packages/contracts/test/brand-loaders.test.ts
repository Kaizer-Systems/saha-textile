import { describe, expect, it } from 'vitest';

import { BrandLoaders, BrandLoaderUpload, BrandSettings, LOADER_SCREENS, StorefrontBrand } from '../src/site-settings';

const key = (n: number, ext = 'svg') => `brand/loaders/${String(n).padStart(16, 'a')}.${ext}`;
const loader = (id: string, over: Record<string, unknown> = {}) => ({
	id: `ldr_${id}`,
	name: id,
	lightKey: key(1),
	darkKey: key(2, 'webp'),
	...over,
});
const messages = (value: unknown) => BrandLoaders.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];

describe('Brand Kit loaders (loader brief version 3, owner 1 Dec 2026)', () => {
	it('keeps a loader inactive, on no screen and not the default unless told', () => {
		expect(BrandLoaders.parse([loader('drape01')])).toEqual([
			{ ...loader('drape01'), active: false, screens: [], isDefault: false },
		]);
		expect(BrandSettings.parse({}).loaders).toEqual([]);
		expect(StorefrontBrand.shape.loaders.parse(undefined)).toEqual([]);
	});

	it('lets several loaders be active on different screens, one of them the default', () => {
		const value = [
			loader('drape01', { active: true, isDefault: true }),
			loader('loom001', { active: true, screens: ['currency_change', 'cart'] }),
			loader('paisley', { active: true, screens: ['account'] }),
			loader('stitch1', { screens: ['cart'] }),
		];
		expect(BrandLoaders.safeParse(value).success).toBe(true);
	});

	it('knows the page change as a screen of its own (page-change brief rev 3, owner 2 Dec 2026)', () => {
		expect(LOADER_SCREENS).toEqual(['currency_change', 'page_change', 'account', 'cart']);
		expect(BrandLoaders.parse([loader('quick01', { active: true, screens: ['page_change'] })])[0]?.screens).toEqual(
			['page_change'],
		);
	});

	it('refuses a screen on two active loaders, two defaults, an inactive default and the same id twice', () => {
		expect(
			messages([
				loader('loom001', { active: true, screens: ['cart', 'cart'] }),
				loader('paisley', { active: true, screens: ['cart'] }),
			]),
		).toEqual(['loader_screen_taken']);
		expect(
			messages([
				loader('loom001', { active: true, isDefault: true }),
				loader('paisley', { active: true, isDefault: true }),
			]),
		).toEqual(['loader_default_twice']);
		expect(messages([loader('loom001', { isDefault: true })])).toEqual(['loader_default_inactive']);
		expect(messages([loader('loom001'), loader('loom001')])).toEqual(['loader_id_twice']);
	});

	it('takes only the CDN keys of uploaded loader files, and a light and a dark one', () => {
		expect(messages([loader('loom001', { lightKey: 'media/x/original.svg' })])).toHaveLength(1);
		expect(messages([{ ...loader('loom001'), darkKey: undefined }])).toHaveLength(1);
		expect(messages([loader('Loom')])).toHaveLength(1);
	});

	it('takes an SVG or a WebP of at most 300 KB, base64 encoded', () => {
		expect(BrandLoaderUpload.safeParse({ type: 'image/svg+xml', data: 'PHN2Zy8+' }).success).toBe(true);
		expect(BrandLoaderUpload.safeParse({ type: 'image/gif', data: 'R0lG' }).success).toBe(false);
		expect(BrandLoaderUpload.safeParse({ type: 'image/webp', data: 'not base64!' }).success).toBe(false);
		expect(BrandLoaderUpload.safeParse({ type: 'image/webp', data: 'A'.repeat(409_601) }).success).toBe(false);
		expect(BrandLoaderUpload.safeParse({ type: 'image/webp', data: 'A'.repeat(409_600) }).success).toBe(true);
	});
});
