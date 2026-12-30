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
	const { handlers, others } = photosThatFit(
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
	return { said, start, end, settled, others };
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
		const { said, start, settled, others } = bench(null);
		expect(others).toBeUndefined();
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

describe('photos and papers in the same memory', () => {
	/** Two ordinary photos of today's cameras, written in passes: by the most they can take, 212 MB each. */
	ASSETS.camera = photo(20, 24);
	ASSETS.camera2 = photo(20, 24);

	it('lets a paper see a large photo from its start to its end, and never an ordinary one', async () => {
		const { start, end, settled, others } = bench(ONE_GB);
		for (const [name, noRoom] of [
			['phone', false],
			['camera', false],
			['largest', true],
		] as const) {
			void start(job('process', name));
			await settled();
			expect([others?.atWork(), others?.leavesNoRoom()]).toEqual([true, noRoom]);
			await end(name);
			expect([others?.atWork(), others?.leavesNoRoom()]).toEqual([false, false]);
		}
	});

	it('starts a large photo only once the paper is done, and lets it in before the next paper', async () => {
		const { said, start, settled, others } = bench(ONE_GB);
		const done = others?.holdBack('large');
		void start(job('process', 'largest'));
		await settled();
		expect(said).toEqual([]);
		// A photo that waits is not at work: the paper would wait for it, and it waits for the paper.
		expect([others?.atWork(), others?.leavesNoRoom()]).toEqual([false, false]);
		done?.();
		await settled();
		expect(said).toEqual(['largest']);
		// The next paper asks at once, and has to wait for it now.
		others?.holdBack('large');
		expect(others?.leavesNoRoom()).toBe(true);
	});

	it('makes ordinary photos while a paper is drawn, as many as fit beside a short one', async () => {
		const { said, start, end, settled, others } = bench(ONE_GB);
		const done = others?.holdBack('large');
		for (const name of ['phone', 'phone2']) void start(job('process', name));
		await settled();
		expect(said).toEqual(['phone', 'phone2']);
		await end('phone');
		await end('phone2');
		// Two of 24 megapixels could take 424 MB, and beside a paper there are 344.
		for (const name of ['camera', 'camera2']) void start(job('process', name));
		await settled();
		expect(said.at(-1)).toBe('camera');
		done?.();
		await settled();
		expect(said.at(-1)).toBe('camera2');
	});

	it('starts no photo at all while a paper that lacked room is drawn, and lets the jobs without one through', async () => {
		const { said, start, end, settled, others } = bench(ONE_GB);
		void start(job('process', 'phone'));
		await settled();
		const done = others?.holdBack('all');
		void start(job('process', 'phone2'));
		void start(job('search-outbox'));
		await end('phone');
		expect(said).toEqual(['phone', 'search-outbox', 'phone over']);
		done?.();
		await settled();
		expect(said.at(-1)).toBe('phone2');
	});

	it('has node clear away what a photo left before anything else takes its room, also when it failed', async () => {
		const { said, start, end, settled } = bench(ONE_GB);
		const cleared = vi.fn(() => said.push('cleared'));
		vi.stubGlobal('gc', cleared);
		const failed = expect(start(job('process', 'largest'))).rejects.toThrow('not a photo');
		void start(job('process', 'other'));
		await settled();
		await end('largest', new Error('not a photo'));
		await failed;
		expect(said).toEqual(['largest', 'largest over', 'cleared', 'other']);
		vi.unstubAllGlobals();
	});
});
