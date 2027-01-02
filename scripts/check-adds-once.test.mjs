import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	callLists,
	kindsAdded,
	main,
	namedByHand,
	noAnswerProblems,
	problemsIn,
	REGISTER,
	routesSavedTwice,
	writingRoutes,
} from './check-adds-once.mjs';

const SCRIPT = fileURLToPath(new URL('./check-adds-once.mjs', import.meta.url));

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const CONTROLLER = `
@Controller('admin/suppliers')
export class SuppliersController {
	constructor(private readonly suppliers: SuppliersService) {}

	@Get()
	list() {
		return this.suppliers.list();
	}

	@Post()
	@AddsOnce<SuppliersController>('supplier', ({ suppliers }, { id }) => suppliers.get(id))
	create() {
		return this.suppliers.create();
	}

	@Post('copies')
	@AddsEachOnce('supplierCopy')
	copies() {
		return this.suppliers.copies();
	}

	@Put(':id')
	change() {
		return this.suppliers.change();
	}

	@Post('import')
	import() {
		return this.suppliers.import();
	}
}
`;
const SERVICE = `
export class SuppliersService {
	create() {
		return addingOnce(this.transactions, 'supplier', save, (one) => one);
	}
	copies() {
		return addingEachOnce(
			this.transactions,
			'supplierCopy',
			item,
		);
	}
	// addingOnce(this.transactions, 'onlyWords', …)
	adding(kind, work) { return work('not a kind'); }
}
`;
const TEST = `savesOnce(on, [{ route: 'POST /admin/suppliers' }, { route: 'POST /admin/suppliers/copies' }]);`;
const REASONS = {
	reasons: { over: 'It writes over the record its address names.' },
	routes: { over: ['PUT /admin/suppliers/:id'] },
	own: { 'POST /admin/suppliers/import': 'One supplier per row of the file.' },
};

const ADMIN_LIST = 'apps/admin/src/app/core/interceptors/call-routes.ts';
const SHOP_LIST = 'apps/storefront/src/app/core/interceptors/call-routes.ts';

/** A small repo: its controller, service, tests, pages and register, each replaced or added to by `files`. */
function repo(files = {}) {
	const root = mkdtempSync(join(tmpdir(), 'adds-once-'));
	folders.push(root);
	const all = {
		'apps/api/src/purchasing/suppliers.controller.ts': CONTROLLER,
		'apps/api/src/purchasing/suppliers.service.ts': SERVICE,
		'apps/api/src/purchasing/suppliers.test.ts': `addingOnce(null, 'onlyInATest', work, one);`,
		'apps/api/src/common/once/adding-once.ts': `addingOnce(null, 'itsOwnExample', work, one);`,
		'apps/api/test/once.test.ts': TEST,
		'apps/api/test/other.test.ts': `const nothing = { route: 'POST /admin/elsewhere' };`,
		'apps/admin/src/app/core/interceptors/once-saves.ts': 'context.set(ONCE_ITEM, name);',
		'apps/admin/src/app/suppliers.spec.ts': 'expect(context.get(ONCE_ITEM)).toBe(null);',
		'apps/storefront/src/app/page.ts': '// says nothing of ONCE_STEP',
		[REGISTER]: JSON.stringify(REASONS),
		...files,
	};
	const write = (path, text) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	};
	for (const [path, text] of Object.entries(all)) write(path, text);
	for (const { path, text } of callLists(JSON.parse(all[REGISTER]), writingRoutes(root).writing))
		if (!(path in files)) write(path, text);
	return root;
}

/** What the check says of a repo. */
function said(root, argv = []) {
	const lines = [];
	const code = main(argv, { root, log: (line) => lines.push(line), error: (line) => lines.push(line) });
	return { code, text: lines.join('\n') };
}

describe('what the check reads', () => {
	test('the routes that write, each with the kind it is marked with', () => {
		assert.deepEqual(
			[...writingRoutes(repo()).writing],
			[
				['POST /admin/suppliers', 'supplier'],
				['POST /admin/suppliers/copies', 'supplierCopy'],
				['PUT /admin/suppliers/:id', null],
				['POST /admin/suppliers/import', null],
			],
		);
	});

	test('the kinds the services add: not those of a comment, a test or the mechanism itself', () => {
		assert.deepEqual([...kindsAdded(repo())], ['supplier', 'supplierCopy']);
	});

	test('the routes a test saves twice: only the cases of savesOnce', () => {
		assert.deepEqual([...routesSavedTwice(repo())], ['POST /admin/suppliers', 'POST /admin/suppliers/copies']);
	});

	test('a page that names a save by itself, and not the one place that may', () => {
		assert.deepEqual(namedByHand(repo()), []);
		const path = 'apps/storefront/src/app/basket.ts';
		assert.deepEqual(namedByHand(repo({ [path]: 'request.context.set(ONCE_STEP, true);' })), [path]);
	});
});

