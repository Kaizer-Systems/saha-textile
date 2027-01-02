import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { compare, line, LIST, main, placesOutside } from './check-steps-read-inside.mjs';

/**
 * The guard that a step reads and saves inside itself: which places it finds from a `withTransaction` on, which it leaves,
 * and what it says. The services and the store here are written into a folder of the test's own.
 */
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const CORE = `
	export interface Context { session: unknown }
	export interface BoxPort {
		read(id: string, context?: Context): Promise<string>;
		peek(id: string): Promise<string>;
		save(id: string): Promise<void>;
		count(id: string, context?: Context): Promise<number>;
		open(id: string): Promise<string[]>;
		close(id: string): Promise<void>;
	}
	export interface Steps { withTransaction<T>(work: (context: Context) => Promise<T>): Promise<T> }`;
const STORE = `
	import type { BoxPort, Context } from '@saha-textile/core-domain';
	declare const BoxModel: any;
	declare const sessionFrom: (context?: Context) => unknown;
	export class MongoBoxRepository implements BoxPort {
		async read(id: string, context?: Context) {
			return BoxModel.findById(id).session(sessionFrom(context) ?? null).lean();
		}
		async peek(id: string) {
			return this.row(id);
		}
		private row(id: string) {
			return BoxModel.findOne({ id }).lean();
		}
		async save(id: string) {
			await BoxModel.updateOne({ id }, { $set: { id } });
		}
		async count(id: string, context?: Context) {
			const options = { session: sessionFrom(context) };
			return BoxModel.countDocuments({ id }, options);
		}
		async open(id: string) {
			return BoxModel.find({ id }).session(sessionFrom() ?? null).lean();
		}
		async close(id: string) {
			await BoxModel.updateOne({ id }, { $set: { open: false } }, { upsert: true, ...running() });
		}
	}
	const running = () => ({ session: sessionFrom() });`;

/** A repository of the test's own, with this service in its API. */
function repository(service, list) {
	const root = mkdtempSync(join(tmpdir(), 'steps-read-inside-'));
	folders.push(root);
	const files = {
		'apps/api/tsconfig.json': '{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext" } }',
		'packages/core-domain/src/index.ts': CORE,
		'packages/adapters-db-mongo/src/index.ts': STORE,
		'apps/api/src/box.service.ts': `import type { BoxPort, Context, Steps } from '@saha-textile/core-domain';\n${service}`,
		// A test's own calls are nobody's step.
		'apps/api/src/box.service.test.ts':
			'export const x = (steps: any, box: any) => steps.withTransaction(() => box.peek("a"));',
		...(list ? { [LIST]: JSON.stringify(list) } : {}),
	};
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	return root;
}
const brief = (service) => placesOutside(repository(service)).map(({ kind, store, by }) => `${by} ${kind} ${store}`);
const inService = (body) => `
	export class BoxService {
		constructor(private readonly box: BoxPort, private readonly steps: Steps) {}
		${body}
	}`;

describe('what is found', () => {
	test('a read and a save without the step, through the port and the store’s own helper', () => {
		assert.deepEqual(
			brief(
				inService(`take(id: string) {
					return this.steps.withTransaction(async (context) => {
						await this.box.peek(id);
						await this.box.save(id);
						await this.box.read(id, context);
						await this.box.count(id, context);
					});
				}`),
			),
			['BoxService.take reads MongoBoxRepository.peek', 'BoxService.take writes MongoBoxRepository.save'],
		);
	});

	test('the same through other methods, however far from the step', () => {
		assert.deepEqual(
			brief(
				inService(`take(id: string) {
					return this.steps.withTransaction(() => this.first(id));
				}
				private async first(id: string) {
					return [await this.second(id)];
				}
				private second = async (id: string) => this.box.peek(id);`),
			),
			['BoxService.second reads MongoBoxRepository.peek'],
		);
	});

	test('a function handed on to the step, and one that only some callers run in a step', () => {
		assert.deepEqual(
			brief(
				inService(`private once<T>(work: (context: Context) => Promise<T>) {
					return this.steps.withTransaction(work);
				}
				private each(ids: string[], work: (id: string) => Promise<string>) {
					return ids.map((id) => work(id));
				}
				handed(id: string) {
					return this.once(async () => this.box.peek(id));
				}
				inStep(ids: string[]) {
					return this.once(async () => this.each(ids, (id) => this.box.peek(id)));
				}
				outside(ids: string[]) {
					return this.each(ids, (id) => this.box.peek(id));
				}`),
			),
			['BoxService.handed reads MongoBoxRepository.peek', 'BoxService.inStep reads MongoBoxRepository.peek'],
		);
	});
});

