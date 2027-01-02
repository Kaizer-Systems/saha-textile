import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { compare, CONSOLE_LIST, line, LIST, main, readSaves, tidied } from './check-saves-whole.mjs';
import { CONSOLE } from './code-calls.mjs';

/**
 * The guard that an operation is saved whole: which places it finds, which it leaves, and what it says. The services and
 * the store here are written into a folder of the test's own, one planted fault for each form it must catch.
 */
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const CORE = `
	export interface TransactionContext { session: unknown }
	export interface BoxPort {
		read(id: string, context?: TransactionContext): Promise<string>;
		save(id: string, context?: TransactionContext): Promise<boolean>;
		move(id: string): Promise<void>;
		moveWhole(id: string): Promise<void>;
	}
	export interface LogPort { append(line: string, context?: TransactionContext): Promise<void> }
	export interface Steps { withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> }`;
const STORE = `
	import type { BoxPort, TransactionContext, LogPort } from '@saha-textile/core-domain';
	declare const BoxModel: any;
	declare const PlaceModel: any;
	declare const LineModel: any;
	declare const sessionFrom: (context?: TransactionContext) => unknown;
	export class MongoBoxRepository implements BoxPort {
		async read(id: string) {
			return BoxModel.findById(id).lean();
		}
		async save(id: string, context?: TransactionContext) {
			await BoxModel.updateOne({ id }, { $set: { id } }, { session: sessionFrom(context) });
			return true;
		}
		async move(id: string) {
			await BoxModel.updateOne({ id }, { $set: { place: 'b' } });
			await PlaceModel.updateOne({ id: 'b' }, { $inc: { boxes: 1 } });
		}
		async moveWhole(id: string) {
			const session = await BoxModel.db.startSession();
			await session.withTransaction(async () => {
				await BoxModel.updateOne({ id }, { $set: { place: 'b' } }, { session });
				await PlaceModel.updateOne({ id: 'b' }, { $inc: { boxes: 1 } }, { session });
			});
		}
	}
	export class MongoLogRepository implements LogPort {
		async append(line: string, context?: TransactionContext) {
			await LineModel.create([{ line }], { session: sessionFrom(context) });
		}
	}`;

/** A store whose saves go through a helper that is handed the model, called a model or only typed as one. */
const HANDED_ON = `
	import type { TransactionContext } from '@saha-textile/core-domain';
	declare const TagModel: any;
	declare const sessionFrom: (context?: TransactionContext) => unknown;
	interface Model { updateOne(...given: unknown[]): Promise<unknown> }
	const versioned = (model: any, id: string, context?: TransactionContext) =>
		model.updateOne({ id }, { $inc: { version: 1 } }, { session: sessionFrom(context) });
	const ranked = (target: Model, id: string, context?: TransactionContext) =>
		target.updateOne({ id }, { $inc: { rank: 1 } }, { session: sessionFrom(context) });
	export class MongoTagRepository {
		async label(id: string, context?: TransactionContext) { await versioned(TagModel, id, context); }
		async rank(id: string, context?: TransactionContext) { await ranked(TagModel, id, context); }
	}`;

/** A repository of the test's own, with this service in its API, and with what else is given. */
function repository(service, list, more = {}) {
	const root = mkdtempSync(join(tmpdir(), 'saves-whole-'));
	folders.push(root);
	const files = {
		'apps/api/tsconfig.json':
			'{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext", "experimentalDecorators": true } }',
		'packages/core-domain/src/index.ts': CORE,
		'packages/adapters-db-mongo/src/index.ts': STORE,
		'apps/api/src/box.service.ts': `import type { BoxPort, TransactionContext, LogPort, Steps } from '@saha-textile/core-domain';\n${service}`,
		// A test's own saves are nobody's operation.
		'apps/api/src/box.service.test.ts':
			'export const x = async (box: any) => { await box.save("a"); await box.save("b"); };',
		...(list ? { [LIST]: JSON.stringify(list) } : {}),
		...more,
	};
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	return root;
}
const inService = (body) => `
	export class BoxService {
		constructor(private readonly box: BoxPort, private readonly log: LogPort, private readonly steps: Steps) {}
		${body}
	}`;
