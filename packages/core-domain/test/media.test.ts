import type { AuditLog, MediaAsset, MediaRoleDefinition } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	ImageDecodeError,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
	checkIngest,
	checkReviewPhotos,
	derivativeStorageKey,
	mediaSlug,
	planDerivatives,
	processMediaAsset,
	resolveImage,
	reviewPhotoSlug,
	runMediaGarbageCollection,
	type ImageCodecPort,
	type MediaAssetChange,
	type MediaAssetRepository,
	type MediaJob,
	type StoragePort,
} from '../src/index';
import { withChange } from './media-asset-change';

const asset = (overrides: Partial<MediaAsset> = {}): MediaAsset => ({
	id: 'med_1',
	kind: 'image',
	purpose: 'product',
	originalStorageKey: 'media/med_1/original.jpg',
	originalFormat: 'image/jpeg',
	originalByteSize: 1000,
	width: null,
	height: null,
	slug: 'red-banarasi-saree',
	derivatives: [],
	dominantColor: null,
	thumbHash: null,
	visibility: 'public',
	processing: { state: 'queued', attempts: 0, error: null, processedAt: null },
	warnings: [],
	servesAsPrimary: false,
	maxDisplayWidth: null,
	renditions: [],
	hlsPlaylistKey: null,
	durationSeconds: null,
	text: { alt: { en: 'Red saree' }, title: {}, caption: {} },
	status: 'draft',
	uploadedBy: null,
	deletedAt: null,
	createdAt: '2026-10-01T00:00:00.000Z',
	...overrides,
});

const widthsOf = (plan: ReturnType<typeof planDerivatives>, role: string) =>
	plan.derivatives.filter((derivative) => derivative.role === role).map((derivative) => derivative.spec.width);

describe('checkIngest — the locked caps', () => {
	const base = { purpose: 'product' as const, contentType: 'image/jpeg', byteSize: 5_000_000 };
	it('accepts a 3:4 product photo at the floor', () => {
		expect(checkIngest({ ...base, width: 1600, height: 2133 })).toEqual({ refusal: null, warnings: [] });
	});
	it('refuses types, bytes, pixels and the product floor', () => {
		// WebP, GIF and AVIF are read since media step 5 (AVIF as an upload only, owner 16 Nov); TIFF waits.
		for (const contentType of ['image/tiff', 'image/bmp']) {
			expect(checkIngest({ ...base, contentType, width: 1600, height: 2133 }).refusal?.code).toBe(
				'type_not_accepted',
			);
		}
		for (const contentType of ['image/webp', 'image/gif', 'image/avif']) {
			expect(checkIngest({ ...base, contentType, width: 1600, height: 2133 }).refusal).toBeNull();
		}
		// 100 MB for the shop's own photos since 2 Dec 2026 (a full-size JPEG at quality 100); review photos keep 25 MB.
		const MB = 1024 * 1024;
		expect(checkIngest({ ...base, byteSize: 100 * MB, width: 1600, height: 2133 }).refusal).toBeNull();
		expect(checkIngest({ ...base, byteSize: 100 * MB + 1, width: 1600, height: 2133 }).refusal).toEqual({
			code: 'too_large',
			maxBytes: 100 * MB,
		});
		const review = { ...base, purpose: 'review' as const, width: 1600, height: 2133 };
		expect(checkIngest({ ...review, byteSize: 25 * MB }).refusal).toBeNull();
		expect(checkIngest({ ...review, byteSize: 26 * MB }).refusal).toEqual({ code: 'too_large', maxBytes: 25 * MB });
		// 8192 px since decision 8 (a 48 MP iPhone photo is 8064 × 6048); the 50 MP cap stays.
		expect(checkIngest({ ...base, width: 8064, height: 6048 }).refusal).toBeNull();
		expect(checkIngest({ ...base, width: 8193, height: 6000 }).refusal?.code).toBe('too_many_pixels');
		expect(checkIngest({ ...base, width: 7900, height: 7000 }).refusal?.code).toBe('too_many_pixels');
		expect(checkIngest({ ...base, width: 1500, height: 2000 }).refusal?.code).toBe('below_minimum');
	});
	it('warns, not refuses, an off-3:4 product photo and a small review photo', () => {
		expect(checkIngest({ ...base, width: 2000, height: 2000 }).warnings).toEqual(['aspect_off_target']);
		expect(checkIngest({ ...base, purpose: 'review', width: 400, height: 300 })).toEqual({
			refusal: null,
			warnings: ['below_recommended_size'],
		});
	});
});

