import type { MediaAsset, MediaReplacement, MediaVersion } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	MEGAPIXELS_BY_TYPE,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
	canBeMadeAgain,
	lookAtStoredPhoto,
	processMediaAsset,
	refusalBeforeOpening,
	replaceMediaAsset,
	storedLength,
	tooLong,
	type MediaAssetRepository,
	type MediaJob,
	type StoragePort,
} from '../src/index';

const MB = 1024 * 1024;

/** A file of this length that starts with these bytes. */
const file = (head: Uint8Array | readonly number[], length = head.length): Uint8Array => {
	const bytes = new Uint8Array(Math.max(length, head.length));
	bytes.set(head);
	return bytes;
};
const numbers = (length: number, write: (view: DataView, bytes: Uint8Array) => void): Uint8Array => {
	const bytes = new Uint8Array(length);
	write(new DataView(bytes.buffer), bytes);
	return bytes;
};
/** The start of a JPEG XL of this size, its width and height in 13 bits each. */
const jxl = (width: number, height: number): Uint8Array => {
	const bits = [0, 1, 0, ...low(height - 1, 13), 0, 0, 0, 1, 0, ...low(width - 1, 13), 1];
	return numbers(4096, (_view, bytes) => {
		bytes.set([0xff, 0x0a]);
		bits.forEach((bit, at) => {
			bytes[2 + (at >> 3)] = (bytes[2 + (at >> 3)] as number) | (bit << (at & 7));
		});
	});
};
const low = (value: number, count: number): number[] => Array.from({ length: count }, (_, at) => (value >> at) & 1);
/** The start of a JPEG of this size, after a colour profile of this many bytes. */
const jpeg = (width: number, height: number, profile = 100): Uint8Array =>
	numbers(profile + 1024, (view, bytes) => {
		bytes.set([0xff, 0xd8]);
		let at = 2;
		for (let left = profile; left > 0; left -= 60_000) {
			const part = Math.min(left, 60_000);
			bytes.set([0xff, 0xe2], at);
			view.setUint16(at + 2, part);
			at += 2 + part;
		}
		bytes.set([0xff, 0xc2], at);
		view.setUint16(at + 2, 11);
		view.setUint16(at + 5, height);
		view.setUint16(at + 7, width);
	});

/** Storage holding these files, read in pieces of 16 KB; `read` counts the bytes handed out, `downloaded` the files. */
const store = (files: Record<string, Uint8Array>, lengths: Record<string, number> = {}) => {
	const read = { bytes: 0 };
	const downloaded: string[] = [];
	const uploads: string[] = [];
	const storage = {
		listKeys: async function* (prefix: string) {
			for (const [key, bytes] of Object.entries(files))
				if (key.startsWith(prefix)) yield { key, bytes: lengths[key] ?? bytes.length };
		},
		readStream: async function* (key: string) {
			const bytes = files[key] as Uint8Array;
			for (let at = 0; at < bytes.length; at += 16_384) {
				const part = bytes.subarray(at, at + 16_384);
				read.bytes += part.length;
				yield part;
			}
		},
		download: async (key: string) => {
			downloaded.push(key);
			return files[key] as Uint8Array;
		},
		upload: async (input: { key: string }) => void uploads.push(input.key),
		getUrl: (key: string) => `https://cdn.example.test/${key}`,
	} as unknown as StoragePort;
	return { storage, read, downloaded, uploads };
};

describe('a stored photo, looked at without downloading it', () => {
	it('gives its real length, its kind and its pixels from its start alone', async () => {
		const { storage, read } = store({ 'media/m/original.jpg': file(jpeg(4032, 3024), 5 * MB) });
		expect(await lookAtStoredPhoto(storage, 'media/m/original.jpg')).toEqual({
			bytes: 5 * MB,
			kind: 'jpeg',
			pixels: 4032 * 3024,
		});
		expect(read.bytes).toBeLessThanOrEqual(80 * 1024);
	});

	it('reads on for a photo that tells its size late, and no further than 1 MB', async () => {
		const late = store({ late: file(jpeg(8192, 6100, 560_000), 5 * MB), never: file(jpeg(1, 1, 2 * MB), 5 * MB) });
		expect((await lookAtStoredPhoto(late.storage, 'late'))?.pixels).toBe(8192 * 6100);
		const before = late.read.bytes;
		expect(await lookAtStoredPhoto(late.storage, 'never')).toEqual({ bytes: 5 * MB, kind: 'jpeg', pixels: null });
		expect(late.read.bytes - before).toBeLessThanOrEqual(MB + 16_384);
	});

	it('takes the file itself, not one whose name goes on, and nothing for one that isn’t there', async () => {
		const { storage } = store({ 'm/original.jpg.part': file([1], 9), 'm/original.jpg': file([1], 5) });
		expect(await storedLength(storage, 'm/original.jpg')).toBe(5);
		expect(await storedLength(storage, 'm/other.jpg')).toBeNull();
		expect(await lookAtStoredPhoto(storage, 'm/other.jpg')).toBeNull();
		expect(await lookAtStoredPhoto(storage, 'm/original.jpg')).toEqual({ bytes: 5, kind: null, pixels: null });
	});
});

