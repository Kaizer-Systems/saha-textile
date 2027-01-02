import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { copyIn, main, problemsIn, REGISTER, savesIn, schemasIn } from './check-forms-carry-copy.mjs';

const SCRIPT = fileURLToPath(new URL('./check-forms-carry-copy.mjs', import.meta.url));

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const CONTROLLER = `
@Controller('admin/suppliers')
export class SuppliersController {
	@Put(':id')
	change(@Param('id') id: string, @Body(new ZodValidationPipe(SupplierEdit)) body: SupplierEdit) {
		return this.suppliers.change(id, body);
	}

	@Patch(':id/name')
	@AddsOnce('name', null, { when: isNew })
	rename(@Param('id') id: string, @Body(new ZodValidationPipe(SupplierName)) body: SupplierName) {
		return this.suppliers.rename(id, body);
	}

	@Post(':id/terms')
	terms(@Param('id') id: string, @Body(new ZodValidationPipe(SupplierTerms)) body: SupplierTerms) {
		return this.suppliers.terms(id, body);
	}

	@Post(':id/seen')
	seen(@Param('id') id: string) {
		return this.suppliers.seen(id);
	}

	@Post(':id/papers')
	papers(@Body(new ZodValidationPipe(SupplierName)) body: SupplierName) {
		return this.suppliers.papers(body);
	}

	@Post('opening')
	@AddsOnce('opening')
	opening(@Body(new ZodValidationPipe(SupplierName)) body: SupplierName) {
		return this.suppliers.opening(body);
	}
}

@Controller('storefront/account')
export class AccountController {
	@Put('name')
	rename(@Body(new ZodValidationPipe(SupplierName)) body: SupplierName) {
		return this.account.rename(body);
	}
}
`;
const CONTRACTS = `
import { z } from 'zod';
export const SupplierName = z.object({ name: z.string() });
export const SupplierEdit = SupplierName.extend({ expectedUpdatedAt: z.string().nullable() });
export const SupplierTerms = z.object({ days: z.number(), revision: z.number().optional() });
`;
const ADDS_ONCE = { routes: { over: ['POST /admin/suppliers/:id/terms', 'POST /admin/suppliers/:id/seen'] } };
const REASONS = {
	reasons: { step: 'It marks it seen.' },
	routes: { step: ['POST /admin/suppliers/:id/seen'] },
	toDo: { purchasing: ['PATCH /admin/suppliers/:id/name', 'POST /admin/suppliers/:id/terms'] },
};

