import type { FileImport } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { FileImportDesk, FileImportEngine, hasWork, importPartBytes, type ImportRefusedError } from '../src/index';
import { chance, inBytes, madeFile, readLetters, type MadeFile } from './file-import-made-files';
import { EndedHere, Hands, MadeDatabase, madeKind, MadeStorage } from './file-import-store';

type Moment = ConstructorParameters<typeof Hands>[1];

/** A database, a storage and the people and workers on them. */
function made(over: { asksForColumns?: boolean; most?: number | null; mostBytes?: number; pieceBytes?: number } = {}) {
	const storage = new MadeStorage();
	storage.pieceBytes = over.pieceBytes ?? 16;
	const database = new MadeDatabase(storage);
	database.asksForColumns = over.asksForColumns ?? false;
	const faults: unknown[] = [];
	let ids = 0;

	/** One worker, or one request: each has hands of its own. */
	const worker = (moment?: Moment, kindOver: Parameters<typeof madeKind>[1] = {}, most = over.most) => {
		const hands = new Hands(database, moment);
		const kind = madeKind(hands, { asksForColumns: over.asksForColumns ?? false, ...kindOver });
		const now = () => database.now;
		const engine = new FileImportEngine({
			imports: hands.imports,
			rows: hands.rows,
			files: storage,
			transactions: hands,
			database: { room: async () => database.disk },
			works: [kind],
			read: readLetters,
			now,
			rest: async (ms) => {
				database.now = new Date(database.now.getTime() + ms);
			},
			onFault: (error) => faults.push(error),
			// Null: as many as it takes by itself.
			...(most === null ? {} : { most: most ?? 3 }),
			...(over.mostBytes ? { mostBytes: over.mostBytes } : {}),
		});
		const desk = new FileImportDesk({
			imports: hands.imports,
			rows: hands.rows,
			files: storage,
			transactions: hands,
			countings: [kind],
			kinds: [kind],
			now,
			newId: () => `n${(ids += 1)}`,
		});
		return { hands, kind, engine, desk };
	};
	type Worker = ReturnType<typeof worker>;

	const find = (id: string) => database.imports().find((file) => file.id === id) as FileImport;
	/** When the answer that stands on a row was given: what somebody who looks at it now has seen. */
	const saidAt = (id: string, row: number) => database.rowsOf(id).find((one) => one.row === row)?.answer?.at ?? null;
	const later = (ms: number) => {
		database.now = new Date(database.now.getTime() + ms);
	};

	/** A file somebody has brought: every part of it has arrived. */
	const brought = async (file: MadeFile, { desk }: Worker, placeId = 'shop', sameness = 'same') => {
		const asked = { kind: 'parcels' as const, placeId, name: 'list.csv', bytes: file.bytes.byteLength };
		const begun = await desk.start({ ...asked, sameness, by: 'adm_1' });
		database.truth.set(begun.id, file);
		const upload = storage.uploads.get(String(begun.file.uploadId));
		const half = Math.ceil(file.bytes.byteLength / 2);
		upload?.parts.push(file.bytes.slice(0, half), file.bytes.slice(half));
		await desk.fileFinished(begun.id);
		return begun.id;
	};

	/**
	 * What people and the jobs do until nothing is left to do: the worker's rounds, the columns, an answer to each row that
	 * needs one, "Bring in", the last step. Whoever takes over in the middle does the same.
	 */
	const goOn = async (id: string, { engine, desk, hands }: Worker, until?: FileImport['state']) => {
		for (let turn = 0; turn < 300; turn += 1) {
			const file = find(id);
			if (file.state === until) return file;
			if (file.waiting) later(61_000);
			if (hasWork(file)) await engine.round(() => find(id).state === until);
			else if (file.state === 'columns') await desk.pickColumns(id, { name: 0, amount: 1 });
			else if (file.state === 'placing' && file.open) {
				const row = database.rowsOf(id).find(({ needs, answer }) => needs && !answer);
				const unreadable = row?.values.amount === null;
				await desk.answer(
					id,
					row?.row ?? 0,
					asFirst(unreadable ? { leaveOut: true } : { name: 'Gopal' }),
					null,
				);
			} else if (file.state === 'placing') await desk.bringIn(id, file.choices, null);
			else if (file.state === 'last_step') {
				for (const one of await hands.imports.atLastStep(database.now.toISOString())) await desk.lastStep(one);
			} else return file;
		}
		throw new Error(`It never ended: ${find(id).state}`);
	};
	return { storage, database, faults, worker, find, saidAt, later, brought, goOn };
}

/** An answer by somebody who saw none on that row. */
const asFirst = (says: Record<string, unknown>) => ({ says, expectedUpdatedAt: null });

/** What the readers are to see of a file once it counts: told by whoever made it, with the answers `goOn` gives. */
const shown = (file: MadeFile) =>
	file.rows
		.flatMap(({ cells }) => (cells ? [cells] : []))
		.map(({ name, paise }, at) => {
			if (paise === null) return { row: at + 1, name: '', amount: '0' };
			return { row: at + 1, name: name.startsWith('Ask') ? 'Gopal' : name, amount: String(paise) };
		});
const seen = (database: MadeDatabase) => database.seen().map(({ row, name, amount }) => ({ row, name, amount }));
/** A file whose every amount is unreadable is refused as a whole; those below have at least one that isn't. */
const good = (start: number, count: number) => {
	for (let at = start; ; at += 1_000) {
		const file = madeFile(at, count);
		if (file.rows.some(({ cells }) => cells && cells.paise !== null)) return file;
	}
};
const code = (refused: Promise<unknown>) =>
	refused.then(
		() => 'done',
		(error: ImportRefusedError) => error.code,
	);