/** The list of waiting work, with a remover that carries the step's session: no query tells that it is called too early. */
const OUTBOX = `
	export class WaitingMessages {
		constructor(private readonly box: BoxPort) {}
		async keep(id: string, context: Context) { await this.box.read(id, context); }
		async send(id: string) { await this.box.open(id); }
	}
	export class Jobs {
		constructor(private readonly waiting: WaitingMessages) {}
		async send(ids: string[]) { for (const id of ids) await this.waiting.send(id); }
	}
	export class BoxService {
		constructor(
			private readonly waiting: WaitingMessages,
			private readonly jobs: Jobs,
			private readonly steps: Steps,
		) {}`;

describe('work handed over', () => {
	test('inside the step that writes it down, a single row and a list through another service', () => {
		const service = `${OUTBOX}
			one(id: string) {
				return this.steps.withTransaction(async (context) => {
					await this.waiting.keep(id, context);
					await this.waiting.send(id);
				});
			}
			list(ids: string[]) {
				return this.steps.withTransaction(async (context) => {
					for (const id of ids) await this.waiting.keep(id, context);
					await this.jobs.send(ids);
				});
			}
		}`;
		const found = placesOutside(repository(service));
		assert.deepEqual(
			found.map(({ kind, store, by }) => `${by} ${kind} ${store}`),
			['BoxService.one sends WaitingMessages.send', 'Jobs.send sends WaitingMessages.send'],
		);
		assert.match(line(found[1]), /BoxService\.list/);
	});

	test('after the step: nothing to say', () => {
		const service = `${OUTBOX}
			async one(id: string) {
				await this.steps.withTransaction((context) => this.waiting.keep(id, context));
				await this.waiting.send(id);
			}
		}`;
		assert.deepEqual(brief(service), []);
	});

	test('in a step has no excuse: an entry for it is one too many', () => {
		const place = { kind: 'sends', store: 'WaitingMessages.send', by: 'BoxService.one' };
		const entry = {
			store: 'WaitingMessages.send',
			in: ['BoxService.one'],
			reason: 'A reason of more than thirty letters.',
		};
		const { refused, stale } = compare([place], { places: [entry] });
		assert.deepEqual(refused, [place]);
		assert.deepEqual(stale, ['WaitingMessages.send in BoxService.one']);
	});
});

describe('what is left', () => {
	test('reads before the step and after it, and everything read with it', () => {
		assert.deepEqual(
			brief(
				inService(`async take(id: string) {
					const before = await this.box.peek(id);
					await this.steps.withTransaction(async (context) => this.box.read(id, context));
					return [before, await this.box.peek(id)];
				}`),
			),
			[],
		);
	});
});

describe('what joins the step by itself', () => {
	test('a store method that asks for the running step, with no context handed in', () => {
		assert.deepEqual(
			brief(
				inService(`take(id: string) {
					return this.steps.withTransaction(async () => {
						await this.box.open(id);
						await this.box.read(id);
						await this.box.close(id);
					});
				}`),
			),
			[],
		);
	});
});

describe('what a step asks side by side', () => {
	const found = (body) =>
		placesOutside(repository(inService(body)))
			.filter(({ kind }) => kind === 'together')
			.map(({ by, store }) => `${by}: ${store}`)
			.sort();

	test('two queries on its session, or one for each row, however far down', () => {
		const once = 'private once(work: () => Promise<unknown>) { return this.steps.withTransaction(work); }';
		assert.deepEqual(
			found(`${once}
				two(id: string) { return this.once(() => this.both(id)); }
				private both(id: string) { return Promise.all([this.box.read(id), this.deep(id), this.box.peek(id)]); }
				private deep(id: string) { return this.box.open(id); }
				rows(ids: string[]) { return this.once(() => Promise.allSettled(ids.map((id) => this.box.read(id)))); }
				named(ids: string[]) {
					const read = (id: string) => this.deep(id);
					return this.once(() => Promise.all(ids.map(read)));
				}
				kept(ids: string[]) {
					return this.once(async () => {
						const reads = ids.map((id) => this.deep(id));
						return Promise.all(reads);
					});
				}
				more(ids: string[]) { return this.once(() => Promise.all([1, ...ids.map((id) => this.deep(id))])); }`),
			[
				'BoxService.both: MongoBoxRepository.read and MongoBoxRepository.open',
				'BoxService.kept: MongoBoxRepository.open',
				'BoxService.more: MongoBoxRepository.open',
				'BoxService.named: MongoBoxRepository.open',
				'BoxService.rows: MongoBoxRepository.read',
			],
		);
	});

	test('not one query beside others that carry no session, nor anything outside a step', () => {
		assert.deepEqual(
			found(`take(id: string) {
					return this.steps.withTransaction(() => Promise.all([this.box.read(id), this.box.peek(id), 1]));
				}
				outside(id: string) { return Promise.all([this.box.read(id), this.box.open(id)]); }`),
			[],
		);
	});
});

