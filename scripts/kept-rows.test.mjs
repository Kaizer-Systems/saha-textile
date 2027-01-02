import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { readSaves } from './check-saves-whole.mjs';

/**
 * Rows written down in a step and handed over after it: when `check-saves-whole.mjs` takes the hand-over for a part of the
 * save, and when it stays a save by itself. Each case is a service of its own in an API written into a folder of the test's.
 */
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const CORE = `
	export interface TransactionContext { session?: unknown }
	export interface Row { id: string; about?: string }
	export interface BoxPort { save(id: string, context?: TransactionContext): Promise<void> }
	export interface RowPort {
		insert(row: Row, context?: TransactionContext): Promise<void>;
		remove(id: string): Promise<void>;
	}
	export interface Steps { withTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> }`;
const STORE = `
	import type { BoxPort, Row, RowPort, TransactionContext } from '@saha-textile/core-domain';
	declare const BoxModel: any;
	declare const RowModel: any;
	export class MongoBoxRepository implements BoxPort {
		async save(id: string, context?: TransactionContext) {
			await BoxModel.updateOne({ id }, { $set: { id } }, { session: context?.session });
		}
	}
	export class MongoRowRepository implements RowPort {
		async insert(row: Row, context?: TransactionContext) {
			await RowModel.create([row], { session: context?.session });
		}
		async remove(id: string) { await RowModel.deleteOne({ id }); }
	}`;
/** The outbox, the list of jobs in front of it, and what every service here has. */
const OUTBOX = `
	import type { BoxPort, Row, RowPort, Steps, TransactionContext } from '@saha-textile/core-domain';
	export class WaitingMessages {
		constructor(private readonly rows: RowPort) {}
		async keep(row: Row, context: TransactionContext) { await this.rows.insert(row, context); }
		async send(row: Row) { await this.rows.remove(row.id); }
	}
	export class Jobs {
		constructor(private readonly waiting: WaitingMessages) {}
		async keep(ids: readonly string[], context: TransactionContext | undefined): Promise<readonly Row[]> {
			const rows = ids.map((id) => ({ id }));
			for (const row of rows) await this.waiting.keep(row, context ?? {});
			return rows;
		}
		gone(context: TransactionContext | undefined) {
			const rows: Row[] = [];
			return { rows, queue: { add: async (id: string) => void rows.push(...(await this.keep([id], context))) } };
		}
		async send(rows: readonly Row[]) { await Promise.all(rows.map((row) => this.waiting.send(row))); }
	}
	export class Base {
		constructor(
			protected readonly box: BoxPort,
			protected readonly jobs: Jobs,
			protected readonly waiting: WaitingMessages,
			protected readonly transactions: Steps,
			protected readonly follows?: Jobs,
		) {}
		protected step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
			return this.transactions ? this.transactions.withTransaction(work) : work();
		}
	}`;

/** What is found in an API with these services, each given as the body of a class. */
function found(services) {
	const root = mkdtempSync(join(tmpdir(), 'kept-rows-'));
	folders.push(root);
	const classes = Object.entries(services).map(([name, body]) => `export class ${name} extends Base { ${body} }`);
	const files = {
		'apps/api/tsconfig.json':
			'{ "compilerOptions": { "strict": true, "target": "es2022", "module": "esnext", "moduleResolution": "bundler" } }',
		'packages/core-domain/src/index.ts': CORE,
		'packages/adapters-db-mongo/src/index.ts': STORE,
		'apps/api/src/outbox.ts': OUTBOX,
		'apps/api/src/services.ts': [
			"import type { Row, TransactionContext } from '@saha-textile/core-domain';",
			"import { Base } from './outbox';",
			...classes,
		].join('\n'),
	};
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	return readSaves(root).places.map(
		({ kind, by, saves }) =>
			`${kind} ${by}: ${saves.map(({ what, many }) => what + (many ? ' *' : '')).join(' + ')}`,
	);
}