describe('bringing in a file', () => {
	it('ends with every row written once, however the batches and the pieces are cut', async () => {
		for (let start = 1; start <= 60; start += 1) {
			const file = good(start, 1 + (start % 23));
			const ends = [];
			for (const [most, pieceBytes, mostBytes] of [
				[1, 7],
				[2, 64],
				[3, 1],
				[7, 16],
				[1000, 4096],
				[1000, 64, 1],
				[1000, 16, 40],
			]) {
				const world = made({ most, pieceBytes, mostBytes });
				const worker = world.worker();
				const id = await world.brought(file, worker);
				const end = await world.goOn(id, worker);
				expect(world.database.broken, `start ${start}, batches of ${most} and ${mostBytes}`).toEqual([]);
				expect(end).toMatchObject({ state: 'brought_in', tidied: true, open: 0, trouble: null });
				expect(seen(world.database)).toEqual(shown(file));
				expect(world.storage.open).toBe(0);
				expect(world.faults).toEqual([]);
				ends.push({ sums: end.sums, rows: end.rows, marks: end.marks, found: end.found });
			}
			expect(new Set(ends.map((end) => JSON.stringify(end))).size).toBe(1);
		}
	}, 60_000);

	it('brings a file in and takes it back with the batches it chooses by itself', async () => {
		const world = made({ most: null, pieceBytes: 1_000 });
		const worker = world.worker();
		const file = good(79, 900);
		const id = await world.brought(file, worker);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', rows: shown(file).length });
		expect(seen(world.database)).toEqual(shown(file));
		await worker.desk.undo(id, null);
		await world.goOn(id, worker);
		expect(seen(world.database)).toEqual([]);
		expect(world.database.writtenOf(id)).toEqual([]);
		expect(world.database.broken).toEqual([]);
	});

	it('holds no more of the waiting rows at once than of the file, however large they are', async () => {
		const file = good(71, 40);
		const largest = Math.max(...file.rows.map(({ to }, at) => to - (file.rows[at - 1]?.to ?? file.heading)));
		const mostBytes = 50;
		const world = made({ most: 1000, mostBytes });
		const worker = world.worker();
		const atOnce: number[] = [];
		const { range } = worker.hands.rows;
		Object.assign(worker.hands.rows, {
			range: async (...asked: Parameters<typeof range>) => {
				const rows = await range(...asked);
				atOnce.push(rows.reduce((sum, { from, to }) => sum + to - from, 0));
				return rows;
			},
		});
		expect((await world.goOn(await world.brought(file, worker), worker)).state).toBe('brought_in');
		expect(seen(world.database)).toEqual(shown(file));
		expect(atOnce.length).toBeGreaterThan(10);
		expect(Math.max(...atOnce)).toBeLessThan(mostBytes + largest);
	});

	it('asks which heading holds what where the kind needs it, and reads the start of the file once', async () => {
		const world = made({ asksForColumns: true });
		const worker = world.worker();
		const file = good(5, 12);
		const id = await world.brought(file, worker);
		expect(world.find(id)).toMatchObject({ state: 'columns', head: null });
		await worker.engine.round(() => false);
		expect(world.find(id)).toMatchObject({ state: 'columns', head: { heading: ['Name', 'Amount'] } });
		const calls = world.storage.calls.length;
		expect(await worker.engine.round(() => false)).toBe(0);
		expect(world.storage.calls.length).toBe(calls);
		expect(await code(worker.desk.pickColumns(id, { name: 0 }))).toBe('import_columns_needed');
		expect(await code(worker.desk.pickColumns(id, { name: 0, amount: 2 }))).toBe('import_columns_needed');
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(seen(world.database)).toEqual(shown(file));
		expect(world.database.broken).toEqual([]);
	});

	it('goes on from the record alone wherever a worker ended, before or after any write', async () => {
		const file = good(11, 14);
		const whole = made();
		const first = whole.worker();
		await whole.goOn(await whole.brought(file, first), first);
		const writes = first.hands.writes;
		expect(writes).toBeGreaterThan(30);
		for (let write = 1; write <= writes; write += 1)
			for (const when of ['before', 'after'] as const) {
				const world = made();
				const ending = world.worker((at, moment, hands) => {
					if (at === write && moment === when) hands.ended = true;
				});
				const place = `write ${write}, ${when}`;
				const begun = world.brought(file, ending).then((id) => world.goOn(id, ending));
				await expect(begun, place).rejects.toThrow(EndedHere);
				// Another one goes on, as the person and the jobs would: the same file again where it hadn't all arrived.
				const other = world.worker();
				const [standing] = world.database.imports();
				const arrived = standing && standing.state !== 'arriving';
				const id = arrived ? standing.id : await world.brought(file, other);
				await world.goOn(id, other);
				expect(world.database.broken, place).toEqual([]);
				expect(world.find(id), place).toMatchObject({ state: 'brought_in', tidied: true });
				expect(seen(world.database), place).toEqual(shown(file));
				expect(world.database.imports(), place).toHaveLength(1);
				expect(world.storage.open, place).toBe(0);
			}
	}, 60_000);

	it('writes nothing for a worker that slept while another did the work', async () => {
		const file = good(21, 12);
		const whole = made();
		const first = whole.worker();
		await whole.goOn(await whole.brought(file, first), first);
		for (let write = 1; write <= first.hands.writes; write += 1) {
			const world = made();
			const other = world.worker(undefined, {}, 2);
			const sleeping = world.worker(async (at, when) => {
				if (at !== write || when !== 'before') return;
				const [standing] = world.database.imports();
				if (standing && standing.state !== 'arriving') await world.goOn(standing.id, other);
			});
			const id = await world.brought(file, sleeping);
			await world.goOn(id, sleeping).catch((error: unknown) => {
				// A person who pressed at that moment is told that it has moved on.
				expect((error as ImportRefusedError).name).toBe('ImportRefusedError');
			});
			await world.goOn(id, other);
			const place = `write ${write}`;
			// It finds out before it writes a row, not by rows that stand there already.
			expect(world.faults, place).toEqual([]);
			expect(world.database.all('place|'), place).toEqual([]);
			expect(world.database.broken, place).toEqual([]);
			expect(world.find(id).state, place).toBe('brought_in');
			expect(seen(world.database), place).toEqual(shown(file));
			expect(world.storage.open, place).toBe(0);
		}
	}, 60_000);

	it('leaves no place for its rows behind when it was overtaken in the first batch, whatever became of the import', async () => {
		const meanwhile: Record<string, (world: ReturnType<typeof made>, id: string) => Promise<unknown>> = {
			'given up, and not taken away yet': (world, id) => world.worker().desk.giveUp(id),
			'not known any more': async (world, id) => world.database.tamper(`import|${id}`, undefined),
			'brought in, and then the storage is away': async (world, id) => {
				await world.goOn(id, world.worker());
				world.storage.away = () => true;
			},
			'at its second batch': (world, id) => world.worker().engine.round(() => world.find(id).at.row > 1),
		};
		for (const [what, happens] of Object.entries(meanwhile)) {
			const world = made();
			let slept = false;
			const sleeping = world.worker(async (_write, when) => {
				const [file] = world.database.imports();
				// Right before it makes the place for the rows.
				if (slept || when !== 'before' || file?.state !== 'reading' || !file.head) return;
				slept = true;
				await happens(world, file.id);
			});
			const id = await world.brought(good(22, 12), sleeping);
			await sleeping.engine.round(() => slept);
			expect([slept, world.faults], what).toEqual([true, []]);
			const open = world.find(id)?.state === 'reading';
			expect(world.database.all('place|'), what).toHaveLength(open ? 1 : 0);
			expect(open, what).toBe(what === 'at its second batch');
			expect(world.database.broken, what).toEqual([]);
		}
	});

	it('leaves nothing but its record when it is given up, at whatever moment', async () => {
		const file = good(31, 12);
		const whole = made();
		const first = whole.worker();
		await whole.goOn(await whole.brought(file, first), first);
		for (let write = 2; write <= first.hands.writes; write += 1) {
			const world = made();
			const person = world.worker();
			let gave = '';
			const working = world.worker(async (at, when) => {
				const [standing] = world.database.imports();
				if (at === write && when === 'before' && standing) gave = await code(person.desk.giveUp(standing.id));
			});
			const id = await world.brought(file, working).catch(() => world.database.imports()[0]?.id as string);
			await world.goOn(id, working).catch((error: unknown) => {
				expect((error as ImportRefusedError).name).toBe('ImportRefusedError');
			});
			await world.goOn(id, person);
			const place = `write ${write}`;
			expect(world.database.broken, place).toEqual([]);
			// The first write is the record itself, and the second ends that step: before them there is nothing to give up.
			if (!gave) expect([write, world.find(id).state]).toEqual([2, 'brought_in']);
			else if (gave === 'done') {
				expect(world.find(id), place).toMatchObject({ state: 'given_up', tidied: true });
				expect(world.database.all('written|'), place).toEqual([]);
				expect(world.database.all('row|'), place).toEqual([]);
				expect(world.storage.files.size + world.storage.uploads.size, place).toBe(0);
			} else {
				// Too late: all of it counted already.
				expect(gave, place).toBe('import_not_now');
				expect(seen(world.database), place).toEqual(shown(file));
			}
		}
	}, 60_000);

	it('waits while the storage is away, at each of its calls, and goes on by itself', async () => {
		const file = good(41, 12);
		const whole = made();
		const first = whole.worker();
		const begunId = await whole.brought(file, first);
		const before = whole.storage.calls.length;
		await whole.goOn(begunId, first);
		for (let call = before + 1; call <= whole.storage.calls.length; call += 1) {
			const world = made();
			const worker = world.worker();
			const id = await world.brought(file, worker);
			world.storage.away = (at) => at === call;
			await worker.engine.round(() => false);
			await world.goOn(id, worker);
			expect(world.database.broken, `call ${call}`).toEqual([]);
			expect(world.find(id), `call ${call}`).toMatchObject({ state: 'brought_in', tidied: true, waiting: null });
			expect(seen(world.database), `call ${call}`).toEqual(shown(file));
			expect(world.faults, `call ${call}`).toEqual([]);
		}
	}, 60_000);

	it('never takes a line that broke off for the end of the file', async () => {
		const file = good(42, 12);
		for (const asksForColumns of [false, true])
			for (let cut = 0; cut < file.bytes.byteLength; cut += 16) {
				const world = made({ asksForColumns });
				const worker = world.worker();
				const id = await world.brought(file, worker);
				world.storage.cutAfter = cut;
				await worker.engine.round(() => false);
				expect(world.find(id), `cut at ${cut}`).toMatchObject({ head: null, waiting: { for: 'storage' } });
				// The same once the heading is known, among the rows: each time it gets a little further, or not at all.
				world.storage.cutAfter = null;
				world.later(61_000);
				let looks = 0;
				await worker.engine.round(() => (looks += 1) > 1);
				if (asksForColumns) await worker.desk.pickColumns(id, { name: 0, amount: 1 });
				world.storage.cutAfter = cut;
				for (let round = 0; round < 5; round += 1) {
					await worker.engine.round(() => false);
					world.later(61_000);
				}
				world.storage.cutAfter = null;
				await world.goOn(id, worker);
				expect(seen(world.database), `cut at ${cut}`).toEqual(shown(file));
				expect(world.database.broken, `cut at ${cut}`).toEqual([]);
			}
	});

	it('says since when it waits for the storage, and looks again at longer and longer intervals', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(3, 9), worker);
		const since = world.database.now.toISOString();
		world.storage.away = () => true;
		const waits = [];
		for (let round = 1; round <= 7; round += 1) {
			await worker.engine.round(() => false);
			const { waiting, state } = world.find(id);
			expect(waiting).toMatchObject({ for: 'storage', since, times: round });
			expect(state).toBe('reading');
			waits.push(new Date(String(waiting?.again)).getTime() - world.database.now.getTime());
			// Before that moment nobody looks.
			expect(await worker.engine.round(() => false)).toBe(0);
			world.later(waits.at(-1) ?? 0);
		}
		expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
		world.storage.away = () => false;
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
	});

	it('waits for room on the database’s disk, says how much is missing, and goes on when there is some', async () => {
		const world = made();
		const worker = world.worker();
		const gb = 1024 ** 3;
		world.database.disk = { totalBytes: 30 * gb, usedBytes: 26 * gb };
		const id = await world.brought(good(3, 9), worker);
		await worker.engine.round(() => false);
		const { waiting, at } = world.find(id);
		expect(waiting?.for).toBe('room');
		expect(waiting?.missingBytes).toBeGreaterThan(gb);
		expect(at.row).toBe(1);
		world.database.disk = { totalBytes: 30 * gb, usedBytes: 20 * gb };
		world.later(5_000);
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(world.database.broken).toEqual([]);
	});

	it('finds the row that ends it each time, in a bounded number of tries, and names it', async () => {
		const file = good(51, 20);
		const bad = 9;
		for (const what of ['look up', 'write'])
			for (const dies of [false, true]) {
				const world = made({ most: 7 });
				const fails = (rows: readonly number[], doing: string) => {
					if (doing === what && rows.includes(bad)) throw new EndedHere();
				};
				const first = world.worker();
				const id = await world.brought(file, first);
				await world.goOn(id, first, 'matching');
				let rounds = 0;
				for (; rounds < 30 && !['stopped', 'brought_in'].includes(world.find(id).state); rounds += 1) {
					const hands: { ended: boolean }[] = [];
					const worker = world.worker(undefined, {
						failsAt: (rows, doing) => {
							// A worker that runs out of memory there can't even say so.
							if (dies && doing === what && rows.includes(bad)) for (const one of hands) one.ended = true;
							fails(rows, doing);
						},
					});
					hands.push(worker.hands);
					await world.goOn(id, worker, 'stopped').catch((error: unknown) => {
						expect(error).toBeInstanceOf(EndedHere);
					});
				}
				const number = world.database.rowsOf(id)[bad - 1]?.number;
				expect(world.find(id)).toMatchObject({ state: 'stopped', trouble: { code: 'row_fails', number } });
				expect(rounds).toBeLessThanOrEqual(13);
				expect(world.database.broken).toEqual([]);
				expect(seen(world.database)).toEqual([]);
			}
	});

	it('names the row also where reading it fails, and forgets a try that went well', async () => {
		const file = good(52, 12);
		const world = made({ most: 4 });
		let failures = 2;
		const worker = world.worker(undefined, {
			failsAt: (rows, doing) => {
				if (doing === 'read' && Number(rows[0]) > 1 && failures > 0) {
					failures -= 1;
					throw new Error('once in a while');
				}
			},
		});
		const id = await world.brought(file, worker);
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(world.faults).toHaveLength(2);

		const other = made({ most: 1 });
		const failing = other.worker(undefined, {
			failsAt: (rows, doing) => {
				if (doing === 'read' && rows[0] === 5) throw new Error('always');
			},
		});
		const stopped = await other.goOn(await other.brought(file, failing), failing);
		const number = (good(52, 12).rows.filter(({ cells }) => cells)[4] as { line: number }).line;
		expect(stopped).toMatchObject({ state: 'stopped', trouble: { code: 'row_fails' } });
		expect(stopped.trouble?.number).toBeLessThanOrEqual(number);
		// The first time in a round that had done other rows, then twice three rounds that began with it.
		expect(other.faults).toHaveLength(7);
	});

	it('shows its marked rows also once it counts, as they were, and none of them after an undo', async () => {
		const world = made({ most: 2 });
		const worker = world.worker();
		const file = good(73, 40);
		const id = await world.brought(file, worker);
		const page = { page: 1, pageSize: 50 };
		const { listed } = await world.goOn(id, worker, 'last_step');
		const before = await worker.hands.rows.listed(id, page);
		expect(before).toHaveLength(listed);
		expect(before.length).toBeGreaterThan(6);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', tidied: true, listed });
		expect(world.database.rowsOf(id)).toEqual([]);
		expect(await worker.hands.rows.listed(id, page)).toEqual(before);
		await worker.desk.undo(id, null);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'undone', tidied: true, listed: 0 });
		expect(await worker.hands.rows.listed(id, page)).toEqual([]);
		expect(world.database.broken).toEqual([]);
	});

	it('waits with an import of a kind it doesn’t know, as an older worker beside a newer API does', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(80, 9), worker);
		const known = await world.goOn(id, worker, 'last_step');
		world.database.tamper(`import|${id}`, { ...known, kind: 'of tomorrow' });
		await expect(worker.desk.lastStep(world.find(id))).rejects.toThrow('of tomorrow counts here');
		world.database.tamper(`import|${id}`, { ...known, kind: 'of tomorrow', state: 'placing' });
		await expect(worker.desk.bringIn(id, known.choices, null)).rejects.toThrow('of tomorrow is known here');
		world.database.tamper(`import|${id}`, { ...known, kind: 'of tomorrow', state: 'bringing' });
		await worker.engine.round(() => false);
		expect(String(world.faults[0])).toContain('of tomorrow is known here');
		expect(world.find(id)).toMatchObject({ state: 'bringing', waiting: { for: 'again', times: 1 } });
		// The worker that knows it goes on where it stands.
		world.database.tamper(`import|${id}`, { ...world.find(id), kind: 'parcels', state: 'removing' });
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'given_up', tidied: true });
	});

	it('ends its round when the database fails just as it stops a file, and stops it in the next', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(83, 9), worker);
		await world.goOn(id, worker, 'matching');
		world.database.tamper(`import|${id}`, { ...world.find(id), rows: null });
		const { change } = worker.hands.imports;
		let away = true;
		vi.spyOn(worker.hands.imports, 'change').mockImplementation(async (at, from, to, context) => {
			if (to.state === 'stopped' && away) throw new Error('the database was away');
			return change(at, from, to, context);
		});
		await expect(worker.engine.round(() => false)).rejects.toThrow('the database was away');
		expect(world.find(id).state).toBe('matching');
		away = false;
		// Its record doesn't say how many rows there are: as with rows that are missing, nothing is written.
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'stopped', trouble: { code: 'rows_missing' } });
		expect(world.storage.open).toBe(0);
	});

	it('takes turns with the other imports, batch by batch', async () => {
		const world = made({ most: 2 });
		const worker = world.worker();
		const files = [good(61, 20), good(62, 20), good(63, 6)];
		const ids = [];
		for (const [at, file] of files.entries()) ids.push(await world.brought(file, worker, `place ${at}`));
		world.database.moves.length = 0;
		// Each look at the clock is a moment later, as it is in truth.
		const tick = setTick(world);
		await worker.engine.round(() => false);
		tick.stop();
		const order = world.database.moves.filter(({ state }) => state === 'reading').map(({ id }) => id);
		const firstSix = order.slice(0, 12);
		for (const id of ids) expect(firstSix.filter((one) => one === id).length).toBeGreaterThanOrEqual(3);
		for (const id of ids) await world.goOn(id, worker);
		expect(ids.map((id) => world.find(id).state)).toEqual(['brought_in', 'brought_in', 'brought_in']);
		expect(world.database.broken).toEqual([]);
	});

	it('ends its round when it is told to, with nothing open and nothing lost', async () => {
		const world = made({ most: 2 });
		const worker = world.worker();
		const file = good(71, 20);
		const id = await world.brought(file, worker);
		for (let round = 0; round < 200 && hasWork(world.find(id)); round += 1) {
			let looks = 0;
			await worker.engine.round(() => (looks += 1) > 2);
			expect(world.storage.open).toBe(0);
		}
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(seen(world.database)).toEqual(shown(file));
		expect(world.database.broken).toEqual([]);
	});
});

