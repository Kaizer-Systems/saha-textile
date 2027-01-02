import type { MediaAsset } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { shownDerivatives } from '../src/media/resolve-image';
import { checkSpaces } from '../src/media/spaces-check';
import { isFirstHomeEmailPictureKey } from '../src/media/storage-keys';

const derivative = (assetId: string, width: number, versionId = 'product_3x4.as_is') => ({
	role: 'card',
	storageKey: `media/${assetId}/red-card-${width}w-1f3a9c2e.webp`,
	width,
	height: Math.round((width * 4) / 3),
	byteSize: width * 10,
	format: 'image/webp',
	roleVersion: 1,
	versionId,
});

const photo = (id: string, extra: Record<string, unknown> = {}): MediaAsset =>
	({
		id,
		kind: 'image',
		originalFormat: 'image/jpeg',
		originalByteSize: 100,
		slug: id.replace(/_/g, '-'),
		purpose: 'product',
		width: 3000,
		height: 4000,
		processing: { state: 'ready' },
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
		derivatives: [derivative(id, 200), derivative(id, 400)],
		deletedAt: null,
		...extra,
	}) as unknown as MediaAsset;

/** A listing as an S3 bucket gives it: by key. */
const listing = (keys: { key: string; bytes: number }[]) =>
	async function* () {
		for (const item of [...keys].sort((a, b) => (a.key < b.key ? -1 : 1))) yield item;
	};

/** The photo records, read a batch at a time and by id. */
const recordsOf = (assets: readonly MediaAsset[]) => {
	const inOrder = [...assets].sort((a, b) => (a.id < b.id ? -1 : 1));
	return {
		listAfter: async (id: string, limit: number) => inOrder.filter((asset) => asset.id > id).slice(0, limit),
		findManyByIds: async (ids: readonly string[]) => assets.filter((asset) => ids.includes(asset.id)),
	};
};

/** Where each of these photos is used; the others are used nowhere. */
const usedAt = (places: Record<string, string[]>) => async (ids: readonly string[]) =>
	new Map(ids.flatMap((id) => (places[id] ? [[id, places[id]] as const] : [])));

describe('the nightly Spaces check (R5-5; media step 5)', () => {
	it('names used photos whose files are gone, counts files no record knows, and changes nothing', async () => {
		const kept = photo('med_kept');
		const broken = photo('med_broken', { displayName: 'Red Banarasi front.jpg' });
		const unused = photo('med_unused');
		const stored = [
			...kept.derivatives.map((row) => ({ key: row.storageKey, bytes: row.byteSize })),
			// med_broken lost its 400 px file; med_unused lost everything but nobody uses it.
			{ key: broken.derivatives[0]?.storageKey as string, bytes: 2000 },
			{ key: 'media/med_stranger/left-behind-200w-aa.webp', bytes: 777 },
			{ key: 'media/README.txt', bytes: 5 },
		];
		const place = ['product gallery · Red Banarasi Silk'];
		const result = await checkSpaces(
			{
				listKeys: listing(stored),
				...recordsOf([kept, broken, unused]),
				whereUsed: usedAt({ med_kept: place, med_broken: place }),
			},
			new Date('2026-11-17T04:15:00.000Z'),
		);
		expect(result.checkedAt).toBe('2026-11-17T04:15:00.000Z');
		expect(result.filesInSpaces).toBe(5);
		expect(result.missingCount).toBe(1);
		expect(result.missing).toEqual([
			{
				assetId: 'med_broken',
				name: 'Red Banarasi front.jpg',
				usedOn: ['product gallery · Red Banarasi Silk'],
				files: 1,
			},
		]);
		expect(result.unrecorded).toEqual({
			count: 1,
			bytes: 777,
			sample: ['media/med_stranger/left-behind-200w-aa.webp'],
		});
	});

	it('does not ask where photos are used while every file is there', async () => {
		const kept = photo('med_kept');
		const asked: string[][] = [];
		const result = await checkSpaces(
			{
				listKeys: listing(kept.derivatives.map((row) => ({ key: row.storageKey, bytes: 1 }))),
				...recordsOf([kept]),
				whereUsed: async (ids) => {
					asked.push([...ids]);
					return new Map();
				},
			},
			new Date('2026-12-31T04:15:00.000Z'),
		);
		expect(asked).toEqual([]);
		expect(result).toMatchObject({ filesInSpaces: 2, missing: [], missingCount: 0, unrecorded: { count: 0 } });
	});

	it('looks only under media/, so the shop’s brand files (payment logos, loaders) are never counted as left behind', async () => {
		const asked: string[] = [];
		const stored = [
			{ key: 'brand/payment-logos/visa-0123abcd.webp', bytes: 900 },
			{ key: 'media/med_stranger/left-behind-200w-aa.webp', bytes: 777 },
		];
		const result = await checkSpaces(
			{
				listKeys: (prefix) => {
					asked.push(prefix);
					return listing(stored.filter((item) => item.key.startsWith(prefix)))();
				},
				...recordsOf([]),
				whereUsed: usedAt({}),
			},
			new Date('2026-12-26T04:15:00.000Z'),
		);
		expect(asked).toEqual(['media/']);
		expect(result.unrecorded.sample).toEqual(['media/med_stranger/left-behind-200w-aa.webp']);
	});

	it('counts nothing as left behind that got its record while the check ran', async () => {
		const added = photo('med_added');
		const result = await checkSpaces(
			{
				listKeys: listing(added.derivatives.map((row) => ({ key: row.storageKey, bytes: 1 }))),
				...recordsOf([]),
				findManyByIds: async () => [added],
				whereUsed: usedAt({}),
			},
			new Date('2026-12-31T04:15:00.000Z'),
		);
		expect(result).toMatchObject({ filesInSpaces: 2, unrecorded: { count: 0, bytes: 0, sample: [] } });
	});

	it('stops when the listing is not in order, instead of naming photos as lost', async () => {
		const files = ['media/med_b/one.webp', 'media/med_a/one.webp'];
		await expect(
			checkSpaces(
				{
					listKeys: async function* () {
						for (const key of files) yield { key, bytes: 1 };
					},
					...recordsOf([]),
					whereUsed: usedAt({}),
				},
				new Date('2026-12-31T04:15:00.000Z'),
			),
		).rejects.toThrow('The storage listing is not in order: media/med_a/one.webp came late');
	});
});