describe('what is refused before a photo is opened', () => {
	it.each([
		['within its limit, as long as said', 100, 200, 100, false],
		['shorter than said', 90, 200, 100, false],
		['longer than said', 101, 200, 100, true],
		['over the limit', 201, 200, 300, true],
		['of a photo with no length to keep to', 200, 200, 0, false],
		['over the limit, with no length to keep to', 201, 200, 0, true],
		['that storage doesn’t list', null, 200, 100, false],
	] as const)('a file %s', (_what, bytes, limit, said, expected) => {
		expect(tooLong(bytes, limit, said)).toBe(expected);
	});

	it('is another kind than it was sent as, and more pixels than its kind may have', async () => {
		const most = (MEGAPIXELS_BY_TYPE['image/jxl'] as number) * 1_000_000;
		expect(await refusalBeforeOpening(jxl(4000, most / 4000), 'image/jxl')).toBeNull();
		expect(await refusalBeforeOpening(jxl(4000, most / 4000 + 1), 'image/jxl')).toBe('too_many_pixels');
		expect(await refusalBeforeOpening(jxl(100, 100), 'image/jpeg')).toBe('content_does_not_match_declared_type');
		expect(await refusalBeforeOpening(jpeg(8000, 6250), 'image/jpeg')).toBeNull();
		expect(await refusalBeforeOpening(jpeg(8000, 6251), 'image/jpeg')).toBe('too_many_pixels');
		// One it doesn’t know tells what it is instead when it is opened.
		expect(await refusalBeforeOpening(file([1, 2, 3]), 'image/jpeg')).toBeNull();
		// A size that can’t be read is the decoder’s to refuse.
		expect(await refusalBeforeOpening(file([0xff, 0x0a]), 'image/jxl')).toBeNull();
	});
});

// --- the worker ---------------------------------------------------------------------------------------------------

const AT = '2026-12-01T00:00:00.000Z';
const version = (id: string, state: MediaVersion['state']): MediaVersion => {
	const [profileKey, fill] = id.split('.') as [string, MediaVersion['fill']];
	return { id: id as MediaVersion['id'], profileKey, profileVersion: 1, fill, state, error: null, createdAt: AT };
};
const picture = {
	role: 'card',
	storageKey: 'media/m/product-3x4-as-is/red-card-400w-aaaa.webp',
	width: 400,
	height: 533,
	byteSize: 10,
	format: 'image/webp',
	roleVersion: 1,
	versionId: 'product_3x4.as_is',
} as MediaAsset['derivatives'][number];
const ORIGINAL = 'media/m/original.jxl';
const asset = (over: Partial<MediaAsset> = {}): MediaAsset =>
	({
		id: 'm',
		kind: 'image',
		purpose: 'product',
		originalStorageKey: ORIGINAL,
		originalFormat: 'image/jxl',
		originalByteSize: 5000,
		width: 4000,
		height: 4000,
		slug: 'red',
		derivatives: [],
		versions: [version('product_3x4.white', 'making')],
		dominantColor: null,
		thumbHash: null,
		visibility: 'public',
		processing: { state: 'queued', attempts: 0, error: null, processedAt: null },
		warnings: [],
		servesAsPrimary: false,
		maxDisplayWidth: null,
		...over,
	}) as MediaAsset;
/** One that was ready: shown on pages, and now over the limit of its kind. */
const ready = (over: Partial<MediaAsset> = {}) =>
	asset({
		derivatives: [picture],
		versions: [version('product_3x4.as_is', 'ready'), version('blog_cover_2x1.white', 'making')],
		processing: { state: 'ready', attempts: 1, error: null, processedAt: AT },
		...over,
	});