/** A step that saves and gives back what \`rows\` says. */
const stepThat = (rows) => `await this.transactions.withTransaction(async (context) => {
	await this.box.save('a', context);
	${rows}
});`;
const KEPT = stepThat('return { rows: [...(await this.jobs.keep(ids, context))] };');
/** What is part of the save: each keeps its rows in the step, and hands over those very rows. */
const WHOLE = {
	List: `async act(ids: string[]) {
		const rows = await this.transactions.withTransaction(async (context) => {
			await this.box.save('a', context);
			return this.jobs.keep(ids, context);
		});
		await this.jobs.send(rows);
	}`,
	Part: `async act(ids: string[]) {
		const { done, rows } = await this.step(async (context) => {
			await this.box.save('a', context);
			return { done: true, rows: await this.jobs.keep(ids, context) };
		});
		await this.follows?.send(rows);
		return done;
	}`,
	Joined: `async act(ids: string[]) {
		const saved = await this.step(async (context) => {
			await this.box.save('a', context);
			const first = await this.jobs.keep(ids, context);
			return { id: 'a', forWorker: [...first, ...(await this.others(ids, context))] };
		});
		await this.tell(saved.forWorker);
		return saved.id;
	}
	private others(ids: string[], context?: TransactionContext) { return this.jobs.keep(ids.slice(1), context); }
	private async tell(waiting: readonly Row[]) { await this.jobs.send(waiting); }`,
	Gone: `async act(ids: string[]) {
		const done = await this.step(async (context) => {
			const files = this.jobs.gone(context);
			await this.box.save('a', context);
			for (const id of ids) await files.queue.add(id);
			return { rows: files.rows };
		});
		await this.jobs.send(done.rows);
	}`,
	// The form every fault below is written into.
	Plain: `async act(ids: string[]) { const saved = ${KEPT} await this.jobs.send(saved.rows); }`,
	Sometimes: `async act(ids: string[]) {
		const asked = await this.step(async (context) => {
			await this.box.save('a', context);
			if (!ids.length) return null;
			return { rows: await this.jobs.keep(ids, context) };
		});
		const rows = asked?.rows ?? [];
		if (rows.length) await this.jobs.send(rows);
	}`,
	Named: `async act(ids: string[]) {
		const saved = ${KEPT}
		const { rows } = saved;
		const same = rows || [];
		await this.jobs.send(same);
		return rows.length;
	}`,
	OneByOne: `async act(ids: string[]) {
		const rows = await this.step(async (context) => {
			await this.box.save('a', context);
			return this.jobs.keep(ids, context);
		});
		for (const row of rows) await this.waiting.send(row);
	}`,
};

