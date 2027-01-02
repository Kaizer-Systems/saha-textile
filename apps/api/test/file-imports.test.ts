import { setTimeout as sleep } from 'node:timers/promises';

import { type FileImport, type FileImportRowsShown, FileImportView } from '@saha-textile/contracts';
import { ImportRefusedError, type ImportAsked } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { FileImportRounds } from '../src/file-imports/file-import-rounds';
import { FileImportsController } from '../src/file-imports/file-imports.controller';
import { FileImportsService, type ImportKindHere } from '../src/file-imports/file-imports.service';
import type { JobDefinition } from '../src/infra/cluster';
import { fileImportRound, IMPORT_BYTES, ROUND_MS } from '../src/worker/file-import-round';

const DAY_MS = 24 * 3_600_000;
const NOW = new Date('2027-01-02T04:00:00.000Z');
const FILE: FileImport = {
	id: 'imp_1',
	kind: 'parcels',
	placeId: 'eb_1',
	state: 'placing',
	run: 4,
	file: { name: 'list.csv', bytes: 90, sameness: 's', key: 'imports/imp_1/k', uploadId: null, parts: 0, etag: 'e' },
	head: null,
	columns: null,
	at: { byte: 90, line: 4, number: 4, row: 4 },
	rows: 3,
	sums: {},
	answered: {},
	marks: {},
	found: {},
	open: 0,
	listed: 7,
	basis: 'v1',
	check: {},
	choices: 2,
	begun: 0,
	singlyTo: 0,
	written: false,
	tidied: false,
	waiting: null,
	trouble: null,
	startedBy: 'adm_1',
	broughtInBy: null,
	startedAt: NOW.toISOString(),
	movedAt: NOW.toISOString(),
	endedAt: null,
};
const MAY = { userId: 'adm_1', permissions: ['expense_bill.create'] } as unknown as AuthenticatedPrincipal;
const MAY_NOT = { userId: 'adm_2', permissions: ['expense_bill.index'] } as unknown as AuthenticatedPrincipal;
/** What the desk answers; core's own tests try the desk itself. */
const answers = (over: Partial<FileImport> = {}) =>
	vi.fn(async (..._given: unknown[]): Promise<FileImport> => ({ ...FILE, ...over }));

function bench(found: FileImport | null = FILE) {
	const toTell = vi.fn(async (_asked: unknown): Promise<FileImport[]> => []);
	const imports = { find: vi.fn(async () => found), toTell };
	const rows = { listed: vi.fn(async (): Promise<{ answer: unknown }[]> => []), needed: vi.fn(async () => 2) };
	const names = new Map([
		['adm_1', 'Accounts Office'],
		['adm_2', 'Head Office'],
	]);
	const people = {
		namesOf: vi.fn(async (ids: string[]) => new Map([...names].filter(([id]) => ids.includes(id)))),
	};
	const access = { isAdministrator: vi.fn(async () => false) };
	const service = new FileImportsService(
		imports as never,
		rows as never,
		people as never,
		access,
		{} as never,
		{} as never,
	);
	service.onLastStep({ kind: 'parcels', permission: 'expense_bill.create' } as unknown as ImportKindHere);
	return { service, imports, rows, people, access, controller: new FileImportsController(service) };
}
const refusal = (error: unknown) => {
	const { status, response } = error as {
		status: number;
		response: { issues: [{ code: string; params?: unknown }] };
	};
	return { status, code: response.issues?.[0].code, params: response.issues?.[0].params };
};