/** How the check worked until 31 Dec 2026, from the whole listing held at once. */
async function heldWhole(
	stored: readonly { key: string; bytes: number }[],
	assets: readonly MediaAsset[],
	places: Record<string, string[]>,
) {
	const keys = new Set(stored.map((file) => file.key));
	const known = new Set(assets.map((asset) => asset.id));
	const strangers = stored.filter((file) => {
		const id = /^media\/(med_[^/]+)\//.exec(file.key)?.[1];
		return id && !known.has(id);
	});
	const missing = assets
		.filter((asset) => places[asset.id])
		.filter((asset) => !asset.deletedAt && asset.kind === 'image' && asset.processing.state === 'ready')
		.map((asset) => ({
			assetId: asset.id,
			name: asset.displayName ?? asset.slug,
			usedOn: places[asset.id],
			files: shownDerivatives(asset).filter(
				(file) => !keys.has(file.storageKey) && !isFirstHomeEmailPictureKey(file.storageKey),
			).length,
		}))
		.filter((row) => row.files);
	return {
		filesInSpaces: keys.size,
		bytesInSpaces: stored.reduce((sum, file) => sum + file.bytes, 0),
		missing,
		missingCount: missing.length,
		unrecorded: { count: strangers.length, bytes: strangers.reduce((sum, file) => sum + file.bytes, 0) },
	};
}

describe('going through the listing and the records side by side', () => {
	it('finds what holding the whole listing finds, whatever the ids look like', async () => {
		// Ids of today, and ids where one is the beginning of another: the listing has "med_7-b/" before "med_7/".
		const idAt = (at: number) =>
			at % 9 === 0
				? `med_${Math.floor(at / 90)}`
				: at % 9 === 1
					? `med_${Math.floor(at / 90)}-b${at}`
					: `med_x${at * 37}`;
		const ids = [...new Set(Array.from({ length: 2_400 }, (_, at) => idAt(at)))];
		const assets = ids
			.filter((_, at) => at % 8)
			.map((id, at) =>
				photo(id, {
					...(at % 19 === 0 ? { deletedAt: '2026-12-01T00:00:00.000Z' } : {}),
					...(at % 23 === 0 ? { kind: 'video' } : {}),
					...(at % 29 === 0 ? { processing: { state: 'processing' } } : {}),
				}),
			);
		// Every fortieth photo lost all its files, every thirty-first one of them.
		const stored = ids.flatMap((id, at) =>
			at % 40 === 3
				? []
				: photo(id)
						.derivatives.slice(at % 31 === 5 ? 1 : 0)
						.map((row) => ({ key: row.storageKey, bytes: row.byteSize + at })),
		);
		stored.push({ key: 'media/README.txt', bytes: 5 });
		const places = Object.fromEntries(ids.filter((_, at) => at % 5).map((id) => [id, [`product · ${id}`]]));
		const result = await checkSpaces(
			{ listKeys: listing(stored), ...recordsOf(assets), whereUsed: usedAt(places) },
			new Date('2026-12-31T04:15:00.000Z'),
		);
		const { missing, unrecorded, ...before } = await heldWhole(stored, assets, places);
		expect(result).toMatchObject(before);
		expect(result.unrecorded).toMatchObject(unrecorded);
		expect(result.unrecorded.sample).toHaveLength(20);
		expect(result.missing).toHaveLength(50);
		for (const row of result.missing) expect(missing).toContainEqual(row);
		expect(before.missingCount).toBeGreaterThan(50);
	});

	it('counts what is left behind under an id that begins with the last record’s', async () => {
		const last = photo('med_7');
		const stored = [
			...last.derivatives.map((row) => ({ key: row.storageKey, bytes: 1 })),
			{ key: 'media/med_7-b/left.webp', bytes: 5 },
		];
		const result = await checkSpaces(
			{
				listKeys: listing(stored),
				...recordsOf([last]),
				whereUsed: usedAt({ med_7: ['product · Red Banarasi'] }),
			},
			new Date('2026-12-31T04:15:00.000Z'),
		);
		expect(result).toMatchObject({
			missing: [],
			unrecorded: { count: 1, bytes: 5, sample: ['media/med_7-b/left.webp'] },
		});
	});

	it('counts what is left behind in batches too', async () => {
		const stored = Array.from({ length: 1_203 }, (_, at) => ({ key: `media/med_left${at}/a.webp`, bytes: 2 }));
		const asked: number[] = [];
		const result = await checkSpaces(
			{
				listKeys: listing(stored),
				...recordsOf([]),
				findManyByIds: async (ids) => {
					asked.push(ids.length);
					return [];
				},
				whereUsed: usedAt({}),
			},
			new Date('2026-12-31T04:15:00.000Z'),
		);
		expect(result.unrecorded).toMatchObject({ count: 1_203, bytes: 2_406 });
		expect(asked).toEqual([500, 500, 203]);
	});
});