describe('what is wrong', () => {
	const writing = new Map([
		['POST /a', 'thing'],
		['POST /b', null],
	]);
	const register = { reasons: { over: 'It writes over.' }, routes: { over: ['POST /b'] } };
	const kinds = new Set(['thing']);
	const tested = new Set(['POST /a']);

	test('nothing, when every route is marked or has its reason', () => {
		assert.deepEqual(problemsIn(register, writing, kinds, tested), []);
		assert.deepEqual(problemsIn({ own: { 'POST /b': 'Its own.' } }, writing, kinds, tested), []);
	});

	test('a route set aside for later', () => {
		assert.deepEqual(problemsIn({ ...register, toDo: { stock: ['POST /b'] } }, writing, kinds, tested), [
			"POST /b: it can't wait on a list. Mark it @AddsOnce and add in addingOnce(…), or write its reason",
		]);
		assert.deepEqual(problemsIn({ ...register, toDo: {} }, writing, kinds, tested), []);
	});

	test('a new route with neither a mark nor a reason', () => {
		assert.match(problemsIn({}, writing, kinds, tested).join(), /^POST \/b: pressed twice, does it add twice\?/);
	});

	test('a marked route that nothing adds for, or that no test saves twice', () => {
		assert.deepEqual(problemsIn(register, writing, new Set(), new Set()), [
			"POST /a: it is marked 'thing', and no service adds one with addingOnce(…)",
			'POST /a: no test saves it twice. Give it a case in savesOnce(…)',
		]);
	});

	test('a kind that is added and that no route is marked with', () => {
		assert.deepEqual(problemsIn(register, writing, new Set(['thing', 'other']), tested), [
			"'other': a service adds one with addingOnce(…), and no route is marked with it",
		]);
	});

	test('a line for a route that is gone, that is marked, that has a second line, or without words', () => {
		const wrong = {
			reasons: { over: 'It writes over.', unused: 'Nobody says so.' },
			routes: { over: ['POST /b', 'POST /gone'], unknown: ['POST /b'] },
			own: { 'POST /a': 'Once by itself.' },
		};
		assert.deepEqual(problemsIn(wrong, writing, kinds, tested), [
			`POST /gone: the API has no such route now. Take it off ${REGISTER}`,
			'POST /b: it has two reasons',
			`POST /a: it is marked, so it needs no reason. Take it off ${REGISTER}`,
			'the reason "unused" is used by no route. Take it out',
		]);
		assert.deepEqual(problemsIn({ own: { 'POST /b': ' ' } }, writing, kinds, tested), [
			"POST /b: its reason isn't written out",
		]);
	});
});

