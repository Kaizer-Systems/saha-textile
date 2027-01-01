import { BrandSettings } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ChangeSignals } from '../src/infra/cluster/change-signals';
import { UnconfiguredStorageAdapter } from '../src/infra/unconfigured-storage.adapter';
import { BRAND_MAX_AGE_MS, BRAND_TOPIC, BrandService } from '../src/media/brand.service';
import { paymentLogos } from '../src/media/payment-logos';
import { clusterHarness } from './cluster-harness';

const derivative = (role: string, width: number, format = 'image/webp') => ({
	role,
	width,
	height: width,
	format,
	storageKey: `${role}-${width}`,
});

const asset = (id: string, purpose = 'brand') => ({
	id,
	purpose,
	visibility: 'public',
	text: { alt: { en: 'Alt' } },
	width: 900,
	height: 900,
	derivatives: [
		derivative('brand_logo', 240),
		derivative('brand_logo', 960),
		derivative('brand_icon', 32, 'image/png'),
		derivative('brand_icon', 512, 'image/png'),
	],
});

/** When the stored kit was last saved. */
const SAVED_AT = '2026-12-31T10:00:00.000Z';
/** The kit as its form sends it, from the copy that is stored. */
const sent = (value: Partial<BrandSettings> = {}) => ({ ...kit(value), expectedUpdatedAt: SAVED_AT });

/** A full Brand Kit value: the phone logo makes the icons unless a test says otherwise. */
const kit = (value: Partial<BrandSettings> = {}): BrandSettings => ({ ...BrandSettings.parse({}), ...value });

const build = (stored: unknown, assets: Record<string, unknown> = {}, youtube: unknown = null) => {
	const settings = {
		get: vi.fn(async (key: string) => (key === 'youtube' ? youtube : stored)),
		stored: vi.fn(async () => ({ value: stored, updatedAt: SAVED_AT })),
		set: vi.fn(async () => {}),
	};
	const repository = { findById: vi.fn(async (id: string) => assets[id] ?? null) };
	const storage = { getUrl: (key: string) => `https://cdn.test/${key}` };
	const roles = {
		list: vi.fn(async () => [
			{ key: 'share', brandStrip: true, version: 3 },
			{ key: 'card', brandStrip: false, version: 1 },
		]),
		save: vi.fn(async (role: unknown) => role),
	};
	return {
		settings,
		repository,
		roles,
		service: new BrandService(settings as never, repository as never, storage as never, roles as never),
	};
};

