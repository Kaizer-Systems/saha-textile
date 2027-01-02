import type { ImageDerivative, MediaAsset, MediaReplacement, MediaVersion } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	DELETE_WITHIN_MS,
	FILES_WAIT_MS,
	HOLD_FILES_MS,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
	deleteFiles,
	filesNamed,
	replaceMediaAsset,
	type DeleteFilesDeps,
	type JobRow,
	type MediaAssetRepository,
	type MediaJob,
	type StoragePort,
} from '../src/index';

const NOW = new Date('2027-01-02T06:00:00.000Z');
const LATER = '2027-01-05T00:00:00.000Z';
const EARLIER = '2027-01-01T00:00:00.000Z';
const ORIGINAL = 'media/med_p/original.jpg';
const CARD = 'media/med_p/product_3x4-as-is/red-card-400w-aaaaaaaa.webp';
const LEFT = 'media/med_p/product_3x4-as-is/red-card-400w-bbbbbbbb.webp';

const file = (storageKey: string): ImageDerivative => ({
	role: 'card',
	storageKey,
	width: 400,
	height: 533,
	byteSize: 100,
	format: 'image/webp',
	roleVersion: 1,
	versionId: 'product_3x4.as_is',
});
const version = (state: MediaVersion['state'] = 'ready'): MediaVersion => ({
	id: 'product_3x4.as_is',
	profileKey: 'product_3x4',
	profileVersion: 1,
	fill: 'as_is',
	state,
	error: null,
	createdAt: EARLIER,
});
const replacing = (overrides: Partial<MediaReplacement> = {}): MediaReplacement => ({
	key: 'media/med_p/original-20270102055900.jpg',
	contentType: 'image/jpeg',
	byteSize: 2000,
	width: 3000,
	height: 4000,
	sha256: null,
	phase: 'queued',
	reason: 'replace',
	made: 0,
	total: 0,
	error: null,
	startedAt: NOW.toISOString(),
	by: 'adm_1',
	...overrides,
});
const photo = (overrides: Partial<MediaAsset> = {}): MediaAsset => ({
	id: 'med_p',
	kind: 'image',
	purpose: 'product',
	originalStorageKey: ORIGINAL,
	originalFormat: 'image/jpeg',
	originalByteSize: 2000,
	width: 3000,
	height: 4000,
	slug: 'red',
	derivatives: [file(CARD)],
	versions: [version()],
	dominantColor: '#111111',
	thumbHash: 'OLD',
	visibility: 'public',
	processing: { state: 'ready', attempts: 1, error: null, processedAt: EARLIER },
	warnings: [],
	servesAsPrimary: false,
	maxDisplayWidth: null,
	renditions: [],
	hlsPlaylistKey: null,
	durationSeconds: null,
	text: { alt: {}, title: {}, caption: {} },
	status: 'draft',
	uploadedBy: null,
	deletedAt: null,
	...overrides,
});

/** A bucket with these files, and the records the job asks. `steps` is what the job does, in its order. */
const worker = (
	stored: string[],
	records: () => MediaAsset[],
	emailRows: string[] = [],
	usedBy: Record<string, string[]> = {},
) => {
	const bucket = new Set(stored);
	const steps: string[] = [];
	const queued: { job: MediaJob; delayMs: number | undefined }[] = [];
	const purged: string[] = [];
	const findManyByIds = vi.fn(async (ids: readonly string[]) => {
		steps.push('read');
		return records().filter((row) => ids.includes(row.id));
	});
	const deleteMany = vi.fn(async (keys: readonly string[], _options?: { withinMs?: number }) => {
		steps.push('delete');
		keys.forEach((key) => bucket.delete(key));
	});
	const deps: DeleteFilesDeps = {
		assets: {
			findManyByIds,
			holdFiles: async (ids, ms) => (steps.push(`hold ${ids.join()} ${ms}`), 'hold_1'),
			releaseFiles: async (ids, hold) => void steps.push(`release ${ids.join()} ${hold}`),
			whereUsed: async (ids) => new Map(Object.entries(usedBy).filter(([id]) => ids.includes(id))),
		},
		emailPictures: {
			findByKeys: async (keys) => emailRows.filter((key) => keys.includes(key)).map((key) => ({ key })) as never,
		},
		storage: { deleteMany },
		cdn: { purgeUrls: async (urls) => void purged.push(...urls) },
		queue: { enqueue: async (job, options) => void queued.push({ job, delayMs: options?.delayMs }) },
		now: () => NOW,
	};
	return { deps, bucket, queued, purged, steps, findManyByIds, deleteMany };
};
const job = (keys: string[], more: { urls?: string[]; waits?: JobRow } = {}) => ({
	type: 'delete-objects' as const,
	keys,
	urls: [],
	...more,
});