describe('the routes of a file that is brought in', () => {
	it('shows it without where its file lies, and its marked rows 50 a page', async () => {
		const waits = { ...FILE, open: 1 };
		const { controller, rows, people } = bench(waits);
		const view = await controller.view('imp_1', MAY);
		expect(view).toEqual(FileImportView.parse(waits));
		expect(JSON.stringify(view)).not.toMatch(/imports\/|etag|basis/);
		const counts = { listed: 7, needed: 2 };
		const asked = (show: FileImportRowsShown, page = 1) => controller.rows('imp_1', { page, show }, MAY);
		expect(await asked('all', 3)).toEqual({ rows: [], total: 7, ...counts, names: {} });
		expect(rows.listed).toHaveBeenCalledWith('imp_1', { page: 3, pageSize: 50, show: 'all' });
		expect(await asked('open')).toMatchObject({ total: 1, ...counts });
		expect(await asked('answered')).toMatchObject({ total: 1, ...counts });
		expect(await asked('marked')).toMatchObject({ total: 5, ...counts });
		// Who answered them, each asked for once.
		const answer = (by: string | null) => ({ answer: { says: {}, by, at: NOW.toISOString() } });
		const answered = [answer('adm_2'), { answer: null }, answer('adm_2'), answer(null)];
		rows.listed.mockResolvedValueOnce(answered);
		expect(await asked('all')).toMatchObject({ rows: answered, names: { adm_2: 'Head Office' } });
		expect(people.namesOf).toHaveBeenLastCalledWith(['adm_2']);
	});

	it('tells the bell of a person’s own files of the last day, and an Administrator of those that wait for room', async () => {
		const { service, controller, imports, access } = bench();
		const strange = { ...FILE, id: 'imp_2', kind: 'others' as never };
		imports.toTell.mockResolvedValue([FILE, strange]);
		// A kind nobody knows here stays out of it; so does where the file lies.
		const told = await service.toTell(MAY, new Date('2027-01-02T10:00:00.000Z'));
		expect(told).toEqual([FileImportView.parse(FILE)]);
		const since = '2027-01-01T10:00:00.000Z';
		expect(imports.toTell).toHaveBeenLastCalledWith({ by: 'adm_1', since, room: false, most: 20 });
		access.isAdministrator.mockResolvedValueOnce(true);
		expect(await controller.toTell(MAY)).toHaveLength(1);
		expect(access.isAdministrator).toHaveBeenLastCalledWith('adm_1');
		expect(imports.toTell).toHaveBeenLastCalledWith(expect.objectContaining({ room: true }));
		// Whoever may no longer bring in files of a kind isn't told of them either.
		expect(await controller.toTell(MAY_NOT)).toEqual([]);
	});

	it('hands each press on, for whoever may bring in files of its kind', async () => {
		const { controller, service } = bench();
		const { desk } = service;
		const presses = {
			fileFinished: () => controller.fileFinished('imp_1', MAY),
			pickColumns: () => controller.columns('imp_1', { columns: { amount: 2 } }, MAY),
			answer: () => controller.answer('imp_1', 5, { says: { amount: '12' }, expectedUpdatedAt: null }, MAY),
			bringIn: () => controller.bringIn('imp_1', { choices: 2 }, MAY),
			chooseAgain: () => controller.chooseAgain('imp_1', MAY),
			giveUp: () => controller.giveUp('imp_1', MAY),
			undo: () => controller.undo('imp_1', MAY),
		} as const;
		const given = {
			fileFinished: ['imp_1'],
			pickColumns: ['imp_1', { amount: 2 }],
			answer: ['imp_1', 5, { says: { amount: '12' }, expectedUpdatedAt: null }, 'adm_1'],
			bringIn: ['imp_1', 2, 'adm_1'],
			chooseAgain: ['imp_1'],
			giveUp: ['imp_1'],
			undo: ['imp_1', 'adm_1'],
		} as const;
		for (const [name, press] of Object.entries(presses) as [
			keyof typeof presses,
			() => Promise<FileImportView>,
		][]) {
			const asked = answers({ state: 'reading' });
			vi.spyOn(desk, name).mockImplementation(asked as never);
			expect((await press()).state, name).toBe('reading');
			expect(asked, name).toHaveBeenCalledWith(...given[name]);
		}
		const parts = { partBytes: 16, arrived: [], urls: [{ partNumber: 2, url: 'https://storage/2' }] };
		vi.spyOn(desk, 'uploadParts').mockResolvedValue(parts);
		expect(await controller.parts('imp_1', { numbers: [2] }, MAY)).toEqual(parts);
	});

	it('is closed to whoever may not, whatever they press, and for a kind nobody knows here', async () => {
		const { controller, service } = bench();
		const pressed = vi.spyOn(service.desk, 'giveUp');
		for (const press of [
			controller.view('imp_1', MAY_NOT),
			controller.rows('imp_1', { page: 1, show: 'all' }, MAY_NOT),
			controller.parts('imp_1', { numbers: [] }, MAY_NOT),
			controller.giveUp('imp_1', MAY_NOT),
		])
			await expect(press).rejects.toMatchObject({ status: 403 });
		expect(pressed).not.toHaveBeenCalled();
		const strange = bench({ ...FILE, kind: 'others' as never });
		await expect(strange.controller.view('imp_1', MAY)).rejects.toMatchObject({ status: 403 });
		const none = bench(null);
		expect(refusal(await none.controller.view('imp_1', MAY).catch((error: unknown) => error))).toMatchObject({
			status: 404,
			code: 'import_not_found',
		});
	});

	it('says in a code why something isn’t done, and lets another fault through', async () => {
		const { controller, service } = bench();
		const { desk } = service;
		const why = async (press: Promise<unknown>) => refusal(await press.catch((error: unknown) => error));
		vi.spyOn(desk, 'bringIn').mockRejectedValueOnce(new ImportRefusedError('import_rows_open', FILE));
		expect(await why(controller.bringIn('imp_1', { choices: 2 }, MAY))).toEqual({
			status: 409,
			code: 'import_rows_open',
			params: { importId: 'imp_1', state: 'placing' },
		});
		vi.spyOn(desk, 'giveUp').mockRejectedValueOnce(new ImportRefusedError('import_not_found'));
		expect(await why(controller.giveUp('imp_1', MAY))).toMatchObject({ status: 404, code: 'import_not_found' });
		vi.spyOn(desk, 'chooseAgain').mockRejectedValueOnce(new Error('the database was away'));
		await expect(controller.chooseAgain('imp_1', MAY)).rejects.toThrow('the database was away');
		// The kind's own reason why it can't be taken back.
		const used = { code: 'ledger_used', number: 4, details: { ledger: 'Freight' } };
		vi.spyOn(desk, 'undo').mockResolvedValueOnce(used);
		expect(await why(controller.undo('imp_1', MAY))).toEqual({
			status: 409,
			code: 'import_undo_refused',
			params: { reason: 'ledger_used', ledger: 'Freight' },
		});
	});

	it('begins one for a record whose own route asked for it', async () => {
		const { service } = bench();
		const asked: ImportAsked = {
			kind: 'parcels',
			placeId: 'eb_1',
			name: 'a.csv',
			bytes: 9,
			sameness: 's',
			by: null,
		};
		const start = vi.spyOn(service.desk, 'start').mockResolvedValueOnce({ ...FILE, state: 'arriving' });
		expect(await service.start(asked)).toMatchObject({ id: 'imp_1', state: 'arriving' });
		expect(start).toHaveBeenCalledWith(asked);
		start.mockRejectedValueOnce(new ImportRefusedError('import_under_way', FILE));
		expect(refusal(await service.start(asked).catch((error: unknown) => error))).toMatchObject({
			code: 'import_under_way',
			params: { importId: 'imp_1' },
		});
	});

	it('gives each import an id of its own', async () => {
		const start = vi.fn(async () => ({ uploadId: 'up' }));
		const inserted: string[] = [];
		const imports = {
			underWay: async () => null,
			insert: async (made: FileImport) => void inserted.push(made.id),
			change: async (_id: string, _from: unknown, to: Partial<FileImport>) => ({ ...FILE, ...to }),
		};
		const transactions = { withTransaction: async (work: (context: unknown) => unknown) => work({}) };
		const files = { startMultipartUpload: start };
		const service = new FileImportsService(
			imports as never,
			{} as never,
			{} as never,
			{} as never,
			files as never,
			transactions as never,
		);
		service.onLastStep({ kind: 'parcels', permission: 'expense_bill.create' } as unknown as ImportKindHere);
		const asked = { kind: 'parcels' as const, placeId: 'eb_1', name: 'a.csv', bytes: 9, sameness: 's', by: null };
		await service.start(asked);
		await service.start(asked);
		expect(new Set(inserted).size).toBe(2);
		for (const id of inserted) expect(id).toMatch(/^imp_[0-9a-f-]{36}$/);
	});
});