/** Lets the made clock go a millisecond further at each look. */
function setTick(world: ReturnType<typeof made>) {
	let now = world.database.now.getTime();
	Object.defineProperty(world.database, 'now', { configurable: true, get: () => new Date((now += 1)) });
	return {
		stop: () =>
			Object.defineProperty(world.database, 'now', {
				configurable: true,
				writable: true,
				value: new Date(now),
			}),
	};
}

describe('a file that can’t be brought in as it is', () => {
	const stopped = async (file: MadeFile, over: Parameters<typeof made>[0] = {}) => {
		const world = made(over);
		const worker = world.worker();
		const id = await world.brought(file, worker);
		return { world, id, end: await world.goOn(id, worker), worker };
	};
	const fileOf = (text: string): MadeFile => ({
		bytes: new TextEncoder().encode(text),
		heading: new TextEncoder().encode(`${text.split('\n')[0]}\n`).byteLength,
		rows: [],
		open: false,
	});

	/** A file as it is when its sending or its making ended after so many of its bytes. */
	const cutAt = (file: MadeFile, bytes: number): MadeFile => ({ ...file, bytes: file.bytes.slice(0, bytes) });
	/** What stands behind its last whole row: has it all its cells, or does it end with the line of a cell over two lines? */
	const restOf = (file: MadeFile, from: number) => {
		const rest = new TextDecoder().decode(file.bytes.slice(from));
		if (/^(?:"(?:[^"]|"")*"|[^",\n]*),[^,\n]*$/.test(rest)) return 'every cell';
		return rest.endsWith('\n') ? 'a line within quotes' : 'a part';
	};

	it('never takes the rest of a broken off file for a whole row', async () => {
		const ends = { whole: 0, marked: 0, asked: 0, refused: 0 };
		for (const start of [1, 2, 3, 4, 5, 6]) {
			const file = good(start, 7);
			for (let bytes = file.heading; bytes <= file.bytes.byteLength; bytes += 1) {
				const world = made();
				const worker = world.worker();
				const id = await world.brought(cutAt(file, bytes), worker);
				world.database.truth.delete(id);
				await world.goOn(id, worker, 'placing');
				const place = `file ${start} cut at ${bytes}`;
				const end = world.find(id);
				// A file with an LF after a CR is whole without it.
				const ended = file.rows.filter(({ to }, at) => {
					const open = file.open && at === file.rows.length - 1;
					return to <= bytes || (!open && to === bytes + 1 && file.bytes[bytes - 1] === 0x0d);
				});
				const whole = ended.filter((row) => row.cells).length;
				const from = ended.at(-1)?.to ?? file.heading;
				const last = file.open && ended.length === file.rows.length;
				if (from >= bytes && !last) {
					ends.whole += 1;
					expect(end.marks.last_row_open, place).toBeUndefined();
					expect(end.rows ?? 0, place).toBe(whole);
				} else if (last || restOf(cutAt(file, bytes), from) === 'every cell') {
					ends.marked += 1;
					expect(end.marks.last_row_open, place).toBe(1);
					expect(end.rows, place).toBe(whole + (last ? 0 : 1));
					expect(world.database.rowsOf(id).at(-1)?.marks.at(-1), place).toMatchObject({ stops: false });
				} else if (restOf(cutAt(file, bytes), from) === 'a line within quotes') {
					// As a stray quote in the last line looks as well: the row waits for a person's answer.
					ends.asked += 1;
					expect(end.rows, place).toBe(whole + 1);
					expect(world.database.rowsOf(id).at(-1), place).toMatchObject({
						needs: true,
						marks: [{ code: 'quote_open', stops: true }],
					});
				} else {
					ends.refused += 1;
					expect(end, place).toMatchObject({ state: 'stopped', trouble: { code: 'file_breaks_off' } });
					expect(seen(world.database)).toEqual([]);
				}
			}
		}
		const { asked, ...others } = ends;
		expect(asked).toBeGreaterThan(1);
		for (const often of Object.values(others)) expect(often).toBeGreaterThan(20);
	}, 60_000);

	it('takes blank cells without a line end for a row somebody has to look at, and spaces alone for none', async () => {
		const world = made();
		const worker = world.worker();
		const file = { ...fileOf('Name,Amount\nAnu,5.00\n,'), open: true };
		const id = await world.brought(file, worker);
		world.database.truth.delete(id);
		await world.goOn(id, worker, 'placing');
		expect(world.find(id)).toMatchObject({ rows: 2, open: 1, marks: { last_row_open: 1, amount_unreadable: 1 } });
		const spaces = await stopped(fileOf('Name,Amount\nAnu,5.00\n  '));
		expect(spaces.end).toMatchObject({ state: 'brought_in', rows: 1, marks: {}, sums: { blank: '1' } });
	});

	it('marks what is odd in a row whatever its kind, and stops where its cells can’t be told apart', async () => {
		const rows = [
			'12" wide,5.00,x',
			'"Anu,5.00,x\nRam 12",6.00,y',
			'Ni\uFFFDla,7.00,x',
			'Ge\u0007eta,8.00',
			'Nila,1,250.00,x',
			'"two\tlines\nhere",9.00,\u0001',
			'Gita,1,000.00,x',
		];
		const file = fileOf(`Name,Amount,Note\n${rows.join('\n')}`);
		const marksOf = async (asksForColumns: boolean) => {
			const world = made({ asksForColumns });
			const worker = world.worker();
			const id = await world.brought(file, worker);
			world.database.truth.delete(id);
			await world.goOn(id, worker, 'placing');
			const marks = world.database.rowsOf(id).map((row) => row.marks);
			const needs = world.database.rowsOf(id).map((row) => row.needs);
			return { marks, needs, end: await world.goOn(id, worker), faults: world.faults };
		};
		const mark = (code: string, said: string, as: string | null, stops = false) => ({
			code,
			said,
			made: as,
			stops,
		});
		const expected = [
			[mark('stray_quote', '12" wide,5.00,x', null)],
			[mark('perhaps_several', '"Anu,5.00,x\nRam 12",6.00,y', null)],
			[mark('letters_damaged', 'Ni\uFFFDla', 'Ni\uFFFDla')],
			// It has no note, and nearly every other row has one.
			[mark('cells_fewer', 'Ge\u0007eta,8.00', null), mark('letters_damaged', 'Ge\u0007eta', 'Ge\u0007eta')],
			[mark('cells_differ', 'Nila,1,250.00,x', null, true)],
			[],
			// It has all its cells, so it isn't the place where the file breaks off; but it may be cut.
			[mark('cells_differ', 'Gita,1,000.00,x', null, true), mark('last_row_open', 'Gita,1,000.00,x', null)],
		];
		// Only the cells its kind reads are looked at: the note isn't one of them.
		const picked = await marksOf(true);
		expect(picked.marks).toEqual(expected);
		expect(picked.needs).toEqual([false, false, false, false, true, false, true]);
		expect(picked.end).toMatchObject({
			state: 'brought_in',
			rows: 7,
			sums: { amount: '3500' },
			marks: {
				stray_quote: 1,
				perhaps_several: 1,
				cells_fewer: 1,
				letters_damaged: 2,
				cells_differ: 2,
				last_row_open: 1,
			},
		});
		expect(picked.faults).toEqual([]);
		// A kind that asks for no columns reads them all.
		const all = await marksOf(false);
		expect(all.marks[5]).toEqual([mark('letters_damaged', '\u0001', '\u0001')]);
		expect(all.marks.filter((_, at) => at !== 5)).toEqual(expected.filter((_, at) => at !== 5));
		// Columns behind the last cell of a row are empty ones.
		const short = made({ asksForColumns: true });
		const worker = short.worker();
		const id = await short.brought(fileOf('Name,Amount\nAnu,5.00\nGita\n'), worker);
		short.database.truth.delete(id);
		await short.goOn(id, worker, 'placing');
		expect(short.database.rowsOf(id).map(({ marks }) => marks.map(({ code: what }) => what))).toEqual([
			[],
			// Every other row has an amount.
			['amount_unreadable', 'cells_fewer'],
		]);
	});

	it('takes no row in under the wrong headings where a cell was left out of its middle', async () => {
		const world = made({ asksForColumns: true });
		const worker = world.worker();
		const rows = [
			'Anu,5.00,0.90,late',
			'Ram,6.00,1.08,',
			'Ila,7.00,1.26',
			'8.00,1.44,late',
			'Gita,9.00',
			'Mou,10.00,1.80,',
		];
		const id = await world.brought(fileOf(`Name,Amount,Tax,Note\n${rows.join('\n')}\n`), worker);
		world.database.truth.delete(id);
		const placing = await world.goOn(id, worker, 'placing');
		// 8.00 stands under "Name", so 1.44 is no amount of it. In the row after it every cell fits, but the tax is missing.
		expect(
			world.database.rowsOf(id).map(({ marks, needs }) => [marks.map(({ code: what }) => what), needs]),
		).toEqual([
			[[], false],
			[[], false],
			[[], false],
			[['cells_differ'], true],
			[['cells_fewer'], false],
			[[], false],
		]);
		expect(placing).toMatchObject({
			head: { sorts: [['words'], ['amount'], ['amount'], ['words']], filled: [0, 1, 2] },
			sums: { amount: '3700' },
			open: 1,
		});
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', rows: 6 });
		expect(world.faults).toEqual([]);
	});

	it('stops at a start that isn’t a list, at a list without rows, and where its kind finds the whole wrong', async () => {
		for (const asksForColumns of [false, true]) {
			const { end } = await stopped(fileOf('%PDF-1.7\n'), { asksForColumns });
			expect(end).toMatchObject({ state: 'stopped', trouble: { code: 'file_is_pdf', number: null } });
		}
		const none = await stopped({
			...fileOf('Name,Amount\n\n'),
			rows: [{ line: 2, lines: 1, to: 13, cells: null }],
		});
		expect(none.end).toMatchObject({ state: 'stopped', rows: 0, trouble: { code: 'file_without_rows' } });
		const bad = await stopped({
			...fileOf('Name,Amount\nAnu,ten\n'),
			rows: [{ line: 2, lines: 1, to: 20, cells: { name: 'Anu', paise: null } }],
		});
		expect(bad.end).toMatchObject({ state: 'stopped', rows: 1, trouble: { code: 'no_amounts' } });
		expect(bad.world.database.broken).toEqual([]);
	});

	it('stops when its record names no file, before its heading is read and after', async () => {
		for (const headed of [false, true]) {
			const world = made();
			const worker = world.worker();
			const id = await world.brought(good(84, 9), worker);
			if (headed) await worker.engine.round(() => world.find(id).at.row > 3);
			const stands = world.find(id);
			expect([stands.state, stands.head !== null]).toEqual(['reading', headed]);
			world.database.tamper(`import|${id}`, { ...stands, file: { ...stands.file, key: null } });
			expect(await world.goOn(id, worker)).toMatchObject({ state: 'stopped', trouble: { code: 'file_changed' } });
		}
	});

	it('stops when the file is another one than it began with, or is gone', async () => {
		for (const gone of [true, false])
			for (const until of ['reading', 'checking'] as const) {
				const world = made();
				const worker = world.worker();
				const id = await world.brought(good(7, 12), worker);
				await world.goOn(id, worker, until);
				const key = String(world.find(id).file.key);
				if (gone) world.storage.files.delete(key);
				else world.storage.put(key, [world.storage.files.get(key)?.bytes as Uint8Array]);
				expect(await world.goOn(id, worker)).toMatchObject({
					state: 'stopped',
					trouble: { code: 'file_changed' },
				});
				expect(seen(world.database)).toEqual([]);
			}
	});
});