const STORES_OWN =
	'several MongoBoxRepository.move: MongoBoxRepository.move (its query) + MongoBoxRepository.move (its query)';
/** The service's findings in short; the store's own (`move` saves two rows without a step) is in each folder. */
const brief = (body, byItself = []) => {
	const found = readSaves(repository(inService(body)), byItself).places.map(
		({ kind, by, saves }) =>
			`${kind} ${by}: ${saves.map(({ what, many }) => what + (many ? ' *' : '')).join(' + ')}`,
	);
	assert.ok(found.includes(STORES_OWN), found.join('\n'));
	return found.filter((one) => one !== STORES_OWN);
};
const SAVE = 'MongoBoxRepository.save';
const LINE = 'MongoLogRepository.append';

describe('what is found', () => {
	test('a save and its line, each by itself', () => {
		assert.deepEqual(brief(`async take(id: string) { await this.box.save(id); await this.log.append(id); }`), [
			`several BoxService.take: ${SAVE} + ${LINE}`,
		]);
	});

	test('a save through a helper that is handed the model, known by its name or by its type', () => {
		const tags = 'packages/adapters-db-mongo/src/tags.ts';
		const root = repository(
			`import { MongoTagRepository } from '../../../${tags.replace('.ts', '')}';
			export class TagService {
				constructor(private readonly tags: MongoTagRepository, private readonly log: LogPort) {}
				async name(id: string) { await this.tags.label(id); await this.log.append(id); }
				async place(id: string) { await this.tags.rank(id); await this.log.append(id); }
			}`,
			null,
			{ [tags]: HANDED_ON },
		);
		const found = readSaves(root).places.filter(({ by }) => by.startsWith('TagService'));
		assert.deepEqual(
			found.map(({ by, saves }) => `${by}: ${saves.map(({ what }) => what).join(' + ')}`),
			[
				`TagService.name: MongoTagRepository.label + ${LINE}`,
				`TagService.place: MongoTagRepository.rank + ${LINE}`,
			],
		);
	});

	test('a line after the step that saved', () => {
		assert.deepEqual(
			brief(`async take(id: string) {
				const kept = await this.steps.withTransaction((context) => this.box.save(id, context));
				if (!kept) return;
				await this.log.append(id);
			}`),
			[`several BoxService.take: a step + ${LINE}`],
		);
	});

	test('two saves through other methods, named where they meet', () => {
		assert.deepEqual(
			brief(`async take(id: string) { await this.first(id); return this.second(id); }
				private first(id: string) { return this.box.save(id); }
				private second = async (id: string) => { await this.log.append(id); };`),
			['several BoxService.take: BoxService.first + BoxService.second'],
		);
	});

	test('the caller of an operation that is not whole, when it saves again itself', () => {
		assert.deepEqual(
			brief(`async whole(id: string) { return this.take(id); }
				async more(id: string) { await this.take(id); await this.box.save(id); }
				private async take(id: string) { await this.box.save(id); await this.log.append(id); }`),
			[`several BoxService.more: BoxService.take + ${SAVE}`, `several BoxService.take: ${SAVE} + ${LINE}`],
		);
	});

	test('one save for each row, in a loop, a list and a helper that is handed the save', () => {
		assert.deepEqual(
			brief(`async loop(ids: string[]) { for (const id of ids) await this.box.save(id); }
				async list(ids: string[]) { await Promise.all(ids.map((id) => this.box.save(id))); }
				async helped(ids: string[]) { await this.rows(ids, (id) => this.box.save(id)); }
				private async rows(ids: string[], work: (id: string) => Promise<unknown>) { for (const id of ids) await work(id); }`),
			[
				`each BoxService.helped: BoxService.rows *`,
				`each BoxService.list: ${SAVE} *`,
				`each BoxService.loop: ${SAVE} *`,
				'each BoxService.rows: work() *',
			],
		);
	});

	test('one save for each row only where the list is gone through, not at everyone who calls it', () => {
		assert.deepEqual(
			brief(`async all(ids: string[]) { for (const id of ids) await this.box.save(id); }
				caller(ids: string[]) { return this.all(ids); }
				async rounds(ids: string[]) { while (ids.length) await this.all(ids.splice(0, 5)); }`),
			[`each BoxService.all: ${SAVE} *`, 'each BoxService.rounds: BoxService.all *'],
		);
	});

	test('what a refusal saves after a save, but nothing of it at the caller', () => {
		assert.deepEqual(
			brief(`async asks(id: string) { await this.refuses(id); await this.box.save(id); }
				async counted(id: string) { await this.box.save('try'); await this.refuses(id); }
				private async refuses(id: string) {
					if (id === 'x') { await this.box.save('refused'); await this.log.append(id); throw new Error(id); }
				}`),
			[`several BoxService.refuses: ${SAVE} + ${LINE}`],
		);
	});

	test('a save round a function that saves, handed to a helper', () => {
		assert.deepEqual(
			brief(`take(id: string) { return this.logged(id, () => this.box.save(id)); }
				look(id: string) { return this.logged(id, () => this.box.read(id)); }
				private async logged<T>(id: string, work: () => Promise<T>) { const done = await work(); await this.log.append(id); return done; }`),
			[`several BoxService.logged: work() + ${LINE}`],
		);
	});

	test('a save after one that failed, and one in the cleaning up', () => {
		assert.deepEqual(
			brief(`async take(id: string) {
				await this.box.save('turn');
				try { await this.box.save(id); } catch { await this.log.append('failed'); }
			}
			async tidy(id: string) { try { return await this.box.save(id); } finally { await this.log.append(id); } }`),
			[`several BoxService.take: ${SAVE} + ${SAVE}`, `several BoxService.tidy: ${SAVE} + ${LINE}`],
		);
	});

	test('an operation inside a function that is handed on', () => {
		assert.deepEqual(
			brief(`start(jobs: { add(minutes: number, run: () => Promise<void>): void }) {
				jobs.add(5, async () => { await this.box.save('a'); await this.log.append('a'); });
			}`),
			[`several BoxService.start: ${SAVE} + ${LINE}`],
		);
	});

	test('two saves in a step for one caller and outside it for another', () => {
		const both = `private async both(id: string, context?: TransactionContext) { await this.box.save(id, context); await this.log.append(id, context); }`;
		const whole = `whole(id: string) { return this.steps.withTransaction((context) => this.both(id, context)); }`;
		assert.deepEqual(brief(`${whole} ${both}`), []);
		assert.deepEqual(brief(`${whole} half(id: string) { return this.both(id); } ${both}`), [
			`several BoxService.both: ${SAVE} + ${LINE}`,
		]);
	});
});

