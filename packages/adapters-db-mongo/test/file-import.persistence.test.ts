import { type FileImport, FileImportRow } from '@saha-textile/contracts';
import {
	FileImportDesk,
	FileImportEngine,
	hasWork,
	ImportUnderWayError,
	isUnderWay,
	NOTHING_ARRIVED,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { madeFile, readLetters, type MadeFile } from '../../core-domain/test/file-import-made-files';
import { brokenRules, type Standing } from '../../core-domain/test/file-import-rules';
import {
	asStep,
	EndedHere,
	madeKind,
	MadeStorage,
	type WrittenThing,
	type WrittenThings,
} from '../../core-domain/test/file-import-store';
import { connectMongo, disconnectMongo } from '../src/connection';
import { FileImportModel, FileImportRowModel, IMPORT_ROWS_PREFIX } from '../src/models/file-import.model';
import {
	MongoDatabaseRoom,
	MongoFileImportRepository,
	MongoFileImportRowRepository,
} from '../src/repositories/file-import.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Files brought in on the real replica set: the same made files, the same made kind and the same rules after every write as
 * in core's own tests (`file-import-rules.ts`), with MongoDB's transactions and its unique index instead of the made ones.
 *
 *   MONGODB_URI=... RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/file-import.persistence.test.ts
 */
const GB = 1024 ** 3;

it('doesn’t know how full the disk is without a connection', async () => {
	expect(await new MongoDatabaseRoom().room()).toBeNull();
});

describe.skipIf(!hasMongoEnv())('files brought in (integration, rs0)', { timeout: 240_000 }, () => {
	const run = runPrefix('imp');
	const imports = new MongoFileImportRepository();
	const rows = new MongoFileImportRowRepository();
	const transactions = new MongoTransactionManager();
	const things = () => mongoose.connection.collection<WrittenThing & { _id: string }>(`${run}things`);
	const counting = () => mongoose.connection.collection<{ _id: string }>(`${run}counting`);
	const rowsPlace = (id: string) => mongoose.connection.collection(`${IMPORT_ROWS_PREFIX}${id}`);
	/** The place for an import's waiting rows, while there is one. */
	const placesOf = async (id: string) =>
		mongoose.connection.db?.listCollections({ name: rowsPlace(id).collectionName }).toArray();

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await FileImportModel.syncIndexes();
		await FileImportRowModel.syncIndexes();
		await things().createIndex({ importId: 1, row: 1 });
		await counting().insertOne({ _id: 'none' });
	});
	afterAll(async () => {
		const ours = await FileImportModel.find({ _id: { $regex: `^imp_${run}` } })
			.lean()
			.exec();
		for (const { _id } of ours) await rows.drop(String(_id));
		await FileImportModel.deleteMany({ _id: { $regex: `^imp_${run}` } });
		await FileImportRowModel.deleteMany({ importId: { $regex: `^imp_${run}` } });
		await things().drop();
		await counting().drop();
		await disconnectMongo();
	});

	let worlds = 0;
	type Moment = (write: number, when: 'before' | 'after' | 'step', hands: Hands) => void | Promise<void>;

	/** One worker's or one request's hands: each write is counted, and everything that stands is checked after it. */
	class Hands implements TransactionManagerPort {
		writes = 0;
		ended = false;
		constructor(
			private readonly world: World,
			private readonly moment: Moment,
		) {}

		private async write<T>(act: () => Promise<T>, context?: TransactionContext): Promise<T> {
			this.alive();
			this.writes += 1;
			const write = this.writes;
			await this.moment(write, 'before', this);
			this.alive();
			const answer = await act();
			if (!context) await this.world.look();
			await this.moment(write, 'after', this);
			this.alive();
			return answer;
		}
		private alive(): void {
			if (this.ended) throw new EndedHere();
		}

		async withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
			this.alive();
			await this.moment(this.writes + 1, 'step', this);
			const answer = await transactions.withTransaction(async (context) => {
				const done = await asStep(true, () => work(context));
				// Right before the step is saved.
				await this.write(async () => undefined, context);
				return done;
			});
			await this.world.look();
			return answer;
		}

		readonly imports = new Proxy(imports, {
			get: (target, name: keyof MongoFileImportRepository) => {
				const method = target[name].bind(target) as (...given: unknown[]) => Promise<unknown>;
				if (name !== 'insert' && name !== 'change') return method;
				return (...given: unknown[]) =>
					this.write(() => method(...given), given[name === 'insert' ? 1 : 3] as TransactionContext);
			},
		});
		readonly rows = new Proxy(rows, {
			get: (target, name: keyof MongoFileImportRowRepository) => {
				const method = target[name].bind(target) as (...given: unknown[]) => Promise<unknown>;
				const place = { insert: 2, match: 2, answer: 3, keep: 3, forget: 2, open: 9, drop: 9 }[name as string];
				if (!place) return method;
				return (...given: unknown[]) => this.write(() => method(...given), given[place] as TransactionContext);
			},
		});
		readonly written: WrittenThings = {
			put: (made, context) =>
				this.write(async () => {
					const docs = made.map((thing) => ({ _id: `${thing.importId}|${thing.row}`, ...thing }));
					await things().insertMany(docs, { session: sessionFrom(context) });
				}, context),
			of: async (id, context) => {
				const found = things().find({ importId: id }, { session: sessionFrom(context) });
				const all = await found.sort({ row: 1 }).toArray();
				return all.map(({ _id, ...thing }) => [_id, thing]);
			},
			takeAway: (keys, context) =>
				this.write(async () => {
					await things().deleteMany({ _id: { $in: [...keys] } }, { session: sessionFrom(context) });
				}, context),
			count: (id, counts, context) =>
				this.write(async () => {
					const session = sessionFrom(context);
					if (counts) await counting().insertOne({ _id: id }, { session });
					else await counting().deleteOne({ _id: id }, { session });
				}, context),
		};
	}

	/** One place with its file, its storage and what the rules found broken. */
	class World {
		readonly storage = new MadeStorage();
		readonly broken: string[] = [];
		readonly place = `${run}place_${(worlds += 1)}`;
		readonly faults: unknown[] = [];
		now = new Date('2027-01-02T04:00:00.000Z');
		private last: FileImport | null = null;
		private ids = 0;
		truth = new Map<string, MadeFile>();
		/** The disk it is told of: never this machine's own, which may be short. */
		disk = { totalBytes: 100 * GB, usedBytes: 20 * GB };

		async file(): Promise<FileImport> {
			const docs = await FileImportModel.find({ place: `parcels:${this.place}` })
				.lean()
				.exec();
			expect(docs.filter(({ underWay }) => underWay).length).toBeLessThanOrEqual(1);
			return (await imports.find(String(docs[0]?._id))) as FileImport;
		}

		/** Everything that stands now is held against the rules. */
		async look(): Promise<void> {
			const file = await this.file();
			if (!file || !this.truth.has(file.id)) return;
			const kept = await rows.range(file.id, 0, 1_000_000);
			const all = await things().find({ importId: file.id }).sort({ row: 1 }).toArray();
			const own = all.map(({ _id, ...thing }) => thing);
			const counts = await counting().findOne({ _id: file.id });
			const marked = await FileImportRowModel.find({ importId: file.id })
				.sort({ row: 1 })
				.lean<Record<string, unknown>[]>()
				.exec();
			const stay = marked.map((row) => FileImportRow.parse(row));
			const standing: Standing = {
				truth: this.truth,
				asksForColumns: false,
				rowsOf: () => kept,
				keptOf: () => stay,
				writtenOf: () => own,
				seen: () => (counts ? own : []),
			};
			this.broken.push(...brokenRules(standing, this.storage, file, this.last, [`import|${file.id}`]));
			this.last = file;
		}

		async seen(): Promise<Omit<WrittenThing, 'importId'>[]> {
			const { id } = await this.file();
			if (!(await counting().findOne({ _id: id }))) return [];
			const all = await things().find({ importId: id }).sort({ row: 1 }).toArray();
			return all.map(({ row, name, amount }) => ({ row, name, amount }));
		}

		worker(moment: Moment = () => undefined, most = 3) {
			const hands = new Hands(this, moment);
			const kind = madeKind(hands);
			const now = () => this.now;
			const common = { imports: hands.imports, rows: hands.rows, files: this.storage, transactions: hands, now };
			const engine = new FileImportEngine({
				...common,
				// Several files of this test are under way at once, and each world does only its own.
				imports: new Proxy(hands.imports, {
					get: (target, name: keyof MongoFileImportRepository) =>
						name === 'nextForWork'
							? async (at: string) => {
									const file = await this.file();
									return hasWork(file) && (!file.waiting || file.waiting.again <= at) ? file : null;
								}
							: target[name],
				}),
				database: { room: async () => this.disk },
				works: [kind],
				read: readLetters,
				rest: async () => undefined,
				onFault: (error) => this.faults.push(error),
				most,
			});
			const newId = () => `${run}${worlds}_${(this.ids += 1)}`;
			const desk = new FileImportDesk({ ...common, countings: [kind], kinds: [kind], newId });
			return { hands, engine, desk };
		}

		async brought(file: MadeFile, { desk }: ReturnType<World['worker']>): Promise<void> {
			const asked = {
				kind: 'parcels' as const,
				placeId: this.place,
				name: 'list.csv',
				sameness: 'same',
				by: null,
			};
			const begun = await desk.start({ ...asked, bytes: file.bytes.byteLength });
			this.truth.set(begun.id, file);
			this.storage.uploads.get(String(begun.file.uploadId))?.parts.push(file.bytes);
			await desk.fileFinished(begun.id);
		}

		async goOn({ engine, desk }: ReturnType<World['worker']>, until?: FileImport['state']): Promise<FileImport> {
			for (let turn = 0; turn < 200; turn += 1) {
				const file = await this.file();
				if (file.state === until) return file;
				if (file.waiting) this.now = new Date(this.now.getTime() + 61_000);
				if (hasWork(file)) await engine.round(() => this.last?.state === until);
				else if (file.state === 'placing' && file.open) {
					const [row] = (await rows.listed(file.id, { page: 1, pageSize: 50 })).filter(
						({ needs, answer }) => needs && !answer,
					);
					const unreadable = row?.values.amount === null;
					await desk.answer(
						file.id,
						row?.row ?? 0,
						{
							says: unreadable ? { leaveOut: true } : { name: 'Gopal' },
							expectedUpdatedAt: null,
						},
						null,
					);
				} else if (file.state === 'placing') await desk.bringIn(file.id, file.choices, null);
				else if (file.state === 'last_step') await desk.lastStep(file);
				else return file;
			}
			throw new Error('It never ended');
		}
	}

	const shown = (file: MadeFile) =>
		file.rows
			.flatMap(({ cells }) => (cells ? [cells] : []))
			.map(({ name, paise }, at) => {
				if (paise === null) return { row: at + 1, name: '', amount: '0' };
				return { row: at + 1, name: name.startsWith('Ask') ? 'Gopal' : name, amount: String(paise) };
			});

	it('ends with every row written once, however the batches are cut', async () => {
		for (const [start, most] of [
			[11, 1],
			[12, 3],
			[13, 7],
			[14, 1000],
		] as const) {
			const world = new World();
			const file = madeFile(start, 17);
			const worker = world.worker(undefined, most);
			await world.brought(file, worker);
			const end = await world.goOn(worker);
			expect(world.broken).toEqual([]);
			expect(world.faults).toEqual([]);
			expect(end).toMatchObject({ state: 'brought_in', tidied: true });
			expect(await world.seen()).toEqual(shown(file));
			// Its waiting rows are gone with their place.
			expect(await placesOf(end.id)).toEqual([]);
		}
	});

	it('goes on from the record alone wherever a worker ended, before or after any write', async () => {
		const file = madeFile(15, 8);
		const whole = new World();
		const first = whole.worker();
		await whole.brought(file, first);
		await whole.goOn(first);
		expect(first.hands.writes).toBeGreaterThan(25);
		for (let write = 1; write <= first.hands.writes; write += 1)
			for (const when of ['before', 'after'] as const) {
				const world = new World();
				const ending = world.worker((at, moment, hands) => {
					if (at === write && moment === when) hands.ended = true;
				});
				await expect(world.brought(file, ending).then(() => world.goOn(ending))).rejects.toThrow(EndedHere);
				const other = world.worker();
				const standing = await world.file();
				if (!standing || standing.state === 'arriving') await world.brought(file, other);
				await world.goOn(other);
				const place = `write ${write}, ${when}`;
				expect(world.broken, place).toEqual([]);
				expect(await world.file(), place).toMatchObject({ state: 'brought_in', tidied: true });
				expect(await world.seen(), place).toEqual(shown(file));
				expect(world.storage.open, place).toBe(0);
			}
	});

	it('writes nothing for a worker that slept before its step while another did the work', async () => {
		const file = madeFile(16, 8);
		const whole = new World();
		let steps = 0;
		const first = whole.worker((_write, when) => {
			if (when === 'step') steps += 1;
		});
		await whole.brought(file, first);
		await whole.goOn(first);
		for (let step = 2; step <= steps; step += 1) {
			const world = new World();
			const other = world.worker(undefined, 2);
			let at = 0;
			const sleeping = world.worker(async (_write, when) => {
				if (when !== 'step' || (at += 1) !== step) return;
				await world.goOn(other);
			});
			await world.brought(file, sleeping);
			await world.goOn(sleeping).catch((error: unknown) => {
				expect((error as Error).name).toBe('ImportRefusedError');
			});
			await world.goOn(other);
			expect(world.broken, `step ${step}`).toEqual([]);
			// It finds out before it writes a row, not by rows that stand there already, and leaves no place behind.
			expect(world.faults, `step ${step}`).toEqual([]);
			const end = await world.file();
			expect(end.state, `step ${step}`).toBe('brought_in');
			expect(await placesOf(end.id), `step ${step}`).toEqual([]);
			expect(await world.seen(), `step ${step}`).toEqual(shown(file));
		}
	});

	it('leaves nothing but its record of one that is given up, and takes back one that counts', async () => {
		const file = madeFile(17, 9);
		for (const until of ['reading', 'matching', 'placing', 'bringing', 'checking', 'last_step'] as const) {
			const world = new World();
			const worker = world.worker();
			await world.brought(file, worker);
			const { id } = await world.goOn(worker, until);
			await Promise.all([worker.desk.giveUp(id), worker.desk.giveUp(id)]);
			expect(await world.goOn(worker), until).toMatchObject({ state: 'given_up', tidied: true });
			expect(await things().countDocuments({ importId: id }), until).toBe(0);
			expect(await placesOf(id), until).toEqual([]);
			expect(world.storage.files.size + world.storage.uploads.size, until).toBe(0);
			expect(world.broken, until).toEqual([]);
		}
		const world = new World();
		const worker = world.worker();
		await world.brought(file, worker);
		const { id } = await world.goOn(worker);
		expect(await Promise.all([worker.desk.undo(id, null), worker.desk.undo(id, null)])).toMatchObject([
			{ state: 'undone' },
			{ state: 'undone' },
		]);
		expect(await world.seen()).toEqual([]);
		expect(await world.goOn(worker)).toMatchObject({ state: 'undone', tidied: true });
		expect(await things().countDocuments({ importId: id })).toBe(0);
		expect(world.broken).toEqual([]);
	});

	it('waits while the database’s disk is short, writes nothing meanwhile, and goes on by itself', async () => {
		const file = madeFile(19, 11);
		const world = new World();
		const worker = world.worker();
		world.disk = { totalBytes: 100 * GB, usedBytes: 84 * GB };
		await world.brought(file, worker);
		for (let turn = 1; turn <= 3; turn += 1) {
			await worker.engine.round(() => false);
			expect(await world.file()).toMatchObject({
				state: 'reading',
				at: { row: 1 },
				waiting: { for: 'room', times: turn },
			});
			world.now = new Date(world.now.getTime() + 61_000);
		}
		world.disk = { totalBytes: 100 * GB, usedBytes: 20 * GB };
		const placing = await world.goOn(worker, 'placing');
		expect(placing.waiting).toBeNull();
		// Short again once rows stand: what they have really taken is counted from now on.
		world.disk = { totalBytes: 100 * GB, usedBytes: 84 * GB };
		await world.goOn(worker, 'bringing');
		await worker.engine.round(() => false);
		expect(await world.file()).toMatchObject({
			state: 'bringing',
			at: { row: 1 },
			waiting: { for: 'room', times: 1 },
		});
		expect(await things().countDocuments({ importId: placing.id })).toBe(0);
		world.disk = { totalBytes: 100 * GB, usedBytes: 20 * GB };
		await world.goOn(worker);
		expect(await world.seen()).toEqual(shown(file));
		expect(world.broken).toEqual([]);
		expect(world.faults).toEqual([]);
	});

	describe('the record', () => {
		const record = async (over: Partial<FileImport> = {}): Promise<FileImport> => {
			const world = new World();
			const file = madeFile(18, 4);
			await world.brought(file, world.worker());
			return { ...(await world.file()), ...over };
		};

		it('lets one file of a kind be under way for a place, also of two at the same moment', async () => {
			const one = await record();
			const other = { ...one, id: `${one.id}_other` };
			const save = (made: FileImport) => transactions.withTransaction((context) => imports.insert(made, context));
			await expect(save(other)).rejects.toBeInstanceOf(ImportUnderWayError);
			expect((await imports.underWay('parcels', one.placeId))?.id).toBe(one.id);
			const place = `${one.placeId}_two`;
			const both = [1, 2, 3].map((at) => save({ ...one, id: `${one.id}_${at}`, placeId: place }));
			const ends = await Promise.allSettled(both);
			expect(ends.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
			// Once it is over, the next may begin.
			const standing = (await imports.underWay('parcels', place)) as FileImport;
			await imports.change(standing.id, standing, { state: 'removing' });
			expect(isUnderWay('removing')).toBe(false);
			expect(await imports.underWay('parcels', place)).toBeNull();
			await save({ ...one, id: `${one.id}_4`, placeId: place });
			// Another fault of the database isn't taken for it.
			const unreadable = {
				...one,
				id: `${one.id}_5`,
				placeId: `${place}x`,
				movedAt: undefined as unknown as string,
			};
			await expect(save(unreadable)).rejects.toThrow(/movedAt/);
		});

		it('changes only from where it was read, in every part of it', async () => {
			const file = await record();
			const { state, run: round, choices } = file;
			const stand = { state, run: round, choices, row: file.at.row, byte: file.at.byte };
			for (const wrong of [
				{ state: 'matching' as const },
				{ run: round + 1 },
				{ choices: 9 },
				{ row: 99 },
				{ byte: 99 },
			])
				expect(await imports.change(file.id, { ...stand, ...wrong }, { begun: 1 })).toBeNull();
			expect((await imports.change(file.id, stand, { begun: 1 }))?.begun).toBe(1);
			expect(await imports.find('imp_none')).toBeNull();
		});

		it('finds what has work, what is at its last step and what nobody went on with', async () => {
			const file = await record();
			const at = (seconds: number) =>
				new Date(Date.parse('2001-01-01T00:00:00.000Z') + seconds * 1000).toISOString();
			const from = { state: file.state, run: file.run };
			// Far in the past, so this one comes before any other of the test database.
			await imports.change(file.id, from, { movedAt: at(1) });
			expect((await imports.nextForWork(at(2)))?.id).toBe(file.id);
			const waiting = { for: 'storage' as const, since: at(1), missingBytes: null, again: at(10), times: 1 };
			await imports.change(file.id, from, { waiting });
			expect((await imports.nextForWork(at(9)))?.id).not.toBe(file.id);
			expect((await imports.nextForWork(at(10)))?.id).toBe(file.id);
			await imports.change(file.id, from, { state: 'columns', waiting: null, head: null });
			expect((await imports.nextForWork(at(2)))?.id).toBe(file.id);
			const head = {
				letters: 'utf-8' as const,
				separator: ',' as const,
				heading: ['a'],
				sorts: [['words' as const]],
				filled: [0],
				byte: 2,
				line: 2,
				number: 2,
			};
			const columns = { state: 'columns' as const, run: file.run };
			await imports.change(file.id, columns, { head });
			expect((await imports.nextForWork(at(2)))?.id).not.toBe(file.id);
			await imports.change(file.id, columns, { state: 'last_step' });
			expect((await imports.atLastStep(at(2)))[0]?.id).toBe(file.id);
			await imports.change(file.id, { state: 'last_step', run: file.run }, { state: 'arriving' });
			expect((await imports.quietUploads(at(2)))[0]?.id).toBe(file.id);
			expect((await imports.quietUploads(at(1))).map(({ id }) => id)).not.toContain(file.id);
			const arriving = { state: 'arriving' as const, run: file.run };
			await imports.change(file.id, arriving, { state: 'given_up', movedAt: at(1) });
			expect((await imports.nextForWork(at(2)))?.id).toBe(file.id);
			await imports.change(file.id, { state: 'given_up', run: file.run }, { tidied: true });
			expect((await imports.nextForWork(at(2)))?.id).not.toBe(file.id);
			// In this test database every import is this file's own, and those before have ended.
			await FileImportModel.updateMany({ tidied: false }, { tidied: true });
			expect(await imports.nextForWork(at(2))).toBeNull();
		});

		it('tells a person of their own that wait, stopped or ended, and of every one that waits for room', async () => {
			const by = `adm_bell_${Date.now()}`;
			const since = '2027-01-01T10:00:00.000Z';
			const before = '2027-01-01T09:59:59.999Z';
			const head = {
				letters: 'utf-8' as const,
				separator: ',' as const,
				heading: ['a'],
				sorts: [['words' as const]],
				filled: [0],
				byte: 2,
				line: 2,
				number: 2,
			};
			const room = { for: 'room' as const, since, missingBytes: 6, again: since, times: 1 };
			const left = { code: NOTHING_ARRIVED, number: null, details: {} };
			/** What it is, whether its starter is told of it, and whether an Administrator is when another began it. */
			const cases: [string, Partial<FileImport>, boolean, boolean][] = [
				['placing', { state: 'placing' }, true, false],
				['needs_you', { state: 'needs_you' }, true, false],
				['stopped', { state: 'stopped' }, true, false],
				['columns to pick', { state: 'columns', head }, true, false],
				['columns to read', { state: 'columns', head: null }, false, false],
				['arriving', { state: 'arriving' }, false, false],
				['bringing', { state: 'bringing' }, false, false],
				['room', { state: 'bringing', waiting: room }, false, true],
				['storage', { state: 'bringing', waiting: { ...room, for: 'storage' } }, false, false],
				['in today', { state: 'brought_in', endedAt: since }, true, false],
				['in before', { state: 'brought_in', endedAt: before }, false, false],
				['left', { state: 'given_up', endedAt: since, trouble: left }, true, false],
				['left before', { state: 'given_up', endedAt: before, movedAt: before, trouble: left }, false, false],
				['given up', { state: 'given_up', endedAt: since }, false, false],
				['undone', { state: 'undone', endedAt: since }, false, false],
			];
			const ids = new Map<string, string>();
			for (const [at, [what, over]] of cases.entries()) {
				const file = await record();
				const movedAt = new Date(Date.parse(since) + at * 1000).toISOString();
				await imports.change(file.id, file, { startedBy: by, movedAt, ...over });
				ids.set(what, file.id);
			}
			const named = (files: FileImport[]) => {
				const names = new Map([...ids].map(([what, id]) => [id, what]));
				return files.flatMap(({ id }) => names.get(id) ?? []);
			};
			const ask = (over: Partial<{ by: string; room: boolean; most: number }> = {}) =>
				imports.toTell({ by, since, room: false, most: 100, ...over });
			const own = cases.filter(([, , told]) => told).map(([what]) => what);
			// The one that moved last comes first.
			expect(named(await ask())).toEqual(own.toReversed());
			expect(named(await ask({ most: 2 }))).toEqual(own.toReversed().slice(0, 2));
			expect(await ask({ by: `${by}_other` })).toEqual([]);
			const waiting = cases.filter(([, , , told]) => told).map(([what]) => what);
			expect(named(await ask({ by: `${by}_other`, room: true }))).toEqual(waiting);
			expect(new Set(named(await ask({ room: true })))).toEqual(new Set([...own, ...waiting]));
		});
	});

	describe('the waiting rows', () => {
		const mark = (code: string) => ({ code, said: 'x', made: null, stops: false });
		const row = (number: number, over: Partial<FileImportRow> = {}): FileImportRow => ({
			row: number,
			line: number + 1,
			lines: 1,
			number: number + 1,
			from: number * 10,
			to: number * 10 + 10,
			key: null,
			values: { name: `Row ${number}` },
			marks: [],
			sums: { amount: String(number), lines: '1' },
			match: null,
			found: [],
			needs: false,
			answer: null,
			...over,
		});
		const step = <T>(work: (context: TransactionContext) => Promise<T>) => transactions.withTransaction(work);

		it('keeps them in order, adds them up itself, and lists those with a mark or a need', async () => {
			const id = `imp_${run}rows`;
			await rows.open(id);
			await rows.open(id);
			expect(await rows.ends(id)).toEqual({ first: null, last: null });
			expect(await rows.totals(id, ['amount'], 1, 9)).toEqual({
				rows: 0,
				open: 0,
				sums: { amount: '0' },
				marks: {},
				found: {},
			});
			const far = '9007199254740993000000';
			const all = [
				row(1),
				row(2, { marks: [mark('odd'), mark('odd')] }),
				row(3, { sums: { amount: far } }),
				row(4, { marks: [mark('bad')], needs: true }),
				row(5, { sums: { amount: '-7' } }),
			];
			await step((context) => rows.insert(id, all, context));
			expect(await rows.range(id, 2, 4)).toEqual(all.slice(1, 4));
			// With a limit they end with the row that reaches it: two of these for one byte more than one has.
			const { from, to } = row(2);
			expect(await rows.range(id, 2, 5, to - from)).toEqual(all.slice(1, 2));
			expect(await rows.range(id, 2, 5, to - from + 1)).toEqual(all.slice(1, 3));
			expect(await rows.range(id, 2, 5, 1_000_000)).toEqual(all.slice(1));
			expect(await rows.ends(id)).toEqual({ first: 1, last: 5 });
			expect(await rows.totals(id, ['amount', 'lines'], 1, 5)).toEqual({
				rows: 5,
				open: 1,
				// Exact beyond what a number of the language holds.
				sums: { amount: String(BigInt(far) + 1n + 2n + 4n - 7n), lines: '3' },
				marks: { odd: 2, bad: 1 },
				found: {},
			});
			expect((await rows.listed(id, { page: 1, pageSize: 9 })).map((one) => one.row)).toEqual([4, 2]);
			const match = { code: 'L1' };
			await step((context) =>
				rows.match(
					id,
					[
						{ row: 1, marks: [], match, found: [mark('new')], needs: false },
						{ row: 2, marks: [mark('odd')], match: null, found: [], needs: true },
						{ row: 4, marks: [], match, found: [], needs: false },
					],
					context,
				),
			);
			expect((await rows.listed(id, { page: 1, pageSize: 1 })).map((one) => one.row)).toEqual([2]);
			expect((await rows.listed(id, { page: 2, pageSize: 1 })).map((one) => one.row)).toEqual([1]);
			expect(await rows.listed(id, { page: 3, pageSize: 1 })).toEqual([]);
			const rowsOf = async (show: 'open' | 'answered' | 'marked') =>
				(await rows.listed(id, { page: 1, pageSize: 9, show })).map((one) => one.row);
			const byKind = async () => ({
				open: await rowsOf('open'),
				answered: await rowsOf('answered'),
				marked: await rowsOf('marked'),
				count: await rows.needed(id),
			});
			expect(await byKind()).toEqual({ open: [2], answered: [], marked: [1], count: 1 });
			expect((await rows.totals(id, [], 1, 5)).found).toEqual({ new: 1 });
			const given = { says: { leaveOut: true }, by: null, at: '2027-01-02T04:00:00.000Z' };
			const asked = (number: number) => step((context) => rows.asked(id, number, context));
			// Nothing is marked in the third, there is no ninth, and the first is only marked.
			expect([await asked(3), await asked(9)]).toEqual([null, null]);
			expect(await asked(1)).toMatchObject({ row: 1, needs: false, answer: null });
			expect(await asked(2)).toMatchObject({ row: 2, values: { name: 'Row 2' }, needs: true, answer: null });
			await step(async (context) => {
				await rows.answer(id, 2, given, context);
				expect(await rows.asked(id, 2, context)).toMatchObject({ row: 2, needs: true, answer: given });
				// Nobody outside the step sees it yet.
				expect((await rows.range(id, 2, 2))[0]?.answer).toBeNull();
			});
			expect(await asked(2)).toMatchObject({ row: 2, needs: true, answer: given });
			const answered = { open: [], answered: [2], marked: [1], count: 1 };
			expect(await byKind()).toEqual(answered);
			expect(await rows.totals(id, [], 2, 2)).toMatchObject({ open: 0 });
			expect(await rows.roomBytes(id)).toBeGreaterThan(500);

			// What stays with an import that counts: the marked ones, in the order of the file, up to so many rows or bytes.
			const marked = await rows.listed(id, { page: 1, pageSize: 9 });
			expect(marked.map((one) => one.row)).toEqual([2, 1]);
			const keep = (from: number, most: { rows: number; bytes: number }) =>
				step((context) => rows.keep(id, from, most, context));
			expect(await keep(1, { rows: 9, bytes: 5 })).toEqual([1]);
			// It reads inside its step: what the same step has just saved stays too.
			const later = { ...given, by: 'adm_later' };
			const second = await step(async (context) => {
				await rows.answer(id, 2, later, context);
				return rows.keep(id, 2, { rows: 1, bytes: 999 }, context);
			});
			expect(second).toEqual([2]);
			expect(await keep(3, { rows: 9, bytes: 999 })).toEqual([]);
			const shown = marked.map((one) => (one.row === 2 ? { ...one, answer: later } : one));
			expect(await rows.listed(id, { page: 1, pageSize: 9 })).toEqual(shown);
			await rows.drop(id);
			expect(await rows.listed(id, { page: 1, pageSize: 9 })).toEqual(shown);
			expect(await rows.listed(id, { page: 2, pageSize: 1 })).toEqual(shown.slice(1));
			expect(await byKind()).toEqual(answered);
			const forget = (atMost: number) => step((context) => rows.forget(id, atMost, context));
			expect([await forget(1), await forget(5), await forget(5)]).toEqual([1, 1, 0]);
			expect(await rows.listed(id, { page: 1, pageSize: 9 })).toEqual([]);
			await rows.drop(id);
			await rows.drop(id);
			expect(await rows.roomBytes(id)).toBe(0);
		});

		it('reads a page of those from their index, never the whole file', async () => {
			const id = `imp_${run}page`;
			await rows.open(id);
			// Of every three rows one needs an answer, one is only marked and one is plain.
			const all = Array.from({ length: 900 }, (_, at) =>
				row(at + 1, at % 3 ? { marks: [mark('odd')], needs: at % 3 === 1 } : {}),
			);
			await step((context) => rows.insert(id, all, context));
			const find = vi.spyOn(Object.getPrototypeOf(rowsPlace(id)), 'find');
			const page = await rows.listed(id, { page: 2, pageSize: 20 });
			const asked = find.mock.results.map(({ value }) => value as { clone(): { explain(): Promise<unknown> } });
			find.mockRestore();
			expect(page.map((one) => one.row)).toEqual(Array.from({ length: 20 }, (_, at) => 62 + at * 3));
			expect(asked).toHaveLength(1);
			const plan = (await asked[0]!.clone().explain()) as {
				queryPlanner: { winningPlan: unknown };
				executionStats: { totalKeysExamined: number; totalDocsExamined: number };
			};
			expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('"IXSCAN"');
			expect(JSON.stringify(plan.queryPlanner.winningPlan)).not.toContain('"SORT"');
			// The two pages up to here, and at most one more on the way.
			expect(plan.executionStats.totalKeysExamined).toBeLessThanOrEqual(41);
			expect(plan.executionStats.totalDocsExamined).toBeLessThanOrEqual(41);
			await rows.drop(id);
		});

		it('takes no other fault of the database for a place that is there already or not yet', async () => {
			await expect(rows.open('no $uch name')).rejects.toThrow();
			// A view has no size of its own.
			const id = `imp_${run}view`;
			const viewOn = things().collectionName;
			await mongoose.connection.db?.createCollection(rowsPlace(id).collectionName, { viewOn, pipeline: [] });
			await expect(rows.roomBytes(id)).rejects.toThrow();
			await rows.drop(id);
			expect(await placesOf(id)).toEqual([]);
		});

		it('finds the last row before another with the same key, and looks at one row of each', async () => {
			const id = `imp_${run}keys`;
			await rows.open(id);
			const all = Array.from({ length: 900 }, (_, at) =>
				row(at + 1, { key: at % 3 ? `k${at % 3}` : null, match: { time: Math.ceil(at / 3) } }),
			);
			await step((context) => rows.insert(id, all, context));
			expect(await rows.range(id, 1, 2)).toEqual(all.slice(0, 2));
			const of = async (keys: readonly string[], before: number) =>
				(await rows.lastWith(id, keys, before)).sort((one, other) => one.row - other.row);
			expect(await of(['k1', 'k2', 'k9'], 9)).toEqual([
				{ row: 6, key: 'k2', match: { time: 2 } },
				{ row: 8, key: 'k1', match: { time: 3 } },
			]);
			expect(await of(['k1'], 2)).toEqual([]);
			expect(await of([], 9)).toEqual([]);
			await rows.drop(id);
		});

		it('says how full the database’s disk is', async () => {
			const room = await new MongoDatabaseRoom().room();
			expect(room?.totalBytes).toBeGreaterThan(room?.usedBytes ?? 0);
			expect(room?.usedBytes).toBeGreaterThan(0);
		});
	});
});