describe('the check before anything counts', () => {
	/** Up to the check, then something is changed by another way, and the check has to find it. */
	const tampered = async (change: (world: ReturnType<typeof made>, id: string) => void, most = 3) => {
		const world = made({ most });
		const worker = world.worker();
		const id = await world.brought(good(81, 16), worker);
		await world.goOn(id, worker, 'checking');
		world.database.broken.length = 0;
		change(world, id);
		const end = await world.goOn(id, worker);
		expect(seen(world.database)).toEqual([]);
		expect(end.state).toBe('stopped');
		return end.trouble;
	};
	const key = (kind: string, id: string, row: number) => `${kind}|${id}|${String(row).padStart(9, '0')}`;

	it('finds a written row that is lost, doubled, changed or too many', async () => {
		expect(await tampered((world, id) => world.database.tamper(key('written', id, 5), undefined))).toMatchObject({
			code: 'check_differs',
			details: { what: 'row' },
		});
		expect(
			await tampered((world, id) => {
				const [thing] = world.database.writtenOf(id);
				world.database.tamper(key('written', id, 1), { ...thing, amount: '1' });
			}),
		).toMatchObject({ details: { what: 'row' } });
		// A row nobody asked for stands behind the last one: only the ends show it.
		expect(
			await tampered((world, id) =>
				world.database.tamper(key('written', id, 99), { importId: id, row: 99, name: '', amount: '0' }),
			),
		).toMatchObject({ details: { what: 'written' }, number: null });
		// Twice the same row, under another key.
		expect(
			await tampered((world, id) =>
				world.database.tamper(key('written', id, 98), { ...world.database.writtenOf(id)[2], amount: '0' }),
			),
		).toMatchObject({ details: { what: 'row' } });
	});

	it('finds a waiting row that is lost or changed, and sums, marks or rows that don’t agree', async () => {
		const change =
			(row: number, over: object, as = row) =>
			(world: ReturnType<typeof made>, id: string) =>
				world.database.tamper(key('row', id, as), { ...world.database.rowsOf(id)[row - 1], ...over });
		const record = (over: (file: FileImport) => object) => (world: ReturnType<typeof made>, id: string) =>
			world.database.tamper(`import|${id}`, { ...world.find(id), ...over(world.find(id)) });
		const what = async (found: ReturnType<typeof tampered>) => (await found)?.details.what;
		expect(await what(tampered((world, id) => world.database.tamper(key('row', id, 4), undefined)))).toBe('row');
		expect(await what(tampered(change(4, { values: { name: 'Else', amount: '1' } })))).toBe('row');
		expect(await what(tampered(change(4, { needs: true, answer: null })))).toBe('kept');
		expect(await what(tampered((world, id) => change(1, { row: 99 }, 99)(world, id)))).toBe('kept');
		expect(await what(tampered(change(3, { sums: { amount: '1', lines: '1', print: '1' } })))).toBe('row');
		expect(await what(tampered(record(({ rows }) => ({ rows: Number(rows) + 1 }))))).toBe('rows');
		expect(await what(tampered(record(({ sums }) => ({ sums: { ...sums, amount: '5' } }))))).toBe('sums');
		expect(await what(tampered(record(({ sums }) => ({ sums: { ...sums, more: '5' } }))))).toBe('sums');
		expect(await what(tampered(record(({ marks }) => ({ marks: { ...marks, more: 1 } }))))).toBe('sums');
		expect(await what(tampered(record(({ found }) => ({ found: { ...found, more: 1 } }))))).toBe('sums');
		expect(await what(tampered(change(2, { found: [{ code: 'x', said: '', made: null, stops: false }] })))).toBe(
			'sums',
		);
		expect(await what(tampered(record(({ head }) => ({ head: { ...head, line: 5 } }))))).toBe('lines');
	});

	it('finds rows that would come in with another sum than the one shown before "Bring in"', async () => {
		const end = async (change: (world: ReturnType<typeof made>, id: string) => void) => {
			const world = made();
			const worker = world.worker();
			const id = await world.brought(good(81, 16), worker);
			// Everything is answered and "Bring in" is pressed; nothing is written yet.
			await world.goOn(id, worker, 'bringing');
			change(world, id);
			const { state, trouble } = await world.goOn(id, worker);
			expect(seen(world.database)).toEqual([]);
			return [state, trouble?.code, trouble?.details.what, trouble?.number];
		};
		// Only the record says another sum: what is written agrees with its rows in every batch.
		const differs = ['stopped', 'check_differs', 'sums', null];
		expect(
			await end((world, id) =>
				world.database.tamper(`import|${id}`, { ...world.find(id), answered: { amount: '1' } }),
			),
		).toEqual(differs);
		// Only a row has another answer: it is written as it says, and each batch agrees again.
		expect(
			await end((world, id) => {
				const row = world.database.rowsOf(id).find(({ values }) => values.amount !== null);
				const answer = { says: { amount: '12345' }, by: null, at: '2027-01-02T04:00:00.000Z' };
				world.database.tamper(key('row', id, row?.row ?? 0), { ...row, answer });
			}),
		).toEqual(differs);
	});

	it('finds written rows that the database adds up to something else, though each reads as it should', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(81, 16), worker);
		const { writtenTotals } = worker.kind;
		const answers: ((stand: Awaited<ReturnType<typeof writtenTotals>>) => object)[] = [
			({ rows }) => ({ rows: rows + 1 }),
			({ sums }) => ({ sums: { amount: String(BigInt(sums.amount ?? 0) + 1n) } }),
		];
		for (const answer of answers) {
			const at = await world.goOn(id, worker, 'checking');
			worker.kind.writtenTotals = async (...asked) => {
				const stand = await writtenTotals(...asked);
				return { ...stand, ...answer(stand) };
			};
			expect(await world.goOn(id, worker)).toMatchObject({
				state: 'stopped',
				trouble: {
					code: 'check_differs',
					details: { what: 'written' },
					number: world.database.rowsOf(id)[0]?.number,
				},
			});
			expect(seen(world.database)).toEqual([]);
			world.database.tamper(`import|${id}`, at);
		}
	});

	it('names no row where the one it fails at is missing', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(85, 9), worker);
		const stands = await world.goOn(id, worker, 'matching');
		world.database.tamper(key('row', id, 1), undefined);
		world.database.tamper(`import|${id}`, { ...stands, begun: 99 });
		expect((await world.goOn(id, worker)).trouble).toEqual({ code: 'row_fails', number: null, details: {} });
	});

	it('stops before anything is written where waiting rows are missing, as after an older backup was put back', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(82, 16), worker);
		await world.goOn(id, worker, 'matching');
		for (const { row } of world.database.rowsOf(id).slice(5)) world.database.tamper(key('row', id, row), undefined);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'stopped', trouble: { code: 'rows_missing' } });
	});
});