describe('what is left', () => {
	test('one step round everything, also through a helper and one step inside another', () => {
		assert.deepEqual(
			brief(`take(id: string) {
				return this.steps.withTransaction(async (context) => { await this.box.save(id, context); await this.log.append(id, context); });
			}
			helped(id: string) {
				return this.once(async (context) => { await this.box.save(id, context); await this.take(id); });
			}
			private once<T>(work: (context: TransactionContext) => Promise<T>) { return this.steps.withTransaction(work); }
			stores(id: string) { return this.box.moveWhole(id); }`),
			[],
		);
	});

	test('two ways of which only one is gone', () => {
		assert.deepEqual(
			brief(`async take(id: string, kind: string) {
				if (kind === 'a') return this.box.save(id);
				if (kind === 'b') { await this.box.save(id); } else { await this.log.append(id); }
			}
			async pick(id: string, kind: string) {
				switch (kind) {
					case 'a': return this.box.save(id);
					case 'b': throw new Error(id);
					default: return kind ? this.box.save(id) : this.log.append(id);
				}
			}`),
			[],
		);
	});

	test('a save tried again until it is taken', () => {
		assert.deepEqual(
			brief(`async take(id: string) {
				for (let turn = 0; ; turn += 1) {
					try { return await this.box.save(id + turn); } catch (error) { if (turn > 3) throw error; }
				}
			}`),
			[],
		);
	});

	test('a function that joins the step it is given, and opens one otherwise', () => {
		assert.deepEqual(
			brief(`take(id: string, context?: TransactionContext) {
				if (context) return this.both(id, context);
				return this.steps.withTransaction((step) => this.both(id, step));
			}
			short(id: string, context?: TransactionContext) {
				return context ? this.both(id, context) : this.steps.withTransaction((step) => this.both(id, step));
			}
			either(id: string, context?: TransactionContext) {
				if (!context) return this.steps.withTransaction((step) => this.both(id, step));
				return this.both(id, context);
			}
			private async both(id: string, context: TransactionContext) { await this.box.save(id, context); await this.log.append(id, context); }`),
			[],
		);
	});

	test('a function that is always given a step, whoever calls it', () => {
		assert.deepEqual(
			brief(
				`async both(id: string, context: TransactionContext) { await this.box.save(id, context); await this.log.append(id, context); }`,
			),
			[],
		);
	});

	test('the way without steps, that only a service made by hand in a test takes', () => {
		assert.deepEqual(
			brief(`private readonly transactions: Steps | null = null;
			take(id: string) {
				const save = async () => { await this.box.save(id); await this.log.append(id); };
				return this.transactions ? this.transactions.withTransaction(save) : save();
			}
			helped(id: string) {
				return this.inStep(async () => { await this.box.save(id); await this.log.append(id); });
			}
			private inStep<T>(write: () => Promise<T>) { return this.transactions ? this.transactions.withTransaction(write) : write(); }
			async bare(id: string) {
				if (!this.transactions) { await this.box.save(id); await this.log.append(id); return; }
				await this.transactions.withTransaction(() => this.box.save(id));
			}`),
			[],
		);
	});

	test('what stands for itself, by name, and which of the names save at all', () => {
		const body = `async take(id: string) { await this.count(); await this.box.save(id); }
			private count() { return this.box.save('count'); }
			private quiet() { return this.box.read('a'); }`;
		assert.deepEqual(brief(body), [`several BoxService.take: BoxService.count + ${SAVE}`]);
		const byItself = ['BoxService.count', 'BoxService.quiet', 'BoxService.gone'];
		assert.deepEqual(brief(body, byItself), []);
		assert.deepEqual([...readSaves(repository(inService(body)), byItself).used], ['BoxService.count']);
	});

	test('counted: the operations that save one record, and those that save everything in one step', () => {
		const { once, inStep } = readSaves(
			repository(
				inService(`one(id: string) { return this.box.save(id); }
				two(id: string) { return this.one(id); }
				rows(ids: string[]) { return Promise.all(ids.map((id) => this.box.save(id))); }
				whole(id: string) { return this.logged(id); }
				private logged(id: string) {
					return this.steps.withTransaction(async (context) => { await this.box.save(id, context); await this.log.append(id, context); });
				}
				look(id: string) { return this.box.read(id); }
				again(id: string, turns: number): Promise<unknown> { return turns ? this.again(id, turns - 1) : this.box.save(id); }`),
			),
		);
		// `two`; `whole` and the store's own `moveWhole`. One that only calls itself is nobody's operation.
		assert.deepEqual({ once, inStep }, { once: 1, inStep: 2 });
	});

	test('reads, and a function that nothing runs', () => {
		assert.deepEqual(
			brief(
				`async take(id: string) { await this.box.read(id); await this.box.save(id); return this.box.read(id); }`,
			),
			[],
		);
	});
});

