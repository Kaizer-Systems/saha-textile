import { BadRequestException } from '@nestjs/common';
import { MediaAsset, type MediaReplacement } from '@saha-textile/contracts';
import { SEEDED_MEDIA_PROFILES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { MediaReplaceService } from '../src/media/media-replace.service';

/** Replace a photo (media step 3b; S7, C05, C08): the API's part, with in-memory stores. */
const harness = () => {
	const files = new Map<string, MediaAsset>();
	const used = new Map<string, string[]>();
	const jobs: unknown[] = [];
	const audit: { action: string; entityId: string | null }[] = [];
	/** The queue doesn't answer. */
	const away = { value: false };
	const assets = {
		findById: async (id: string) => files.get(id) ?? null,
		startReplace: async (id: string, replacing: MediaReplacement) => {
			const asset = files.get(id);
			if (!asset || (asset.replacing && asset.replacing.phase !== 'failed')) return null;
			if (asset.versions?.some((version) => version.state === 'making')) return null;
			files.set(id, { ...asset, replacing });
			return files.get(id) ?? null;
		},
		moveReplace: async (id: string, from: string[], change: Partial<MediaReplacement> | null) => {
			const asset = files.get(id);
			if (!asset?.replacing || !from.includes(asset.replacing.phase)) return null;
			// As the store does: clearing one puts its new photo's file among the kept files, due at once.
			const left = change || asset.replacing.key === asset.originalStorageKey ? null : asset.replacing;
			files.set(id, {
				...asset,
				replacing: change ? { ...asset.replacing, ...change } : null,
				keptFiles: [
					...(asset.keptFiles ?? []),
					...(left
						? [{ keys: [left.key], bytes: 0, deleteAfter: new Date().toISOString(), reason: left.reason }]
						: []),
				],
			});
			return files.get(id) ?? null;
		},
		dropKept: async (id: string, before: string) => {
			const asset = files.get(id) as MediaAsset;
			files.set(id, { ...asset, keptFiles: asset.keptFiles?.filter((row) => row.deleteAfter > before) });
		},
	};
	(assets as Record<string, unknown>)['listWithOlderVersions'] = async (input: {
		profileKey: string;
		version: number;
		after: string | null;
		limit: number;
	}) =>
		[...files.values()]
			.filter((row) =>
				row.versions?.some(
					(version) =>
						version.profileKey === input.profileKey &&
						version.state === 'ready' &&
						version.profileVersion < input.version,
				),
			)
			.filter((row) => !input.after || row.id > input.after)
			.sort((a, b) => a.id.localeCompare(b.id))
			.slice(0, input.limit);
	(assets as Record<string, unknown>)['refreshCounts'] = async (profileKey: string) => ({
		older: 0,
		running: [...files.values()].filter(
			(row) =>
				row.replacing?.reason === 'refresh' &&
				row.replacing.profileKey === profileKey &&
				row.replacing.phase !== 'failed',
		).length,
		failed: 0,
	});
	/** Settings saved since the photos were made: each saved change bumps a profile's version. */
	const bump = { value: 0 };
	(assets as Record<string, unknown>)['setFocal'] = async (id: string, focal: { x: number; y: number } | null) => {
		files.set(id, { ...(files.get(id) as MediaAsset), focal });
	};
	const storageCheck = { admit: vi.fn(async () => undefined), release: vi.fn(async () => undefined) };
	const service = new MediaReplaceService(
		assets as never,
		{ whereUsed: async (ids: readonly string[]) => new Map(ids.map((id) => [id, used.get(id) ?? []])) } as never,
		{
			findByKey: async (key: string) => {
				const row = SEEDED_MEDIA_PROFILES.find((one) => one.key === key);
				return row ? { ...row, version: row.version + bump.value } : null;
			},
		},
		{
			createSignedUploadUrl: async ({ key }: { key: string }) => ({ url: `https://spaces.test/${key}?signed` }),
			getUrl: (key: string) => `https://cdn.test/${key}`,
		} as never,
		{
			enqueue: async (job: unknown) => {
				if (away.value) throw new Error('the queue is away');
				jobs.push(job);
			},
		},
		{
			append: async (entry: { action: string; entityId: string | null }) => (audit.unshift(entry), entry),
		} as never,
		storageCheck as never,
	);
	const photo = (id: string, overrides: Record<string, unknown> = {}) =>
		files.set(
			id,
			MediaAsset.parse({
				id,
				kind: 'image',
				originalFormat: 'image/jpeg',
				originalByteSize: 1000,
				originalStorageKey: `media/${id}/original.jpg`,
				slug: id.replace(/_/g, '-'),
				displayName: `${id}.jpg`,
				width: 3000,
				height: 4000,
				versions: [
					{
						id: 'product_3x4.as_is',
						profileKey: 'product_3x4',
						profileVersion: 1,
						fill: 'as_is',
						state: 'ready',
						createdAt: '2026-11-16T00:00:00.000Z',
					},
				],
				processing: { state: 'ready', attempts: 1, error: null, processedAt: null },
				...overrides,
			}),
		);
	return { service, files, used, jobs, audit, away, storageCheck, photo, bump };
};

const NEW = { fileName: 'reshoot.jpg', contentType: 'image/jpeg', byteSize: 2_000_000, width: 3000, height: 4000 };
const NOW = new Date('2026-11-16T10:00:00.000Z');

interface Issue {
	code: string;
	message: string;
	params?: Record<string, unknown>;
}

const refusal = async (promise: Promise<unknown>) => {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(BadRequestException);
		const issue = ((error as BadRequestException).getResponse() as { issues?: Issue[] }).issues?.[0];
		return issue;
	}
	throw new Error('expected a refusal');
};