describe('the API’s timed jobs for files that are brought in', () => {
	function rounds(waiting: FileImport[] = [], quiet: FileImport[] = []) {
		const jobs: JobDefinition[] = [];
		const imports = { atLastStep: vi.fn(async () => waiting), quietUploads: vi.fn(async () => quiet) };
		const desk = {
			lastStep: vi.fn(async (file: FileImport): Promise<FileImport | null> => ({ ...file, state: 'brought_in' })),
			lastStepFailed: vi.fn(async () => undefined),
			giveUpForgotten: vi.fn(async () => true),
		};
		const own = new FileImportRounds(
			imports as never,
			{ desk } as never,
			{ register: (job: JobDefinition) => void jobs.push(job) } as never,
		);
		own.onModuleInit();
		const run = (name: string, signal = new AbortController().signal) =>
			jobs.find((job) => job.name === name)?.run({ signal } as never);
		return { jobs, imports, desk, run };
	}
	const two = [FILE, { ...FILE, id: 'imp_2' }];

	it('lets each that is checked count; one that fails is asked for again and stops none', async () => {
		const { desk, run, jobs } = rounds(two);
		expect(jobs.map(({ name, every, leaseMs }) => [name, every, leaseMs])).toEqual([
			['file-import-last-steps', 3_000, 60_000],
			['file-import-forgotten', 3_600_000, 60_000],
		]);
		expect(await run('file-import-last-steps')).toBe('2 brought in');
		desk.lastStep.mockRejectedValueOnce(new Error('the database was away'));
		expect(await run('file-import-last-steps')).toBe('1 brought in');
		expect(desk.lastStepFailed).toHaveBeenCalledWith(two[0]);
		// One that was refused, or that another copy took, isn't counted.
		desk.lastStep.mockResolvedValueOnce({ ...FILE, state: 'needs_you' }).mockResolvedValueOnce(null);
		expect(await run('file-import-last-steps')).toBeUndefined();
	});

	it('gives up what nobody went on with for a day', async () => {
		const { desk, run, imports } = rounds([], two);
		const before = Date.now() - DAY_MS;
		expect(await run('file-import-forgotten')).toBe('2 given up, never finished in a day');
		const [asked] = imports.quietUploads.mock.calls[0] as unknown as [string];
		expect(Math.abs(Date.parse(asked) - before)).toBeLessThan(5_000);
		desk.giveUpForgotten.mockRejectedValueOnce(new Error('no storage')).mockResolvedValueOnce(false);
		expect(await run('file-import-forgotten')).toBeUndefined();
	});

	it('stops between two when its copy is told to stop', async () => {
		const { desk, run } = rounds(two, two);
		const stopped = AbortSignal.abort();
		expect(await run('file-import-last-steps', stopped)).toBeUndefined();
		expect(await run('file-import-forgotten', stopped)).toBeUndefined();
		expect(desk.lastStep).not.toHaveBeenCalled();
		expect(desk.giveUpForgotten).not.toHaveBeenCalled();
	});
});

