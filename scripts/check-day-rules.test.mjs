import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { counts, daysIn, daysOf, main, problemsIn, REGISTER, refusalsKnown, rulesAsked } from './check-day-rules.mjs';

const SCRIPT = fileURLToPath(new URL('./check-day-rules.mjs', import.meta.url));
const ZOD = createRequire(new URL('../packages/contracts/package.json', import.meta.url)).resolve('zod');
const { z } = createRequire(import.meta.url)(ZOD);

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Moment = z.iso.datetime();

describe('the days in a contract', () => {
	test('a day, a moment, a month and a year, however deep, and nothing that only looks like one', () => {
		const Tree = z.object({
			on: Day,
			get parts() {
				return z.array(Tree);
			},
		});
		const contract = z.object({
			paidOn: Day.nullable().default(null),
			lines: z.array(z.object({ month: Month.optional() })),
			bank: z.discriminatedUnion('kind', [
				z.object({ kind: z.literal('a'), from: Moment }),
				z.object({ kind: z.literal('b'), until: z.string().transform(String).pipe(z.string()) }),
			]),
			window: z.object({ start: Day }).and(z.object({ end: Day })),
			byDay: z.record(Day, z.number()),
			pair: z.tuple([Day, z.number()]),
			later: z.lazy(() => z.object({ year: z.string().regex(/^20\d{2}-\d{2}$/) })),
			tree: Tree,
			phone: z.string().regex(/^[0-9-]{10,16}$/),
			password: z.string().min(8),
			idempotencyKey: z.string().min(16),
			opens: z.string().regex(/^\d{2}:\d{2}$/),
			billDate: z.string(),
			columns: z.object({ day: z.string(), note: z.string() }),
			paidTo: z.string(),
			expectedUpdatedAt: Moment,
			expectedBy: Day,
			thrown: z.string().refine(() => {
				throw new Error('never read');
			}),
			count: z.number(),
		});
		assert.deepEqual(Object.fromEntries(daysIn(contract)), {
			paidOn: 'day',
			'lines[].month': 'month',
			'bank.from': 'day and time',
			'window.start': 'day',
			'window.end': 'day',
			'byDay{key}': 'day',
			'pair[]': 'day',
			'later.year': 'month or year',
			'tree.on': 'day',
			billDate: 'text',
			'columns.day': 'text',
			expectedBy: 'day',
		});
	});

	test('a route: its body, its query and its address, and what can’t be read is said', () => {
		const contracts = { Pay: z.object({ paidOn: Day }), Range: () => z.object({ from: Day }), Month, broken: 1 };
		const take = (from, part, contract) => ({ from, part, contract });
		const route = (...takes) => ({ method: 'POST', path: '/pay', takes });
		assert.deepEqual(
			daysOf(
				route(
					take('Body', '', 'Pay'),
					take('Query', '', 'Range'),
					take('Query', 'month', 'Month'),
					take('Param', 'day', null),
					take('Param', 'id', null),
				),
				contracts,
			),
			{
				days: new Map([
					['paidOn', 'day'],
					['?from', 'day'],
					['?month', 'month'],
					[':day', 'text'],
				]),
				problems: [],
			},
		);
		assert.deepEqual(daysOf(route(take('Body', '', null), take('Body', '', 'broken')), contracts).problems, [
			'POST /pay: its body names no contract',
			'POST /pay: the contracts have no broken',
		]);
	});
});

