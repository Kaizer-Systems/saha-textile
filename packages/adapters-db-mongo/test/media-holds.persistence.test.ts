import { MediaAsset, type MediaReplacement } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MediaAssetModel } from '../src/models/index';
import { MongoMediaAssetRepository } from '../src/repositories/media.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** While a photo's stored files are being deleted, no run gets the photo to make its pictures (`holdFiles`). */
describe.runIf(hasMongoEnv())('media assets: files under deletion (rs0)', { timeout: 30_000 }, () => {
	const P = runPrefix('mediahold');
	const M = (key: string) => `med_${P}${key}`;
	const assets = new MongoMediaAssetRepository();
	const replacing: MediaReplacement = {
		key: 'media/x/original-2.jpg',
		contentType: 'image/jpeg',
		byteSize: 1,
		width: 1,
		height: 1,
		sha256: null,
		phase: 'queued',
		reason: 'replace',
		made: 0,
		total: 0,
		error: null,
		startedAt: '2026-11-20T00:00:00.000Z',
		by: null,
	};
	const photo = async (key: string, overrides: Record<string, unknown> = {}) => {
		await assets.create(
			MediaAsset.parse({
				id: M(key),
				kind: 'image',
				originalFormat: 'image/jpeg',
				originalByteSize: 1000,
				slug: M(key).replace(/_/g, '-'),
				originalStorageKey: `media/${M(key)}/original.jpg`,
				derivatives: [],
				processing: { state: 'ready' },
				...overrides,
			}),
		);
		return M(key);
	};
	const held = async (id: string) =>
		(await MediaAssetModel.findById(id).lean<{ filesHeld?: unknown[]; updatedAt: Date }>().exec()) ?? null;
	/** Whether a promise has answered within `ms`. */
	const within = (work: Promise<unknown>, ms: number) =>
		Promise.race([work.then(() => true), new Promise((done) => setTimeout(() => done(false), ms))]);

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await MediaAssetModel.deleteMany({ _id: { $regex: `^med_${P}` } });
		await disconnectMongo();
	});

	it('lists each file a run is about to write, until the write that makes it the photo’s own', async () => {
		const now = '2026-11-20T10:00:00.000Z';
		const file = (name: string) => `media/${M('writes')}/v/${name}-card-400w-abcdef01.webp`;
		const before = { keys: [file('a'), file('old')], bytes: 9, deleteAfter: now, reason: 'rename' as const };
		const id = await photo('writes', { keptFiles: [before] });
		const { updatedAt } = (await held(id)) ?? {};
		for (const name of ['a', 'b', 'c']) await assets.aboutToWrite(id, { key: file(name), bytes: 7 }, now);
		const listed = (name: string) => ({ keys: [file(name)], bytes: 7, deleteAfter: now, reason: 'removed' });
		expect((await assets.findById(id))?.keptFiles).toEqual([before, listed('a'), listed('b'), listed('c')]);
		// The safety net goes by the time of the photo's last change.
		expect((await held(id))?.updatedAt).toEqual(updatedAt);
		expect((await assets.listKeptDue(now, 1_000)).map((one) => one.id)).toContain(id);

		// The run ends without the third file, and what a Replace left before it stays as it was.
		const derivative = {
			role: 'card',
			width: 400,
			height: 400,
			byteSize: 7,
			format: 'image/webp' as const,
			roleVersion: 1,
		};
		const stored = await assets.settleVersions({
			assetId: id,
			set: { processing: { state: 'ready', attempts: 1, error: null, processedAt: now } },
			addDerivatives: ['a', 'b'].map((name) => ({ ...derivative, storageKey: file(name) })),
			versions: [],
		});
		expect(stored?.keptFiles).toEqual([before, listed('c')]);
	});

	it('a run gets its photo once the last of two deletions has ended', async () => {
		const id = await photo('sizes');
		const first = await assets.holdFiles([id, M('none')], 20_000);
		const second = await assets.holdFiles([id], 20_000);
		expect(first).not.toBe(second);
		const claim = assets.claimForProcessing(id, { allowReady: true });
		expect(await within(claim, 600)).toBe(false);
		// The photo is taken already: a deletion that starts now sees that its pictures are being made.
		expect((await assets.findById(id))?.processing.state).toBe('processing');
		await assets.releaseFiles([id], first);
		expect(await within(claim, 600)).toBe(false);
		await assets.releaseFiles([id], second);
		const claimed = await claim;
		expect(claimed).toMatchObject({ id, processing: { state: 'processing', attempts: 1 } });
		// The hold is the store's own; the photo it answers doesn't tell of it.
		expect(claimed).not.toHaveProperty('filesHeld');
		expect(await assets.claimForProcessing(id)).toBeNull();
	});

	it('a Replace starts only then, and its other steps go on meanwhile', async () => {
		const id = await photo('replace', { replacing });
		const hold = await assets.holdFiles([id], 20_000);
		const start = assets.moveReplace(id, ['queued'], { phase: 'making', made: 0 });
		expect(await within(start, 600)).toBe(false);
		// Another run sees at once that this one has it.
		expect(await assets.moveReplace(id, ['queued'], { phase: 'making', made: 0 })).toBeNull();
		expect((await assets.moveReplace(id, ['making'], { made: 1 }))?.replacing?.made).toBe(1);
		await assets.releaseFiles([id], hold);
		expect((await start)?.replacing?.phase).toBe('making');
	});

	it('the hold of a worker that stopped runs out, and the next one clears it away', async () => {
		const id = await photo('stopped');
		await assets.holdFiles([id], 700);
		const started = performance.now();
		expect((await assets.claimForProcessing(id, { allowReady: true }))?.id).toBe(id);
		expect(performance.now() - started).toBeGreaterThan(400);
		await assets.holdFiles([id], 20_000);
		expect((await held(id))?.filesHeld).toHaveLength(1);
	});

	it('leaves the time of the photo’s last change as it was, by which waiting work is put back', async () => {
		const id = await photo('time');
		const before = (await held(id))?.updatedAt;
		const hold = await assets.holdFiles([id], 20_000);
		expect((await held(id))?.updatedAt).toEqual(before);
		await assets.releaseFiles([id], hold);
		expect(await held(id)).toMatchObject({ updatedAt: before, filesHeld: [] });
	});

	it('removes a record only while it is in the state asked for', async () => {
		const id = await photo('finished');
		expect(await assets.hardDelete(id, ['awaiting_upload'])).toBe(false);
		expect(await assets.findById(id)).not.toBeNull();
		expect(await assets.hardDelete(id, ['awaiting_upload', 'ready'])).toBe(true);
		expect(await assets.hardDelete(id)).toBe(false);
	});
});