describe('the list', () => {
	const place = (kind, by, saves = 0) => ({ kind, by, at: 'a.ts:1', saves: Array(saves).fill('A.save'), way: [] });
	const reason = 'Pressing it again finds what is there and does the rest: nothing is lost by a stop.';

	test('holds a place by its kind and name, and names an entry nothing matches', () => {
		const { refused, stale, unexplained } = compare([place('several', 'A.take'), place('each', 'A.take')], {
			several: [{ in: ['A.take', 'A.gone'], reason }],
			each: [{ in: ['B.gone'], reason: 'fine' }],
		});
		assert.deepEqual(refused, [place('each', 'A.take')]);
		assert.deepEqual(stale, ['several A.gone', 'each B.gone']);
		assert.deepEqual(
			unexplained.map((entry) => entry.in),
			[['B.gone']],
		);
	});

	test('names what stands for itself no more, and what has no reason to', () => {
		const list = {
			byItself: [
				{ in: ['A.count', 'A.gone'], reason },
				{ in: ['A.other'], reason: 'fine' },
			],
		};
		const { refused, stale, unexplained } = compare([], list, new Set(['A.count', 'A.other']));
		assert.deepEqual(refused, []);
		assert.deepEqual(stale, ['A.gone']);
		assert.deepEqual(
			unexplained.map((entry) => entry.in),
			[['A.other']],
		);
	});

	test('may be empty', () => {
		assert.deepEqual(compare([], {}), { refused: [], grown: [], stale: [], unexplained: [], older: 0 });
	});

	test('lets an older place be, refuses one that saves more often than it did, and names one that was repaired', () => {
		const toDo = {
			stock: { several: { 'A.take': 2, 'A.grew': 1, 'A.gone': 2 }, each: ['A.rows', 'A.goneToo'] },
			orders: { each: [] },
		};
		const places = [
			place('several', 'A.take', 2),
			place('several', 'A.grew', 3),
			place('each', 'A.rows'),
			place('each', 'A.new'),
		];
		const { refused, grown, stale, older } = compare(places, { toDo });
		assert.deepEqual(refused, [place('each', 'A.new')]);
		assert.deepEqual(grown, [place('several', 'A.grew', 3)]);
		assert.deepEqual(stale, ['several A.gone', 'each A.goneToo']);
		assert.equal(older, 5);
	});

	test('takes off what was repaired, and adds nothing', () => {
		const toDo = {
			stock: { several: { 'A.take': 5, 'A.grew': 1, 'A.gone': 2 }, each: ['A.rows', 'A.goneToo'] },
			orders: { several: { 'B.gone': 2 } },
			pay: { each: ['A.rows'] },
		};
		const places = [
			place('several', 'A.take', 2),
			place('several', 'A.grew', 3),
			place('each', 'A.rows'),
			place('each', 'A.new'),
		];
		assert.deepEqual(tidied(places, toDo), {
			stock: { several: { 'A.take': 2, 'A.grew': 1 }, each: ['A.rows'] },
			pay: { several: {}, each: ['A.rows'] },
		});
		assert.deepEqual(tidied(places), {});
	});
});

