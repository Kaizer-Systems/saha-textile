import type { MediaJobHandlers, MediaQueueJob } from '@saha-textile/adapters-queue-bullmq';
import type { MediaAsset } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { photosThatFit } from '../src/worker/room-for-photos';

const MB = 1024 * 1024;
/** A worker of 1 GB: 824 MB before it stands still, of which it holds 260 itself. */
const ONE_GB = { mark: 824 * MB };

const photo = (megabytes: number, megapixels: number) => ({
	originalByteSize: megabytes * MB,
	width: 1_000,
	height: megapixels * 1_000,
});
const replacing = (megabytes: number, megapixels: number) => ({
	...photo(1, 1),
	replacing: { byteSize: megabytes * MB, width: 1_000, height: megapixels * 1_000 },
});

const ASSETS: Record<string, unknown> = {
	largest: photo(100, 50),
	other: photo(100, 50),
	phone: photo(5, 12),
	phone2: photo(5, 12),
	unknown: { originalByteSize: 100 * MB, width: null, height: null },
	replaced: replacing(100, 50),
	settled: photo(1, 1),
	cut: { ...photo(1, 1), cutFrom: { assetId: 'largest' } },
	uncut: photo(1, 1),
};
const assets = { findById: async (id: string) => (ASSETS[id] as MediaAsset | undefined) ?? null };

const job = (type: MediaQueueJob['type'], assetId = '') => ({ type, assetId }) as MediaQueueJob;

/** Jobs that run until they are told to end, with what started and ended in the order it did. */
function bench(memory: { mark: number } | null) {
	const said: string[] = [];
	const ends = new Map<string, (failed?: Error) => void>();
	const run = vi.fn(async (work: MediaQueueJob) => {
		const name = 'assetId' in work && work.assetId ? work.assetId : work.type;
		said.push(name);
		await new Promise<void>((resolve, reject) =>
			ends.set(name, (failed) => (failed ? reject(failed) : resolve())),
		).finally(() => said.push(`${name} over`));
		return name;
	});
	const handlers = photosThatFit(
		new Proxy({} as MediaJobHandlers, {
			get: () => run,
			ownKeys: () => ['process', 'reprocess', 'replace', 'cut', 'search-outbox'],
			getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
		}),
		assets,
		memory,
	);
	const start = (work: MediaQueueJob) => (handlers[work.type] as (work: MediaQueueJob) => Promise<unknown>)(work);
	const settled = async () => new Promise((resolve) => setTimeout(resolve, 0));
	const end = async (name: string, failed?: Error) => {
		ends.get(name)?.(failed);
		await settled();
	};
	return { said, start, end, settled };
}

describe('photos are let in as they fit in the worker’s memory', () => {
	it('makes the largest photos one after the other, also when one fails', async () => {
		const { said, start, end, settled } = bench(ONE_GB);
		const jobs = [start(job('process', 'largest')), start(job('process', 'other'))];
		await settled();
		expect(said).toEqual(['largest']);
		const first = expect(jobs[0]).rejects.toThrow('not a photo');
		await end('largest', new Error('not a photo'));
		await first;
		expect(said).toEqual(['largest', 'largest over', 'other']);
		await end('other');
		await expect(jobs[1]).resolves.toBe('other');
	});

	it('makes ordinary photos side by side, as before', async () => {
		const { said, start, settled } = bench(ONE_GB);
		void start(job('process', 'phone'));
		void start(job('reprocess', 'phone2'));
		await settled();
		expect(said).toEqual(['phone', 'phone2']);
	});

	it('goes by the order they came in: a small one doesn’t pass a large one that waits', async () => {
		const { said, start, end, settled } = bench(ONE_GB);
		for (const name of ['phone', 'largest', 'phone2']) void start(job('process', name));
		await settled();
		expect(said).toEqual(['phone']);
		await end('phone');
		// Beside the largest there is no room for another: it takes 500 of the 564 MB.
		expect(said).toEqual(['phone', 'phone over', 'largest']);
		await end('largest');
		expect(said.at(-1)).toBe('phone2');
	});

	it('makes a photo that is larger than all the room there is, by itself', async () => {
		const { said, start, end, settled } = bench({ mark: 400 * MB });
		void start(job('process', 'largest'));
		void start(job('process', 'phone'));
		await settled();
		expect(said).toEqual(['largest']);
		await end('largest');
		expect(said.at(-1)).toBe('phone');
	});

	it.each([
		['a photo whose size isn’t known, as the largest', 'process', 'unknown'],
		['a photo being replaced, by the new one', 'replace', 'replaced'],
		['a cut, by the photo it is cut from', 'cut', 'cut'],
		['a photo whose pictures are made again', 'reprocess', 'largest'],
	] as const)('counts %s', async (_what, type, name) => {
		const { said, start, settled } = bench(ONE_GB);
		void start(job('process', 'other'));
		await settled();
		void start(job(type, name));
		await settled();
		expect(said).toEqual(['other']);
	});

	it.each([
		['process', 'gone'],
		['replace', 'settled'],
		['cut', 'uncut'],
	] as const)('lets a job through that has no photo to open (%s)', async (type, name) => {
		const { said, start, settled } = bench(ONE_GB);
		void start(job('process', 'other'));
		await settled();
		void start(job(type, name));
		await settled();
		expect(said).toEqual(['other', name]);
	});

	it('never makes anything wait where the memory has no limit', async () => {
		const { said, start, settled } = bench(null);
		void start(job('process', 'largest'));
		void start(job('process', 'other'));
		await settled();
		expect(said).toEqual(['largest', 'other']);
	});

	it.each([
		['with room for one', ONE_GB],
		['without a limit, as before', null],
	])('leaves a timed job its place: it starts once two photos before it are made (%s)', async (_what, memory) => {
		const { said, start, end, settled } = bench(memory);
		// The queue: two jobs at a time, the next one as soon as one is over.
		const queue = [
			job('process', 'largest'),
			job('process', 'other'),
			job('process', 'unknown'),
			job('search-outbox'),
		];
		const take = async (): Promise<void> => {
			const next = queue.shift();
			if (next) await start(next).then(take);
		};
		void take();
		void take();
		await settled();
		await end('largest');
		expect(said).not.toContain('search-outbox');
		await end('other');
		// It doesn't wait for the third photo.
		expect(said).toContain('search-outbox');
		expect(said).not.toContain('unknown over');
	});
});