describe('what people do with an import', () => {
	it('counts a press once, whoever presses twice or at the same moment', async () => {
		const world = made();
		const [one, other] = [world.worker(), world.worker()];
		const file = good(91, 12);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null, sameness: 'same' };
		const both = [one, other].map(({ desk }) => desk.start({ ...asked, bytes: file.bytes.byteLength }));
		const [first, second] = await Promise.all(both);
		expect(first?.id).toBe(second?.id);
		expect(first?.file.uploadId).toBe(second?.file.uploadId);
		expect(world.storage.uploads.size).toBe(1);
		const id = first?.id as string;
		world.database.truth.set(id, file);
		expect(await code(one.desk.fileFinished(id))).toBe('import_file_incomplete');
		world.storage.uploads.get(String(first?.file.uploadId))?.parts.push(file.bytes);
		const ended = await Promise.all([one.desk.fileFinished(id), other.desk.fileFinished(id)]);
		expect(ended.map(({ state }) => state)).toEqual(['reading', 'reading']);
		expect(await code(one.desk.fileFinished(id))).toBe('done');

		await world.goOn(id, one, 'placing');
		const needing = world.database.rowsOf(id).filter(({ needs }) => needs);
		expect(await code(one.desk.bringIn(id, world.find(id).choices, null))).toBe('import_rows_open');
		expect(needing.length).toBeGreaterThan(1);
		const [row] = needing;
		// The same said twice at once, and once more after its answer got lost, is one answer.
		const out = asFirst({ leaveOut: true });
		const said = [one, other].map(({ desk }) => desk.answer(id, row?.row ?? 0, out, null));
		expect((await Promise.all(said)).map(({ choices }) => choices)).toEqual([1, 1]);
		expect(await one.desk.answer(id, row?.row ?? 0, out, null)).toEqual(world.find(id));
		expect(world.find(id)).toMatchObject({ open: needing.length - 1, choices: 1 });
		for (const more of needing.slice(1)) await one.desk.answer(id, more.row, out, null);
		const { choices } = world.find(id);
		expect(await code(one.desk.bringIn(id, choices - 1, null))).toBe('import_changed');
		const brought = await Promise.all([
			one.desk.bringIn(id, choices, 'adm_1'),
			other.desk.bringIn(id, choices, 'adm_2'),
		]);
		expect(brought.map(({ state, run }) => [state, run])).toEqual([
			['bringing', world.find(id).run],
			['bringing', world.find(id).run],
		]);
		// Whoever pressed first is the one the edit log names, and the second press doesn't change that.
		const { broughtInBy } = world.find(id);
		expect(['adm_1', 'adm_2']).toContain(broughtInBy);
		await one.desk.bringIn(id, choices, 'adm_3');
		expect(world.find(id)).toMatchObject({ startedBy: null, broughtInBy });
		await world.goOn(id, one, 'last_step');
		const at = world.find(id);
		const steps = await Promise.all([one.desk.lastStep(at), other.desk.lastStep(at)]);
		expect(steps.filter(Boolean)).toHaveLength(1);
		expect(world.find(id).state).toBe('brought_in');
		const undone = await Promise.all([one.desk.undo(id, 'adm_1'), other.desk.undo(id, 'adm_1')]);
		expect(undone).toMatchObject([{ state: 'undone' }, { state: 'undone' }]);
		expect(seen(world.database)).toEqual([]);
		// What nobody sees any more goes as well, batch by batch.
		expect(world.database.writtenOf(id).length).toBeGreaterThan(3);
		expect(await world.goOn(id, one)).toMatchObject({ state: 'undone', tidied: true, written: false });
		expect(world.database.writtenOf(id)).toEqual([]);
		expect(world.database.broken).toEqual([]);
	});

	it('answers by how it stands when somebody else finished the upload or gave it up meanwhile, and leaves no file', async () => {
		const file = good(97, 12);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', bytes: file.bytes.byteLength };
		const own = { ...asked, sameness: 'same', by: 'adm_1' };
		const met = { finished: 0, given_up: 0 };
		for (const does of ['finished', 'given_up'] as const)
			for (let at = 1; ; at += 1) {
				const world = made();
				const [one, other] = [world.worker(), world.worker()];
				const place = `${does} at call ${at}`;
				const { id, file: begun } = await one.desk.start(own);
				world.database.truth.set(id, file);
				world.storage.uploads.get(String(begun.uploadId))?.parts.push(file.bytes);
				let call = 0;
				let was = false;
				world.storage.beside = async () => {
					call += 1;
					if (call !== at || was) return;
					was = true;
					if (does === 'finished') await other.desk.fileFinished(id);
					else {
						await other.desk.giveUp(id);
						await world.goOn(id, other);
					}
				};
				const answer = await one.desk.fileFinished(id);
				if (!was) break;
				met[does] += 1;
				expect(answer.state, place).toBe(does === 'finished' ? 'reading' : 'given_up');
				const end = await world.goOn(id, one);
				expect(end, place).toMatchObject({
					state: does === 'finished' ? 'brought_in' : 'given_up',
					tidied: true,
				});
				expect(world.storage.files.size + world.storage.uploads.size, place).toBe(0);
				expect(world.database.broken, place).toEqual([]);
			}
		expect(met).toEqual({ finished: 4, given_up: 4 });

		// Given up while its upload was being begun, by somebody who saw it in the list already.
		const world = made();
		const [one, other] = [world.worker(), world.worker()];
		world.storage.beside = async () => {
			const id = String(world.database.imports()[0]?.id);
			await other.desk.giveUp(id);
			await world.goOn(id, other);
		};
		expect(await one.desk.start(own)).toMatchObject({ state: 'given_up', tidied: true });
		expect(world.storage.uploads.size).toBe(0);
	});

	it('takes away an upload whose id nobody kept', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(98, 12), worker);
		// Whoever began it ended before the id was written down.
		world.storage.uploads.set('up_lost', { key: String(world.find(id).file.key), parts: [] });
		world.storage.uploads.set('up_other', { key: 'imports/another/file', parts: [] });
		await world.goOn(id, worker);
		expect([...world.storage.uploads.keys()]).toEqual(['up_other']);
	});

	it('takes a correction of a row that is only marked, and brings in what was typed', async () => {
		const world = made();
		const worker = world.worker();
		const { desk } = worker;
		const id = await world.brought(good(94, 40), worker);
		await world.goOn(id, worker, 'placing');
		const { open, choices } = world.find(id);
		const marked = world.database.rowsOf(id).find(({ needs, found }) => !needs && found.length);
		const row = marked?.row ?? 0;
		// It needed none, so as many as before still do; but what "Bring in" is pressed for has changed.
		const rani = await desk.answer(id, row, asFirst({ name: 'Rani' }), 'adm_1');
		expect(rani).toMatchObject({ open, choices: choices + 1 });
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in' });
		expect(seen(world.database).filter(({ name }) => name === 'Rani')).toHaveLength(1);
		expect(world.database.broken).toEqual([]);
	});

	it('says what comes in, whatever is answered, changed and typed again as the file has it', async () => {
		const world = made();
		const worker = world.worker();
		const heading = 'Name,Amount\n';
		const cells = [
			{ name: 'Rina', paise: 25_000n, said: '250.00' },
			{ name: 'New Lata', paise: 12_050n, said: '120.50' },
			{ name: 'Ask Mita', paise: 4_000n, said: '40.00' },
			{ name: 'Gopal', paise: null, said: 'x' },
		];
		const lines = cells.map(({ name, said }) => `${name},${said}\n`);
		const file: MadeFile = {
			bytes: inBytes(heading + lines.join(''), 'utf-8'),
			heading: heading.length,
			rows: cells.map(({ name, paise }, at) => ({
				line: at + 2,
				lines: 1,
				to: heading.length + lines.slice(0, at + 1).join('').length,
				cells: { name, paise },
			})),
			open: false,
		};
		const id = await world.brought(file, worker);
		// 250 + 120.50 + 40, and nothing for the amount that can't be read.
		expect(await world.goOn(id, worker, 'placing')).toMatchObject({
			sums: { amount: '41050' },
			answered: {},
			open: 2,
		});
		const comesIn = async (row: number, says: Record<string, unknown>) => {
			const given = { says, expectedUpdatedAt: world.saidAt(id, row) };
			const { answered, sums, open } = await worker.desk.answer(id, row, given, 'adm_1');
			return [Number(answered.amount), Number(sums.amount) + Number(answered.amount), open];
		};
		expect(await comesIn(4, { amount: '9950' })).toEqual([9_950, 51_000, 1]);
		expect(await comesIn(4, { amount: '10000' })).toEqual([10_000, 51_050, 1]);
		expect(await comesIn(4, { amount: '-500' })).toEqual([-500, 40_550, 1]);
		// What is typed again as the file has it changes nothing any more.
		expect(await comesIn(4, { amount: '0' })).toEqual([0, 41_050, 1]);
		expect(await comesIn(2, { amount: '12000' })).toEqual([-50, 41_000, 1]);
		expect(await comesIn(2, { leaveOut: true })).toEqual([-12_050, 29_000, 1]);
		expect(await comesIn(2, { amount: '12050' })).toEqual([0, 41_050, 1]);
		expect(await comesIn(3, { leaveOut: true })).toEqual([-4_000, 37_050, 0]);
		expect(await comesIn(4, { amount: '8950' })).toEqual([4_950, 46_000, 0]);
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(seen(world.database).map(({ amount }) => amount)).toEqual(['25000', '12050', '0', '8950']);
		expect(world.database.broken).toEqual([]);
	});

	it('never writes an answer over one that somebody gave after the person looked', async () => {
		const world = made();
		const [rani, mita] = [world.worker().desk, world.worker().desk];
		const worker = world.worker();
		const id = await world.brought(good(94, 40), worker);
		await world.goOn(id, worker, 'placing');
		const row = world.database.rowsOf(id).find(({ needs }) => needs)?.row ?? 0;
		const stands = () => world.database.rowsOf(id).find((one) => one.row === row)?.answer;
		// Both looked before anybody had answered.
		await rani.answer(id, row, asFirst({ amount: '9950' }), 'adm_rani');
		const ranis = stands();
		const file = world.find(id);
		expect(await code(mita.answer(id, row, asFirst({ amount: '100' }), 'adm_mita'))).toBe('import_changed');
		expect([stands(), world.find(id)]).toEqual([ranis, file]);
		// Whoever says the same is right, and it stays the answer of whoever said it first.
		expect(await mita.answer(id, row, asFirst({ amount: '9950' }), 'adm_mita')).toEqual(file);
		expect(stands()).toEqual(ranis);
		// Mita looks again, and may change it. The clock stands still here, and yet no two answers look alike.
		await mita.answer(id, row, { says: { amount: '100' }, expectedUpdatedAt: ranis?.at ?? null }, 'adm_mita');
		expect(stands()).toMatchObject({ says: { amount: '100' }, by: 'adm_mita' });
		const again = { says: { amount: '9950' }, expectedUpdatedAt: ranis?.at ?? null };
		const late = { says: { leaveOut: true }, expectedUpdatedAt: ranis?.at ?? null };
		for (const given of [again, late, asFirst({ leaveOut: true })])
			expect(await code(rani.answer(id, row, given, 'adm_rani'))).toBe('import_changed');
		expect(stands()).toMatchObject({ says: { amount: '100' }, by: 'adm_mita' });
		expect(world.find(id).choices).toBe(file.choices + 1);
		expect(world.database.broken).toEqual([]);
	});

	it('brings in the very sum it showed, over many files and answers in any order, also of two people at once', async () => {
		for (let start = 200; start < 260; start += 1) {
			const world = made();
			const [one, other] = [world.worker(), world.worker()];
			const id = await world.brought(good(start, 6 + (start % 17)), one);
			await world.goOn(id, one, 'placing');
			const marked = (await one.hands.rows.listed(id, { page: 1, pageSize: 100 })).map(({ row }) => row);
			const below = chance(start);
			const says = () =>
				[{ leaveOut: true }, { name: 'Rani' }, { amount: String(below(90_000) - 30_000) }][below(3)] ?? {};
			/** Every moment at which somebody may have looked at a row, the newest last. */
			const looks = new Map(marked.map((row) => [row, [null] as (string | null)[]]));
			for (let turn = 0; turn < 3 * marked.length; turn += 1) {
				const row = marked[below(marked.length)] ?? 0;
				const seenAt = looks.get(row) ?? [];
				// Of two at one moment one is told that somebody else was first, unless both say the same.
				const both = [one, other].slice(below(2)).map(({ desk }) => {
					const given = { says: says(), expectedUpdatedAt: world.saidAt(id, row) };
					return desk.answer(id, row, given, null);
				});
				const ends = await Promise.allSettled(both);
				expect(ends.some(({ status }) => status === 'fulfilled')).toBe(true);
				if (world.saidAt(id, row) !== seenAt.at(-1)) seenAt.push(world.saidAt(id, row));
				// Whoever looked before that writes over nothing, and is told so.
				const [stood, old] = [world.find(id), seenAt[below(seenAt.length)] ?? null];
				const late = { says: { name: `Late ${turn}` }, expectedUpdatedAt: old };
				if (old === seenAt.at(-1)) continue;
				expect(await code(other.desk.answer(id, row, late, null))).toBe('import_changed');
				expect(world.find(id)).toEqual(stood);
			}
			// Whoever answers the rest: the sum is the one shown when "Bring in" is pressed.
			const ready = await world.goOn(id, one, 'bringing');
			const shownThen = BigInt(ready.sums.amount ?? 0) + BigInt(ready.answered.amount ?? 0);
			const comesIn = world.database
				.rowsOf(id)
				.reduce((sum, row) => sum + (one.kind.comesIn(row).amount ?? 0n), 0n);
			expect(shownThen).toBe(comesIn);
			expect((await world.goOn(id, one)).state).toBe('brought_in');
			expect(seen(world.database).reduce((sum, { amount }) => sum + BigInt(amount), 0n)).toBe(shownThen);
			expect(world.database.broken).toEqual([]);
		}
	});

	it('refuses what can’t be done now, and a row or an import there isn’t', async () => {
		const world = made();
		const worker = world.worker();
		const { desk } = worker;
		for (const press of [
			desk.giveUp('imp_none'),
			desk.undo('imp_none', null),
			desk.answer('imp_none', 1, asFirst({}), null),
			desk.uploadParts('imp_none', [1]),
		])
			expect(await code(press)).toBe('import_not_found');
		const id = await world.brought(good(92, 12), worker);
		expect(await code(desk.undo(id, null))).toBe('import_not_now');
		expect(await code(desk.bringIn(id, 0, null))).toBe('import_not_now');
		expect(await code(desk.answer(id, 1, asFirst({}), null))).toBe('import_not_now');
		expect(await code(desk.uploadParts(id, [1]))).toBe('import_not_now');
		await world.goOn(id, worker, 'placing');
		const fine = world.database
			.rowsOf(id)
			.find(({ needs, marks, found }) => !needs && !marks.length && !found.length);
		expect(await code(desk.answer(id, fine?.row ?? 0, asFirst({}), null))).toBe('import_answer_unfit');
		const out = asFirst({ leaveOut: true });
		expect(await code(desk.answer(id, fine?.row ?? 0, out, null))).toBe('import_row_not_asked');
		expect(await code(desk.answer(id, 999, out, null))).toBe('import_row_not_asked');
	});

	it('goes on with the same file, and refuses another one until the first has ended', async () => {
		const world = made();
		const worker = world.worker();
		const { desk } = worker;
		const file = good(93, 12);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null };
		const own = { ...asked, sameness: 'same', bytes: file.bytes.byteLength };
		const id = await world.brought(file, worker);
		expect((await desk.start(own)).id).toBe(id);
		expect(await code(desk.start({ ...own, sameness: 'another' }))).toBe('import_under_way');
		expect(await code(desk.start({ ...own, bytes: 5 }))).toBe('import_under_way');
		// Another place has its own.
		expect((await desk.start({ ...own, placeId: 'another shop' })).id).not.toBe(id);
		await world.goOn(id, worker);
		const again = await desk.start(own);
		expect(again.id).not.toBe(id);
		expect(await code(desk.giveUp(again.id))).toBe('done');
		expect(await code(desk.giveUp(again.id))).toBe('done');
	});

	it('is answered by what somebody else did at the same moment: the same file, or the stopped one given up', async () => {
		const world = made();
		const [one, other] = [world.worker(), world.worker()];
		const file = good(86, 9);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null };
		const own = { ...asked, sameness: 'same', bytes: file.bytes.byteLength };
		const { underWay } = one.hands.imports;
		/** After the first look, and before anything is written, the other one does this. */
		const meanwhile = (act: () => Promise<unknown>) =>
			vi.spyOn(one.hands.imports, 'underWay').mockImplementationOnce(async (kind, placeId) => {
				const standing = await underWay(kind, placeId);
				await act();
				return standing;
			});
		meanwhile(() => other.desk.start(own));
		const { id, file: begun } = await one.desk.start(own);
		expect(world.database.imports().map((found) => found.id)).toEqual([id]);
		expect([...world.storage.uploads.keys()]).toEqual([begun.uploadId]);
		world.database.truth.set(id, file);
		await one.desk.giveUp(id);
		meanwhile(() => other.desk.start({ ...own, sameness: 'another' }));
		expect(await code(one.desk.start(own))).toBe('import_under_way');
		const [stopped] = world.database.imports().filter(({ state }) => state === 'arriving');
		world.database.tamper(`import|${stopped?.id}`, { ...stopped, state: 'stopped' });
		meanwhile(() => other.desk.giveUp(String(stopped?.id)));
		expect(await code(one.desk.start(own))).toBe('import_changed');
		expect((await one.desk.start(own)).state).toBe('arriving');
	});

	it('begins the upload later when the storage was away at first, and gives it up after a day without one', async () => {
		const world = made();
		const { desk } = world.worker();
		const file = good(87, 9);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null, sameness: 'same' };
		const own = { ...asked, bytes: file.bytes.byteLength };
		world.storage.away = () => true;
		await expect(desk.start(own)).rejects.toThrow('the storage does not answer');
		const [begun] = world.database.imports();
		const id = String(begun?.id);
		expect(begun).toMatchObject({ state: 'arriving', file: { uploadId: null } });
		expect(await code(desk.fileFinished(id))).toBe('import_file_incomplete');
		world.later(24 * 3_600_000 - 1);
		expect(await desk.giveUpForgotten(world.find(id))).toBe(false);
		world.later(1);
		expect(await desk.giveUpForgotten(world.find(id))).toBe(true);
		world.storage.away = () => false;
		const next = await desk.start(own);
		expect(next.id).not.toBe(id);
		expect(next.file.uploadId).not.toBeNull();
	});

	it('takes another file in the place of one that stopped', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(94, 12), worker);
		world.storage.files.clear();
		await world.goOn(id, worker);
		const file = good(95, 9);
		const next = await world.brought(file, worker, 'shop', 'another');
		expect(next).not.toBe(id);
		expect(world.find(id).state).toBe('removing');
		await world.goOn(next, worker);
		expect(world.find(id)).toMatchObject({ state: 'given_up', tidied: true });
		expect(seen(world.database)).toEqual(shown(file));
		expect(world.database.broken).toEqual([]);
	});

	it('lets a person choose again after a refused last step, with their answers kept, or try it again', async () => {
		const world = made();
		const worker = world.worker();
		const file = good(96, 14);
		const id = await world.brought(file, worker);
		worker.kind.refuse = { code: 'period_locked', number: null, details: { month: '2026-11' } };
		const refused = await world.goOn(id, worker);
		expect(refused).toMatchObject({ state: 'needs_you', trouble: { code: 'period_locked' } });
		expect(seen(world.database)).toEqual([]);
		expect((await worker.desk.bringIn(id, refused.choices, null)).state).toBe('last_step');
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'needs_you', trouble: { code: 'period_locked' } });
		expect(await worker.desk.chooseAgain(id)).toMatchObject({ state: 'matching', written: true, trouble: null });
		const placing = await world.goOn(id, worker, 'placing');
		expect(placing).toMatchObject({ written: false, open: 0, choices: refused.choices });
		expect(world.database.writtenOf(id)).toEqual([]);
		worker.kind.refuse = null;
		expect((await world.goOn(id, worker)).state).toBe('brought_in');
		expect(seen(world.database)).toEqual(shown(file));
		worker.kind.refuse = { code: 'already_used', number: 2, details: {} };
		expect(await worker.desk.undo(id, null)).toEqual(worker.kind.refuse);
		expect(seen(world.database)).toEqual(shown(file));
		expect(world.database.broken).toEqual([]);
	});

	it('looks its rows up again when what they were matched against has changed since', async () => {
		const world = made();
		const worker = world.worker();
		const file = good(98, 11);
		const id = await world.brought(file, worker);
		expect(await world.goOn(id, worker, 'last_step')).toMatchObject({ basis: 'of today' });
		worker.kind.names = 'of tomorrow';
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'needs_you', trouble: { code: 'names_changed' } });
		expect(seen(world.database)).toEqual([]);
		// Pressing "Try again" doesn't help, choosing again does.
		await worker.desk.bringIn(id, world.find(id).choices, null);
		expect((await world.goOn(id, worker)).trouble?.code).toBe('names_changed');
		await worker.desk.chooseAgain(id);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', basis: 'of tomorrow' });
		expect(seen(world.database)).toEqual(shown(file));
		expect(world.database.broken).toEqual([]);
	});

	it('takes away what it wrote when it is undone long after its file is gone', async () => {
		const world = made();
		const worker = world.worker();
		const id = await world.brought(good(99, 13), worker);
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', tidied: true });
		expect(world.database.keptOf(id).length).toBeGreaterThan(0);
		expect(await worker.desk.undo(id, null)).toMatchObject({ state: 'undone', tidied: false });
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'undone', tidied: true });
		expect(world.database.writtenOf(id)).toEqual([]);
		expect(world.database.broken).toEqual([]);
	});

	it('tries a last step that failed again later, and lets another fault of an undo through', async () => {
		const world = made();
		let fails = true;
		const worker = world.worker(undefined, {
			failsAt: (_rows, what) => {
				if (what === 'count' && fails) throw new Error('the database was away');
			},
		});
		const id = await world.brought(good(97, 9), worker);
		const at = await world.goOn(id, worker, 'last_step');
		await expect(worker.desk.lastStep(at)).rejects.toThrow('the database was away');
		await worker.desk.lastStepFailed(at);
		const since = world.database.now.toISOString();
		expect(world.find(id).waiting).toMatchObject({ for: 'again', since, times: 1 });
		expect(await worker.hands.imports.atLastStep(world.database.now.toISOString())).toEqual([]);
		world.later(5_000);
		await worker.desk.lastStepFailed(world.find(id));
		expect(world.find(id).waiting).toMatchObject({ since, times: 2 });
		fails = false;
		expect(await world.goOn(id, worker)).toMatchObject({ state: 'brought_in', waiting: null });
	});

	it('gives up an upload nobody went on with for a day, and only then', async () => {
		const world = made();
		const { desk } = world.worker();
		const file = good(98, 9);
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null, sameness: 'same' };
		const begun = await desk.start({ ...asked, bytes: file.bytes.byteLength });
		world.database.truth.set(begun.id, file);
		const day = 24 * 3_600_000;
		expect(await desk.giveUpForgotten(begun)).toBe(false);
		world.storage.uploads.get(String(begun.file.uploadId))?.parts.push(file.bytes.slice(0, 5));
		world.later(day);
		// A part came since: another day.
		expect(await desk.giveUpForgotten(world.find(begun.id))).toBe(false);
		expect(world.find(begun.id).file.parts).toBe(1);
		expect(await desk.giveUpForgotten(world.find(begun.id))).toBe(false);
		world.later(day);
		expect(await desk.giveUpForgotten(world.find(begun.id))).toBe(true);
		expect(await desk.giveUpForgotten(begun)).toBe(false);
		expect(world.find(begun.id).trouble).toEqual({ code: 'nothing_arrived', number: null, details: {} });
		const worker = world.worker();
		expect(await world.goOn(begun.id, worker)).toMatchObject({ state: 'given_up', tidied: true });
		expect(world.storage.uploads.size).toBe(0);
		expect(world.database.broken).toEqual([]);
	});

	it('gives up an upload the storage doesn’t know any more after a second day', async () => {
		const world = made();
		const { desk } = world.worker();
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null, sameness: 'same' };
		const begun = await desk.start({ ...asked, bytes: 40 });
		world.storage.uploads.clear();
		const day = 24 * 3_600_000;
		world.later(2 * day - 1);
		await expect(desk.giveUpForgotten(begun)).rejects.toThrow('no such upload');
		expect(world.find(begun.id).state).toBe('arriving');
		world.later(1);
		expect(await desk.giveUpForgotten(begun)).toBe(true);
		expect(world.find(begun.id).state).toBe('removing');
	});

	it('hands out signed addresses for the parts asked for, and says which have arrived', async () => {
		const world = made();
		const { desk } = world.worker();
		const asked = { kind: 'parcels' as const, placeId: 'shop', name: 'list.csv', by: null, sameness: 'same' };
		const begun = await desk.start({ ...asked, bytes: 40 });
		world.storage.uploads.get(String(begun.file.uploadId))?.parts.push(new Uint8Array(7));
		const upload = await desk.uploadParts(begun.id, [2, 3]);
		expect(upload).toEqual({
			partBytes: 16 * 1024 * 1024,
			arrived: [{ partNumber: 1, size: 7 }],
			urls: [2, 3].map((partNumber) => ({
				partNumber,
				url: `https://storage.test/${begun.file.uploadId}/${partNumber}`,
			})),
		});
		// A file of 1 TB still fits into 10,000 parts.
		const large = 1024 ** 4;
		expect(large / importPartBytes(large)).toBeLessThanOrEqual(10_000);
	});
});
