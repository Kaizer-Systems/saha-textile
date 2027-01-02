import type { MediaAsset, MediaFolder } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { deleteFiles } from '../src/media/delete-files';
import {
	DELETE_TOGETHER,
	type DeleteForeverDeps,
	type FinishDeletionDeps,
	deleteMediaForever,
	finishDeletion,
} from '../src/media/library-use-cases';
import type { FilesToDelete, MediaJob } from '../src/ports/media-job-queue.port';

const TRASHED = '2026-12-20T00:00:00.000Z';
/** Put back, and moved to Trash again. */
const AGAIN = '2026-12-31T00:00:00.000Z';
type Deletion = Extract<MediaJob, { type: 'delete-media' }>;

const photo = (id: string, over: Partial<MediaAsset> = {}) =>
	({
		id,
		kind: 'image',
		slug: id,
		visibility: 'public',
		folderId: null,
		trashedAt: TRASHED,
		originalStorageKey: `media/${id}/original.jpg`,
		derivatives: [
			{ role: 'card', storageKey: `media/${id}/card.webp`, width: 400, height: 533 },
			{ role: 'email', storageKey: `email/${id}/thumb.jpg`, width: 300, height: 400 },
		],
		renditions: [],
		hlsPlaylistKey: null,
		...over,
	}) as unknown as MediaAsset;
const filesOf = (id: string) => [`media/${id}/original.jpg`, `media/${id}/card.webp`];
/** What an earlier version asked the worker for before it removed the records. */
const olderJob = (rows: readonly MediaAsset[], over: Partial<Deletion> = {}): Deletion => ({
	type: 'delete-media',
	photos: rows.map((row) => ({
		id: row.id,
		trashedAt: TRASHED,
		keys: filesOf(row.id),
		urls: [`https://cdn.example/media/${row.id}/card.webp`],
		emailPictures: [{ key: `email/${row.id}/thumb.jpg` } as never],
	})),
	...over,
});

/** The process ended here: nothing after this step ran, and nobody catches anything. */
class Killed extends Error {}
/** Somebody else saved a record this step is about: the database gives the step up, and it runs again from its start. */
class SavedMeanwhile extends Error {}

/**
 * The database, the storage and the queue as they are to a request and to the worker. Every step they take is counted, and
 * the process can be ended before any one of them (`endAt`), or somebody else can save something there (`before`).
 * What is saved in one transaction is there whole or not at all.
 */