describe('the register', () => {
	const taken = new Map([
		[
			'POST /pay',
			new Map([
				['paidOn', 'day'],
				['bookOn', 'day'],
			]),
		],
		['POST /undo', new Map([['on', 'day']])],
	]);
	const good = {
		reasons: { offered: 'The API’s own offer.' },
		unnamed: { 'order.on': 'No box yet.' },
		routes: { 'POST /pay': { paidOn: 'pay.on', bookOn: 'free: offered' } },
		toDo: { books: { work: 'The books', routes: { 'POST /undo': ['on'] } } },
	};
	const rules = ['pay.on', 'order.on'];
	const say = (patch, asked = rules) => problemsIn({ ...good, ...patch }, taken, rules, new Set(asked));

	test('every day answered: nothing to say, and the numbers', () => {
		assert.deepEqual(say({}), []);
		assert.deepEqual(counts(good), { judged: 1, refused: 0, free: 1, toDo: [['books', 1]] });
		assert.deepEqual(counts({}), { judged: 0, refused: 0, free: 0, toDo: [] });
	});

	test('a day with no rule, no reason and no place on the list fails', () => {
		assert.deepEqual(say({ toDo: {} }), [
			'POST /undo on (day): no date rule judges it. Add a rule (contracts and core date-rules), ask for it in the service, and name it in scripts/day-rules.json',
		]);
		assert.equal(problemsIn({}, taken, [], new Set()).length, 3);
	});

	test('an answer for a day that is gone, or a second one, comes off', () => {
		const books = (routes) => ({ toDo: { books: { work: 'The books', routes } } });
		assert.deepEqual(say(books({ 'POST /undo': ['on', 'day'], 'POST /gone': ['on'], 'POST /pay': ['paidOn'] })), [
			'POST /undo day: this route takes no such day now. Take it off scripts/day-rules.json',
			'POST /gone on: this route takes no such day now. Take it off scripts/day-rules.json',
			'POST /pay paidOn: it has two answers',
		]);
	});

	test('a refusal the register names, in an answer or in a reason, is one the API has', () => {
		const held = {
			routes: { 'POST /pay': { paidOn: 'pay.on', bookOn: 'refused: too_early or too_late' } },
			reasons: { undo: 'Refused after today (`too_late`).' },
			toDo: { books: { work: 'The books', routes: { 'POST /undo': ['on'] } } },
		};
		const missing = (...codes) => problemsIn(held, taken, ['pay.on'], new Set(['pay.on']), new Set(codes));
		assert.deepEqual(missing('too_early'), [
			'POST /pay bookOn: the API has no refusal "too_late"',
			'the reason "undo" is used by no day. Take it out',
			'the reason "undo": the API has no refusal "too_late"',
		]);
		assert.deepEqual(missing('too_early', 'too_late'), ['the reason "undo" is used by no day. Take it out']);
		assert.deepEqual(counts(held), { judged: 1, refused: 1, free: 0, toDo: [['books', 1]] });
	});

	test('a rule must exist, be asked for by a service and be named by a route; a reason must be written and used', () => {
		assert.deepEqual(say({ routes: { 'POST /pay': { paidOn: 'pay.no', bookOn: 'free: because' } } }), [
			'POST /pay paidOn: there is no date rule "pay.no"',
			'POST /pay bookOn: the reason "because" isn\'t written out',
			'"pay.on": no route in scripts/day-rules.json names this date rule. Name it where its day is taken',
			'the reason "offered" is used by no day. Take it out',
		]);
		assert.deepEqual(say({}, ['order.on']), ['POST /pay paidOn: no service asks for the date rule "pay.on"']);
		assert.deepEqual(say({ unnamed: { 'order.on': 'No box yet.', 'pay.on': 'old', gone: 'old' } }), [
			'"pay.on": a route names it now. Take it off "unnamed"',
			'"gone": there is no such date rule. Take it off "unnamed"',
		]);
	});

	test('a day that one of two rules judges names both, and each is looked at', () => {
		const both = {
			routes: { 'POST /pay': { paidOn: 'pay.on or order.on', bookOn: 'free: offered' } },
			unnamed: {},
		};
		assert.deepEqual(say(both, ['pay.on', 'order.on']), []);
		assert.deepEqual(say(both, ['pay.on']), ['POST /pay paidOn: no service asks for the date rule "order.on"']);
		assert.equal(counts({ ...good, ...both }).judged, 1);
	});
});

