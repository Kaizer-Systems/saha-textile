import { createHash } from 'node:crypto';

import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	BRAND_SOCIAL_NETWORKS,
	type BrandKitView,
	type BrandLoaderFile,
	type BrandLoaderUpload,
	BrandSettings,
	type BrandSettingsWrite,
	LOADER_FILE_MAX_BYTES,
	type BrandImage,
	type BrandLogoSet,
	type PaymentLogo,
	type ResolvedBrandLogos,
	type ResolvedImage,
	type StorefrontBrand,
	type StorefrontLoader,
} from '@saha-textile/contracts';
import {
	checkLoaderFile,
	type MediaAssetRepository,
	type MediaRoleRepository,
	refreshBrandStrips,
	resolveImage,
	type SiteSettingsRepository,
	type StoragePort,
	servesProfile,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { refuseOlderCopy } from '../common/coded-refusal';
import { ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import { MEDIA_ASSET_REPOSITORY, MEDIA_ROLE_REPOSITORY, SITE_SETTINGS_REPOSITORY, STORAGE_PORT } from '../infra/tokens';
import { StorageNotConfiguredError } from '../infra/unconfigured-storage.adapter';
import { paymentLogos } from './payment-logos';

/** The profiles a Brand Kit picture comes from: the logos and seals, and the browser icon (R4-2, D17). */
const BRAND_PROFILES = ['logo_keep_shape', 'browser_icon_1x1'];

const LOGO_ROLE = 'brand_logo';
const ICON_ROLE = 'brand_icon';
const SHARE_ROLE = 'site_share';
/** The change record every copy follows for the Brand Kit. */
export const BRAND_TOPIC = 'brand';
/** The longest a copy shows an old Brand Kit, even if every change signal were lost. */
export const BRAND_MAX_AGE_MS = 60_000;
/** A loader file's name is its content's hash, so a new file is a new address and the CDN may keep each for a year. */
const LOADER_CACHE = 'public, max-age=31536000, immutable';
const LOADER_REFUSALS = {
	loader_file_too_big: 'The file is empty or over 300 KB',
	loader_file_not_svg: 'This SVG is not a drawing the shop can show, or its style reaches outside the file',
	loader_file_not_webp: 'This file is not a WebP picture',
} as const;

const EMPTY: BrandSettings = BrandSettings.parse({});

type Resolved = Map<string, ResolvedImage>;

function brandImage(image: ResolvedImage | undefined): BrandImage | null {
	const sources = image?.roles[LOGO_ROLE] ?? [];
	const largest = sources.at(-1);
	if (!largest) return null;
	return {
		url: largest.url,
		srcset: sources.map((source) => `${source.url} ${source.width}w`).join(', '),
		width: largest.width,
		height: largest.height,
	};
}

function icons(image: ResolvedImage | undefined): Record<string, string> {
	return Object.fromEntries((image?.roles[ICON_ROLE] ?? []).map((row) => [String(row.width), row.url]));
}

/** Every image id a Brand Kit value points at. */
function assetIds(value: BrandSettings): string[] {
	const set = (logos: Partial<BrandLogoSet> | undefined) => [
		logos?.logoAssetId,
		logos?.logoDarkAssetId,
		logos?.sealAssetId,
		logos?.sealDarkAssetId,
		logos?.faviconAssetId,
	];
	return [...set(value), ...set(value.admin), value.shareImageAssetId].filter(
		(id): id is string => typeof id === 'string' && id.length > 0,
	);
}

/**
 * One logo set as screens read it. `fallback` fills each empty slot (the admin's own set falls
 * back to the shop's). The browser icon is the phone logo while `sealAsFavicon` is on, else the
 * chosen icon; the dark-browser icon is the dark phone logo, only while `sealAsFavicon` is on.
 */
function logoSet(set: Partial<BrandLogoSet> | undefined, images: Resolved, fallback?: ResolvedBrandLogos) {
	const image = (id: string | null | undefined) => (id ? images.get(id) : undefined);
	const sealIsIcon = set?.sealAsFavicon !== false;
	const ownIcons = icons(image(sealIsIcon ? set?.sealAssetId : set?.faviconAssetId));
	const ownDarkIcons = sealIsIcon ? icons(image(set?.sealDarkAssetId)) : {};
	const resolved: ResolvedBrandLogos = {
		logo: brandImage(image(set?.logoAssetId)) ?? fallback?.logo ?? null,
		logoDark: brandImage(image(set?.logoDarkAssetId)) ?? fallback?.logoDark ?? null,
		seal: brandImage(image(set?.sealAssetId)) ?? fallback?.seal ?? null,
		sealDark: brandImage(image(set?.sealDarkAssetId)) ?? fallback?.sealDark ?? null,
		icons: Object.keys(ownIcons).length ? ownIcons : (fallback?.icons ?? {}),
		iconsDark: Object.keys(ownDarkIcons).length ? ownDarkIcons : (fallback?.iconsDark ?? {}),
	};
	return resolved;
}

/**
 * The Brand Kit: the shop's name, images, profiles and colour, read by every screen and set in admin. The shop's view
 * of it is kept in memory: a save drops it in every API copy (the change record `brand`), and a copy that missed
 * every signal builds it again after `BRAND_MAX_AGE_MS`.
 */
@Injectable()
export class BrandService {
	private readonly kit: SignalledCache<StorefrontBrand>;

	constructor(
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: MediaAssetRepository,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		@Inject(MEDIA_ROLE_REPOSITORY) private readonly roles: MediaRoleRepository,
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {
		const build = () => this.build();
		this.kit = signals
			? signals.cache(BRAND_TOPIC, build, { maxAgeMs: BRAND_MAX_AGE_MS })
			: new SignalledValue(build, BRAND_MAX_AGE_MS);
	}

	async settingsValue(context?: TransactionContext): Promise<BrandSettings> {
		return (await this.settings.get('brand', context)) ?? EMPTY;
	}

	/** The kit for the admin's screen: each loader file's CDN address comes with it, for the previews. */
	async adminView(): Promise<BrandKitView> {
		const { value, updatedAt } = await this.settings.stored('brand');
		return this.viewOf(value ?? EMPTY, updatedAt);
	}

	private viewOf(value: BrandSettings, updatedAt: string | null): BrandKitView {
		const keys = (value.loaders ?? []).flatMap((loader) => [loader.lightKey, loader.darkKey]);
		const loaderUrls = Object.fromEntries(keys.map((key) => [key, this.storage.getUrl(key)]));
		return { ...value, loaderUrls, updatedAt };
	}

	/** Saved only from the kit the form was filled from: an older one would put a changed name, logo or link back. */
	async save({ expectedUpdatedAt, ...input }: BrandSettingsWrite, by: string | null): Promise<BrandKitView> {
		await Promise.all(assetIds(input).map((id) => this.requireBrandAsset(id)));
		// Only the pictures the kit points at keep a stored version. The schema defaults the versions to {}.
		const used = new Set(assetIds(input));
		const value: BrandSettings = {
			...input,
			imageVersions: Object.fromEntries(
				Object.entries(input.imageVersions).filter(([assetId]) => used.has(assetId)),
			),
		};
		const { before, updatedAt } = await this.log.step(
			{ action: 'settings.brand.update', entityType: 'brand_kit', by, retentionTier: 'catalog_admin' },
			async (context) => {
				const stored = await this.settings.stored('brand', context);
				refuseOlderCopy(expectedUpdatedAt, stored.updatedAt);
				const before = stored.value ?? EMPTY;
				await this.settings.set('brand', value, context);
				const { updatedAt } = await this.settings.stored('brand', context);
				return { result: { before, updatedAt }, diffs: changedFields(before, value) };
			},
		);
		// The link-preview cards carry the logo on their strip: a new logo redraws them in the background.
		if (before.logoAssetId !== value.logoAssetId) await refreshBrandStrips(this.roles);
		await this.changed();
		return this.viewOf(value, updatedAt);
	}

	/** After a save of the kit, here or of its X account on Storefront settings: every copy of the API reads it again. */
	async changed(): Promise<void> {
		this.kit.invalidate();
		await this.signals?.bump(BRAND_TOPIC);
	}

	/** One loading animation file: an SVG is rebuilt from an allowlist, a WebP kept byte for byte (owner, 1 Dec 2026). */
	async uploadLoaderFile(input: BrandLoaderUpload): Promise<BrandLoaderFile> {
		const checked = checkLoaderFile(
			new Uint8Array(Buffer.from(input.data, 'base64')),
			input.type,
			LOADER_FILE_MAX_BYTES,
			{
				decode: (bytes) => Buffer.from(bytes).toString('utf8'),
				encode: (text) => new Uint8Array(Buffer.from(text, 'utf8')),
			},
		);
		if (!checked.ok) {
			throw new BadRequestException({
				issues: [{ path: 'data', message: LOADER_REFUSALS[checked.reason], code: checked.reason }],
			});
		}
		const hash = createHash('sha256').update(checked.body).digest('hex').slice(0, 32);
		const key = `brand/loaders/${hash}.${checked.extension}`;
		await this.storage.upload({
			key,
			body: checked.body,
			contentType: input.type,
			visibility: 'public',
			cacheControl: LOADER_CACHE,
		});
		return { key, url: this.storage.getUrl(key) };
	}

	storefront(): Promise<StorefrontBrand> {
		return this.kit.get();
	}

	private async build(): Promise<StorefrontBrand> {
		const value = await this.settingsValue();
		const youtube = await this.settings.get('youtube');
		const images: Resolved = new Map();
		await Promise.all(
			[...new Set(assetIds(value))].map(async (id) => {
				const resolved = await this.resolved(id, value.imageVersions?.[id] ?? null);
				if (resolved) images.set(id, resolved);
			}),
		);
		const shop = logoSet(value, images);
		const shareSource =
			(value.shareImageAssetId && images.get(value.shareImageAssetId)) ||
			(value.logoAssetId ? images.get(value.logoAssetId) : undefined);
		const socials: Record<string, string> = Object.fromEntries(
			BRAND_SOCIAL_NETWORKS.map((network) => [network, value.socials?.[network] ?? '']),
		);
		socials['youtube'] = youtube?.channelHandle ? `https://www.youtube.com/${youtube.channelHandle}` : '';
		const brand: StorefrontBrand = {
			shopName: value.shopName,
			...shop,
			admin: value.adminOwnLogos ? logoSet(value.admin, images, shop) : shop,
			shareImage: shareSource?.roles[SHARE_ROLE]?.at(-1)?.url ?? null,
			socials,
			apps: { android: value.apps?.android ?? '', ios: value.apps?.ios ?? '' },
			modeSwitch: value.modeSwitch ?? EMPTY.modeSwitch,
			themeColor: value.themeColor ?? EMPTY.themeColor,
			adminThemeColor: value.adminThemeColor ?? EMPTY.adminThemeColor,
			loaders: this.activeLoaders(value),
			paymentLogos: this.paymentLogos(),
		};
		return brand;
	}

	/**
	 * The payment logos stand only in object storage. A server started without its keys (`MAY_DEPLOY_BLANK`) shows none of
	 * them and still answers with the rest of the brand; any other failure stays one.
	 */
	private paymentLogos(): PaymentLogo[] {
		try {
			return paymentLogos((key) => this.storage.getUrl(key));
		} catch (error) {
			if (error instanceof StorageNotConfiguredError) return [];
			throw error;
		}
	}

	/** The loaders the shop may play, with their files' CDN addresses; inactive ones stay in the kit only. */
	private activeLoaders(value: BrandSettings): StorefrontLoader[] {
		return (value.loaders ?? [])
			.filter((loader) => loader.active)
			.map((loader) => ({
				id: loader.id,
				light: this.storage.getUrl(loader.lightKey),
				dark: this.storage.getUrl(loader.darkKey),
				screens: loader.screens,
				isDefault: loader.isDefault,
			}));
	}

	/** One picture, drawn from the version the kit stored for it (else the shop's own pick). */
	private async resolved(assetId: string, versionId: string | null): Promise<ResolvedImage | null> {
		const asset = await this.assets.findById(assetId);
		return asset
			? resolveImage({
					asset,
					getUrl: (key) => this.storage.getUrl(key),
					locale: 'en',
					fallbackLocale: 'en',
					versionId,
				})
			: null;
	}

	private async requireBrandAsset(assetId: string): Promise<void> {
		const asset = await this.assets.findById(assetId);
		// A photo with a ready Logo or Browser icon version (media step 4d); older brand uploads still count.
		if (!asset || !servesProfile(asset, BRAND_PROFILES)) {
			throw new BadRequestException({
				issues: [
					{ path: 'assetId', message: 'Upload this image from the Brand screen', code: 'not_a_brand_image' },
				],
			});
		}
	}
}
