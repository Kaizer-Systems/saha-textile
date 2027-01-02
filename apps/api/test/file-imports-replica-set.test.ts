import {
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	FileImportModel,
	getMongoose,
	MongoFileImportRepository,
	MongoFileImportRowRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import type { FileImport } from '@saha-textile/contracts';
import type { TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { madeFile, type MadeFile } from '../../../packages/core-domain/test/file-import-made-files';
import {
	madeKind,
	MadeStorage,
	type WrittenThing,
	type WrittenThings,
} from '../../../packages/core-domain/test/file-import-store';
import { raceAtOnce, type RaceResult } from '../../../scripts/test-support/race.mjs';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { FileImportRounds } from '../src/file-imports/file-import-rounds';
import { FileImportsService } from '../src/file-imports/file-imports.service';
import { fileImportRound } from '../src/worker/file-import-round';

/**
 * A file that is brought in, pressed through two copies of the API at one moment and worked on by two workers, on the real
 * replica set: every press counts once, and no row stands twice or is missing. The file and its kind are core's own tests'
 * (a name and an amount); what each worker and each request leaves behind when it ends anywhere is tried in
 * `packages/adapters-db-mongo/test/file-import.persistence.test.ts`.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/file-imports-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_file_imports_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const MAY = { userId: 'adm_1', permissions: ['expense_bill.create'] } as unknown as AuthenticatedPrincipal;

describe.skipIf(!hasMongoEnv())('a file brought in through two copies (integration, rs0)', { timeout: 180_000 }, () => {
	const things = () => getMongoose().connection.collection<WrittenThing & { _id: string }>('thingsBroughtIn');
	const counting = () => getMongoose().connection.collection<{ _id: string }>('thingsCounting');
	const sessionOf = (context?: TransactionContext) => context as unknown as ClientSession | undefined;

	/** Where the made kind writes, with a fault before the step is saved for the one that asks for it. */
	const written: WrittenThings = {
		put: async (made, context) => {
			const docs = made.map((thing) => ({ _id: `${thing.importId}|${thing.row}`, ...thing }));
			await things().insertMany(docs, { session: sessionOf(context) });
		},
		of: async (id, context) => {
			const all = await things()
				.find({ importId: id }, { session: sessionOf(context) })
				.sort({ row: 1 })
				.toArray();
			return all.map(({ _id, ...thing }) => [_id, thing]);
		},
		takeAway: async (keys, context) => {
			await things().deleteMany({ _id: { $in: [...keys] } }, { session: sessionOf(context) });
		},
		count: async (id, counts, context) => {
			const session = sessionOf(context);
			if (counts) await counting().insertOne({ _id: id }, { session });
			else await counting().deleteOne({ _id: id }, { session });
		},
	};

	beforeAll(async () => {
		await connectMongo();
		await FileImportModel.syncIndexes();
		await things().createIndex({ importId: 1, row: 1 });
		await counting().insertOne({ _id: 'none' });
	});
	beforeEach(async () => {
		faults.length = 0;
		await Promise.all([FileImportModel.deleteMany({}), things().deleteMany({})]);
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	const files = new MadeStorage();
	const transactions = new MongoTransactionManager();
	const imports = new MongoFileImportRepository();
	const parts = { imports, rows: new MongoFileImportRowRepository(), files, transactions };
	const faults: unknown[] = [];

	/** One copy of the API, with its own last step's job. */
	function copy(steps: TransactionManagerPort = transactions) {
		const service = new FileImportsService(
			imports,
			parts.rows,
			{ namesOf: async () => new Map() },
			{ isAdministrator: async () => false },
			files as never,
			steps,
		);
		const kind = madeKind({ written });
		service.onLastStep({ ...kind, permission: 'expense_bill.create' });
		return { service, rounds: new FileImportRounds(imports, service, { register: () => undefined } as never) };
	}
	/** One worker. */
	const worker = () =>
		fileImportRound(
			{
				...parts,
				files: files as never,
				// A roomy disk, whatever this machine's own is.
				database: { room: async () => ({ totalBytes: 1e11, usedBytes: 2e10 }) },
				works: [madeKind({ written })],
				onFault: (error) => faults.push(error),
			},
			(_bytes, work) => work(),
		);
	const going = new AbortController().signal;
	const [one, other] = [copy(), copy()];
	const both = <T>(press: (service: FileImportsService) => Promise<T>) =>
		raceAtOnce(4, (at) => press(at % 2 ? one.service : other.service));
	const done = <T>(ends: readonly RaceResult<T>[]) => ends.flatMap((end) => (end.ok ? [end.value] : []));

	const shown = (file: MadeFile) =>
		file.rows
			.flatMap(({ cells }) => (cells ? [cells] : []))
			.map(({ name, paise }, at) => {
				if (paise === null) return { row: at + 1, name: '', amount: '0' };
				return { row: at + 1, name: name.startsWith('Ask') ? 'Gopal' : name, amount: String(paise) };
			});
	const seen = async (id: string) => {
		if (!(await counting().findOne({ _id: id }))) return [];
		return (await written.of(id)).map(([, { row, name, amount }]) => ({ row, name, amount }));
	};

	/** From the file to "Bring in", each press by four at one moment. */
	async function placed(file: MadeFile, placeId: string): Promise<FileImport> {
		const asked = { kind: 'parcels' as const, placeId, name: 'list.csv', bytes: file.bytes.byteLength };
		const begun = done(await both((service) => service.start({ ...asked, sameness: 's', by: 'adm_1' })));
		expect(begun).toHaveLength(4);
		const [id] = [...new Set(begun.map((one) => one.id))] as [string];
		expect(new Set(begun.map((one) => one.id)).size).toBe(1);
		expect(await FileImportModel.countDocuments({ place: `parcels:${placeId}` })).toBe(1);
		// One upload of four is kept, the others are given back to the storage.
		expect([...files.uploads.values()].filter(({ key }) => key.includes(id))).toHaveLength(1);
		const { file: kept } = (await imports.find(id)) as FileImport;
		files.uploads.get(String(kept.uploadId))?.parts.push(file.bytes);
		const finished = done(await both((service) => service.fileFinished(id, MAY)));
		expect(finished.map(({ state, run }) => [state, run])).toEqual(
			finished.map(() => ['reading', finished[0]?.run]),
		);
		expect(finished).toHaveLength(4);
		await raceAtOnce(2, () => worker()(going));
		expect(faults).toEqual([]);
		const standing = (await imports.find(id)) as FileImport;
		expect(standing).toMatchObject({ state: 'placing', rows: shown(file).length });
		const { rows } = await one.service.listed(id, { page: 1, show: 'all' }, MAY);
		for (const row of rows.filter(({ needs }) => needs)) {
			const says = row.values.amount === null ? { leaveOut: true } : { name: 'Gopal' };
			// Pressed four times at one moment it is one answer, and every press is told so.
			const given = { says, expectedUpdatedAt: null };
			expect(done(await both((service) => service.answer(id, row.row, given, MAY)))).toHaveLength(4);
		}
		const answered = (await imports.find(id)) as FileImport;
		expect(answered.open).toBe(0);
		return answered;
	}

	it('counts every press once, and every row', async () => {
		const file = madeFile(41, 60);
		const { id, choices } = await placed(file, 'eb_1');
		const brought = done(await both((service) => service.bringIn(id, choices, MAY)));
		expect(brought).toHaveLength(4);
		expect(await seen(id)).toEqual([]);
		await raceAtOnce(2, () => worker()(going));
		expect(faults).toEqual([]);
		expect((await imports.find(id))?.state).toBe('last_step');
		expect(await seen(id)).toEqual([]);
		const counted = await raceAtOnce(4, (at) => (at % 2 ? one : other).rounds.lastSteps(new Date()));
		expect(done(counted).reduce((all, each) => all + each, 0)).toBe(1);
		expect(await seen(id)).toEqual(shown(file));
		await worker()(going);
		expect(await imports.find(id)).toMatchObject({ state: 'brought_in', tidied: true, file: { key: null } });
		expect(files.files.size).toBe(0);

		const undone = done(await both((service) => service.undo(id, MAY)));
		expect(undone.map(({ state }) => state)).toEqual(['undone', 'undone', 'undone', 'undone']);
		expect(await seen(id)).toEqual([]);
		await raceAtOnce(2, () => worker()(going));
		expect(await things().countDocuments({ importId: id })).toBe(0);
	});

	it('has nothing counting of a last step that ends before it is saved, and does it in the next round', async () => {
		const file = madeFile(42, 30);
		const { id, choices } = await placed(file, 'eb_2');
		await one.service.bringIn(id, choices, MAY);
		await worker()(going);
		const ending = copy({
			withTransaction: (work, options) =>
				transactions.withTransaction(async (context) => {
					await work(context);
					throw new Error('the server went away');
				}, options),
		});
		expect(await ending.rounds.lastSteps(new Date())).toBe(0);
		expect(await seen(id)).toEqual([]);
		const waiting = await imports.find(id);
		expect(waiting).toMatchObject({ state: 'last_step', waiting: { for: 'again', times: 1 } });
		// Not at once, but when its time has come.
		expect(await one.rounds.lastSteps(new Date(Date.parse(String(waiting?.waiting?.again)) - 1))).toBe(0);
		expect(await one.rounds.lastSteps(new Date(String(waiting?.waiting?.again)))).toBe(1);
		expect(await seen(id)).toEqual(shown(file));
	});

	it('knows what comes in, however many answer one row at one moment, and when a server stops in between', async () => {
		const { id } = await placed(madeFile(44, 40), 'eb_4');
		const { comesIn } = madeKind({ written });
		/** What the answers change, added up anew from every row somebody may answer. */
		const rightNow = async () => {
			const { rows, total } = await one.service.listed(id, { page: 1, show: 'all' }, MAY);
			expect(rows).toHaveLength(total);
			const changed = rows.map((row) => (comesIn(row).amount ?? 0n) - BigInt(row.sums.amount ?? 0));
			const file = (await imports.find(id)) as FileImport;
			expect(BigInt(file.answered.amount ?? 0)).toBe(changed.reduce((sum, paise) => sum + paise, 0n));
			return file;
		};
		const { rows } = await one.service.listed(id, { page: 1, show: 'all' }, MAY);
		expect(rows.length).toBeGreaterThan(3);
		const press = (at: number, row: number, amount: number, expectedUpdatedAt: string | null) =>
			(at % 2 ? one : other).service.answer(
				id,
				row,
				{ says: { amount: String(amount) }, expectedUpdatedAt },
				MAY,
			);
		const changed = { response: { issues: [{ code: 'import_changed' }] } };
		for (const [place, { row, answer }] of rows.entries()) {
			const looked = answer?.at ?? null;
			const ends = await raceAtOnce(4, (at) => press(at, row, place * 1_000 + at, looked));
			// Four looked at the same answer and say something else: the first counts, the others are told and write nothing.
			expect(done(ends)).toHaveLength(1);
			for (const end of ends) if (!end.ok) expect(end.error).toMatchObject(changed);
			const first = ends.findIndex((end) => end.ok);
			const stood = await rightNow();
			// Sent again by the one who was first, it changes nothing.
			expect((await press(0, row, place * 1_000 + first, looked)).choices).toBe(stood.choices);
			expect(await rightNow()).toEqual(stood);
		}
		const before = await rightNow();
		const ending = copy({
			withTransaction: (work, options) =>
				transactions.withTransaction(async (context) => {
					await work(context);
					throw new Error('the server went away');
				}, options),
		});
		const [now] = (await one.service.listed(id, { page: 1, show: 'all' }, MAY)).rows;
		const given = { says: { amount: '77' }, expectedUpdatedAt: now?.answer?.at ?? null };
		await expect(ending.service.answer(id, now?.row ?? 0, given, MAY)).rejects.toThrow('went away');
		expect(await rightNow()).toEqual(before);

		await one.service.bringIn(id, before.choices, MAY);
		await worker()(going);
		expect(await one.rounds.lastSteps(new Date())).toBe(1);
		const sum = (await seen(id)).reduce((all, { amount }) => all + BigInt(amount), 0n);
		expect(sum).toBe(BigInt(before.sums.amount ?? 0) + BigInt(before.answered.amount ?? 0));
	});

	it('leaves nothing of a file given up while it is being brought in', async () => {
		const { id, choices } = await placed(madeFile(43, 200), 'eb_3');
		await one.service.bringIn(id, choices, MAY);
		const [worked, given] = await Promise.allSettled([worker()(going), other.service.giveUp(id, MAY)]);
		expect(worked.status).toBe('fulfilled');
		if (given.status === 'fulfilled') expect(given.value.state).toBe('removing');
		await other.service.giveUp(id, MAY);
		await raceAtOnce(2, () => worker()(going));
		expect(faults).toEqual([]);
		expect(await imports.find(id)).toMatchObject({ state: 'given_up', tidied: true });
		expect(await things().countDocuments({ importId: id })).toBe(0);
		expect(files.files.size).toBe(0);
		expect(await seen(id)).toEqual([]);
	});
});