describe('what it says', () => {
	const service = inService(`async take(id: string) { await this.box.save(id); await this.log.append(id); }
		async all(ids: string[]) { for (const id of ids) await this.box.save(id); }`);
	const reason = 'Pressing it again finds what is there and does the rest: nothing is lost by a stop.';
	const run = (list, argv = []) => {
		const said = [];
		const code = main(argv, repository(service, list), (text) => said.push(text));
		return { code, said: said.join('\n') };
	};
	const whole = {
		several: [{ in: ['BoxService.take', 'MongoBoxRepository.move'], reason }],
		each: [{ in: ['BoxService.all'], reason }],
	};

	test('each finding with its saves and the way to it', () => {
		const [found] = readSaves(repository(service)).places.filter(({ by }) => by === 'BoxService.take');
		assert.equal(
			line(found),
			[
				'apps/api/src/box.service.ts:5  BoxService.take saves 2 times, each by itself:',
				'    apps/api/src/box.service.ts:5  MongoBoxRepository.save',
				'    apps/api/src/box.service.ts:5  MongoLogRepository.append',
				'    the way: BoxService.take (apps/api/src/box.service.ts:5)',
			].join('\n'),
		);
	});

	test('fails on one the list does not hold, on one it holds for nothing and on one without a reason', () => {
		const { code, said } = run({
			several: [{ in: ['MongoBoxRepository.move', 'BoxService.gone'], reason: 'fine' }],
		});
		assert.equal(code, 1);
		assert.match(said, /BoxService\.all saves once for each row/);
		assert.match(said, /2 new\. A server that stops/);
		assert.match(said, /several BoxService\.gone is not found any more/);
		assert.match(said, /say why for MongoBoxRepository\.move, BoxService\.gone/);
	});

	test('leaves out what stands for itself', () => {
		const list = {
			byItself: [{ in: ['MongoLogRepository.append'], reason }],
			several: [{ in: ['MongoBoxRepository.move'], reason }],
			each: whole.each,
		};
		assert.equal(run(list).code, 0);
	});

	test('passes when each has its reason', () => {
		assert.deepEqual(run(whole), {
			code: 0,
			said: 'Saves whole: 0 operations save one record, 1 everything in one step; 3 functions save in more than one, each with its reason, and 0 older ones are still to be repaired.',
		});
	});

	test('lets an older place be until it saves more often, and takes it off with --tidy once it is repaired', () => {
		const older = (take) => ({
			each: whole.each,
			toDo: { box: { several: { 'BoxService.take': take, 'MongoBoxRepository.move': 2, 'BoxService.gone': 2 } } },
		});
		const { code, said } = run(older(1));
		assert.equal(code, 1);
		assert.match(said, /BoxService\.take saves 2 times/);
		assert.match(said, /1 older saved less often than now/);
		assert.match(said, /several BoxService\.gone is not found any more/);

		const root = repository(service, older(3));
		const lines = [];
		assert.equal(
			main(['--tidy'], root, (text) => lines.push(text)),
			0,
		);
		assert.deepEqual(lines, [`${LIST}: 1 repaired places taken off \`toDo\`.`]);
		const list = JSON.parse(readFileSync(join(root, LIST), 'utf8'));
		assert.deepEqual(list, {
			each: whole.each,
			toDo: { box: { several: { 'BoxService.take': 2, 'MongoBoxRepository.move': 2 }, each: [] } },
		});
		assert.equal(
			main([], root, () => undefined),
			0,
		);
	});

	test('tidies a list that holds no older place', () => {
		const root = repository(service, whole);
		const lines = [];
		main(['--tidy'], root, (text) => lines.push(text));
		assert.deepEqual(lines, [`${LIST}: 0 repaired places taken off \`toDo\`.`]);
	});

	test('gives every place with --all', () => {
		const { code, said } = run(whole, ['--all']);
		assert.equal(code, 0);
		assert.deepEqual(
			JSON.parse(said).map(({ kind, by }) => `${kind} ${by}`),
			['each BoxService.all', 'several BoxService.take', 'several MongoBoxRepository.move'],
		);
	});
});