/** A small repo: its controller, contracts and registers, each replaced or added to by `files`. */
function repo(files = {}) {
	const root = mkdtempSync(join(tmpdir(), 'forms-carry-copy-'));
	folders.push(root);
	const all = {
		'apps/api/src/purchasing/suppliers.controller.ts': CONTROLLER,
		'packages/contracts/src/purchasing/supplier.ts': CONTRACTS,
		'packages/contracts/src/supplier.test.ts': 'export const OnlyInATest = z.object({});',
		'packages/contracts/src/index.ts': "export * from './purchasing/supplier';",
		'scripts/adds-once.json': JSON.stringify(ADDS_ONCE),
		[REGISTER]: JSON.stringify(REASONS),
		...files,
	};
	for (const [path, text] of Object.entries(all)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

/** What the check says of a repo. */
function said(root, argv = []) {
	const lines = [];
	const code = main(argv, { root, log: (line) => lines.push(line), error: (line) => lines.push(line) });
	return { code, text: lines.join('\n') };
}

/** The copy a schema takes, from the text of `Body` and what stands beside it. */
function copyOf(text) {
	const schemas = schemasIn(
		repo({
			'packages/contracts/src/more.ts': `
				export const Named = z.object({ name: z.string(), version: z.number().int() });
				export const Round = Round.extend({ name: z.string() });
				let later;
				export const Body = ${text};`,
		}),
	);
	return copyIn(schemas.get('Body'), schemas);
}

describe('the copy a save takes', () => {
	const ASKED = { field: 'version', asked: true };
	const LEFT_OUT = { field: 'version', asked: false };
	const cases = [
		['z.object({ name: z.string(), version: z.number() })', ASKED],
		['z.object({ version: z.number().optional() })', LEFT_OUT],
		['z.object({ version: z.number().int().default(0) })', LEFT_OUT],
		["z.object({ 'expectedUpdatedAt': z.string().nullable() })", { field: 'expectedUpdatedAt', asked: true }],
		['z.object({ name: z.string() })', null],
		['z.object({ part: Named })', null],
		['z.object({ ...Named.shape, note: z.string() })', ASKED],
		['z.object({ ...Unknown.shape, version: z.number() })', ASKED],
		['Named.extend({ note: z.string() }).refine((one) => one.note, { message: "note_needed" })', ASKED],
		['SupplierName.extend({ version: z.number() }).superRefine(check)', ASKED],
		['z.object({ version: z.number().optional() }).extend({ version: z.number() })', ASKED],
		['Named.extend({ version: z.number().optional() })', LEFT_OUT],
		['Named.partial()', LEFT_OUT],
		['Named.omit({ version: true })', null],
		['Named.omit({ name: true })', ASKED],
		['SupplierName.omit(UNREAD)', null],
		['z.preprocess(tidy, Named)', ASKED],
		["z.discriminatedUnion('kind', [Named, SupplierEdit])", ASKED],
		['z.union([SupplierName, Named])', LEFT_OUT],
		['z.union([SupplierName, SupplierName])', null],
		['withRules(Named)', ASKED],
		['Round', null],
		['Unknown', null],
		['["a", "b"] as const', null],
	];
	for (const [text, copy] of cases) test(text, () => assert.deepEqual(copyOf(text), copy));
});

describe('the routes it reads', () => {
	test('a PUT, a PATCH that may add as well and a POST that writes over its record: not a POST that adds, and not the shop’s', () => {
		const { saves, problems } = savesIn(repo(), new Set(ADDS_ONCE.routes.over));
		assert.deepEqual(problems, []);
		assert.deepEqual(
			[...saves],
			[
				['PUT /admin/suppliers/:id', { field: 'expectedUpdatedAt', asked: true }],
				['PATCH /admin/suppliers/:id/name', null],
				['POST /admin/suppliers/:id/terms', { field: 'revision', asked: false }],
				['POST /admin/suppliers/:id/seen', null],
			],
		);
	});
});

describe('what is wrong', () => {
	const saves = new Map([
		['PUT /a', { field: 'revision', asked: true }],
		['PUT /b', { field: 'version', asked: false }],
		['PUT /c', null],
	]);

	test('nothing, when every route names its copy, has its reason or is still to do', () => {
		const register = { reasons: { one: 'One choice.' }, routes: { one: ['PUT /b'] }, toDo: { stock: ['PUT /c'] } };
		assert.deepEqual(problemsIn(register, saves), []);
	});

	test('a save that names no copy, and one that may leave it out', () => {
		const [left, none] = problemsIn({}, saves);
		assert.match(left, /^PUT \/b: its contents may leave out version/);
		assert.match(none, /^PUT \/c: it writes over the record without saying which copy/);
	});

	test('a line for a route that is gone, that names its copy, that has a second line, or without words', () => {
		const wrong = {
			reasons: { one: 'One choice.', unused: 'Nobody says so.' },
			routes: { one: ['PUT /b', 'PUT /gone', 'PUT /a'], unknown: ['PUT /c', 'PUT /b'] },
		};
		assert.deepEqual(problemsIn(wrong, saves), [
			`PUT /gone: no such route writes over a record now. Take it off ${REGISTER}`,
			`PUT /a: it asks for its copy (revision). Take it off ${REGISTER}`,
			'PUT /c: the reason "unknown" isn\'t written out',
			'PUT /b: it has two reasons',
			'the reason "unused" is used by no route. Take it out',
		]);
	});
});

describe('the command', () => {
	test('says how many saves name their copy, and what is left', () => {
		assert.deepEqual(said(repo()), {
			code: 0,
			text: 'check-forms-carry-copy: OK (4 routes write over a record: 1 name their copy, 3 with their reason; still to do: 2 purchasing)',
		});
		const done = {
			reasons: { one: 'One choice.' },
			routes: { one: [...REASONS.toDo.purchasing, 'POST /admin/suppliers/:id/seen'] },
		};
		assert.match(said(repo({ [REGISTER]: JSON.stringify(done) })).text, /3 with their reason\)$/);
	});

	test('fails with each problem on a line of its own, also without a list of what writes over', () => {
		const register = JSON.stringify({ toDo: { purchasing: ['PATCH /admin/suppliers/:id/name'] } });
		assert.equal(said(repo({ [REGISTER]: register, 'scripts/adds-once.json': '{"routes":{}}' })).code, 0);
		const { code, text } = said(repo({ [REGISTER]: register }));
		assert.equal(code, 1);
		assert.match(text, /^check-forms-carry-copy: 2 problem\(s\)\n {2}POST \/admin\/suppliers\/:id\/terms: /);
	});

	test('lists every save it reads, with its copy or its reason', () => {
		const register = JSON.stringify({ ...REASONS, toDo: undefined });
		assert.equal(
			said(repo({ [REGISTER]: register }), ['--list']).text,
			[
				'PUT /admin/suppliers/:id\n    names its copy: expectedUpdatedAt',
				'PATCH /admin/suppliers/:id/name\n    NOTHING',
				'POST /admin/suppliers/:id/terms\n    NOTHING',
				'POST /admin/suppliers/:id/seen\n    It marks it seen.',
			].join('\n'),
		);
	});

	test('run by hand, it reads this repo', () => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
		assert.equal(status, 0, stderr);
		assert.match(stdout, /^check-forms-carry-copy: OK/);
	});
});