function shop(photos: MediaAsset[], folders: MediaFolder[] = []) {
	const records = new Map(photos.map((row) => [row.id, row]));
	const dirs = new Map(folders.map((row) => [row.id, row]));
	const stored = new Set(photos.flatMap((row) => filesOf(row.id)));
	/** Rows of the steps, and the jobs made of them. */
	const waiting = new Map<number, FilesToDelete>();
	const queue: FilesToDelete[] = [];
	/** What uses a photo, by the photo's id. */
	const used = new Map<string, string[]>();
	const stars = new Set(photos.map((row) => row.id));
	const links = new Set(photos.map((row) => row.id));
	const noted = new Set<string>();
	const audit: Array<{ action: string; by?: string | null; files: string[]; folders: string[] }> = [];
	const deletedTwice: string[] = [];
	const purged: string[] = [];
	const readAtOnce: number[] = [];
	const run = { steps: 0, endAt: Number.POSITIVE_INFINITY, before: new Map<number, () => void>() };
	const inside = { now: false, turn: Promise.resolve() as Promise<unknown>, saved: null as (() => void) | null };
	const handOver = (rows: readonly number[]) => {
		for (const at of rows) {
			const job = waiting.get(at);
			if (job) queue.push(job);
			waiting.delete(at);
		}
	};
	const step = async <T>(act: () => T): Promise<T> => {
		await Promise.resolve();
		run.steps += 1;
		if (run.steps >= run.endAt) throw new Killed();
		const other = run.before.get(run.steps);
		if (other && inside.now) {
			inside.saved = other;
			throw new SavedMeanwhile();
		}
		other?.();
		return act();
	};
	/** One after another: of two at the same moment the database lets one finish first. */
	const transaction = async <T>(save: () => Promise<T>): Promise<T> => {
		const maps = [records, dirs, waiting] as Array<Map<string | number, unknown>>;
		const sets = [stars, links, noted];
		const was = { maps: maps.map((map) => [...map]), sets: sets.map((set) => [...set]), lines: audit.length };
		inside.now = true;
		try {
			return await save();
		} catch (error) {
			maps.forEach((map, at) => {
				map.clear();
				for (const [id, row] of was.maps[at] ?? []) map.set(id, row);
			});
			sets.forEach((set, at) => {
				set.clear();
				for (const id of was.sets[at] ?? []) set.add(id);
			});
			audit.length = was.lines;
			if (!(error instanceof SavedMeanwhile)) throw error;
		} finally {
			inside.now = false;
		}
		inside.saved?.();
		return transaction(save);
	};
	const whereUsed = (ids: readonly string[]) => step(() => new Map([...used].filter(([id]) => ids.includes(id))));
	let row = 0;
	const deps = {
		transactions: {
			withTransaction: <T>(save: () => Promise<T>): Promise<T> => {
				const mine = inside.turn.then(() => transaction(save));
				inside.turn = mine.catch(() => undefined);
				return mine;
			},
		},
		folders: {
			findManyByIds: (ids: readonly string[]) => step(() => ids.flatMap((id) => dirs.get(id) ?? [])),
			listSubtree: (id: string) =>
				step(() => [...dirs.values()].filter((row) => row.id === id || row.ancestors.includes(id))),
			hardDelete: (ids: readonly string[]) => step(() => ids.forEach((id) => dirs.delete(id))),
		},
		files: {
			trashedIn: (ids: readonly string[]) =>
				step(() =>
					[...records.values()].flatMap((row) =>
						row.trashedAt && ids.includes(row.folderId ?? '')
							? [{ id: row.id, trashedAt: row.trashedAt }]
							: [],
					),
				),
			whereUsed,
		},
		assets: {
			holdFiles: async () => 'hold_1',
			releaseFiles: async () => undefined,
			whereUsed,
			findManyByIds: (ids: readonly string[]) =>
				step(() => {
					readAtOnce.push(ids.length);
					return ids.flatMap((id) => records.get(id) ?? []);
				}),
			hardDeleteTrashed: (rows: ReadonlyArray<{ id: string; trashedAt: string }>) =>
				step(() =>
					rows.forEach((row) => records.get(row.id)?.trashedAt === row.trashedAt && records.delete(row.id)),
				),
		},
		stars: {
			removeTargets: (_type: string, ids: readonly string[]) => step(() => ids.forEach((id) => stars.delete(id))),
		},
		links: { removeForAssets: (ids: readonly string[]) => step(() => ids.forEach((id) => links.delete(id))) },
		emailPictures: {
			keep: (rows: ReadonlyArray<{ key: string }>) => step(() => rows.forEach((row) => noted.add(row.key))),
			findByKeys: async () => [],
		},
		// Rows of the same step, handed to the queue after it.
		filesGo: {
			deletionsIn: () => {
				const rows: number[] = [];
				return {
					rows,
					queue: {
						enqueue: (job: FilesToDelete) =>
							step(() => {
								rows.push((row += 1));
								waiting.set(row, job);
							}),
					},
				};
			},
			send: (rows: readonly number[]) => step(() => handOver(rows)),
		},
		queue: { enqueue: async () => undefined },
		now: () => new Date(AGAIN),
		publicUrl: (key: string) => `https://cdn.example/${key}`,
		record: (action: string, metadata: Record<string, unknown>, by?: string | null) =>
			step(() => audit.push({ action, by, ...(metadata as { files: string[]; folders: string[] }) })),
		actor: 'adm_1',
		storage: {
			deleteMany: (keys: readonly string[]) =>
				step(() => keys.forEach((key) => stored.delete(key) || deletedTwice.push(key))),
		},
		cdn: { purgeUrls: (urls: readonly string[]) => step(() => void purged.push(...urls)) },
	} as unknown as DeleteForeverDeps & FinishDeletionDeps;
	/** The round hands over the rows a stop left; the worker takes every job, and tries one that ended in the middle again. */
	const work = async () => {
		handOver([...waiting.keys()]);
		for (;;) {
			const [job] = queue;
			if (!job) return;
			await deleteFiles(deps, job);
			queue.shift();
		}
	};
	const press = (ids: readonly string[] = [...records.keys()], folderIds: string[] = []) =>
		deleteMediaForever(deps, { fileIds: ids, folderIds });
	return {
		deps,
		records,
		dirs,
		stored,
		waiting,
		queue,
		used,
		stars,
		links,
		noted,
		audit,
		deletedTwice,
		purged,
		readAtOnce,
		run,
		work,
		press,
	};
}

const some = (count: number, over: Partial<MediaAsset> = {}) =>
	Array.from({ length: count }, (_, at) => photo(`med_${String(at).padStart(4, '0')}`, over));