describe('Replace a photo (media step 3b)', () => {
	it('checks the new photo, holds storage for it and its versions, and gives an upload address beside the old one', async () => {
		const h = harness();
		h.photo('med_r');
		const upload = await h.service.start('adm_1', 'med_r', NEW, NOW);
		expect(upload.uploadUrl).toBe('https://spaces.test/media/med_r/original-20261116100000.jpg?signed');
		// The new photo plus one version at 35% (R4-7).
		// The new photo, plus its one version from its pixels (3000 × 4000, counted up to the 2000 × 2667 px zoom).
		expect(h.storageCheck.admit).toHaveBeenCalledWith(
			'adm_1',
			2_000_000 + 4_000_500,
			undefined,
			'res_replace_med_r',
			NOW,
		);
		expect(h.files.get('med_r')?.replacing).toMatchObject({ phase: 'uploading', by: 'adm_1', width: 3000 });
		// One at a time.
		expect((await refusal(h.service.start('adm_1', 'med_r', NEW, NOW)))?.code).toBe('replacing');
	});

	it('names the versions a different photo could not make, and refuses before anything is held', async () => {
		const h = harness();
		h.photo('med_r');
		const issue = await refusal(h.service.start('adm_1', 'med_r', { ...NEW, width: 4000, height: 2000 }, NOW));
		expect(issue?.code).toBe('versions_refused');
		// The words of the screen say how many; the versions by name are for the log.
		expect(issue?.params).toEqual({ count: 1 });
		expect(issue?.message).toContain('product_3x4.as_is (fill_not_offered)');
		expect(h.storageCheck.admit).not.toHaveBeenCalled();
		expect(
			(await refusal(h.service.start('adm_1', 'med_r', { ...NEW, contentType: 'image/heic' }, NOW)))?.code,
		).toBe('photo_type_waits');
		// A type the worker needs more memory for has a limit of its own, named in the refusal.
		expect(
			await refusal(h.service.start('adm_1', 'med_r', { ...NEW, contentType: 'image/jxl' }, NOW)),
		).toMatchObject({
			code: 'too_many_pixels',
			message: 'The photo is larger than 8192 px on its long edge or 8 megapixels',
			params: { px: 8192, mp: 8 },
		});
	});

	it('finishing the upload queues the worker, gives back the hold, and is recorded; status follows it', async () => {
		const h = harness();
		h.photo('med_r');
		h.used.set('med_r', ['product · Red Banarasi Silk', 'product · Bridal Red Set']);
		await h.service.start('adm_1', 'med_r', NEW, NOW);
		const status = await h.service.finish('adm_1', 'med_r');
		expect(status).toEqual({ phase: 'queued', made: 0, total: 0, error: null, places: 2 });
		expect(h.jobs).toEqual([{ type: 'replace', assetId: 'med_r' }]);
		expect(h.storageCheck.release).toHaveBeenCalledWith('res_replace_med_r');
		expect(h.audit[0]).toMatchObject({ action: 'media.replace', entityId: 'med_r' });
		// Finishing twice does nothing more.
		expect((await refusal(h.service.finish('adm_1', 'med_r')))?.code).toBe('not_uploading');
		// Once the worker swapped it in, nothing is running: done.
		h.files.set('med_r', { ...(h.files.get('med_r') as MediaAsset), replacing: null });
		expect(await h.service.status('med_r')).toMatchObject({ phase: 'done', made: 0, total: 0, places: 2 });
	});

	it('cancel drops an upload still under way, or a failed Replace, with its bytes; not one being made', async () => {
		const h = harness();
		h.photo('med_r');
		await h.service.start('adm_1', 'med_r', NEW, NOW);
		await h.service.cancel('med_r');
		expect(h.files.get('med_r')?.replacing).toBeNull();
		expect(h.jobs).toEqual([
			{ type: 'delete-objects', keys: ['media/med_r/original-20261116100000.jpg'], urls: [] },
		]);
		expect(h.files.get('med_r')?.keptFiles).toEqual([]);
		await h.service.start('adm_1', 'med_r', NEW, NOW);
		await h.service.finish('adm_1', 'med_r');
		expect((await refusal(h.service.cancel('med_r')))?.code).toBe('not_cancellable');
	});

	it.each(['focal', 'rename', 'refresh'] as const)(
		'clearing a failed %s keeps the original it ran on',
		async (reason) => {
			const h = harness();
			h.photo('med_r');
			const original = h.files.get('med_r') as MediaAsset;
			h.files.set('med_r', {
				...original,
				replacing: {
					key: original.originalStorageKey as string,
					contentType: 'image/jpeg',
					byteSize: 1000,
					width: 3000,
					height: 4000,
					sha256: null,
					phase: 'failed',
					reason,
					made: 0,
					total: 0,
					error: 'worker_stopped',
					startedAt: NOW.toISOString(),
					by: 'adm_1',
				},
			});
			await h.service.cancel('med_r');
			expect(h.files.get('med_r')?.replacing).toBeNull();
			expect(h.files.get('med_r')?.keptFiles).toEqual([]);
			expect(h.jobs).toEqual([]);
		},
	);

	it('with the queue away, a cancelled upload’s file waits among the kept files for the daily sweep', async () => {
		const h = harness();
		h.photo('med_r');
		await h.service.start('adm_1', 'med_r', NEW, NOW);
		h.away.value = true;
		await h.service.cancel('med_r');
		expect(h.files.get('med_r')?.replacing).toBeNull();
		expect(h.files.get('med_r')?.keptFiles).toMatchObject([
			{ keys: ['media/med_r/original-20261116100000.jpg'], reason: 'replace' },
		]);
	});

	it('a photo in Trash or a missing one is not found; versions being made wait', async () => {
		const h = harness();
		h.photo('med_t', { trashedAt: '2026-11-16T00:00:00.000Z' });
		await expect(h.service.start('adm_1', 'med_t', NEW, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'media_file_not_found' }] },
		});
		h.photo('med_m', {
			versions: [
				{
					id: 'product_3x4.white',
					profileKey: 'product_3x4',
					profileVersion: 1,
					fill: 'white',
					state: 'making',
					createdAt: '2026-11-16T00:00:00.000Z',
				},
			],
		});
		expect((await refusal(h.service.start('adm_1', 'med_m', NEW, NOW)))?.code).toBe('versions_making');
	});
});