const worker = (start: MediaAsset, files: Record<string, Uint8Array>, lengths: Record<string, number> = {}) => {
	let row = start;
	const jobs: MediaJob[] = [];
	const said: string[] = [];
	const stored = store(files, lengths);
	const opened = vi.fn(async () => ({ width: 4000, height: 4000, format: 'jxl', hasAlpha: false }));
	const assets = {
		claimForProcessing: async () => {
			row = { ...row, processing: { ...row.processing, state: 'processing' } };
			return row;
		},
		settleVersions: async (input: Parameters<MediaAssetRepository['settleVersions']>[0]) => {
			const byId = new Map(input.versions.map((made) => [made.id, made]));
			row = { ...row, ...input.set, versions: row.versions?.map((one) => byId.get(one.id) ?? one) };
			return row;
		},
		moveReplace: async (_id: string, from: string[], change: Partial<MediaReplacement> | null) => {
			if (!row.replacing || !from.includes(row.replacing.phase)) return null;
			row = { ...row, replacing: change && { ...row.replacing, ...change } };
			return row;
		},
	};
	const deps = {
		assets,
		roles: { list: async () => [...SEEDED_MEDIA_ROLES] },
		profiles: { list: async () => SEEDED_MEDIA_PROFILES.map((profile) => ({ ...profile, version: 2 })) },
		storage: stored.storage,
		codec: { probe: opened, render: vi.fn(), placeholder: vi.fn() },
		queue: { enqueue: async (job: MediaJob) => void jobs.push(job) },
		now: () => new Date('2026-12-31T10:00:00.000Z'),
		warn: (message: string) => void said.push(message),
	} as unknown as Parameters<typeof processMediaAsset>[0];
	return { deps, jobs, said, opened, downloaded: stored.downloaded, row: () => row };
};
const TOO_BIG = jxl(4000, 4000);

describe('an upload that may not be opened', () => {
	it.each([
		['is longer than its sender said', asset(), { [ORIGINAL]: 5001 }, TOO_BIG, 'too_large', false],
		[
			'is over the limit of a photo',
			asset({ originalByteSize: 0 }),
			{ [ORIGINAL]: 100 * MB + 1 },
			TOO_BIG,
			'too_large',
			false,
		],
		[
			'is over the limit of a customer’s photo',
			asset({ purpose: 'review', versions: [], originalByteSize: 60 * MB }),
			{ [ORIGINAL]: 25 * MB + 1 },
			TOO_BIG,
			'too_large',
			false,
		],
		[
			'is another kind than said',
			asset({ originalFormat: 'image/avif' }),
			{},
			TOO_BIG,
			'content_does_not_match_declared_type',
			true,
		],
		['has more pixels than its kind may have', asset(), {}, TOO_BIG, 'too_many_pixels', true],
	] as const)('goes when it %s, unopened', async (_what, start, lengths, bytes, reason, downloaded) => {
		const run = worker(start, { [ORIGINAL]: bytes }, { ...lengths });
		expect(await processMediaAsset(run.deps, { assetId: 'm', reprocess: false })).toEqual({
			status: 'rejected',
			reason,
		});
		expect(run.opened).not.toHaveBeenCalled();
		expect(run.downloaded).toEqual(downloaded ? [ORIGINAL] : []);
		expect(run.row()).toMatchObject({ originalStorageKey: null, processing: { state: 'failed', error: reason } });
		// No version is left "being made" for good.
		for (const one of run.row().versions ?? []) expect(one).toMatchObject({ state: 'failed', error: reason });
		expect(run.jobs).toEqual([{ type: 'delete-objects', keys: [ORIGINAL], urls: [] }]);
	});

	it('asks for nothing more when the photo was deleted meanwhile: its deletion has its files', async () => {
		const run = worker(asset(), { [ORIGINAL]: TOO_BIG });
		const assets = { ...run.deps.assets, settleVersions: async () => null };
		expect(await processMediaAsset({ ...run.deps, assets }, { assetId: 'm', reprocess: false })).toEqual({
			status: 'rejected',
			reason: 'too_many_pixels',
		});
		expect(run.jobs).toEqual([]);
	});
});