describe('BrandService', () => {
	it('redraws the preview cards when the logo changes, and only then', async () => {
		const { service, roles } = build(
			{ shopName: 'Shop', logoAssetId: 'old', sealAssetId: null },
			{ old: asset('old'), new: asset('new') },
		);
		await service.save(sent({ shopName: 'Renamed', logoAssetId: 'old', sealAssetId: null }), null);
		expect(roles.save).not.toHaveBeenCalled();
		await service.save(sent({ shopName: 'Shop', logoAssetId: 'new', sealAssetId: null }), null);
		expect(roles.save).toHaveBeenCalledExactlyOnceWith({ key: 'share', brandStrip: true, version: 4 });
	});

	it('starts with no brand at all', async () => {
		const { service } = build(null);
		expect(await service.settingsValue()).toEqual(kit());
		const none = { logo: null, logoDark: null, seal: null, sealDark: null, icons: {}, iconsDark: {} };
		expect(await service.storefront()).toEqual({
			shopName: '',
			...none,
			admin: none,
			shareImage: null,
			socials: { facebook: '', instagram: '', x: '', pinterest: '', linkedin: '', threads: '', youtube: '' },
			apps: { android: '', ios: '' },
			modeSwitch: true,
			themeColor: '#417394',
			adminThemeColor: '#0da487',
			loaders: [],
			paymentLogos: paymentLogos((key) => `https://cdn.test/${key}`),
		});
	});

	it('answers without the payment logos where object storage is not set up, and hides no other fault of it', async () => {
		const over = (storage: unknown) =>
			new BrandService(
				{ get: async (key: string) => (key === 'brand' ? kit({ shopName: 'Shop' }) : null) } as never,
				{} as never,
				storage as never,
				{} as never,
			);
		const brand = await over(new UnconfiguredStorageAdapter()).storefront();
		expect([brand.shopName, brand.paymentLogos]).toEqual(['Shop', []]);
		const broken = {
			getUrl: () => {
				throw new Error('The address of the CDN is no address');
			},
		};
		await expect(over(broken).storefront()).rejects.toThrow('The address of the CDN is no address');
	});

	it('gives the shop its active loaders with their files on the CDN, and nothing for a kit saved before loaders', async () => {
		const key = (name: string) => `brand/loaders/${name.padEnd(16, '0')}.svg`;
		const loader = (id: string, active: boolean, extra: Record<string, unknown> = {}) => ({
			id: `ldr_${id}`,
			name: id,
			lightKey: key(`${id}l`),
			darkKey: key(`${id}d`),
			active,
			screens: [],
			isDefault: false,
			...extra,
		});
		const { service } = build(
			kit({
				loaders: [
					loader('drape01', true, { isDefault: true }),
					loader('loom001', false, { screens: ['cart'] }),
					loader('paisley', true, { screens: ['account'] }),
				],
			}),
		);
		expect((await service.storefront()).loaders).toEqual([
			{
				id: 'ldr_drape01',
				light: `https://cdn.test/${key('drape01l')}`,
				dark: `https://cdn.test/${key('drape01d')}`,
				screens: [],
				isDefault: true,
			},
			{
				id: 'ldr_paisley',
				light: `https://cdn.test/${key('paisleyl')}`,
				dark: `https://cdn.test/${key('paisleyd')}`,
				screens: ['account'],
				isDefault: false,
			},
		]);
		expect((await build({ shopName: 'Old kit' }).service.storefront()).loaders).toEqual([]);
	});

	it('gives the admin each loader file’s CDN address with the kit, and none for a kit without loaders', async () => {
		const light = 'brand/loaders/aaaaaaaaaaaaaaaa.svg';
		const dark = 'brand/loaders/bbbbbbbbbbbbbbbb.webp';
		const stored = kit({
			loaders: [
				{
					id: 'ldr_drape01',
					name: 'Drape',
					lightKey: light,
					darkKey: dark,
					active: true,
					screens: [],
					isDefault: true,
				},
			],
		});
		expect((await build(stored).service.adminView()).loaderUrls).toEqual({
			[light]: `https://cdn.test/${light}`,
			[dark]: `https://cdn.test/${dark}`,
		});
		expect((await build({ shopName: 'Old kit' }).service.adminView()).loaderUrls).toEqual({});
	});

	it('keeps a loader file on the CDN under its content’s hash: an SVG cleaned, a WebP as it is', async () => {
		const upload = vi.fn(async ({ key }: { key: string }) => ({ key, url: `https://cdn.test/${key}` }));
		const storage = { getUrl: (key: string) => `https://cdn.test/${key}`, upload };
		const service = new BrandService({} as never, {} as never, storage as never, {} as never);
		const svg = '<svg viewBox="0 0 2 2"><script>alert(1)</script><circle r="1"/></svg>';
		const saved = await service.uploadLoaderFile({
			type: 'image/svg+xml',
			data: Buffer.from(svg).toString('base64'),
		});
		expect(saved.key).toMatch(/^brand\/loaders\/[0-9a-f]{32}\.svg$/);
		expect(saved.url).toBe(`https://cdn.test/${saved.key}`);
		const [first] = upload.mock.calls[0] as unknown as [{ body: Uint8Array; contentType: string }];
		expect(new TextDecoder().decode(first.body)).toBe('<svg viewBox="0 0 2 2"><circle r="1"/></svg>');
		expect(upload).toHaveBeenCalledWith(
			expect.objectContaining({
				contentType: 'image/svg+xml',
				visibility: 'public',
				cacheControl: 'public, max-age=31536000, immutable',
			}),
		);
		const webp = Buffer.from('RIFF\u0001\u0002\u0003\u0004WEBPVP8X');
		const kept = await service.uploadLoaderFile({ type: 'image/webp', data: webp.toString('base64') });
		expect(kept.key).toMatch(/\.webp$/);
		await expect(
			service.uploadLoaderFile({ type: 'image/webp', data: Buffer.from('GIF89a').toString('base64') }),
		).rejects.toMatchObject({
			response: {
				issues: [{ path: 'data', code: 'loader_file_not_webp', message: 'This file is not a WebP picture' }],
			},
		});
		expect(upload).toHaveBeenCalledTimes(2);
	});

	it('gives every screen the name, both images and the icons by size', async () => {
		const { service } = build(
			{ shopName: 'Shop', logoAssetId: 'l', sealAssetId: 's' },
			{ l: asset('l'), s: asset('s') },
		);
		const brand = await service.storefront();
		expect(brand.shopName).toBe('Shop');
		expect(brand.logo).toEqual({
			url: 'https://cdn.test/brand_logo-960',
			srcset: 'https://cdn.test/brand_logo-240 240w, https://cdn.test/brand_logo-960 960w',
			width: 960,
			height: 960,
		});
		expect(brand.icons).toEqual({
			'32': 'https://cdn.test/brand_icon-32',
			'512': 'https://cdn.test/brand_icon-512',
		});
	});

	it('shows nothing for an image that is gone or has no logo sizes', async () => {
		const bare = { ...asset('l'), derivatives: [derivative('brand_icon', 32, 'image/png')] };
		const { service } = build({ shopName: 'Shop', logoAssetId: 'l', sealAssetId: 'gone' }, { l: bare });
		const brand = await service.storefront();
		expect(brand.logo).toBeNull();
		expect(brand.seal).toBeNull();
		expect(brand.icons).toEqual({});
	});

	it('reads once a minute, and a save takes effect at once', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const value = kit({ shopName: 'Shop' });
			const { service, settings } = build(value);
			const reads = () => settings.get.mock.calls.filter(([key]) => key === 'brand').length;
			await service.storefront();
			await service.storefront();
			expect(reads()).toBe(1);
			vi.setSystemTime(Date.now() + BRAND_MAX_AGE_MS);
			await service.storefront();
			expect(reads()).toBe(2);
			expect(await service.save(sent({ shopName: 'Shop' }), null)).toEqual({
				...value,
				loaderUrls: {},
				updatedAt: SAVED_AT,
			});
			expect(settings.set).toHaveBeenCalledWith('brand', value, undefined);
			// The next page read is fresh, not cached.
			expect(reads()).toBe(2);
			await service.storefront();
			expect(reads()).toBe(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('drops the shop’s Brand Kit in every API copy when one copy saves it', async () => {
		const value = kit({ shopName: 'Shop' });
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		const parts = build(value);
		const copy = (signals: ChangeSignals) =>
			new BrandService(
				parts.settings as never,
				parts.repository as never,
				{ getUrl: (key: string) => `https://cdn.test/${key}` } as never,
				parts.roles as never,
				signals,
			);
		const [here, there] = [copy(a.signals), copy(b.signals)];
		a.signals.start();
		b.signals.start();
		try {
			expect((await there.storefront()).shopName).toBe('Shop');
			parts.settings.get.mockImplementation(async (key: string) =>
				key === 'youtube' ? null : kit({ shopName: 'Saha Textile' }),
			);
			await here.save(sent({ shopName: 'Saha Textile' }), null);
			expect(a.records.versionsOf.get(BRAND_TOPIC)).toBe(1);
			await vi.waitFor(async () => expect((await there.storefront()).shopName).toBe('Saha Textile'));
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});

	it('makes the icons from the browser icon once the phone logo box is unticked', async () => {
		const icon = { ...asset('f'), derivatives: [derivative('brand_icon', 32, 'image/png')] };
		const { service } = build(kit({ sealAssetId: 's', sealAsFavicon: false, faviconAssetId: 'f' }), {
			s: asset('s'),
			f: icon,
		});
		const brand = await service.storefront();
		expect(brand.icons).toEqual({ '32': 'https://cdn.test/brand_icon-32' });
		expect(brand.seal?.url).toBe('https://cdn.test/brand_logo-960');
	});

	it('keeps the phone logo as the icon while the box is ticked, even with a browser icon kept', async () => {
		const { service } = build(kit({ sealAssetId: 's', faviconAssetId: 'f' }), { s: asset('s'), f: asset('f') });
		expect((await service.storefront()).icons['512']).toBe('https://cdn.test/brand_icon-512');
	});

	it('shows the built-in icons when the box is unticked and no browser icon is chosen', async () => {
		const { service } = build(kit({ sealAssetId: 's', sealAsFavicon: false }), { s: asset('s') });
		expect((await service.storefront()).icons).toEqual({});
	});

	it('gives the admin the shop logos until it has its own, and fills its empty slots from the shop', async () => {
		const shop = kit({ logoAssetId: 'l', sealAssetId: 's' });
		const same = await build(shop, { l: asset('l'), s: asset('s') }).service.storefront();
		expect(same.admin).toEqual({
			logo: same.logo,
			logoDark: null,
			seal: same.seal,
			sealDark: null,
			icons: same.icons,
			iconsDark: {},
		});
		const own = kit({
			logoAssetId: 'l',
			sealAssetId: 's',
			adminOwnLogos: true,
			admin: { ...kit().admin, logoAssetId: 'a', sealAsFavicon: false },
		});
		const adminLogo = { ...asset('a'), derivatives: [derivative('brand_logo', 480)] };
		const brand = await build(own, { l: asset('l'), s: asset('s'), a: adminLogo }).service.storefront();
		expect(brand.admin.logo?.url).toBe('https://cdn.test/brand_logo-480');
		expect(brand.admin.seal).toEqual(brand.seal);
		// Its browser icon box is unticked with no icon of its own: the shop's icon fills in.
		expect(brand.admin.icons).toEqual(brand.icons);
	});

	it('serves dark logos, and the dark phone logo as the dark-browser icon only while it is the icon', async () => {
		const dark = {
			...asset('sd'),
			derivatives: [
				derivative('brand_logo', 240),
				{ ...derivative('brand_icon', 32, 'image/png'), storageKey: 'dark-icon-32' },
			],
		};
		const ticked = await build(kit({ sealAssetId: 's', sealDarkAssetId: 'sd', logoDarkAssetId: 'sd' }), {
			s: asset('s'),
			sd: dark,
		}).service.storefront();
		expect(ticked.logoDark?.url).toBe('https://cdn.test/brand_logo-240');
		expect(ticked.iconsDark).toEqual({ '32': 'https://cdn.test/dark-icon-32' });
		const unticked = await build(kit({ sealAssetId: 's', sealDarkAssetId: 'sd', sealAsFavicon: false }), {
			s: asset('s'),
			sd: dark,
		}).service.storefront();
		expect(unticked.iconsDark).toEqual({});
	});

	it('shares the chosen picture, else the logo on white, and lists the profiles with YouTube from its tab', async () => {
		const card = (id: string) => ({
			...asset(id),
			derivatives: [{ ...derivative('site_share', 1200, 'image/jpeg'), storageKey: `${id}-share` }],
		});
		const chosen = await build(kit({ logoAssetId: 'l', shareImageAssetId: 'p' }), {
			l: card('l'),
			p: card('p'),
		}).service.storefront();
		expect(chosen.shareImage).toBe('https://cdn.test/p-share');
		const logoOnly = await build(
			kit({ logoAssetId: 'l' }),
			{ l: card('l') },
			{ channelHandle: '@Shop' },
		).service.storefront();
		expect(logoOnly.shareImage).toBe('https://cdn.test/l-share');
		expect(logoOnly.socials['youtube']).toBe('https://www.youtube.com/@Shop');
		const social = await build(
			kit({ socials: { ...kit().socials, instagram: 'https://www.instagram.com/shop/' }, themeColor: '#112233' }),
		).service.storefront();
		expect(social.socials['instagram']).toBe('https://www.instagram.com/shop/');
		expect(social.themeColor).toBe('#112233');
		const purple = await build(kit({ adminThemeColor: '#7b3fa0' })).service.storefront();
		expect(purple.adminThemeColor).toBe('#7b3fa0');
		const android = 'https://play.google.com/store/apps/details?id=com.shop.app';
		const withApp = await build(kit({ apps: { android, ios: '' } })).service.storefront();
		expect(withApp.apps).toEqual({ android, ios: '' });
	});

	it('is saved only from the kit its form was filled from', async () => {
		const { service, settings } = build(kit({ shopName: 'Saha Textile' }));
		for (const expectedUpdatedAt of ['2026-12-30T10:00:00.000Z', null])
			await expect(service.save({ ...sent({ shopName: 'Old' }), expectedUpdatedAt }, null)).rejects.toMatchObject(
				{
					response: { issues: [{ code: 'stale_revision', path: ['expectedUpdatedAt'] }] },
				},
			);
		expect(settings.set).not.toHaveBeenCalled();
	});

	it('refuses an image uploaded for something else', async () => {
		const { service, settings } = build(null, { p: asset('p', 'product'), b: asset('b') });
		await expect(service.save(sent({ shopName: '', logoAssetId: 'p', sealAssetId: null }), null)).rejects.toThrow();
		await expect(
			service.save(sent({ shopName: '', logoAssetId: 'gone', sealAssetId: null }), null),
		).rejects.toThrow();
		expect(settings.set).not.toHaveBeenCalled();
		await expect(service.save(sent({ faviconAssetId: 'p' }), null)).rejects.toThrow();
		await expect(service.save(sent({ admin: { ...kit().admin, logoDarkAssetId: 'p' } }), null)).rejects.toThrow();
		await expect(service.save(sent({ shareImageAssetId: 'p' }), null)).rejects.toThrow();
		expect(settings.set).not.toHaveBeenCalled();
		await service.save(sent({ shopName: '', logoAssetId: 'b', sealAssetId: 'b', faviconAssetId: 'b' }), null);
		expect(settings.set).toHaveBeenCalled();
	});

	it('keeps the version each picture was chosen with, for the pictures the kit uses only (R4-1, step 4d)', async () => {
		const { service, settings } = build(null, { b: asset('b') });
		await service.save(
			sent({
				shopName: '',
				logoAssetId: 'b',
				sealAssetId: null,
				imageVersions: { b: 'logo_keep_shape.as_is', gone: 'x.y' },
			}),
			null,
		);
		expect(settings.set).toHaveBeenCalledWith(
			'brand',
			expect.objectContaining({ imageVersions: { b: 'logo_keep_shape.as_is' } }),
			undefined,
		);
	});

	it('takes a photo given a Logo version later, whatever it was first uploaded for (media step 4d)', async () => {
		const ready = (profileKey: string) => ({
			id: `${profileKey}.as_is`,
			profileKey,
			profileVersion: 1,
			fill: 'as_is',
			state: 'ready',
			createdAt: '2026-11-16T00:00:00.000Z',
		});
		const reused = { ...asset('r', 'product'), versions: [ready('product_3x4'), ready('logo_keep_shape')] };
		const plain = { ...asset('p', 'product'), versions: [ready('product_3x4')] };
		const { service, settings } = build(null, { r: reused, p: plain });
		await expect(service.save(sent({ shopName: '', logoAssetId: 'p', sealAssetId: null }), null)).rejects.toThrow();
		await service.save(sent({ shopName: '', logoAssetId: 'r', sealAssetId: null }), null);
		expect(settings.set).toHaveBeenCalled();
	});
});