describe('the list of reasons', () => {
	const place = { kind: 'reads', store: 'MongoBoxRepository.peek', by: 'BoxService.take' };
	const reason = 'The box is only shown beside the line; nothing is decided by it.';

	test('holds a store method everywhere, or only in the places it names', () => {
		const everywhere = [{ store: [place.store], reason }];
		assert.deepEqual(compare([place], { everywhere }), { refused: [], stale: [], unexplained: [] });
		const places = [{ store: place.store, in: [place.by], reason }];
		assert.deepEqual(compare([place], { places }).refused, []);
		const other = { ...place, by: 'BoxService.give' };
		assert.deepEqual(compare([place, other], { places }).refused, [other]);
	});

	test('says which entries nothing matches any more, and which give no reason', () => {
		const list = {
			everywhere: [{ store: [place.store, 'MongoBoxRepository.gone'], reason }],
			places: [{ store: 'MongoBoxRepository.save', in: ['BoxService.put'], reason: 'safe' }],
		};
		const { stale, unexplained } = compare([place], list);
		assert.deepEqual(stale, ['MongoBoxRepository.gone', 'MongoBoxRepository.save in BoxService.put']);
		assert.deepEqual(unexplained, [list.places[0]]);
	});

	test('holds a place that asks side by side by its own name, not by the queries', () => {
		const beside = { kind: 'together', store: place.store, by: place.by };
		const everywhere = [{ store: [place.store], reason }];
		assert.deepEqual(compare([place, beside], { everywhere }).refused, [beside]);
		const together = [{ in: [place.by, 'BoxService.gone'], reason: 'short' }];
		assert.deepEqual(compare([beside], { together }), {
			refused: [],
			stale: ['BoxService.gone'],
			unexplained: together,
		});
	});
});

describe('what it says', () => {
	const service = inService('take(id: string) { return this.steps.withTransaction(() => this.box.peek(id)); }');
	const run = (list, ...args) => {
		const said = [];
		const code = main(args, repository(service, list), (text) => said.push(text));
		return { code, said: said.join('\n') };
	};

	test('a new place is refused, with where it is, the way there and what to do', () => {
		const { code, said } = run({ everywhere: [], places: [] });
		assert.equal(code, 1);
		assert.match(
			said,
			/apps\/api\/src\/box\.service\.ts:5 {2}BoxService\.take reads MongoBoxRepository\.peek outside the step/,
		);
		assert.match(said, /the query: packages\/adapters-db-mongo\/src\/index\.ts:/);
		assert.match(said, /the way: {3}BoxService\.take/);
		assert.match(said, /1 new\. Outside its step another person's save at the same moment is not seen/);
	});

	test('a save has its own words', () => {
		const place = {
			kind: 'writes',
			store: 'S.save',
			by: 'B.put',
			at: 'a.ts:1',
			query: 'b.ts:2',
			way: ['B.put (a.ts:1)'],
		};
		assert.match(
			line(place),
			/B\.put saves with S\.save outside the step it runs in: it stays when the step is undone/,
		);
	});

	test('so has a step that asks side by side, and a place of that kind without a reason', () => {
		const both = `take(id: string) {
			return this.steps.withTransaction(() => Promise.all([this.box.read(id), this.box.open(id)]));
		}`;
		const said = [];
		const root = repository(inService(both), { together: [] });
		assert.equal(
			main([], root, (text) => said.push(text)),
			1,
		);
		assert.match(
			said[0],
			/BoxService\.take asks for MongoBoxRepository\.read and MongoBoxRepository\.open side by side in a step/,
		);
		assert.doesNotMatch(said[0], /the query:/);
		const listed = repository(inService(both), { together: [{ in: ['BoxService.take'], reason: 'fine' }] });
		assert.equal(
			main([], listed, (text) => said.push(text)),
			1,
		);
		assert.match(said.at(-1), /say why for BoxService\.take/);
	});

	test('a place with its reason passes, and an entry too many or without words fails', () => {
		const place = { store: 'MongoBoxRepository.peek', in: ['BoxService.take'] };
		const reason = 'The box is only shown beside the line; nothing is decided by it.';
		assert.deepEqual(run({ everywhere: [], places: [{ ...place, reason }] }), {
			code: 0,
			said: 'Steps read inside: 1 places read or save outside a step, or side by side in one, each with its reason.',
		});
		const more = run({
			everywhere: [{ store: ['MongoBoxRepository.gone'], reason }],
			places: [{ ...place, reason: '' }],
		});
		assert.equal(more.code, 1);
		assert.match(more.said, /MongoBoxRepository\.gone is not found any more/);
		assert.match(more.said, /say why for MongoBoxRepository\.peek/);
	});

	test('--all gives every place as JSON', () => {
		const { code, said } = run(undefined, '--all');
		assert.equal(code, 0);
		assert.deepEqual(
			JSON.parse(said).map(({ store, by }) => [store, by]),
			[['MongoBoxRepository.peek', 'BoxService.take']],
		);
	});
});