describe('a photo that was ready and is made again', () => {
	it.each([
		['is over its kind’s limit now', ready(), TOO_BIG, {}, 'too_many_pixels'],
		['is over the limit of a file now', ready(), TOO_BIG, { [ORIGINAL]: 200 * MB }, 'too_large'],
		[
			'was sent as another kind',
			ready({ originalFormat: 'image/avif', processing: { ...ready().processing, processedAt: null } }),
			TOO_BIG,
			{},
			'content_does_not_match_declared_type',
		],
	] as const)(
		'keeps its original, its pictures and its place on pages when it %s; only the new version fails',
		async (_what, before, bytes, lengths, reason) => {
			const run = worker(before, { [ORIGINAL]: bytes }, { ...lengths });
			expect(await processMediaAsset(run.deps, { assetId: 'm', reprocess: true })).toEqual({
				status: 'rejected',
				reason,
			});
			expect(run.opened).not.toHaveBeenCalled();
			expect(run.row()).toEqual({
				...before,
				versions: [before.versions?.[0], { ...before.versions?.[1], state: 'failed', error: reason }],
			});
			expect(run.jobs).toEqual([]);
			expect(run.said).toEqual([`Photo m stays as it was: blog_cover_2x1.white can't be made (${reason})`]);
		},
	);

	it('keeps everything too when only its own pictures were to be made again', async () => {
		const before = ready({ versions: undefined });
		const run = worker(before, { [ORIGINAL]: TOO_BIG });
		await processMediaAsset(run.deps, { assetId: 'm', reprocess: true });
		expect(run.row()).toEqual(before);
		expect(run.jobs).toEqual([]);
		expect(run.said).toEqual(["Photo m stays as it was: its pictures again can't be made (too_many_pixels)"]);
	});

	it('isn’t held to the length its record says: it was ready with this one', async () => {
		const small = jxl(1000, 1000);
		const run = worker(ready({ originalByteSize: 1 }), { [ORIGINAL]: small });
		run.opened.mockRejectedValue(new Error('far enough'));
		await expect(
			processMediaAsset(
				{ ...run.deps, assets: { ...run.deps.assets, change: async () => null } },
				{
					assetId: 'm',
					reprocess: true,
				},
			),
		).rejects.toThrow('far enough');
	});
});

describe('a Replace that may not be opened', () => {
	const replacing = (over: Partial<MediaReplacement>): MediaReplacement =>
		({
			key: 'media/m/original-2.jxl',
			contentType: 'image/jxl',
			byteSize: 5000,
			width: 1000,
			height: 1000,
			sha256: null,
			phase: 'queued',
			reason: 'replace',
			made: 0,
			total: 0,
			error: null,
			startedAt: AT,
			by: 'adm_1',
			...over,
		}) as MediaReplacement;
	const settled = [version('product_3x4.as_is', 'ready')];

	it.each([
		['longer than said', { 'media/m/original-2.jxl': 5001 }, {}, 'too_large', false],
		['another kind than said', {}, { contentType: 'image/avif' }, 'content_does_not_match_declared_type', true],
		['over its kind’s limit', {}, {}, 'too_many_pixels', true],
	] as const)(
		'leaves the picture there before whole when the new one is %s',
		async (_what, lengths, over, reason, read) => {
			const before = ready({ versions: settled, replacing: replacing(over) });
			const run = worker(before, { 'media/m/original-2.jxl': TOO_BIG, [ORIGINAL]: TOO_BIG }, { ...lengths });
			expect(await replaceMediaAsset(run.deps, { assetId: 'm' })).toEqual({ status: 'rejected', reason });
			expect(run.opened).not.toHaveBeenCalled();
			expect(run.downloaded).toEqual(read ? ['media/m/original-2.jxl'] : []);
			expect(run.row()).toEqual({
				...before,
				replacing: { ...before.replacing, phase: 'failed', error: reason },
			});
			// Only the new file goes.
			expect(run.jobs).toEqual([{ type: 'delete-objects', keys: ['media/m/original-2.jxl'], urls: [] }]);
		},
	);

	it.each([
		['its profile changed', { reason: 'refresh', profileKey: 'product_3x4' }],
		['its focal point moved', { reason: 'focal' }],
		['it gets a new web file name', { reason: 'rename', slug: 'blue' }],
	] as const)('a photo over the limit now keeps everything when %s', async (_what, over) => {
		const before = ready({ versions: settled, replacing: replacing({ key: ORIGINAL, byteSize: 1, ...over }) });
		const run = worker(before, { [ORIGINAL]: TOO_BIG });
		expect(await replaceMediaAsset(run.deps, { assetId: 'm' })).toEqual({
			status: 'rejected',
			reason: 'too_many_pixels',
		});
		expect(run.row()).toEqual({
			...before,
			replacing: { ...before.replacing, phase: 'failed', error: 'too_many_pixels' },
		});
		expect(run.jobs).toEqual([{ type: 'delete-objects', keys: [], urls: [] }]);
	});
});

describe('an existing photo whose sizes would be made again', () => {
	const photo = { originalFormat: 'image/jpeg', originalByteSize: 1, width: 5000, height: 4000 };

	it('is left as it is once it is over the limit of its kind', () => {
		expect(canBeMadeAgain(photo)).toBe(true);
		expect(canBeMadeAgain({ ...photo, originalFormat: 'image/avif' })).toBe(true);
		expect(canBeMadeAgain({ ...photo, originalFormat: 'image/avif', height: 4001 })).toBe(false);
		// An old record without its size: only opening the photo tells.
		expect(canBeMadeAgain({ ...photo, originalFormat: 'image/jxl', width: null, height: null })).toBe(true);
	});
});