describe('a focal point (S10, C06, media step 3c)', () => {
	const crop = {
		id: 'product_3x4.crop',
		profileKey: 'product_3x4',
		profileVersion: 1,
		fill: 'crop',
		state: 'ready',
		createdAt: '2026-11-16T00:00:00.000Z',
	};

	it('is saved and the Crop versions are remade from the same original; the worker takes it', async () => {
		const h = harness();
		h.photo('med_f', { width: 4000, height: 2000, versions: [crop] });
		const status = await h.service.setFocal('adm_1', 'med_f', { x: 0.3, y: 0.4 }, NOW);
		expect(h.files.get('med_f')?.focal).toEqual({ x: 0.3, y: 0.4 });
		expect(h.files.get('med_f')?.replacing).toMatchObject({
			reason: 'focal',
			phase: 'queued',
			key: 'media/med_f/original.jpg',
		});
		expect(h.jobs).toEqual([{ type: 'replace', assetId: 'med_f' }]);
		expect(h.audit[0]).toMatchObject({ action: 'media.focal', entityId: 'med_f' });
		expect(status.phase).toBe('queued');
	});

	it('a photo with no Crop version just keeps the point; while versions are made or a Replace runs, it waits', async () => {
		const h = harness();
		h.photo('med_n');
		await h.service.setFocal('adm_1', 'med_n', null, NOW);
		expect(h.jobs).toEqual([]);
		expect(h.files.get('med_n')?.focal).toBeNull();
		h.photo('med_m', { versions: [{ ...crop, state: 'making' }] });
		expect((await refusal(h.service.setFocal('adm_1', 'med_m', { x: 0.5, y: 0.5 }, NOW)))?.code).toBe(
			'focal_waits',
		);
	});
});