describe('the worker deletes stored files nobody names', () => {
	it('a file the photo shows again, its original and what is kept for some days stay; the rest goes', async () => {
		const kept = 'media/med_p/original-old.jpg';
		const due = 'media/med_p/original-older.jpg';
		const row = photo({
			keptFiles: [
				{ keys: [kept], bytes: 1, deleteAfter: LATER, reason: 'replace' },
				{ keys: [due], bytes: 1, deleteAfter: EARLIER, reason: 'replace' },
			],
		});
		const run = worker([CARD, ORIGINAL, LEFT, kept, due], () => [row]);
		await expect(
			deleteFiles(run.deps, job([CARD, ORIGINAL, LEFT, kept, due], { urls: ['https://cdn.example.test/left'] })),
		).resolves.toEqual({ deleted: 2, kept: 3, waiting: 0, unknown: [] });
		expect([...run.bucket]).toEqual([CARD, ORIGINAL, kept]);
		expect(run.purged).toEqual(['https://cdn.example.test/left']);
		expect(run.queued).toEqual([]);
	});

	it('an email picture a photo shows again stays, in either folder it can lie in', async () => {
		const picture = 'media/email/med_p/red-300w-aaaaaaaa.jpg';
		const older = 'media/med_p/red-email-thumb-300w-aaaaaaaa.jpg';
		const run = worker([picture, older], () => [photo({ derivatives: [file(picture), file(older)] })]);
		await deleteFiles(run.deps, job([picture, older]));
		expect(run.bucket.size).toBe(2);
	});

	it('videos’ files and a new photo on its way in are named; the new photo of a failed Replace is not', () => {
		const playlist = 'media/med_p/hls/index.m3u8';
		const rendition = 'media/med_p/hls/720.mp4';
		const film = photo({ hlsPlaylistKey: playlist, renditions: [{ storageKey: rendition } as never] });
		expect([...filesNamed(film, NOW)]).toEqual([ORIGINAL, playlist, CARD, rendition]);
		const coming = replacing({ phase: 'uploading' });
		expect(filesNamed(photo({ replacing: coming }), NOW).has(coming.key)).toBe(true);
		expect(filesNamed(photo({ replacing: { ...coming, phase: 'failed' } }), NOW).has(coming.key)).toBe(false);
		expect(filesNamed(photo({ originalStorageKey: null, derivatives: [] }), NOW).size).toBe(0);
	});

	it.each([
		['it waits for the worker', photo({ processing: { ...photo().processing, state: 'queued' } })],
		['its sizes are made', photo({ processing: { ...photo().processing, state: 'processing' } })],
		['a version is made', photo({ versions: [version('making')] })],
		['its Replace waits', photo({ replacing: replacing() })],
		['its Replace is made', photo({ replacing: replacing({ phase: 'making' }) })],
	])('while %s, a photo’s unnamed files wait five minutes, and only those', async (_when, row) => {
		const other = 'media/med_x/original.jpg';
		const run = worker([CARD, LEFT, other], () => [row]);
		await expect(deleteFiles(run.deps, job([CARD, LEFT, other], { urls: ['u'] }))).resolves.toEqual({
			deleted: 1,
			kept: 1,
			waiting: 1,
			unknown: [],
		});
		expect([...run.bucket]).toEqual([CARD, LEFT]);
		expect(run.queued).toEqual([{ job: job([LEFT], { urls: ['u'] }), delayMs: FILES_WAIT_MS }]);
		// With a row there is no second job: the row stays, and the files are asked about again with it.
		const kept = worker([CARD, LEFT], () => [row]);
		const waits = { id: 'media_job:delete-objects:1', request: 'one' };
		await expect(deleteFiles(kept.deps, job([CARD, LEFT], { waits }))).resolves.toMatchObject({ waiting: 1 });
		expect(kept.queued).toEqual([]);
	});

	it('a deleted photo’s files go; those of a record that is still there stay', async () => {
		const gone = worker([CARD, ORIGINAL], () => []);
		await deleteFiles(gone.deps, job([CARD, ORIGINAL]));
		expect(gone.findManyByIds).toHaveBeenCalledWith(['med_p']);
		expect(gone.bucket.size).toBe(0);
		// An upload finished after all, a moment before the clean-up would have removed its record.
		const there = worker([ORIGINAL], () => [photo({ derivatives: [] })]);
		await deleteFiles(there.deps, job([ORIGINAL]));
		expect(there.bucket.size).toBe(1);
	});

	it('an email picture Clean up lists stays; one it no longer lists goes', async () => {
		const listed = 'media/email/med_gone/red-300w-aaaaaaaa.jpg';
		const removed = 'media/email/med_gone/red-150w-bbbbbbbb.jpg';
		const older = 'media/med_gone/red-email-thumb-300w-cccccccc.jpg';
		const run = worker([listed, removed, older], () => [], [listed, older]);
		await expect(deleteFiles(run.deps, job([listed, removed, older]))).resolves.toMatchObject({
			deleted: 1,
			kept: 2,
		});
		expect([...run.bucket]).toEqual([listed, older]);
	});

	it('a file at an address it can’t ask about stays, and is named', async () => {
		const others = [
			'youtube/a-aaaaaaaa.webp',
			'email/med_p/red-300w-aaaaaaaa.jpg',
			'brand/loaders/a.webp',
			'gift-cards/designs/gcd_1/v1/art-600w.webp',
			'document-signatures/sig_1.png',
			'zips/zip_1.zip',
			'media/loose.webp',
		];
		const run = worker([...others, LEFT], () => [photo()]);
		await expect(deleteFiles(run.deps, job([...others, LEFT]))).resolves.toEqual({
			deleted: 1,
			kept: 0,
			waiting: 0,
			unknown: others,
		});
		expect([...run.bucket]).toEqual(others);
	});

	it('the files of a photo whose record has gone stay while a product, a page or an order still names it', async () => {
		const email = 'media/email/med_sold/red-300w-aaaaaaaa.jpg';
		const files = ['media/med_sold/original.jpg', 'media/med_sold/red-card-400w-aaaaaaaa.webp'];
		const other = 'media/med_x/original.jpg';
		const run = worker([...files, email, other], () => [], [], { med_sold: ['order line picture · ST-1'] });
		await expect(deleteFiles(run.deps, job([...files, email, other]))).resolves.toEqual({
			deleted: 2,
			kept: 2,
			waiting: 0,
			unknown: [],
		});
		// Its email picture has an owner of its own, Clean up's list, which doesn't name it any more.
		expect([...run.bucket]).toEqual(files);
		// A photo with a record is asked about by its files: a used photo's old version goes.
		const left = worker([CARD, LEFT], () => [photo()], [], { med_p: ['product gallery · Red'] });
		await deleteFiles(left.deps, job([CARD, LEFT]));
		expect([...left.bucket]).toEqual([CARD]);
	});

	it('never takes a folder, nor what is next to the photos’ folders', async () => {
		const folders = [
			'media/',
			'media/med_x/',
			'media/med_x/product_3x4-as-is/',
			'media/email/',
			'media/email/a.jpg',
		];
		const run = worker([...folders, 'media/med_x/a.webp'], () => []);
		await expect(deleteFiles(run.deps, job([...folders, 'media/med_x/a.webp']))).resolves.toMatchObject({
			deleted: 1,
			unknown: folders,
		});
		expect(run.deleteMany).toHaveBeenCalledExactlyOnceWith(['media/med_x/a.webp'], { withinMs: DELETE_WITHIN_MS });
	});

	it.each(['findManyByIds', 'whereUsed', 'findByKeys'] as const)(
		'deletes nothing while the database doesn’t answer who names a file (%s)',
		async (question) => {
			const run = worker([LEFT, ORIGINAL], () => []);
			const asked = question === 'findByKeys' ? run.deps.emailPictures : run.deps.assets;
			vi.spyOn(asked as unknown as Record<string, () => Promise<unknown>>, question).mockRejectedValueOnce(
				new Error('no answer'),
			);
			await expect(deleteFiles(run.deps, job([LEFT, ORIGINAL], { urls: ['u'] }))).rejects.toThrow('no answer');
			expect([run.bucket.size, run.purged, run.deleteMany.mock.calls]).toEqual([2, [], []]);
			// The job is tried again, and then it ends.
			await deleteFiles(run.deps, job([LEFT, ORIGINAL], { urls: ['u'] }));
			expect([run.bucket.size, run.purged]).toEqual([0, ['u']]);
		},
	);

	it('holds the photos before it asks, and until storage has answered', async () => {
		const other = 'media/med_x/original.jpg';
		const run = worker([LEFT, other], () => [photo()]);
		await deleteFiles(run.deps, job([LEFT, other, CARD]));
		expect(run.steps).toEqual([
			`hold med_p,med_x ${HOLD_FILES_MS}`,
			'read',
			'delete',
			'release med_p,med_x hold_1',
		]);
		expect(run.deleteMany).toHaveBeenCalledExactlyOnceWith([LEFT, other], { withinMs: DELETE_WITHIN_MS });
		expect(HOLD_FILES_MS).toBeGreaterThan(DELETE_WITHIN_MS);
	});

	it('leaves the hold to run out when storage didn’t answer: it may still carry the deletion out', async () => {
		const run = worker([LEFT], () => [photo()]);
		run.deleteMany.mockRejectedValueOnce(new Error('storage is away'));
		await expect(deleteFiles(run.deps, job([LEFT], { urls: ['u'] }))).rejects.toThrow('storage is away');
		expect(run.steps).toEqual([`hold med_p ${HOLD_FILES_MS}`, 'read']);
		expect([run.purged, run.queued]).toEqual([[], []]);
	});
});