const TWO = 'a step + Jobs.send *';
/** What stays a save by itself: what each does wrong, and what is found in it. */
const APART = {
	AfterStep: [
		'a row made after the step',
		`${stepThat('')} const rows = ids.map((id) => ({ id })); await this.jobs.send(rows);`,
	],
	NeverKept: [
		'a row the step made and never kept',
		`const rows = ${stepThat('return ids.map((id) => ({ id }));')} await this.jobs.send(rows);`,
	],
	NoContext: [
		'a row kept without the context of the step',
		`const rows = ${stepThat('return this.jobs.keep(ids, undefined);')} await this.jobs.send(rows);`,
	],
	OtherContext: [
		'a row kept with a context that is not the step’s',
		`const rows = ${stepThat(`const rows = ids.map((id) => ({ id }));
			for (const row of rows) await this.waiting.keep(row, {});
			return rows;`)} await this.jobs.send(rows);`,
	],
	BeforeStep: [
		'a row handed over before the step that keeps it',
		`const rows = ids.map((id) => ({ id })); await this.jobs.send(rows);
		${stepThat('for (const row of rows) await this.waiting.keep(row, context);')}`,
		'Jobs.send * + a step',
	],
	OtherRows: [
		'a loop over rows that were not kept, beside some that were',
		`const saved = ${KEPT} for (const id of ids) await this.waiting.send({ id }); return saved;`,
		'a step + WaitingMessages.send *',
	],
	OtherList: [
		'a list gone through that was not kept',
		`const saved = ${KEPT} const others = ids.map((id) => ({ id }));
		for (const row of others) await this.waiting.send(row); return saved;`,
		'a step + WaitingMessages.send *',
	],
	Hidden: [
		'a save inside the call of the hand-over, which never runs when nobody follows',
		`await this.follows?.send(${stepThat('return this.jobs.keep(ids, context);').slice(0, -1)});`,
	],
	SomeWays: [
		'rows kept on one way through the step only',
		`const rows = ${stepThat(`const rows = ids.map((id) => ({ id }));
			if (ids.length > 1) for (const row of rows) await this.waiting.keep(row, context);
			return rows;`)} await this.jobs.send(rows);`,
	],
	OneReturn: [
		'a step that gives back other rows on one of its ways',
		`const rows = ${stepThat(`if (ids.length > 1) return ids.map((id) => ({ id }));
			return this.jobs.keep(ids, context);`)} await this.jobs.send(rows);`,
	],
	NotAwaited: [
		'a row whose keeping nobody waits for',
		`const rows = ${stepThat(`const rows = ids.map((id) => ({ id }));
			for (const row of rows) void this.waiting.keep(row, context);
			return rows;`)} await this.jobs.send(rows);`,
	],
	Mixed: [
		'kept rows joined with another',
		`const saved = ${KEPT} const rows = [...saved.rows, { id: 'x' }]; await this.jobs.send(rows);`,
	],
	Added: [
		'a row added after the step',
		`const saved = ${KEPT} saved.rows.push({ id: 'x' }); await this.jobs.send(saved.rows);`,
	],
	AddedElsewhere: [
		'a row added by a function the list is handed to',
		`const saved = ${KEPT} this.more(saved.rows); await this.jobs.send(saved.rows);`,
	],
	AddedByAnother: [
		'a row added under another name of the list',
		`const { rows } = ${KEPT} const same = { rows }; same.rows.push({ id: 'x' }); await this.jobs.send(rows);`,
	],
	Changed: [
		'a row changed after it was kept',
		`const { rows } = ${KEPT} rows.forEach((row) => { row.id = 'x'; }); await this.jobs.send(rows);`,
	],
	Replaced: [
		'a list replaced by another',
		`let { rows } = ${KEPT} rows = [{ id: 'x' }]; await this.jobs.send(rows);`,
	],
	AddedToTheRest: [
		'a row added to what is left of the step’s answer',
		`const saved = ${KEPT} const { ...others } = saved; others.rows.push({ id: 'x' }); await this.jobs.send(saved.rows);`,
	],
	MadeElsewhere: [
		'a list that comes from something the check does not read',
		`${stepThat('')} const rows = new Array<Row>({ id: 'x' }); await this.jobs.send(rows);`,
	],
	Shortened: ['a list written to', `const { rows } = ${KEPT} rows[0] = { id: 'x' }; await this.jobs.send(rows);`],
	FromOutside: [
		'rows put into a list from before the step, which a step tried again fills twice',
		`const rows: Row[] = []; ${stepThat('rows.push(...(await this.jobs.keep(ids, context)));')}
		await this.jobs.send(rows);`,
	],
	Relayed: [
		'rows handed to a function that saves something else on another way',
		`const saved = ${KEPT} await this.either(saved.rows);`,
		'a step + Relayed.either',
	],
	Single: [
		'one row kept by itself, which is not followed and says its reason in the list',
		`const row = { id: 'x' }; ${stepThat('await this.waiting.keep(row, context);')} await this.waiting.send(row);`,
		'a step + WaitingMessages.send',
	],
};
const HELPERS = {
	AddedElsewhere: "private more(rows: Row[]) { rows.push({ id: 'x' }); }",
	Relayed: `private async either(rows: Row[]) {
		if (rows.length > 1) await this.jobs.send(rows);
		else await this.box.save('b');
	}`,
};

describe('work written down in a step and handed over after it', () => {
	test('is part of the step, when the very rows it kept are handed over', () => {
		assert.deepEqual(found(WHOLE), []);
	});

	const services = Object.entries(APART).map(([name, [, body]]) => [
		name,
		`async act(ids: string[]) { ${body} } ${HELPERS[name] ?? ''}`,
	]);
	const all = found({ ...WHOLE, ...Object.fromEntries(services) });

	for (const [name, [wrong, , saves = TWO]] of Object.entries(APART))
		test(`is a save by itself: ${wrong}`, () => {
			assert.deepEqual(
				all.filter((one) => one.includes(` ${name}.act:`)),
				[`several ${name}.act: ${saves}`],
			);
		});

	test('is judged where it is called: beside those, the whole ones stay whole, and who hands any rows on is named', () => {
		const whole = Object.keys(WHOLE);
		assert.deepEqual(
			all.filter((one) => whole.some((name) => one.includes(` ${name}.`))),
			[],
		);
		assert.ok(all.includes('each Jobs.send: WaitingMessages.send *'), all.join('\n'));
	});

	test('counts once for each row, when there is a step for each', () => {
		const each = `async act(ids: string[]) {
			for (const id of ids) {
				const rows = await this.step(async (context) => {
					await this.box.save(id, context);
					return this.jobs.keep([id], context);
				});
				await this.jobs.send(rows);
			}
		}`;
		assert.deepEqual(
			found({ Each: each }).filter((one) => !one.includes('Jobs.keep')),
			['each Each.act: Base.step *'],
		);
	});
});
