import type { MediaJobHandlers, MediaQueueJob } from '@saha-textile/adapters-queue-bullmq';
import type { MediaAsset } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { photosThatFit } from '../src/worker/room-for-photos';

const MB = 1024 * 1024;
/** A worker of 1 GB: 824 MB before it stands still, of which it holds 260 itself. */
const ONE_GB = { mark: 824 * MB };

/** What lies in the storage: how long each file is and how it starts. */
const FILES = new Map<string, { bytes: number; head: Uint8Array }>();

const numbers = (length: number, write: (view: DataView, bytes: Uint8Array) => void): Uint8Array => {
	const bytes = new Uint8Array(length);
	write(new DataView(bytes.buffer), bytes);
	return bytes;
};
/** The start of a PNG and of an AVIF that many megapixels large; one of null doesn't tell its size there. */
const png = (megapixels: number | null) =>
	numbers(33, (view, bytes) => {
		bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		if (megapixels === null) return;
		view.setUint32(8, 13);
		bytes.set(new TextEncoder().encode('IHDR'), 12);
		view.setUint32(16, 1_000);
		view.setUint32(20, megapixels * 1_000);
	});
const avif = (megapixels: number) =>
	numbers(64, (view, bytes) => {
		view.setUint32(0, 16);
		bytes.set(new TextEncoder().encode('ftypavif'), 4);
		view.setUint32(16, 20);
		bytes.set(new TextEncoder().encode('ispe'), 20);
		view.setUint32(28, 1_000);
		view.setUint32(32, megapixels * 1_000);
	});

let stored = 0;
/** Puts a file into the storage and names it as an upload that was sent as this kind. */
const sent = (megabytes: number, head: Uint8Array, contentType = 'image/png') => {
	const key = `originals/${++stored}`;
	FILES.set(key, { bytes: megabytes * MB, head });
	return { key, contentType };
};
/** A photo's record: every upload says that it is 1 MB and 1 megapixel, whatever it is. */
const uploaded = ({ key, contentType }: ReturnType<typeof sent>, over: Record<string, unknown> = {}) => ({
	originalStorageKey: key,
	originalFormat: contentType,
	originalByteSize: MB,
	width: 1_000,
	height: 1_000,
	purpose: 'catalog',
	processing: { state: 'queued', attempts: 0 },
	...over,
});
const photo = (megabytes: number, megapixels: number | null) => uploaded(sent(megabytes, png(megapixels)));
const taken = { processing: { state: 'queued', attempts: 1 } };