describe('a Replace that fails after it made pictures alike', () => {
	/** The worker's Replace with a made-up image library: pictures of the same width come out alike, as those of one photo do. */
	const made = (start: MediaAsset, fails: (width: number) => boolean) => {
		let row = start;
		const bucket = new Set([...filesNamed(start, NOW), ...(start.replacing ? [start.replacing.key] : [])]);
		const jobs: MediaJob[] = [];
		const change = (next: MediaAsset) => (row = next);
		const deps = {
			assets: {
				aboutToWrite: async () => undefined,
				moveReplace: async (
					_id: string,
					from: readonly MediaReplacement['phase'][],
					to: Partial<MediaReplacement> | null,
				) =>
					row.replacing && from.includes(row.replacing.phase)
						? change({ ...row, replacing: to ? { ...row.replacing, ...to } : null })
						: null,
				finishReplace: async (input: Parameters<MediaAssetRepository['finishReplace']>[0]) =>
					row.replacing?.phase === 'making'
						? change({
								...row,
								...input.set,
								derivatives: [...input.derivatives],
								versions: [...input.versions],
								keptFiles: [...input.keptFiles],
								replacing: null,
							})
						: null,
			} as unknown as MediaAssetRepository,
			roles: { list: async () => [...SEEDED_MEDIA_ROLES] } as never,
			profiles: { list: async () => [...SEEDED_MEDIA_PROFILES] },
			storage: {
				listKeys: async function* (key: string) {
					yield { key, bytes: 2000 };
				},
				download: async () => new Uint8Array(2000),
				upload: async (input: { key: string }) => void bucket.add(input.key),
				getUrl: (key: string) => `https://cdn.example.test/${key}`,
			} as unknown as StoragePort,
			codec: {
				probe: async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
				placeholder: async () => ({ thumbHash: 'NEW', dominantColor: '#aa3322' }),
				render: async (_bytes: Uint8Array, spec: { width: number; height?: number }) => {
					if (fails(spec.width)) throw new Error('storage is away');
					return {
						bytes: new Uint8Array(10),
						width: spec.width,
						height: spec.height ?? spec.width,
						sha256: `${spec.width}`.padEnd(8, 'a'),
					};
				},
			} as never,
			queue: { enqueue: async (one: MediaJob) => void jobs.push(one) },
			now: () => NOW,
		};
		return { deps, bucket, jobs, row: () => row, change };
	};
	/** The bucket after every deletion asked for has run, the ones that wait too. */
	const afterDeletions = async (run: ReturnType<typeof made>) => {
		const deleting = worker([...run.bucket], () => [run.row()]);
		for (const one of run.jobs) if (one.type === 'delete-objects') await deleteFiles(deleting.deps, one);
		for (const { job: one } of deleting.queued)
			if (one.type === 'delete-objects') await deleteFiles(deleting.deps, one);
		return deleting.bucket;
	};

	it('the pictures the shop shows stay, and the new photo’s file goes', async () => {
		const first = made(photo({ replacing: replacing() }), () => false);
		await expect(replaceMediaAsset(first.deps, { assetId: 'med_p' })).resolves.toMatchObject({ status: 'ready' });
		const shown = first.row();
		const widths = shown.derivatives.map((row) => row.width);

		// The same photo is sent once more, and its last picture can't be stored.
		const again = made(
			{ ...shown, replacing: replacing({ key: 'media/med_p/original-20270102060000.jpg' }) },
			(width) => width === widths.at(-1),
		);
		await expect(replaceMediaAsset(again.deps, { assetId: 'med_p' })).resolves.toMatchObject({
			status: 'rejected',
		});
		expect(again.jobs.flatMap((one) => (one.type === 'delete-objects' ? one.keys : []))).toEqual(
			expect.arrayContaining([shown.derivatives[0]?.storageKey]),
		);
		const bucket = await afterDeletions(again);
		for (const key of filesNamed(shown, NOW)) expect(bucket).toContain(key);
		expect(bucket).not.toContain('media/med_p/original-20270102060000.jpg');
	});

	it('a second run of a Replace that the first one finished leaves the new original and its pictures', async () => {
		const run = made(photo({ replacing: replacing() }), () => false);
		const late = run.deps.assets.finishReplace.bind(run.deps.assets);
		// The other run puts the photo in place a moment before this one does.
		run.deps.assets.finishReplace = async (input) => {
			await late(input);
			return late(input);
		};
		await expect(replaceMediaAsset(run.deps, { assetId: 'med_p' })).resolves.toEqual({
			status: 'rejected',
			reason: 'replace_gone',
		});
		const bucket = await afterDeletions(run);
		expect(run.row().originalStorageKey).toBe(replacing().key);
		for (const key of filesNamed(run.row(), NOW)) expect(bucket).toContain(key);
	});
});