describe('the Release Console', () => {
	const DATABASE = `
		export class DatabaseSync { exec(sql: string): void {} prepare(sql: string): Statement { return new Statement(); } }
		export class Statement { run(...values: unknown[]): void {} get(...values: unknown[]): unknown { return null; } all(): unknown[] { return []; } }
		export function oneStep<T>(db: DatabaseSync, work: () => T): T { return work(); }
		export class ConsoleStore {
			private readonly handle = new DatabaseSync();
			db(): DatabaseSync { return this.handle; }
			step<T>(work: () => T): T { return oneStep(this.db(), work); }
			audit(line: string): void { this.db().prepare('INSERT INTO audit (line) VALUES (?)').run(line); }
		}`;
	const places = (body) => ({
		'apps/release-console-api/tsconfig.json':
			'{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext", "experimentalDecorators": true } }',
		'apps/release-console-api/src/store.ts': DATABASE,
		'apps/release-console-api/src/places.ts': `
			import { ConsoleStore, DatabaseSync, oneStep } from './store';
			const SQL = { move: 'UPDATE places SET at = ? WHERE id = ?' };
			const TABLE = 'CREATE TABLE IF NOT EXISTS places (id TEXT); CREATE INDEX IF NOT EXISTS by_id ON places (id)';
			export class Places {
				constructor(private readonly store: ConsoleStore) {}
				${body}
			}`,
		// What only the tests use is nobody's operation.
		'apps/release-console-api/src/places.fixture.ts':
			"import { Places } from './places'; export const both = (places: any) => { places.one('a'); places.one('b'); };",
	});
	const found = (body, byItself = []) =>
		readSaves(repository('', undefined, places(body)), byItself, CONSOLE).places.map(
			({ kind, by, saves }) =>
				`${kind} ${by}: ${saves.map(({ what, many }) => what + (many ? ' *' : '')).join(' + ')}`,
		);
	const MOVED = 'Places.move (its query)';
	const AUDIT = 'ConsoleStore.audit';

	test('a change and its audit line, each by itself, however its SQL is written', () => {
		assert.deepEqual(
			found(`move(id: string) { this.store.db().prepare(SQL.move).run('b', id); this.store.audit(id); }`),
			[`several Places.move: ${MOVED} + ${AUDIT}`],
		);
		assert.deepEqual(
			found(`move(id: string) {
				const change = this.store.db().prepare(\`\${SQL.move} AND at IS NOT NULL\`);
				this.store.db().exec("DELETE FROM places WHERE id = 'old'");
				change.run('b', id);
			}`),
			[`several Places.move: ${MOVED} + ${MOVED}`],
		);
	});

	test('one change for each row', () => {
		assert.deepEqual(found(`move(ids: string[]) { for (const id of ids) this.store.audit(id); }`), [
			`each Places.move: ${AUDIT} *`,
		]);
	});

	test('leaves a step of the store, one of its database, a table that is made, and what is only read', () => {
		assert.deepEqual(
			found(`move(id: string) {
				this.store.step(() => { this.store.db().prepare(SQL.move).run('b', id); this.store.audit(id); });
			}
			moved(db: DatabaseSync, id: string) {
				oneStep(db, () => { db.prepare(SQL.move).run('b', id); db.prepare(SQL.move).run('c', id); });
			}
			made(id: string) {
				this.store.db().exec(TABLE);
				this.store.db().prepare('SELECT at FROM places WHERE id = ?').get(id);
				this.store.audit(id);
			}`),
			[],
		);
	});

	test('a step of another class is none', () => {
		assert.deepEqual(
			found(`move(id: string) { this.step(() => { this.store.audit(id); this.store.audit('b'); }); }
				private step(work: () => void) { work(); }`),
			[`several Places.move: ${AUDIT} + ${AUDIT}`],
		);
	});

	test("is held against a list of its own, beside the shop's", () => {
		const reason = 'Pressing it again finds what is there and does the rest: nothing is lost by a stop.';
		const shop = { several: [{ in: ['MongoBoxRepository.move'], reason }] };
		const body = `move(id: string) { this.store.db().prepare(SQL.move).run('b', id); this.store.audit(id); }`;
		const run = (list, argv = []) => {
			const said = [];
			const root = repository('', shop, { ...places(body), [CONSOLE_LIST]: JSON.stringify(list) });
			return { code: main(argv, root, (text) => said.push(text)), said: said.join('\n'), root };
		};
		const refused = run({});
		assert.equal(refused.code, 1);
		assert.match(refused.said, /^Saves whole: /m);
		assert.match(refused.said, /Places\.move saves 2 times/);
		assert.match(refused.said, /`ConsoleStore\.step`/);
		assert.match(refused.said, /name the place in scripts\/console-saves-not-whole\.json/);

		const held = { several: [{ in: ['Places.move'], reason }] };
		const { code, said } = run(held);
		assert.equal(code, 0);
		assert.match(
			said,
			/Saves whole in the Release Console: 0 operations save one record, 0 everything in one step; 1 functions/,
		);
		assert.deepEqual(
			JSON.parse(run(held, ['--all']).said).map(({ kind, by }) => `${kind} ${by}`),
			['several MongoBoxRepository.move', 'several Places.move'],
		);

		const tidy = run({ ...held, toDo: { places: { several: { 'Places.gone': 2 } } } }, ['--tidy']);
		assert.equal(tidy.code, 0);
		assert.match(tidy.said, /console-saves-not-whole\.json: 1 repaired places taken off/);
		assert.deepEqual(JSON.parse(readFileSync(join(tidy.root, CONSOLE_LIST), 'utf8')), { ...held, toDo: {} });
	});
});