describe('planDerivatives — the locked ladder', () => {
	it('renders every product width from a large 3:4 source, without primary-only roles', () => {
		const plan = planDerivatives({
			asset: asset(),
			source: { width: 3000, height: 4000 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		expect(widthsOf(plan, 'card')).toEqual([200, 400, 600, 700, 960]);
		expect(widthsOf(plan, 'gallery')).toEqual([600, 900, 1200, 1600]);
		expect(widthsOf(plan, 'zoom')).toEqual([2000]);
		expect(widthsOf(plan, 'swatch_image')).toEqual([80, 160, 240]);
		expect(widthsOf(plan, 'share')).toEqual([]);
		expect(plan.letterboxed).toBe(false);
	});
	it('adds share, feed and email copies for the primary image', () => {
		const plan = planDerivatives({
			asset: asset(),
			source: { width: 3000, height: 4000 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: true,
		});
		expect(widthsOf(plan, 'share')).toEqual([1200]);
		expect(widthsOf(plan, 'feed_square')).toEqual([1200]);
		expect(plan.derivatives.find((derivative) => derivative.role === 'email_thumb')?.spec.format).toBe(
			'image/jpeg',
		);
	});
	it('never upscales: a 1600 px source skips the 2000 px zoom', () => {
		const plan = planDerivatives({
			asset: asset(),
			source: { width: 1600, height: 2133 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		expect(widthsOf(plan, 'zoom')).toEqual([]);
		expect(plan.skipped).toContainEqual({ role: 'zoom', width: 2000 });
	});
	it('letterboxes an off-3:4 product photo to 3:4', () => {
		const plan = planDerivatives({
			asset: asset(),
			source: { width: 3000, height: 3000 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		const card = plan.derivatives.find((derivative) => derivative.role === 'card' && derivative.spec.width === 400);
		expect(plan.letterboxed).toBe(true);
		expect(card?.spec).toMatchObject({ fit: 'pad', width: 400, height: 533 });
	});
	it('keeps banner shape and skips widths beyond twice the slot', () => {
		const plan = planDerivatives({
			asset: asset({ purpose: 'banner', maxDisplayWidth: 694 }),
			source: { width: 2880, height: 1620 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		expect(widthsOf(plan, 'banner')).toEqual([480, 768, 1080]);
		expect(plan.letterboxed).toBe(false);
	});
	it('review photos get exactly the two review roles', () => {
		const plan = planDerivatives({
			asset: asset({ purpose: 'review' }),
			source: { width: 3024, height: 4032 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		expect([...new Set(plan.derivatives.map((derivative) => derivative.role))]).toEqual([
			'review_thumb',
			'review_full',
		]);
	});
});

describe('planDerivatives — the Brand Kit', () => {
	it('keeps a logo see-through, with square PNG icons on white', () => {
		const plan = planDerivatives({
			asset: asset({ purpose: 'brand' }),
			source: { width: 960, height: 957 },
			roles: SEEDED_MEDIA_ROLES,
			servesAsPrimary: false,
		});
		expect(widthsOf(plan, 'brand_icon')).toEqual([32, 48, 180, 192, 512]);
		const icons = plan.derivatives.filter((row) => row.role === 'brand_icon').map((row) => row.spec);
		for (const icon of icons) {
			expect(icon).toMatchObject({ format: 'image/png', fit: 'pad', height: icon.width });
			expect(icon).not.toHaveProperty('keepAlpha');
		}
		expect(plan.derivatives.find((row) => row.role === 'brand_logo')?.spec).toMatchObject({ keepAlpha: true });
	});
});

describe('storage keys and slugs', () => {
	it('names a PNG icon as one', () => {
		expect(
			derivativeStorageKey({
				assetId: 'med_1',
				slug: 'seal',
				role: 'brand_icon',
				width: 32,
				sha256: '9c1d2e4fabcdef',
				format: 'image/png',
			}),
		).toBe('media/med_1/seal-brand-icon-32w-9c1d2e4f.png');
	});

	it('builds immutable derivative keys', () => {
		expect(
			derivativeStorageKey({
				assetId: 'med_1',
				slug: 'red-saree',
				role: 'swatch_image',
				width: 160,
				sha256: '9c1d2e4fabcdef',
				format: 'image/webp',
			}),
		).toBe('media/med_1/red-saree-swatch-image-160w-9c1d2e4f.webp');
	});
	it('slugs to ASCII and never leaks a customer into a review photo name', () => {
		expect(mediaSlug('Dhakāi Jamdani Saree.JPG')).toBe('dhakai-jamdani-saree');
		expect(mediaSlug('***')).toBe('image');
		expect(reviewPhotoSlug('Bridal Lehenga')).toBe('bridal-lehenga-customer-photo');
	});
});

/* ---------- in-memory test doubles for the use cases ---------- */

class FakeAssets implements MediaAssetRepository {
	readonly rows = new Map<string, MediaAsset>();
	references = new Map<string, number>();
	constructor(seed: MediaAsset[]) {
		for (const row of seed) this.rows.set(row.id, row);
	}
	/** Reprocess, Replace and focal point (media step 3) are not exercised here. */
	async addVersions() {
		return null;
	}
	async removeVersion() {
		return null;
	}
	async startReplace() {
		return null;
	}
	async moveReplace() {
		return null;
	}
	async finishReplace() {
		return null;
	}
	async setFocal() {}
	async listWithOlderVersions() {
		return [];
	}
	async refreshCounts() {
		return { older: 0, running: 0, failed: 0 };
	}
	async listKeptDue() {
		return [];
	}
	async dropKept() {}
	/** What it is for: `second-name.test.ts`. */
	async aboutToWrite() {}
	async findById(id: string) {
		return this.rows.get(id) ?? null;
	}
	async findManyByIds(ids: readonly string[]) {
		return ids.map((id) => this.rows.get(id)).filter((row): row is MediaAsset => !!row);
	}
	async list() {
		return { items: [...this.rows.values()], total: this.rows.size, page: 1, pageSize: 24 };
	}
	async listAfter() {
		return [];
	}
	async create(row: MediaAsset) {
		this.rows.set(row.id, row);
		return row;
	}
	async change(id: string, change: MediaAssetChange) {
		const row = this.rows.get(id);
		if (!row) return null;
		const next = withChange(row, change);
		this.rows.set(id, next);
		return next;
	}
	async countReferences(id: string) {
		return this.references.get(id) ?? 0;
	}
	async claimForProcessing(id: string, options?: { allowReady?: boolean }) {
		const row = this.rows.get(id);
		const allowed = ['queued', 'failed', ...(options?.allowReady ? ['ready'] : [])];
		if (!row || !allowed.includes(row.processing.state)) return null;
		const claimed = {
			...row,
			processing: { ...row.processing, state: 'processing' as const, attempts: row.processing.attempts + 1 },
		};
		this.rows.set(id, claimed);
		return claimed;
	}
	async listStaleForRole() {
		return [];
	}
	async settleVersions(input: Parameters<MediaAssetRepository['settleVersions']>[0]) {
		const row = this.rows.get(input.assetId);
		if (!row) return null;
		const byId = new Map(input.versions.map((version) => [version.id, version]));
		const next = {
			...row,
			...input.set,
			derivatives: [...row.derivatives, ...input.addDerivatives],
			versions: row.versions?.map((version) => byId.get(version.id) ?? version),
		};
		this.rows.set(row.id, next);
		return next;
	}
	async listLiveCreatedBefore(input: { createdBefore: string; afterId: string | null; limit: number }) {
		return [...this.rows.values()]
			.filter(
				(row) =>
					!row.deletedAt &&
					(row.createdAt ?? '') < input.createdBefore &&
					(!input.afterId || row.id > input.afterId),
			)
			.slice(0, input.limit);
	}
	async listOrphans(input: { deletedBefore: string; limit: number }) {
		return [...this.rows.values()]
			.filter((row) => row.deletedAt && row.deletedAt <= input.deletedBefore)
			.slice(0, input.limit);
	}
	async softDelete(id: string, at: string) {
		const row = this.rows.get(id);
		if (row) this.rows.set(id, { ...row, deletedAt: at });
	}
	async restore(id: string) {
		const row = this.rows.get(id);
		if (row) this.rows.set(id, { ...row, deletedAt: null });
	}
	async hardDeleteTrashed() {}
	async hardDelete(id: string) {
		return this.rows.delete(id);
	}
	/** Deletions are held off in the store (`media-holds.persistence.test.ts`). */
	async holdFiles() {
		return 'hold_1';
	}
	async releaseFiles() {}
}

const storage = (bytes = new Uint8Array([1, 2, 3])) => {
	const uploads: { key: string; visibility?: string; cacheControl?: string }[] = [];
	const port: StoragePort = {
		listKeys: async function* () {},
		readStream: async function* () {
			yield bytes;
		},
		look: async () => ({ bytes: bytes.byteLength, etag: 'etag_1' }),
		readFrom: async function* () {
			yield bytes;
		},
		uploadStream: async () => ({ bytes: 0 }),
		upload: async (input) => {
			uploads.push(input);
			return { key: input.key, url: `https://cdn.test/${input.key}` };
		},
		download: async () => bytes,
		getUrl: (key) => `https://cdn.test/${key}`,
		delete: async () => {},
		deleteMany: async () => {},
		setVisibility: async () => {},
		createSignedDownloadUrl: async ({ key }) => `https://signed.test/${key}`,
		createSignedUploadUrl: async ({ key }) => ({ url: `https://upload.test/${key}` }),
		startMultipartUpload: async () => ({ uploadId: 'upload_1' }),
		createSignedPartUrl: async ({ partNumber }) => `https://upload.test/part/${partNumber}`,
		listUploadedParts: async () => [],
		completeMultipartUpload: async () => undefined,
		abortMultipartUpload: async () => undefined,
		stopUploads: async () => undefined,
	};
	return { port, uploads };
};

const codec = (probe: Awaited<ReturnType<ImageCodecPort['probe']>> | Error): ImageCodecPort => ({
	probe: async () => {
		if (probe instanceof Error) throw probe;
		return probe;
	},
	render: async (_bytes, spec) => ({
		bytes: new Uint8Array(10),
		width: spec.width,
		height: spec.height ?? Math.round((spec.width * 4) / 3),
		sha256: `${spec.width}`.padEnd(8, 'a') + spec.format.length,
	}),
	placeholder: async () => ({ thumbHash: 'AAAA', dominantColor: '#aa3322' }),
});

const queue = () => {
	const jobs: MediaJob[] = [];
	return {
		jobs,
		port: {
			enqueue: async (job: MediaJob) => {
				jobs.push(job);
			},
		},
	};
};

const roles = {
	list: async () => SEEDED_MEDIA_ROLES as MediaRoleDefinition[],
	findByKey: async () => null,
	save: async (role: MediaRoleDefinition) => role,
	insertMissing: async () => 0,
};
const now = () => new Date('2026-11-02T00:00:00.000Z');

describe('processMediaAsset', () => {
	it('renders, uploads immutably, and records placeholders', async () => {
		const assets = new FakeAssets([asset()]);
		const store = storage();
		const jobs = queue();
		const outcome = await processMediaAsset(
			{
				assets,
				roles,
				storage: store.port,
				codec: codec({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
				queue: jobs.port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		const saved = assets.rows.get('med_1');
		expect(outcome).toMatchObject({ status: 'ready' });
		expect(saved?.processing.state).toBe('ready');
		expect(saved?.dominantColor).toBe('#aa3322');
		expect(
			saved?.derivatives.some((derivative) => derivative.role === 'gallery' && derivative.width === 1600),
		).toBe(true);
		expect(store.uploads.every((upload) => upload.cacheControl?.includes('immutable'))).toBe(true);
		expect(jobs.jobs).toEqual([]);
	});

	it('asks for nothing more when the photo was deleted for good while its files were being made', async () => {
		const assets = new FakeAssets([asset()]);
		const jobs = queue();
		const outcome = await processMediaAsset(
			{
				assets,
				roles,
				storage: storage().port,
				codec: {
					...codec({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
					placeholder: async () => {
						await assets.hardDelete('med_1');
						return { thumbHash: 'AAAA', dominantColor: '#aa3322' };
					},
				},
				queue: jobs.port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(outcome).toMatchObject({ status: 'ready' });
		expect(assets.rows.size).toBe(0);
		expect(jobs.jobs).toEqual([]);
	});

	it('names each new file under the version it is, keeping per-photo pictures apart (media step 2a)', async () => {
		const assets = new FakeAssets([asset({ servesAsPrimary: true })]);
		const profiles = {
			list: async () =>
				SEEDED_MEDIA_PROFILES.map((row) => (row.key === 'product_3x4' ? { ...row, version: 3 } : row)),
		};
		const deps = {
			assets,
			roles,
			storage: storage().port,
			// A square photo: today's plan pads it on white to 3:4.
			codec: codec({ width: 3000, height: 3000, format: 'jpeg', hasAlpha: false }),
			queue: queue().port,
			now,
			profiles,
		};
		await processMediaAsset(deps, { assetId: 'med_1', reprocess: false });
		const saved = assets.rows.get('med_1');
		expect(saved?.versions).toEqual([
			{
				id: 'product_3x4.white',
				profileKey: 'product_3x4',
				profileVersion: 3,
				fill: 'white',
				state: 'ready',
				createdAt: '2026-11-02T00:00:00.000Z',
			},
		]);
		const perPhoto = saved?.derivatives.filter((row) => row.versionId === null).map((row) => row.role);
		expect(new Set(perPhoto)).toEqual(new Set(['share', 'story', 'feed_square', 'email_thumb']));
		expect(
			saved?.derivatives
				.filter((row) => row.role === 'gallery')
				.every((row) => row.versionId === 'product_3x4.white'),
		).toBe(true);

		// Run again later: the version keeps its first date.
		await processMediaAsset(
			{ ...deps, now: () => new Date('2026-12-01T00:00:00.000Z') },
			{ assetId: 'med_1', reprocess: true },
		);
		expect(assets.rows.get('med_1')?.versions?.[0]?.createdAt).toBe('2026-11-02T00:00:00.000Z');
	});

	it('puts the Brand Kit logo on the preview card only, reading it once, and draws the tall card', async () => {
		const assets = new FakeAssets([asset({ servesAsPrimary: true })]);
		const specs: Parameters<ImageCodecPort['render']>[1][] = [];
		const base = codec({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false });
		const logo = new Uint8Array([9]);
		const brandLogo = vi.fn(async () => logo);
		await processMediaAsset(
			{
				assets,
				roles,
				storage: storage().port,
				codec: { ...base, render: (bytes, spec) => (specs.push(spec), base.render(bytes, spec)) },
				queue: queue().port,
				now,
				brandLogo,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(specs.filter((spec) => spec.stripLogo).map((spec) => [spec.fit, spec.width])).toEqual([['blur', 1200]]);
		expect(specs.find((spec) => spec.fit === 'story')).toMatchObject({ width: 1080, height: 1920 });
		expect(brandLogo).toHaveBeenCalledOnce();
		expect(assets.rows.get('med_1')?.derivatives.some((row) => row.role === 'story')).toBe(true);
	});

	it('leaves the preview card plain when the shop has no logo', async () => {
		const assets = new FakeAssets([asset({ servesAsPrimary: true })]);
		const specs: Parameters<ImageCodecPort['render']>[1][] = [];
		const base = codec({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false });
		const deps = {
			assets,
			roles,
			storage: storage().port,
			codec: {
				...base,
				render: (bytes: Uint8Array, spec: Parameters<ImageCodecPort['render']>[1]) => (
					specs.push(spec),
					base.render(bytes, spec)
				),
			},
			queue: queue().port,
			now,
		};
		await processMediaAsset({ ...deps, brandLogo: async () => null }, { assetId: 'med_1', reprocess: false });
		await processMediaAsset(deps, { assetId: 'med_1', reprocess: true });
		expect(specs.some((spec) => spec.stripLogo)).toBe(false);
	});

	it('deletes an upload that is not really an image', async () => {
		const assets = new FakeAssets([asset()]);
		const jobs = queue();
		const outcome = await processMediaAsset(
			{
				assets,
				roles,
				storage: storage().port,
				codec: codec(new ImageDecodeError('nope')),
				queue: jobs.port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(outcome).toEqual({ status: 'rejected', reason: 'not_an_image' });
		expect(assets.rows.get('med_1')?.originalStorageKey).toBeNull();
		expect(jobs.jobs).toEqual([{ type: 'delete-objects', keys: ['media/med_1/original.jpg'], urls: [] }]);
	});

	it('rejects bytes whose real type differs from the declared one', async () => {
		const assets = new FakeAssets([asset()]);
		const outcome = await processMediaAsset(
			{
				assets,
				roles,
				storage: storage().port,
				codec: codec({ width: 3000, height: 4000, format: 'webp', hasAlpha: false }),
				queue: queue().port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(outcome).toEqual({ status: 'rejected', reason: 'content_does_not_match_declared_type' });
	});

	it('writes review photos private and discards their original', async () => {
		const assets = new FakeAssets([asset({ purpose: 'review', visibility: 'private' })]);
		const store = storage();
		const jobs = queue();
		await processMediaAsset(
			{
				assets,
				roles,
				storage: store.port,
				codec: codec({ width: 3024, height: 4032, format: 'jpeg', hasAlpha: false }),
				queue: jobs.port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(store.uploads.every((upload) => upload.visibility === 'private')).toBe(true);
		expect(assets.rows.get('med_1')?.originalStorageKey).toBeNull();
		expect(jobs.jobs).toEqual([{ type: 'delete-objects', keys: ['media/med_1/original.jpg'], urls: [] }]);
	});

	it('is a no-op for a duplicate job', async () => {
		const assets = new FakeAssets([
			asset({ processing: { state: 'processing', attempts: 1, error: null, processedAt: null } }),
		]);
		const outcome = await processMediaAsset(
			{
				assets,
				roles,
				storage: storage().port,
				codec: codec({ width: 1, height: 1, format: 'jpeg', hasAlpha: false }),
				queue: queue().port,
				now,
			},
			{ assetId: 'med_1', reprocess: false },
		);
		expect(outcome).toEqual({ status: 'not_claimed' });
	});
});

describe('resolveImage', () => {
	it('groups derivatives by role and resolves alt per locale, override first', () => {
		const resolved = resolveImage({
			asset: asset({
				width: 3000,
				height: 4000,
				text: { alt: { en: 'Red saree', bn: 'লাল শাড়ি' }, title: {}, caption: {} },
				derivatives: [
					{
						role: 'card',
						storageKey: 'k/400',
						width: 400,
						height: 533,
						byteSize: 1,
						format: 'image/webp',
						roleVersion: 1,
					},
					{
						role: 'card',
						storageKey: 'k/200',
						width: 200,
						height: 267,
						byteSize: 1,
						format: 'image/webp',
						roleVersion: 1,
					},
				],
			}),
			getUrl: (key) => `https://cdn.test/${key}`,
			locale: 'bn',
			fallbackLocale: 'en',
			altOverride: { en: 'Override' },
		});
		expect(resolved?.roles.card?.map((source) => source.width)).toEqual([200, 400]);
		expect(resolved?.alt).toBe('লাল শাড়ি');

		const cardOnly = resolveImage({
			asset: asset({
				width: 3000,
				height: 4000,
				visibility: 'public',
				derivatives: [
					{
						role: 'card',
						storageKey: 'k/400',
						width: 400,
						height: 533,
						byteSize: 1,
						format: 'image/webp',
						roleVersion: 1,
					},
					{
						role: 'gallery',
						storageKey: 'k/1600',
						width: 1600,
						height: 2133,
						byteSize: 1,
						format: 'image/webp',
						roleVersion: 1,
					},
					{
						role: 'zoom',
						storageKey: 'k/2000',
						width: 2000,
						height: 2667,
						byteSize: 1,
						format: 'image/webp',
						roleVersion: 1,
					},
				],
			}),
			getUrl: (key) => `https://cdn.test/${key}`,
			locale: 'en',
			fallbackLocale: 'en',
			roles: ['card'],
		});
		expect(Object.keys(cardOnly?.roles ?? {})).toEqual(['card']);

		const hidden = resolveImage({
			asset: asset({ visibility: 'private', width: 100, height: 100, derivatives: [] }),
			getUrl: (key) => key,
			locale: 'en',
			fallbackLocale: 'en',
		});
		expect(hidden).toBeNull();
	});
	it('hides private review photos', () => {
		expect(
			resolveImage({
				asset: asset({ visibility: 'private', width: 1, height: 1 }),
				getUrl: (key) => key,
				locale: 'en',
				fallbackLocale: 'en',
			}),
		).toBeNull();
	});
});

describe('checkReviewPhotos', () => {
	const photo = (id: string, customer = 'cus_1') =>
		asset({
			id,
			purpose: 'review',
			uploadedBy: { type: 'customer', id: customer },
			processing: { state: 'ready', attempts: 1, error: null, processedAt: null },
		});
	it('accepts up to five ready photos the customer uploaded', async () => {
		const assets = new FakeAssets([photo('a'), photo('b')]);
		expect((await checkReviewPhotos({ assets }, { customerId: 'cus_1', assetIds: ['a', 'b'] })).refusal).toBeNull();
	});
	it('refuses someone else’s photo and a sixth photo', async () => {
		const assets = new FakeAssets([photo('a', 'cus_2')]);
		expect((await checkReviewPhotos({ assets }, { customerId: 'cus_1', assetIds: ['a'] })).refusal).toBe(
			'not_owned',
		);
		expect(
			(await checkReviewPhotos({ assets }, { customerId: 'cus_1', assetIds: ['1', '2', '3', '4', '5', '6'] }))
				.refusal,
		).toBe('too_many');
	});
});

describe('runMediaGarbageCollection', () => {
	const audit = () => {
		const entries: AuditLog[] = [];
		return {
			entries,
			port: {
				append: async (entry: AuditLog) => {
					entries.push(entry);
					return entry;
				},
				list: async () => ({ items: [], total: 0, page: 1, pageSize: 1 }),
				purgeOlderThan: async () => 0,
			},
		};
	};

	it('respects the recency guard, references, and grace — and audits', async () => {
		const assets = new FakeAssets([
			asset({ id: 'fresh', createdAt: '2026-11-01T12:00:00.000Z' }),
			asset({ id: 'used', createdAt: '2026-09-01T00:00:00.000Z' }),
			asset({ id: 'orphan', createdAt: '2026-09-01T00:00:00.000Z' }),
			asset({ id: 'expired', createdAt: '2026-08-01T00:00:00.000Z', deletedAt: '2026-09-15T00:00:00.000Z' }),
			asset({ id: 'revived', createdAt: '2026-08-01T00:00:00.000Z', deletedAt: '2026-09-15T00:00:00.000Z' }),
		]);
		assets.references.set('used', 1);
		assets.references.set('revived', 2);
		const jobs = queue();
		const log = audit();
		const report = await runMediaGarbageCollection(
			{ assets, storage: storage().port, queue: jobs.port, audit: log.port, now, newId: () => 'aud_1' },
			{ dryRun: false },
		);
		expect(report.softDeleted).toEqual(['orphan']);
		expect(report.restored).toEqual(['revived']);
		expect(report.hardDeleted).toEqual(['expired']);
		expect(assets.rows.has('expired')).toBe(false);
		expect(assets.rows.get('fresh')?.deletedAt).toBeNull();
		expect(log.entries[0]?.action).toBe('media.gc.run');
	});

	it('leaves the files kept on the Media page alone: plain files, named, in a folder or in Trash', async () => {
		const old = '2026-09-01T00:00:00.000Z';
		const assets = new FakeAssets([
			asset({ id: 'form_orphan', createdAt: old }),
			asset({ id: 'plain_file', kind: 'file', originalFormat: 'application/pdf', createdAt: old }),
			asset({ id: 'named', displayName: 'red-banarasi.jpg', createdAt: old }),
			asset({ id: 'in_folder', folderId: 'fld_1', createdAt: old }),
			asset({ id: 'in_trash', trashedAt: '2026-10-01T00:00:00.000Z', createdAt: old }),
		]);
		const report = await runMediaGarbageCollection(
			{ assets, storage: storage().port, queue: queue().port, audit: audit().port, now, newId: () => 'aud_1' },
			{ dryRun: false },
		);
		expect(report.softDeleted).toEqual(['form_orphan']);
	});

	it('writes nothing in a dry run', async () => {
		const assets = new FakeAssets([asset({ id: 'orphan', createdAt: '2026-09-01T00:00:00.000Z' })]);
		const report = await runMediaGarbageCollection(
			{ assets, storage: storage().port, queue: queue().port, audit: audit().port, now, newId: () => 'aud_1' },
			{ dryRun: true },
		);
		expect(report.softDeleted).toEqual(['orphan']);
		expect(assets.rows.get('orphan')?.deletedAt).toBeNull();
	});
});

describe('reconcileSeededRoles', () => {
	it('inserts missing seeds, applies fixed-shape changes with a version bump, and keeps operator edits', async () => {
		const { reconcileSeededRoles } = await import('../src/index.js');
		const share = SEEDED_MEDIA_ROLES.find((role) => role.key === 'share');
		const card = SEEDED_MEDIA_ROLES.find((role) => role.key === 'card');
		if (!share || !card) throw new Error('seed missing');
		const stored = new Map<string, MediaRoleDefinition>([
			['share', { ...share, fit: 'pad', version: 1 }],
			['card', { ...card, widths: [200, 400, 800], quality: 75 }],
		]);
		const repo = {
			list: async () => [...stored.values()],
			save: async (role: MediaRoleDefinition) => {
				stored.set(role.key, role);
				return role;
			},
		};
		const changed = await reconcileSeededRoles(repo);
		expect(changed).toContain('share');
		expect(changed).not.toContain('card');
		expect(stored.get('share')).toMatchObject({ fit: 'blur', version: 2 });
		expect(stored.get('card')).toMatchObject({ widths: [200, 400, 800], quality: 75 });
		expect(stored.size).toBe(SEEDED_MEDIA_ROLES.length);
	});

	it('redraws only the preview card when the logo strip arrives, not roles stored before the field existed', async () => {
		const { reconcileSeededRoles } = await import('../src/index.js');
		const stored = new Map<string, MediaRoleDefinition>(
			SEEDED_MEDIA_ROLES.filter((role) => role.key !== 'story').map((role) => {
				const { brandStrip: _strip, ...older } = role;
				return [role.key, older as MediaRoleDefinition];
			}),
		);
		const changed = await reconcileSeededRoles({
			list: async () => [...stored.values()],
			save: async (role: MediaRoleDefinition) => (stored.set(role.key, role), role),
		});
		expect(changed.sort()).toEqual(['share', 'story']);
		expect(stored.get('share')).toMatchObject({ brandStrip: true, version: 2 });
	});
});