describe('deleting for good, a hundred photos at a time', () => {
	it('hands the files over in jobs of a hundred photos, and never reads more records at once', async () => {
		const world = shop(some(250));
		expect(await world.press()).toMatchObject({ ok: true, done: 250, inUse: [] });
		expect(world.queue.map((job) => job.keys.length)).toEqual([2 * DELETE_TOGETHER, 2 * DELETE_TOGETHER, 100]);
		expect(world.queue[0]).toMatchObject({
			type: 'delete-objects',
			keys: expect.arrayContaining(filesOf('med_0000')),
			urls: expect.arrayContaining(['https://cdn.example/media/med_0000/card.webp']),
		});
		// An email picture is noted for Clean up, and never among the files that go.
		expect(world.queue.flatMap((job) => job.keys).filter((key) => key.includes('email'))).toEqual([]);
		expect(world.noted).toContain('email/med_0000/thumb.jpg');
		expect(Math.max(...world.readAtOnce)).toBe(DELETE_TOGETHER);
		expect([world.records.size, world.stars.size, world.links.size]).toEqual([0, 0, 0]);
		await world.work();
		expect([world.stored.size, world.purged.length, world.noted.size, world.deletedTwice]).toEqual([
			0,
			250,
			250,
			[],
		]);
		// Each hundred has its line, saved with it.
		expect(world.audit.map((line) => line.files.length)).toEqual([100, 100, 50]);
	});

	it('pressed twice at the same moment, or again before the worker came, deletes each file once', async () => {
		const world = shop(some(230));
		const ids = [...world.records.keys()];
		const both = await Promise.all([world.press(ids), world.press(ids)]);
		await world.press(ids);
		// What has gone by the other press has gone as asked.
		expect(both).toMatchObject([{ done: 230 }, { done: 230 }]);
		expect(world.queue.flatMap((job) => job.keys).sort()).toEqual(ids.flatMap(filesOf).sort());
		await world.work();
		expect([world.records.size, world.stored.size, world.deletedTwice]).toEqual([0, 0, []]);
		expect(world.audit.flatMap((line) => line.files).sort()).toEqual(ids);
	});

	it('stopped before any one of its steps, loses no file: a photo is whole in Trash, or goes with all it has', async () => {
		const all = () => some(150, { folderId: 'fld_a' });
		const folder = { id: 'fld_a', ancestors: [], trashedAt: TRASHED } as unknown as MediaFolder;
		const whole = shop(all(), [folder]);
		await whole.press([], ['fld_a']);
		expect(whole.run.steps).toBeGreaterThan(15);
		for (let endAt = 1; endAt <= whole.run.steps; endAt += 1) {
			const world = shop(all(), [folder]);
			world.run.endAt = endAt;
			await expect(world.press([], ['fld_a'])).rejects.toThrow(Killed);
			world.run.endAt = Number.POSITIVE_INFINITY;
			await world.work();
			const files = [...world.records.keys()].flatMap(filesOf).sort();
			expect([...world.stored].sort(), `stopped before step ${endAt}`).toEqual(files);
			expect([...world.stars].sort()).toEqual([...world.records.keys()].sort());
			expect([...world.links].sort()).toEqual([...world.records.keys()].sort());
			// What went has its email pictures noted for Clean up, and nothing else has.
			expect(world.noted.size).toBe(150 - world.records.size);
			// And it has its line: every photo that went is named once, and the folder when it went.
			const named = () => world.audit.flatMap((line) => line.files).sort();
			expect(named()).toEqual(
				all()
					.map((row) => row.id)
					.filter((id) => !world.records.has(id)),
			);
			expect(world.audit.flatMap((line) => line.folders)).toEqual(world.dirs.size ? [] : ['fld_a']);
			// Pressed again, the rest goes too.
			if (world.dirs.size) await world.press([], ['fld_a']);
			await world.work();
			expect([world.records.size, world.stored.size, world.dirs.size, world.deletedTwice]).toEqual([0, 0, 0, []]);
			expect(named()).toEqual(all().map((row) => row.id));
		}
	});

	it('a worker stopped before any one of its steps does the whole job at its next try', async () => {
		const start = async () => {
			const world = shop(some(3));
			await world.press();
			world.run.steps = 0;
			return world;
		};
		const whole = await start();
		await whole.work();
		expect(whole.run.steps).toBeGreaterThan(2);
		for (let endAt = 1; endAt <= whole.run.steps; endAt += 1) {
			const world = await start();
			world.run.endAt = endAt;
			await expect(world.work()).rejects.toThrow(Killed);
			world.run.endAt = Number.POSITIVE_INFINITY;
			await world.work();
			expect([world.stored.size, world.queue.length]).toEqual([0, 0]);
			expect(world.purged.length).toBeGreaterThan(0);
			expect(world.audit).toHaveLength(1);
		}
	});

	it('keeps a folder that is put back while its files go', async () => {
		const folder = { id: 'fld_a', ancestors: [], trashedAt: TRASHED } as unknown as MediaFolder;
		const world = shop(some(3, { folderId: 'fld_a' }), [folder]);
		const removeRecords = world.deps.assets.hardDeleteTrashed;
		world.deps.assets.hardDeleteTrashed = async (rows) => {
			await removeRecords(rows);
			world.dirs.set('fld_a', { ...folder, trashedAt: null });
		};
		expect(await world.press([], ['fld_a'])).toMatchObject({ ok: true, folders: [] });
		expect([...world.dirs.keys()]).toEqual(['fld_a']);
		expect(world.audit.map((line) => line.folders)).toEqual([[]]);
	});

	it('leaves a photo that something uses by now whole in Trash, with the folders it lies in', async () => {
		const dir = (id: string, ancestors: string[]) =>
			({ id, ancestors, trashedAt: TRASHED }) as unknown as MediaFolder;
		const dirs = [dir('fld_a', []), dir('fld_b', ['fld_a']), dir('fld_c', ['fld_a']), dir('fld_d', [])];
		const world = shop([...some(120, { folderId: 'fld_b' }), photo('med_z', { folderId: 'fld_c' })], dirs);
		world.used.set('med_0007', ['product gallery · Red']);
		const answer = await world.press([], ['fld_a', 'fld_d']);
		expect(answer).toMatchObject({
			ok: true,
			done: 1,
			folders: ['fld_c', 'fld_d'],
			inUse: [{ asset: { id: 'med_0007' }, usedOn: ['product gallery · Red'] }],
		});
		await world.work();
		expect([...world.records.keys()]).toEqual(['med_0007']);
		expect([...world.stored].sort()).toEqual(filesOf('med_0007').sort());
		expect([...world.stars, ...world.links]).toEqual(['med_0007', 'med_0007']);
		expect([...world.dirs.keys()]).toEqual(['fld_a', 'fld_b']);
		expect(world.audit.flatMap((line) => line.files)).not.toContain('med_0007');
		// Once nothing uses it, it goes too.
		world.used.clear();
		expect(await world.press([], ['fld_a'])).toMatchObject({ done: 1, inUse: [] });
		await world.work();
		expect([world.records.size, world.dirs.size, world.stored.size]).toEqual([0, 0, 0]);
	});

	it('keeps the files of a photo that something names between its step and the worker’s turn', async () => {
		const world = shop(some(3));
		await world.press();
		world.used.set('med_0001', ['order line picture · ST-1']);
		await world.work();
		expect([...world.stored].sort()).toEqual(filesOf('med_0001').sort());
	});

	it('leaves a photo that is put back in that moment whole', async () => {
		const steps = shop(some(3));
		await steps.press();
		for (let at = 1; at <= steps.run.steps; at += 1) {
			const world = shop(some(3));
			let back = false;
			world.run.before.set(at, () => {
				const row = world.records.get('med_0001');
				if (!row) return;
				back = true;
				world.records.set('med_0001', { ...row, trashedAt: null });
			});
			const result = await world.press();
			await world.work();
			expect([...world.records.keys()], `put back before step ${at}`).toEqual(
				back && result.ok ? ['med_0001'] : back ? ['med_0000', 'med_0001', 'med_0002'] : [],
			);
			expect([...world.stored].sort()).toEqual([...world.records.keys()].flatMap(filesOf).sort());
			if (result.ok && back) expect(result.files).toEqual(['med_0000', 'med_0002']);
			// Its email pictures are not in Clean up's list, where they could be deleted while it uses them.
			if (back) expect(world.noted).not.toContain('email/med_0001/thumb.jpg');
		}
	});

	it('leaves a photo that was put back and moved to Trash again: that is not the one asked for', async () => {
		const steps = shop(some(3));
		await steps.press();
		for (let at = 1; at <= steps.run.steps; at += 1) {
			const world = shop(some(3));
			let again = false;
			world.run.before.set(at, () => {
				const row = world.records.get('med_0001');
				if (!row) return;
				// The first two steps look at what is asked for; from then on it is another matter.
				again = at > 2;
				world.records.set('med_0001', { ...row, trashedAt: AGAIN });
			});
			await world.press();
			await world.work();
			expect([...world.records.keys()], `moved again before step ${at}`).toEqual(again ? ['med_0001'] : []);
			expect([...world.stored].sort()).toEqual([...world.records.keys()].flatMap(filesOf).sort());
			await world.press();
			await world.work();
			expect([world.records.size, world.stored.size, world.deletedTwice]).toEqual([0, 0, []]);
		}
	});

	it('writes down what has gone when the rest could not go, and nothing when none has', async () => {
		const world = shop(some(150));
		const keep = world.deps.stars.removeTargets;
		let steps = 0;
		world.deps.stars.removeTargets = async (type, ids) => {
			steps += 1;
			if (steps !== 1) throw new Error('no answer');
			await keep(type, ids);
		};
		await expect(world.press()).rejects.toThrow('no answer');
		expect(world.audit).toEqual([
			{ action: 'media.delete_forever', files: some(100).map((row) => row.id), folders: [] },
		]);
		expect(world.records.size).toBe(50);
		await expect(world.press()).rejects.toThrow('no answer');
		expect([world.audit.length, world.records.size, world.queue.length]).toEqual([1, 50, 1]);
	});

	it('asks the worker for nothing when all of a hundred were put back before their turn came', async () => {
		const world = shop(some(101));
		// Steps 1 to 3 look at what is asked for; the last one is put back while the first hundred go.
		world.run.before.set(4, () => {
			const last = world.records.get('med_0100') as MediaAsset;
			world.records.set('med_0100', { ...last, trashedAt: null });
		});
		expect(await world.press()).toMatchObject({ ok: true, done: 100 });
		expect(world.queue).toHaveLength(1);
		await world.work();
		expect([...world.records.keys()]).toEqual(['med_0100']);
		expect([...world.stored].sort()).toEqual(filesOf('med_0100').sort());
	});
});