describe('the command', () => {
	/** A throwaway checkout with one route that takes `Pay`, and the register given. */
	function checkout(register, service = "check('pay.on')", more = {}) {
		const root = mkdtempSync(join(tmpdir(), 'day-rules-'));
		folders.push(root);
		const files = {
			'packages/contracts/dist/index.js': `import { createRequire } from 'node:module';
const { z } = createRequire(import.meta.url)(${JSON.stringify(ZOD)});
export const Pay = z.object({ paidOn: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/) });
export const DATE_FIELD_IDS = ['pay.on'];
`,
			'packages/contracts/package.json': '{ "type": "module" }',
			'apps/api/src/pay/pay.controller.ts': `@Controller('pay')
export class PayController {
	@Get()
	list(@Query(new ZodValidationPipe(Pay)) query: Pay) {}

	@Post()
	pay(@Body(new ZodValidationPipe(Pay)) body: Pay) {}

	@Delete(':id')
	drop(@Param('id') id: string) {}
}
`,
			'apps/api/src/pay/pay.service.ts': `${service};\n`,
			'apps/api/src/pay/pay.service.test.ts': "check('pay.on');\n",
			'apps/api/src/date-rules/records.ts': "const r = { 'pay.on': 1 };\n",
			'packages/core-domain/src/pay/pay.ts': "export const word = 'pay.on';\n",
			...more,
			[REGISTER]: JSON.stringify(register),
		};
		for (const [path, content] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), content);
		}
		return root;
	}
	async function run(root, ...argv) {
		const lines = [];
		const say = (line) => lines.push(line);
		return { code: await main(argv, { root, log: say, error: say }), said: lines.join('\n') };
	}
	const named = { routes: { 'POST /pay': { paidOn: 'pay.on' } } };

	test('passes when each day of a writing route is answered, and says how many are left', async () => {
		assert.deepEqual(await run(checkout(named)), {
			code: 0,
			said: 'check-day-rules: OK (1 routes take a day: 1 judged by a date rule, 0 by the service itself, 0 free on purpose)',
		});
	});

	test('a rule only named in a comment, a type, a test or the date rules themselves isn’t asked for', async () => {
		const root = checkout(named, "// check('pay.on')\ntype Field = 'pay.on' | 'other.on'");
		assert.equal(rulesAsked(root, ['pay.on']).size, 0);
		assert.deepEqual(await run(root), {
			code: 1,
			said: 'check-day-rules: 1 problem(s)\n  POST /pay paidOn: no service asks for the date rule "pay.on"',
		});
	});

	test('a rule handed over with its day, in core or in the date rules’ records, is asked for', () => {
		const days = "export const days = (sent) => [{ field: 'pay.on', value: sent.paidOn }];\n";
		for (const path of ['packages/core-domain/src/pay/pay-days.ts', 'apps/api/src/date-rules/records-pay.ts'])
			assert.deepEqual([...rulesAsked(checkout(named, 'judge(days)', { [path]: days }), ['pay.on'])], ['pay.on']);
	});

	test('a refusal is looked for in the API and in core, whole, and not in a comment or a test', () => {
		const register = {
			routes: {
				'POST /pay': { paidOn: 'refused: pay_late or pay_early', on: 'refused: pay_lat', at: 'free: undo' },
			},
			reasons: { undo: 'Refused after today (`pay_gone`).' },
		};
		const root = checkout(register, "// refuse('pay_early')\nrefuse('pay_late')", {
			'packages/core-domain/src/pay/pay-days.ts': 'export const why = (on) => `pay_gone:${on}`;\n',
			'packages/core-domain/src/pay/pay-days.test.ts': "assert.equal(why, 'pay_early');\n",
		});
		assert.deepEqual([...refusalsKnown(root, register)].sort(), ['pay_gone', 'pay_late']);
		assert.equal(refusalsKnown(root, {}).size, 0);
	});

	test('lists each route’s days with their answers', async () => {
		assert.equal((await run(checkout(named), '--list')).said, 'POST /pay\n    paidOn (day): pay.on');
		const toDo = { routes: {}, toDo: { books: { routes: { 'POST /pay': ['paidOn'] } } } };
		assert.match((await run(checkout(toDo), '--list')).said, /paidOn \(day\): to do: books$/);
		assert.match((await run(checkout({ routes: {} }), '--list')).said, /paidOn \(day\): NOTHING$/);
		assert.equal(
			(await run(checkout({ ...toDo, unnamed: { 'pay.on': 'No route takes it yet.' } }))).said,
			'check-day-rules: OK (1 routes take a day: 0 judged by a date rule, 0 by the service itself, 0 free on purpose; still to do: 1 books)',
		);
	});

	test('says so when the contracts aren’t built', async () => {
		const root = checkout(named);
		rmSync(join(root, 'packages/contracts/dist'), { recursive: true });
		assert.match((await run(root)).said, /isn't built/);
	});

	test('runs from the command line on this repository', { skip: !contractsBuilt() }, () => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
		assert.equal(status, 0, stderr);
		assert.match(stdout, /^check-day-rules: OK \(/);
	});
});

/** The scripts' tests run without a build in some places; the check itself always builds the contracts first. */
function contractsBuilt() {
	return (
		spawnSync(process.execPath, [
			'-e',
			`import(${JSON.stringify(new URL('../packages/contracts/dist/index.js', import.meta.url).href)}).catch(() => process.exit(1))`,
		]).status === 0
	);
}