const ASSETS: Record<string, unknown> = {
	largest: photo(100, 50),
	other: photo(100, 50),
	phone: photo(5, 12),
	phone2: photo(5, 12),
	unknown: photo(100, null),
	replaced: { ...photo(1, 1), replacing: sent(100, png(50)) },
	settled: photo(1, 1),
	cut: { ...photo(1, 1), cutFrom: { assetId: 'largest' } },
	uncut: photo(1, 1),
	waiting: { ...photo(1, 1), originalStorageKey: null },
	missing: uploaded({ key: 'originals/none', contentType: 'image/png' }),
	unread: uploaded({ key: 'originals/unread', contentType: 'image/png' }),
	tooLong: uploaded(sent(101, png(1))),
	reviewTooLong: uploaded(sent(26, png(1)), { purpose: 'review' }),
	falselyNamed: uploaded(sent(10, avif(20))),
	tooLarge: uploaded(sent(10, avif(21), 'image/avif')),
	unlike: uploaded(
		sent(
			10,
			numbers(64, () => undefined),
		),
	),
	avif: uploaded(sent(10, avif(12), 'image/avif')),
	stopped: uploaded(sent(5, png(12)), taken),
	stoppedReplace: { ...photo(1, 1), replacing: { ...sent(5, png(12)), stops: 1 } },
	stoppedCut: { ...photo(1, 1), ...taken, cutFrom: { assetId: 'phone' } },
	againReady: uploaded(sent(5, png(12)), { processing: { state: 'ready', attempts: 3 } }),
};
const assets = { findById: async (id: string) => (ASSETS[id] as MediaAsset | undefined) ?? null };
const storage = {
	listKeys: async function* (key: string) {
		if (key === 'originals/unread') throw new Error('the storage doesn’t answer');
		const file = FILES.get(key);
		if (file) yield { key, bytes: file.bytes };
	},
	readStream: async function* (key: string) {
		yield FILES.get(key)?.head as Uint8Array;
	},
};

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
	const { handlers, others, beside } = photosThatFit(
		new Proxy({} as MediaJobHandlers, {
			get: () => run,
			ownKeys: () => ['process', 'reprocess', 'replace', 'cut', 'search-outbox'],
			getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
		}),
		assets,
		storage,
		memory,
	);
	const start = (work: MediaQueueJob) => (handlers[work.type] as (work: MediaQueueJob) => Promise<unknown>)(work);
	const settled = async () => new Promise((resolve) => setTimeout(resolve, 0));
	const end = async (name: string, failed?: Error) => {
		ends.get(name)?.(failed);
		await settled();
	};
	return { said, start, end, settled, others, beside };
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
		['a photo that doesn’t tell its size at its start, as the largest', 'process', 'unknown'],
		['a photo whose start can’t be read now, as the largest', 'process', 'unread'],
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
		['process', 'waiting'],
		['process', 'missing'],
		['process', 'tooLong'],
		['process', 'reviewTooLong'],
		['replace', 'settled'],
		['cut', 'uncut'],
	] as const)('lets a job through that has no photo to open (%s of one %s)', async (type, name) => {
		const { said, start, settled } = bench(ONE_GB);
		void start(job('process', 'other'));
		await settled();
		void start(job(type, name));
		await settled();
		expect(said).toEqual(['other', name]);
	});

	it.each(['falselyNamed', 'tooLarge', 'unlike'])(
		'lets a photo that will be refused in by its file alone (%s): it is downloaded and not opened',
		async (name) => {
			const { said, start, settled } = bench(ONE_GB);
			void start(job('process', 'other'));
			await settled();
			void start(job('process', name));
			await settled();
			expect(said).toEqual(['other', name]);
		},
	);

	it('counts a kind that takes more for each pixel by that: of two AVIF of 12 megapixels one waits', async () => {
		const { said, start, settled } = bench(ONE_GB);
		for (const name of ['phone', 'avif', 'avif']) void start(job('process', name));
		await settled();
		expect(said).toEqual(['phone', 'avif']);
	});

	it.each([
		['process', 'stopped'],
		['replace', 'stoppedReplace'],
		['cut', 'stoppedCut'],
	] as const)(
		'gives a photo whose worker stopped once all the room, and no paper beside it (%s)',
		async (type, name) => {
			const { said, start, end, settled, others } = bench(ONE_GB);
			for (const asked of [job('process', 'phone'), job(type, name), job('process', 'phone2')]) {
				void start(asked);
				await settled();
			}
			expect(said).toEqual(['phone']);
			await end('phone');
			expect(said.at(-1)).toBe(name);
			expect(others?.leavesNoRoom()).toBe(true);
			await end(name);
			expect(said.at(-1)).toBe('phone2');
			expect(others?.leavesNoRoom()).toBe(false);
		},
	);

	it('makes a photo that is ready again beside others, however often it was made before', async () => {
		const { said, start, settled } = bench(ONE_GB);
		void start(job('process', 'phone'));
		void start(job('reprocess', 'againReady'));
		await settled();
		expect(said).toEqual(['phone', 'againReady']);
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

	it('lets other work in beside the photos as it fits, and counts it as work', async () => {
		const { said, start, end, settled, others, beside } = bench(ONE_GB);
		let over = (): void => undefined;
		const file = () =>
			beside(30 * MB, async () => {
				said.push('file');
				await new Promise<void>((resolve) => (over = resolve));
				said.push('file over');
				return 'read';
			});
		const first = file();
		await settled();
		expect(others?.atWork()).toBe(true);
		// A photo whose worker stopped once needs all of the room: it waits for the file, and the next file for the photo.
		void start(job('process', 'stopped'));
		// It stands in the line once its record was read.
		await settled();
		const second = file();
		await settled();
		expect(said).toEqual(['file']);
		over();
		expect(await first).toBe('read');
		await settled();
		expect(said).toEqual(['file', 'file over', 'stopped']);
		await end('stopped');
		expect(said.at(-1)).toBe('file');
		over();
		await second;
		expect(others?.atWork()).toBe(false);
	});

	it('lets a file in at once where there is no limit', async () => {
		expect(await bench(null).beside(30 * MB, async () => 'read')).toBe('read');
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