describe('what a page says when no answer came', () => {
	const writing = new Map([
		['POST /admin/suppliers', 'supplier'],
		['PUT /admin/suppliers/:id', null],
		['POST /auth/admin/login', null],
		['POST /admin/events/:id/test-message', null],
		['POST /admin/b', null],
		['PUT /admin/b', null],
		['POST /newsletter/subscribe', null],
		['POST /storefront/wishlist', null],
		['POST /storefront/reviews', 'review'],
		['PUT /ops/jobs-paused', null],
	]);
	const register = {
		routes: {
			over: ['PUT /admin/suppliers/:id', 'POST /newsletter/subscribe', 'POST /storefront/wishlist'],
			signIn: ['POST /auth/admin/login', 'PUT /ops/jobs-paused'],
			asks: ['PUT /admin/b', 'POST /admin/b'],
			message: ['POST /admin/events/:id/test-message'],
		},
		noAnswer: {
			again: ['signIn', 'asks', 'message'],
			againToo: ['POST /storefront/wishlist'],
			sends: ['POST /admin/events/:id/test-message'],
		},
	};
	/** An app's list, read back. */
	const listOf = (text, name) =>
		[...(text.split(`\t${name}: [`)[1] ?? '').split(']')[0].matchAll(/'([^']+)'/g)].map(([, route]) => route);

	test('each app has the routes it calls, by what pressing again does', () => {
		const [admin, shop] = callLists(register, writing);
		assert.deepEqual([admin.path, shop.path], [ADMIN_LIST, SHOP_LIST]);
		assert.deepEqual(listOf(admin.text, 'once'), ['POST /admin/suppliers']);
		assert.deepEqual(listOf(admin.text, 'again'), ['POST /admin/b', 'PUT /admin/b', 'POST /auth/admin/login']);
		assert.deepEqual(listOf(admin.text, 'sends'), ['POST /admin/events/:id/test-message']);
		assert.deepEqual(listOf(shop.text, 'once'), ['POST /storefront/reviews']);
		assert.deepEqual(listOf(shop.text, 'again'), ['POST /storefront/wishlist']);
		assert.match(shop.text, /\n\tsends: \[\],\n/);
	});

	test('a long list has a line for each route', () => {
		const many = new Map(['a', 'b', 'c', 'd'].map((one) => [`POST /admin/${one.repeat(30)}`, 'thing']));
		assert.match(callLists({}, many)[0].text, /\tonce: \[\n\t\t'POST \/admin\/a+',\n\t\t'POST \/admin\/b+',\n/);
		// A reason that isn't there is the check's to say; the list does without it.
		assert.deepEqual(callLists({ noAnswer: { again: ['gone'] } }, many), callLists({}, many));
	});

	test('a reason, or a route, that is not there, and one that its mark already speaks for', () => {
		assert.deepEqual(noAnswerProblems(register, writing), []);
		assert.deepEqual(noAnswerProblems({}, writing), []);
		const wrong = { again: ['gone'], againToo: ['POST /gone'], sends: ['POST /admin/suppliers'] };
		assert.deepEqual(noAnswerProblems({ noAnswer: wrong }, writing), [
			`"noAnswer": there is no reason "gone" in ${REGISTER}`,
			'POST /gone: the API has no such route now. Take it out of "noAnswer"',
			'POST /admin/suppliers: it is marked, which says enough. Take it out of "noAnswer"',
		]);
	});

	test('the check fails on a list that is missing or says something else, and writes it when asked to', () => {
		const old = repo({ [ADMIN_LIST]: 'export const CALL_ROUTES = {};' });
		rmSync(join(old, SHOP_LIST));
		const { code, text } = said(old);
		assert.equal(code, 1);
		assert.match(text, /^check-adds-once: 2 problem\(s\)\n {2}apps\/admin\/.*call-routes\.ts: the API's marks say/);
		assert.match(text, /\n {2}apps\/storefront\/.*call-routes\.ts: the API's marks say/);
		assert.equal(said(old, ['--write']).code, 0);
		assert.match(readFileSync(join(old, ADMIN_LIST), 'utf8'), /once: \['POST \/admin\/suppliers', /);
		assert.equal(said(old).code, 0);
	});
});

describe('the command', () => {
	test('says how many routes add once, and how many have a reason', () => {
		assert.deepEqual(said(repo()), {
			code: 0,
			text: 'check-adds-once: OK (4 routes write: 2 add once, 2 with their reason)',
		});
	});

	test('fails with each problem on a line of its own', () => {
		const { code, text } = said(
			repo({
				[REGISTER]: JSON.stringify({ ...REASONS, own: {} }),
				'apps/admin/src/app/page.ts': 'context.set(ONCE_ITEM, name);',
			}),
		);
		assert.equal(code, 1);
		assert.match(text, /^check-adds-once: 2 problem\(s\)\n {2}POST \/admin\/suppliers\/import: pressed twice/);
		assert.match(text, /\n {2}apps\/admin\/src\/app\/page\.ts: it names a save by itself/);
	});

	test('lists every route that writes, with its mark or its reason', () => {
		assert.equal(
			said(repo({ [REGISTER]: JSON.stringify({ ...REASONS, own: {} }) }), ['--list']).text,
			[
				'POST /admin/suppliers\n    adds once: supplier',
				'POST /admin/suppliers/copies\n    adds once: supplierCopy',
				'PUT /admin/suppliers/:id\n    It writes over the record its address names.',
				'POST /admin/suppliers/import\n    NOTHING',
			].join('\n'),
		);
	});

	test('run by hand, it reads this repo', () => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
		assert.equal(status, 0, stderr);
		assert.match(stdout, /^check-adds-once: OK/);
	});
});