describe('the worker’s round for files that are brought in', () => {
	const removing: FileImport = { ...FILE, state: 'removing', written: true };

	function worker(rowsEach: number) {
		let file = removing;
		const taken: number[] = [];
		const asked: number[] = [];
		const parts = {
			imports: {
				nextForWork: async () => file,
				change: async (_id: string, _from: unknown, to: Partial<FileImport>) => (file = { ...file, ...to }),
			},
			transactions: { withTransaction: async (work: (context: unknown) => unknown) => work({}) },
			works: [
				{
					kind: 'parcels',
					takeAway: async (_file: FileImport, most: number) => {
						taken.push(most);
						return rowsEach < 0 ? most : rowsEach;
					},
				},
			],
			onFault: (error: unknown) => {
				throw error;
			},
		};
		const beside = async <Result>(bytes: number, work: () => Promise<Result>) => {
			asked.push(bytes);
			return work();
		};
		return { taken, asked, round: fileImportRound(parts as never, beside) };
	}

	it('ends when its time is over, and asks for its room each time', async () => {
		const { taken, asked, round } = worker(-1);
		let clock = NOW.getTime();
		// A batch of any size takes five seconds here.
		const time = vi.spyOn(Date, 'now').mockImplementation(() => (clock += ROUND_MS / 4));
		await round(new AbortController().signal);
		time.mockRestore();
		expect(asked).toEqual([IMPORT_BYTES]);
		expect(taken.length).toBe(3);
	});

	it('ends when the worker is told to stop', async () => {
		const { taken, round } = worker(-1);
		const stop = new AbortController();
		const until = vi.spyOn(taken, 'push').mockImplementation(function (this: number[], ...given) {
			this[this.length] = given[0] as number;
			if (this.length === 2) stop.abort();
			return this.length;
		});
		await round(stop.signal);
		until.mockRestore();
		expect(taken).toHaveLength(2);
	});

	it('reads a file in its own letters, and rests after a batch while the database answers slowly', async () => {
		const text = '\uFEFFAWB,Amount ₹\nT1,5.00\n';
		const bytes = new TextEncoder().encode(text);
		const own = { ...removing.file, bytes: bytes.byteLength };
		let file: FileImport = { ...removing, state: 'reading', head: null, file: own };
		const looks: number[] = [];
		const parts = {
			imports: {
				nextForWork: async () => {
					looks.push(rested.mock.calls.length);
					if (looks.length > 1) return null;
					// A look this long says that the database has much to do.
					await sleep(80);
					return file;
				},
				change: async (_id: string, _from: unknown, to: Partial<FileImport>) => (file = { ...file, ...to }),
			},
			transactions: { withTransaction: async (work: (context: unknown) => unknown) => work({}) },
			database: { room: async () => null },
			files: {
				async *readFrom() {
					// A letter of three bytes stands in two pieces.
					yield bytes.slice(0, 15);
					yield bytes.slice(15);
				},
			},
			works: [{ kind: 'parcels', takeAway: async (_file: FileImport, most: number) => most }],
			onFault: (error: unknown) => {
				throw error;
			},
		};
		const rested = vi.spyOn(globalThis, 'setTimeout');
		await fileImportRound(parts as never, (_bytes, work) => work())(new AbortController().signal);
		expect(file.head?.heading).toEqual(['AWB', 'Amount ₹']);
		expect(looks).toEqual([0, 0]);
		looks.length = 0;
		file = { ...file, state: 'removing' };
		await fileImportRound(parts as never, (_bytes, work) => work())(new AbortController().signal);
		expect(looks).toEqual([0, 1]);
		rested.mockRestore();
	});
});