describe('a new web file name (R5-6, media step 3d)', () => {
	it('runs like a Replace on the same original, carrying the new name; the worker takes it and it is recorded', async () => {
		const h = harness();
		h.photo('med_w', {
			derivatives: [
				{
					role: 'card',
					storageKey: 'media/med_w/product-3x4-as-is/med-w-card-400w-1f3a9c2e.webp',
					width: 400,
					height: 533,
					byteSize: 30_000,
					format: 'image/webp',
					roleVersion: 1,
					versionId: 'product_3x4.as_is',
				},
			],
		});
		const words = vi.fn(async () => undefined);
		const status = await h.service.rename('adm_1', 'med_w', 'red-banarasi-front', words, NOW);
		expect(words).toHaveBeenCalledOnce();
		expect(h.files.get('med_w')?.replacing).toMatchObject({
			reason: 'rename',
			slug: 'red-banarasi-front',
			phase: 'queued',
			key: 'media/med_w/original.jpg',
		});
		// The name on the record changes only when the new files are in place.
		expect(h.files.get('med_w')?.slug).toBe('med-w');
		expect(h.storageCheck.admit).toHaveBeenCalledWith('adm_1', 30_000, undefined, 'res_replace_med_w', NOW);
		expect(h.jobs).toEqual([{ type: 'replace', assetId: 'med_w' }]);
		expect(h.audit[0]).toMatchObject({ action: 'media.rename', entityId: 'med_w' });
		expect(status.phase).toBe('queued');
	});

	it('only photos with versions go this way; while versions are made or a Replace runs, it waits', async () => {
		const h = harness();
		h.photo('med_old', { versions: [] });
		expect(h.service.renames(h.files.get('med_old') as MediaAsset)).toBe(false);
		h.photo('med_busy', {
			versions: [
				{
					id: 'product_3x4.as_is',
					profileKey: 'product_3x4',
					profileVersion: 1,
					fill: 'as_is',
					state: 'making',
					createdAt: '2026-11-16T00:00:00.000Z',
				},
			],
		});
		expect(() => h.service.renames(h.files.get('med_busy') as MediaAsset)).toThrow(BadRequestException);
		const words = vi.fn(async () => undefined);
		const busy = h.service.rename('adm_1', 'med_busy', 'new-name', words, NOW);
		expect((await refusal(busy))?.code).toBe('rename_waits');
		// What the same press saves besides waits too.
		expect(words).not.toHaveBeenCalled();
		expect(h.jobs).toEqual([]);
	});
});

describe('bringing older versions up to date (F02, media step 3e)', () => {
	it('counts the photos a profile change left behind, then sends each to the worker on its own original', async () => {
		const h = harness();
		h.photo('med_a');
		h.photo('med_b');
		h.photo('med_busy', {
			replacing: {
				key: 'media/med_busy/original-2.jpg',
				contentType: 'image/jpeg',
				byteSize: 1000,
				width: 3000,
				height: 4000,
				phase: 'making',
				startedAt: NOW.toISOString(),
			},
		});
		// Nothing changed since the photos were made: nothing to do.
		expect(await h.service.refreshPreview('product_3x4')).toMatchObject({ photos: 0, versions: 0 });
		expect(await h.service.refresh('adm_1', 'product_3x4', NOW)).toEqual({ started: 0, busy: 0 });
		h.bump.value = 1;
		const preview = await h.service.refreshPreview('product_3x4');
		expect(preview).toMatchObject({ photos: 3, versions: 3, running: 0 });
		expect(preview.bytes).toBeGreaterThan(0);
		expect(await h.service.refresh('adm_1', 'product_3x4', NOW)).toEqual({ started: 2, busy: 1 });
		expect(h.files.get('med_a')?.replacing).toMatchObject({
			reason: 'refresh',
			profileKey: 'product_3x4',
			phase: 'queued',
			key: 'media/med_a/original.jpg',
		});
		expect(h.jobs).toEqual([
			{ type: 'replace', assetId: 'med_a' },
			{ type: 'replace', assetId: 'med_b' },
		]);
		// One storage check for the whole run, given back when every photo is queued.
		expect(h.storageCheck.admit).toHaveBeenCalledWith(
			'adm_1',
			preview.bytes,
			undefined,
			'res_refresh_product_3x4',
			NOW,
		);
		expect(h.storageCheck.release).toHaveBeenCalledWith('res_refresh_product_3x4');
		expect(h.audit[0]).toMatchObject({ action: 'media.profile.refresh', entityId: 'product_3x4' });
		// The tray follows the runs under way.
		expect((await h.service.refreshPreview('product_3x4')).running).toBe(2);
	});

	it('an unknown profile is not found', async () => {
		const h = harness();
		await expect(h.service.refreshPreview('nope')).rejects.toMatchObject({
			response: { issues: [{ code: 'image_profile_not_found' }] },
		});
	});
});