describe('a job an earlier version left in the queue', () => {
	it('stopped before any one of its steps, does the whole job at its next try, with one line of who asked', async () => {
		const whole = shop(some(3));
		await finishDeletion(whole.deps, olderJob(some(3), { by: 'adm_1' }));
		for (let endAt = 1; endAt <= whole.run.steps; endAt += 1) {
			const world = shop(some(3));
			const job = olderJob(some(3), { by: 'adm_1' });
			world.run.endAt = endAt;
			await expect(finishDeletion(world.deps, job)).rejects.toThrow(Killed);
			world.run.endAt = Number.POSITIVE_INFINITY;
			expect(await finishDeletion(world.deps, job)).toEqual({ photos: 3, files: 6 });
			expect([world.records.size, world.stored.size, world.stars.size, world.links.size]).toEqual([0, 0, 0, 0]);
			expect([world.purged.length > 0, world.noted.size]).toEqual([true, 3]);
			expect(world.audit).toEqual([
				{
					action: 'media.delete_forever',
					by: 'adm_1',
					files: ['med_0000', 'med_0001', 'med_0002'],
					folders: [],
				},
			]);
		}
	});

	it('has its line too when it doesn’t say who asked, as the worker’s own', async () => {
		const world = shop(some(1));
		await finishDeletion(world.deps, olderJob(some(1)));
		expect(world.audit).toEqual([{ action: 'media.delete_forever', by: null, files: ['med_0000'], folders: [] }]);
	});

	it('leaves a photo that was put back, moved to Trash again or used since, and the files something names', async () => {
		const world = shop(some(5));
		const row = (id: string) => world.records.get(id) as MediaAsset;
		world.records.set('med_0001', { ...row('med_0001'), trashedAt: null });
		world.records.set('med_0002', { ...row('med_0002'), trashedAt: AGAIN });
		world.used.set('med_0003', ['product gallery · Red']);
		world.records.delete('med_0004');
		world.used.set('med_0004', ['order line picture · ST-1']);
		expect(await finishDeletion(world.deps, olderJob(some(5)))).toEqual({ photos: 2, files: 2 });
		expect([...world.records.keys()]).toEqual(['med_0001', 'med_0002', 'med_0003']);
		expect([...world.stored].sort()).toEqual(
			some(5)
				.slice(1)
				.flatMap((one) => filesOf(one.id))
				.sort(),
		);
	});

	it('does nothing at the storage or the CDN when every photo of the job is there again', async () => {
		const world = shop(some(1, { trashedAt: null }));
		expect(await finishDeletion(world.deps, olderJob(some(1)))).toEqual({ photos: 0, files: 0 });
		expect([world.stored.size, world.purged]).toEqual([2, []]);
	});
});
