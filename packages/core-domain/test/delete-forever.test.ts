import type { MediaAsset, MediaFolder } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import type { MediaJob } from '../src/ports/media-job-queue.port';
import {
	DELETE_TOGETHER,
	type DeleteForeverDeps,
	type FinishDeletionDeps,
	deleteMediaForever,
	finishDeletion,
} from '../src/media/library-use-cases';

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
	const queue = new Map<string, Deletion>();
	const stars = new Set(photos.map((row) => row.id));
	const links = new Set(photos.map((row) => row.id));
	const noted = new Set<string>();
	const audit: Array<{ action: string; by?: string | null; files: string[]; folders: string[] }> = [];
	const deletedTwice: string[] = [];
	const purged: string[] = [];
	const readAtOnce: number[] = [];
	const run = { steps: 0, endAt: Number.POSITIVE_INFINITY, before: new Map<number, () => void>() };
	const inside = { now: false, turn: Promise.resolve() as Promise<unknown>, saved: null as (() => void) | null };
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
		const maps = [records, dirs] as Array<Map<string, unknown>>;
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
		},
		assets: {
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
		},
		// Like the real queue: the same photos asked for again while they wait are one job.
		queue: {
			enqueue: (job: MediaJob) =>
				step(() => {
					const deletion = job as Deletion;
					queue.set(
						JSON.stringify(deletion.photos.map((row) => [row.id, row.trashedAt, row.keys])),
						deletion,
					);
				}),
		},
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
	/** The worker takes every job there is; one that ends in the middle stays in the queue and is tried again. */
	const work = async () => {
		for (const [name, job] of [...queue]) {
			await finishDeletion(deps, job);
			queue.delete(name);
		}
	};
	const press = (ids: readonly string[] = [...records.keys()], folderIds: string[] = []) =>
		deleteMediaForever(deps, { fileIds: ids, folderIds });
	return {
		deps,
		records,
		dirs,
		stored,
		queue,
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
		expect(await world.press()).toMatchObject({ ok: true, done: 250 });
		const jobs = [...world.queue.values()];
		expect(jobs.map((job) => job.photos.length)).toEqual([DELETE_TOGETHER, DELETE_TOGETHER, 50]);
		expect(jobs[0]?.photos[0]).toMatchObject({
			id: 'med_0000',
			trashedAt: TRASHED,
			keys: filesOf('med_0000'),
			urls: ['https://cdn.example/media/med_0000/card.webp'],
			emailPictures: [{ key: 'email/med_0000/thumb.jpg', assetId: 'med_0000', why: 'deleted', goneBy: 'adm_1' }],
		});
		expect(Math.max(...world.readAtOnce)).toBe(DELETE_TOGETHER);
		expect([world.records.size, world.stars.size, world.links.size]).toEqual([0, 0, 0]);
		await world.work();
		expect([world.stored.size, world.purged.length, world.noted.size, world.deletedTwice]).toEqual([
			0,
			250,
			250,
			[],
		]);
		// Each hundred has its line, saved with it; the worker found nothing left to remove and wrote none.
		expect(world.audit.map((line) => line.files.length)).toEqual([100, 100, 50]);
	});

	it('pressed twice at the same moment, or again before the worker came, deletes each file once', async () => {
		const world = shop(some(230));
		const ids = [...world.records.keys()];
		await Promise.all([world.press(ids), world.press(ids)]);
		await world.press(ids);
		expect([...world.queue.values()].map((job) => job.photos.length)).toEqual([100, 100, 30]);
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
			// The request ended right after its job was in the queue: the records are the worker's to remove.
			world.run.endAt = 5;
			await expect(world.press()).rejects.toThrow(Killed);
			expect([world.queue.size, world.records.size]).toEqual([1, 3]);
			world.run.steps = 0;
			world.run.endAt = Number.POSITIVE_INFINITY;
			return world;
		};
		const whole = await start();
		await whole.work();
		for (let endAt = 1; endAt <= whole.run.steps; endAt += 1) {
			const world = await start();
			world.run.endAt = endAt;
			await expect(world.work()).rejects.toThrow(Killed);
			world.run.endAt = Number.POSITIVE_INFINITY;
			await world.work();
			expect([world.records.size, world.stored.size, world.stars.size, world.links.size]).toEqual([0, 0, 0, 0]);
			expect(world.purged.length).toBeGreaterThan(0);
			expect(world.noted.size).toBe(3);
			// The line the request could not write names who pressed, whatever the worker stopped at.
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

	it('a job from before it said who asked has its line too, as the worker’s own', async () => {
		const world = shop(some(1));
		const keys = filesOf('med_0000');
		const old = { id: 'med_0000', trashedAt: TRASHED, keys, urls: [], emailPictures: [] };
		await finishDeletion(world.deps, { type: 'delete-media', photos: [old] });
		expect(world.audit).toEqual([{ action: 'media.delete_forever', by: null, files: ['med_0000'], folders: [] }]);
	});

	it('leaves a photo that is put back in that moment whole, in the request and in the worker', async () => {
		const steps = shop(some(3));
		await steps.press();
		await steps.work();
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

	it('the worker, too, leaves it, until it is asked for itself', async () => {
		const world = shop(some(3));
		// The request ended with its job in the queue and the records still there.
		world.run.endAt = 5;
		await expect(world.press()).rejects.toThrow(Killed);
		world.run.endAt = Number.POSITIVE_INFINITY;
		const row = world.records.get('med_0001') as MediaAsset;
		// Put back, given a new original, moved to Trash and deleted for good, all before the worker came.
		world.records.set('med_0001', { ...row, trashedAt: AGAIN, originalStorageKey: 'media/med_0001/new.jpg' });
		world.stored.delete('media/med_0001/original.jpg');
		world.stored.add('media/med_0001/new.jpg');
		const [first] = [...world.queue.values()];
		await finishDeletion(world.deps, first as Deletion);
		expect([...world.records.keys()]).toEqual(['med_0001']);
		expect([...world.stored].sort()).toEqual(['media/med_0001/card.webp', 'media/med_0001/new.jpg']);
		await world.press();
		expect(world.queue.size).toBe(2);
		await world.work();
		expect([world.records.size, world.stored.size]).toEqual([0, 0]);
	});

	it('writes down what has gone when the rest could not go, and nothing when none has', async () => {
		const world = shop(some(150));
		const enqueue = world.deps.queue.enqueue;
		let jobs = 0;
		world.deps.queue.enqueue = async (job) => {
			jobs += 1;
			if (jobs !== 1) throw new Error('Redis is away');
			await enqueue(job);
		};
		await expect(world.press()).rejects.toThrow('Redis is away');
		expect(world.audit).toEqual([
			{ action: 'media.delete_forever', files: some(100).map((row) => row.id), folders: [] },
		]);
		expect(world.records.size).toBe(50);
		await expect(world.press()).rejects.toThrow('Redis is away');
		expect(world.audit).toHaveLength(1);
		expect(world.records.size).toBe(50);
	});

	it('asks the worker for nothing when all of a hundred were put back before their turn came', async () => {
		const world = shop(some(101));
		// Steps 1 to 3 look at what is asked for; the last one is put back while the first hundred go.
		world.run.before.set(5, () => {
			const last = world.records.get('med_0100') as MediaAsset;
			world.records.set('med_0100', { ...last, trashedAt: null });
		});
		expect(await world.press()).toMatchObject({ ok: true, done: 100 });
		expect([...world.queue.values()].map((job) => job.photos.length)).toEqual([100]);
		await world.work();
		expect([...world.records.keys()]).toEqual(['med_0100']);
		expect([...world.stored].sort()).toEqual(filesOf('med_0100').sort());
	});

	it('does nothing at the storage or the CDN when every photo of the job is there again', async () => {
		const world = shop(some(1, { trashedAt: null }));
		const job: Deletion = {
			type: 'delete-media',
			photos: [
				{
					id: 'med_0000',
					trashedAt: TRASHED,
					keys: filesOf('med_0000'),
					urls: ['https://cdn.example/x'],
					emailPictures: [],
				},
			],
		};
		expect(await finishDeletion(world.deps, job)).toEqual({ photos: 0, files: 0 });
		expect([world.stored.size, world.purged]).toEqual([2, []]);
	});
});
