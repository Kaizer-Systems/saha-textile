import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	accessOf,
	composePage,
	dateOf,
	differences,
	localDate,
	main,
	PAGE,
	purposeFrom,
	readRoutes,
	readText,
	routesInSource,
	routesOnPage,
	TEXT,
} from './route-inventory.mjs';

const SCRIPT = fileURLToPath(new URL('./route-inventory.mjs', import.meta.url));
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A throwaway checkout holding just the files given. */
function checkout(files) {
	const root = mkdtempSync(join(tmpdir(), 'route-inventory-'));
	folders.push(root);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	return root;
}

/** Runs `main` and keeps what it printed. */
async function run(argv, today = '2026-12-05') {
	const out = [];
	const err = [];
	const code = await main(argv, { today, log: (line) => out.push(line), error: (line) => err.push(line) });
	return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A route as `routesInSource` returns it, with only the fields a test names. */
const route = (fields) => ({
	file: 'shop/shop.controller.ts',
	method: 'GET',
	path: '/shop',
	summary: '',
	opsKey: false,
	shopKey: false,
	identityProbe: false,
	isPublic: false,
	roles: false,
	permissions: [],
	resolvesPermissions: false,
	audience: '',
	...fields,
});

const ADMIN_ORDERS = `import { Controller, Get } from '@nestjs/common';

/** Not a route: @Controller('ghost') and @Get('ghost') only appear in this comment. */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@RequirePermissions('order.index')
@Controller('/admin/orders/')
export class AdminOrdersController {
	@Get()
	@ApiOperation({ operationId: 'listOrders', summary: 'Orders (brief 26 B6)' })
	list() {}

	@Post(':id/pay') // takes the money
	// a payment needs its own codes
	@RequirePermissions('order.pay', ['order.edit', 'order.refund'])
	@ApiOperation({ summary: \`Take a payment\` })
	pay() {
		if (this.ready) {
			return 1;
		}
	}
	@Get(':id/lines')
	@Audience('storefront')
	@ApiOperation({ summary: 'One order\\'s lines, "as sold" (with (nested) brackets)' })
	lines() {}
}

@UseGuards(SessionGuard, OpsTokenGuard)
@Controller('ops')
export class OpsController {
	@Get('jobs')
	@ApiOperation({ summary: "Queue counts" })
	jobs() {}
}

@Controller()
export class OpenController {
	@Get('auth/me')
	@IdentityProbe()
	me() {}

	@Delete('session')
	@Public()
	out() {}

	@Patch('profile')
	@RequireRoles('admin', 'staff')
	profile() {}

	@Put('settings')
	@ResolvePermissions()
	settings() {}

	@Get('cart')
	cart() {}
}
`;

describe('reading the controllers', () => {
	test('each route: address, access decorators from the method or its class, and the summary', () => {
		const { routes, problems } = routesInSource(ADMIN_ORDERS, 'admin-orders/admin-orders.controller.ts');
		assert.deepEqual(problems, []);
		assert.deepEqual(
			routes.map((found) => [found.method, found.path, accessOf(found), found.summary]),
			[
				['GET', '/admin/orders', '`order.index`', 'Orders (brief 26 B6)'],
				['POST', '/admin/orders/:id/pay', '`order.pay`, `order.edit` or `order.refund`', 'Take a payment'],
				[
					'GET',
					'/admin/orders/:id/lines',
					'`order.index`',
					'One order\'s lines, "as sold" (with (nested) brackets)',
				],
				['GET', '/ops/jobs', 'Ops key', 'Queue counts'],
				['GET', '/auth/me', 'Public (identity probe)', ''],
				['DELETE', '/session', 'Public', ''],
				['PATCH', '/profile', 'Staff or admin session', ''],
				['PUT', '/settings', 'Admin session (permission-aware)', ''],
				['GET', '/cart', 'Any session', ''],
			],
		);
		assert.deepEqual(
			routes.map((found) => found.audience),
			['admin', 'admin', 'storefront', '', '', '', '', '', ''],
		);
		assert.equal(routes[0].file, 'admin-orders/admin-orders.controller.ts');
	});

	test('a decorator with type arguments hides nothing of the route: its summary and its permission stay', () => {
		const source = `
@Audience('admin')
@Controller('admin/suppliers')
export class SuppliersController {
	@Post()
	@AddsOnce<SuppliersController, { id: string }>('supplier', (suppliers, { id }) => suppliers.get(id))
	@RequirePermissions('supplier.create')
	@ApiOperation({ summary: 'Add a supplier' })
	create(@Body(new ZodValidationPipe(SupplierWrite)) body: SupplierWrite) {}
}
`;
		const { routes, problems } = routesInSource(source, 'purchasing/suppliers.controller.ts');
		assert.deepEqual(problems, []);
		assert.equal(routes.length, 1);
		assert.equal(routes[0].summary, 'Add a supplier');
		assert.deepEqual(routes[0].permissions, [['supplier.create']]);
	});

	test('which route adds something once, and what', () => {
		const { routes } = routesInSource(
			`@Controller('things')
export class Things {
	@Post()
	@AddsOnce<Things>('thing', (things, { id }) => things.get(id))
	add() {}

	@Post('copies')
	@AddsEachOnce('copy')
	copies() {}

	@Post('check')
	check() {}
}
`,
			'things.ts',
		);
		assert.deepEqual(
			routes.map(({ addsOnce }) => addsOnce),
			['thing', 'copy', null],
		);
	});

	test('what each route takes: its body, its query and its address, with the contract that validates each', () => {
		const { routes } = routesInSource(
			`const write = new ZodValidationPipe(PayWrite);
@Controller('pay')
export class Pay {
	@Post(':id')
	pay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PayRequest)) body: PayRequest,
		@Query('month', new ZodValidationPipe(PayMonth)) month: PayMonth,
	) {}

	@Put(':id')
	edit(@Param(new ZodValidationPipe(PayParams)) params: PayParams, @Body(write) body: PayWrite) {}

	@Delete()
	drop(@Body() body: unknown, @Query('on', other) on: string) {}
}
`,
			'pay.ts',
		);
		assert.deepEqual(
			routes.map(({ takes }) => takes.map(({ from, part, contract }) => `${from} ${part} ${contract}`)),
			[
				['Param id null', 'Body  PayRequest', 'Query month PayMonth'],
				['Param  PayParams', 'Body  PayWrite'],
				['Body  null', 'Query on null'],
			],
		);
	});

	test('what cannot be read is reported with its line, never dropped quietly', () => {
		const source = [
			"@Controller('tail')",
			'export class Tail {',
			"\t@Get('one')",
			"\t@Post('two')",
			'\tboth() {}',
			'',
			"\t@Get('open'",
			'\tnever() {}',
			'}',
			'',
			"@Controller('broken'",
			'export class Broken {}',
			'',
			"@Controller('nothing-after')",
			'',
		].join('\n');
		const { routes, problems } = routesInSource(source, 'odd.ts');
		assert.deepEqual(
			routes.map((found) => found.path),
			['/tail/one'],
		);
		assert.deepEqual(problems, [
			'odd.ts: could not read the decorators of the @Post at line 4',
			'odd.ts: could not read the decorators of the @Get at line 7',
			'odd.ts: could not read the @Controller at line 11',
			'odd.ts: could not read the @Controller at line 14',
		]);
	});

	test('a checkout: every controller file under apps/api/src, named by its path there', () => {
		const root = checkout({
			'apps/api/src/b/b.controller.ts': "@Controller('b')\nexport class B {\n\t@Get()\n\tb() {}\n}\n",
			'apps/api/src/a/deep/a.ts': "@Controller('a')\nexport class A {\n\t@Get('x')\n\tx() {}\n}\n",
			'apps/api/src/c/c.ts': "@Controller('c')\nexport class C {\n\t@Get('x'\n}\n",
		});
		const { routes, problems } = readRoutes(root);
		assert.deepEqual(
			routes.map((found) => `${found.file} ${found.path}`),
			['a/deep/a.ts /a/x', 'b/b.controller.ts /b'],
		);
		assert.deepEqual(problems, ['c/c.ts: could not read the decorators of the @Get at line 3']);
	});
});

describe('what the page says', () => {
	test('access, in the order the guards decide it', () => {
		assert.equal(accessOf(route({ opsKey: true, isPublic: true })), 'Ops key');
		assert.equal(accessOf(route({ shopKey: true, isPublic: true })), 'Shop server key');
		assert.equal(accessOf(route({ identityProbe: true, isPublic: true })), 'Public (identity probe)');
		assert.equal(accessOf(route({ isPublic: true, roles: true })), 'Public');
		assert.equal(accessOf(route({ roles: true, permissions: [['a.b']] })), 'Staff or admin session');
		assert.equal(
			accessOf(route({ permissions: [['a.b'], ['c.d', 'e.f']], resolvesPermissions: true })),
			'`a.b`, `c.d` or `e.f`',
		);
		assert.equal(
			accessOf(route({ resolvesPermissions: true, audience: 'admin' })),
			'Admin session (permission-aware)',
		);
		assert.equal(accessOf(route({ audience: 'admin' })), 'Admin session');
		assert.equal(accessOf(route({ audience: 'storefront' })), 'Storefront session');
		assert.equal(accessOf(route({})), 'Any session');
	});

	test('purpose: brackets that only name a brief, decision or item are left out, everything else stays, in full', () => {
		const cases = [
			['Payroll runs (S5)', 'Payroll runs'],
			['Change an employee (S3, S4)', 'Change an employee'],
			[
				'Move money between two bank accounts: one contra (brief 26 B6)',
				'Move money between two bank accounts: one contra',
			],
			[
				'The receipt voucher (RC) of a payment back (PDF; wallet brief v5)',
				'The receipt voucher (RC) of a payment back (PDF)',
			],
			['Put a business in a zone (DEC-B2B-ZONES)', 'Put a business in a zone'],
			['Send stock (revision 6, C1)', 'Send stock'],
			['Someone’s leave (payfix, N3)', 'Someone’s leave'],
			['Names (REQUEST-24; brief 3;)', 'Names'],
			['A parcel lost (CA D14, D14.2)', 'A parcel lost'],
			['Stock counts against CARO 3(ii)(a)’s 10% line', 'Stock counts against CARO 3(ii)(a)’s 10% line'],
			[
				'Save a coupon (names the revision it was edited from)',
				'Save a coupon (names the revision it was edited from)',
			],
			['(S1) Items first', 'Items first'],
			['A return (with its lines) , as a PDF .', 'A return (with its lines), as a PDF.'],
			['', ''],
		];
		for (const [summary, purpose] of cases) assert.equal(purposeFrom(summary), purpose, summary);
	});
});

const TEXT_FILE = `---
title: Routes
last_verified: '{{last verified}}'
source_of_truth:
    - apps/api/src/main.ts
    - '{{controller folders}}'
---

<!--
A note for whoever edits this file.
-->

# Routes

{{route count}} routes in {{group count}} groups.

## Shop routes

<!-- routes
path ^/shop
not path /secret
or
file ^extra/
-->

Shop routes need no session.

\`\`\`bash
## not a heading inside a code block
\`\`\`

## Never used

<!-- routes
file ^nothing/
-->

Nothing matches this group.

## Admin routes

<!-- routes
path ^/admin
-->

## Notes

Plain text, kept as it is. <!-- an aside -->

<!-- purposes
GET /shop/items: Every item, newest first | with a bar
-->
`;

describe('the hand-written text', () => {
	test('front matter, preamble, sections with their rules, and the purposes', () => {
		const text = readText(TEXT_FILE);
		assert.deepEqual(text.problems, []);
		assert.match(text.frontMatter, /^title: Routes\n/);
		assert.equal(text.preamble, '# Routes\n\n{{route count}} routes in {{group count}} groups.');
		assert.deepEqual(
			text.sections.map((section) => [section.title, Boolean(section.takes)]),
			[
				['Shop routes', true],
				['Never used', true],
				['Admin routes', true],
				['Notes', false],
			],
		);
		assert.match(text.sections[0].content, /^Shop routes need no session\.\n\n```bash\n## not a heading/);
		assert.equal(text.sections[2].content, '');
		assert.equal(text.sections[3].content, 'Plain text, kept as it is.');
		assert.deepEqual([...text.purposes], [['GET /shop/items', 'Every item, newest first | with a bar']]);

		const shop = text.sections[0].takes;
		assert.equal(shop(route({ path: '/shop/items' })), true);
		assert.equal(shop(route({ path: '/shop/secret' })), false);
		assert.equal(shop(route({ path: '/other', file: 'extra/x.ts' })), true);
		assert.equal(shop(route({ path: '/other' })), false);
	});

	test('what it cannot follow is reported', () => {
		assert.deepEqual(readText('# No front matter\n').problems, [
			'the text file does not start with front matter between two --- lines',
		]);
		const text = readText(
			[
				'---',
				'title: x',
				'---',
				'## Broken',
				'<!-- routes',
				'path ^/a',
				'size 3',
				'file [',
				'or',
				'-->',
				'<!-- purposes',
				'GET /a: fine',
				'/b without a method',
				'-->',
				'',
			].join('\n'),
		);
		assert.equal(text.problems.length, 4);
		assert.match(text.problems[0], /^a purposes line is not "METHOD \/path: purpose": \/b without a method$/);
		assert.match(text.problems[1], /^the rule of "Broken" has a line that is not a condition: size 3$/);
		assert.match(text.problems[2], /^the rule of "Broken" has a pattern that is not a regular expression: \[$/);
		assert.match(text.problems[3], /^the rule of "Broken" has an empty part$/);
	});
});

describe('the page', () => {
	const routes = [
		route({ path: '/shop/items', summary: 'Items (S1)' }),
		route({
			path: '/admin/x',
			method: 'POST',
			file: 'admin/x.ts',
			summary: 'Change x (brief 2)',
			permissions: [['x.edit']],
		}),
	];

	test('groups, tables, numbers, folders and purposes from the text', () => {
		const composed = composePage(routes, readText(TEXT_FILE));
		assert.deepEqual(composed.problems, []);
		assert.deepEqual(composed.notes, ['"Never used" takes no route, so it is left off the page']);
		assert.equal(composed.groups, 2);
		const { page } = composed;
		assert.match(
			page,
			/^---\ntitle: Routes\nlast_verified: '0000-00-00'\nsource_of_truth:\n {4}- apps\/api\/src\/main.ts\n {4}- apps\/api\/src\/admin\n {4}- apps\/api\/src\/shop\n---\n\n# Routes\n\n2 routes in 2 groups\./,
		);
		assert.match(page, /\| `GET` \| `\/shop\/items` \| Any session \| Every item, newest first \\\| with a bar \|/);
		assert.match(
			page,
			/## Admin routes\n\n\| Method \| Route \| Access \| Purpose \|\n\| --- \| --- \| --- \| --- \|\n\| `POST` \| `\/admin\/x` \| `x.edit` \| Change x \|/,
		);
		assert.doesNotMatch(page, /Never used|Nothing matches|note for whoever|an aside|<!--/);
		assert.match(page, /## Notes\n\nPlain text, kept as it is\.\n$/);
	});

	test('a route in no group and a purpose for a route that is gone stop the page', () => {
		const composed = composePage([route({ path: '/lost', file: 'lost/lost.ts' })], readText(TEXT_FILE));
		assert.deepEqual(composed.problems, [
			`GET /lost (apps/api/src/lost/lost.ts) is in no group: add it to a group's rule in ${TEXT}`,
			`${TEXT} gives a purpose for GET /shop/items, which is not a route: remove it`,
		]);
	});

	test('dates: the page’s own, and today as the portal validator writes it', () => {
		assert.equal(dateOf("---\nlast_verified: '2026-12-03'\n---\n"), '2026-12-03');
		assert.equal(dateOf('no front matter'), null);
		assert.equal(localDate(new Date(2026, 0, 5)), '2026-01-05');
	});
});

describe('comparing the page with the code', () => {
	const PAGE_TEXT = [
		'## Shop routes',
		'',
		'| Method | Route | Access | Purpose |',
		'| ------ | ----- | ------ | ------- |',
		'| `GET`  | `/shop` | Public | The shop \\| home |',
		'| `POST` | `/shop/cart` | Any session | Add to the cart |',
		'| `GET`  | `/shop/old` | Public | Gone soon |',
		'',
	].join('\n');

	test('the routes a page lists', () => {
		assert.deepEqual(routesOnPage(PAGE_TEXT).get('GET /shop'), {
			group: 'Shop routes',
			access: 'Public',
			purpose: 'The shop \\| home',
		});
		assert.equal(routesOnPage(PAGE_TEXT).size, 3);
	});

	test('routes added, removed and changed are named one per line', () => {
		const expected = PAGE_TEXT.replace('| `GET`  | `/shop/old` | Public | Gone soon |\n', '')
			.replace('Any session | Add to the cart', '`cart.edit` | Add a piece to the cart')
			.replace('## Shop routes', '## Shop routes\n\n| `GET` | `/shop/new` | Public | New |\n\n## Other routes');
		assert.deepEqual(differences(PAGE_TEXT, expected), [
			'added    GET /shop/new (Shop routes)',
			'removed  GET /shop/old',
			'changed  GET /shop: group "Shop routes" is now "Other routes"',
			'changed  POST /shop/cart: group "Shop routes" is now "Other routes"',
			'changed  POST /shop/cart: access "Any session" is now "`cart.edit`"',
			'changed  POST /shop/cart: purpose "Add to the cart" is now "Add a piece to the cart"',
		]);
	});

	test('the same routes with other words: the first line that differs', () => {
		assert.deepEqual(differences(`intro\n${PAGE_TEXT}`, `Intro\n${PAGE_TEXT}`), [
			`the routes match, but the text differs at line 1 (the page's words come from ${TEXT})`,
			'  page:      intro',
			'  generated: Intro',
		]);
		assert.deepEqual(differences('a\nb', 'a\nb\nc').slice(1), ['  page:      (nothing)', '  generated: c']);
		assert.deepEqual(differences('a\nb\nc', 'a\nb').slice(1), ['  page:      c', '  generated: (nothing)']);
	});
});

describe('the command', () => {
	const SHOP = `@Audience('storefront')
@Controller('shop')
export class ShopController {
	@Get('items')
	@ApiOperation({ summary: 'Items (S1)' })
	items() {}
}
`;
	const ADMIN = `@Audience('admin')
@Controller('admin')
export class AdminController {
	@Post('x')
	@RequirePermissions('x.edit')
	@ApiOperation({ summary: 'Change x' })
	change() {}
}
`;
	const files = () => ({
		[TEXT]: TEXT_FILE,
		'apps/api/src/shop/shop.controller.ts': SHOP,
		'apps/api/src/admin/admin.controller.ts': ADMIN,
	});

	test('arguments it does not know are refused', async () => {
		for (const argv of [['--bogus'], ['--root'], ['--check', 'extra']]) {
			const result = await run(argv);
			assert.equal(result.code, 1, argv.join(' '));
			assert.match(result.err, /^route-inventory: usage: route-inventory\.mjs \[--check\] \[--root <folder>\]/);
		}
	});

	test('writes the page, keeps its date while nothing changes, and the check agrees', async () => {
		const root = checkout(files());
		const page = join(root, PAGE);

		const first = await run(['--root', root], '2026-12-04');
		assert.equal(first.code, 0);
		assert.equal(
			first.out,
			'route-inventory: note: "Never used" takes no route, so it is left off the page\n' +
				`route-inventory: wrote ${PAGE} (2 routes in 2 groups)`,
		);
		const written = readFileSync(page, 'utf8');
		assert.equal(dateOf(written), '2026-12-04');
		assert.match(
			written,
			/\| `GET` {2}\| `\/shop\/items` \| Storefront session \| Every item, newest first \\\| with a bar \|/,
		);

		const again = await run(['--root', root], '2026-12-05');
		assert.equal(again.code, 0);
		assert.match(
			again.out,
			new RegExp(`route-inventory: ${PAGE} matches the controllers \\(2 routes in 2 groups\\)$`),
		);
		assert.equal(readFileSync(page, 'utf8'), written);

		const check = await run(['--check', '--root', root]);
		assert.equal(check.code, 0);
		assert.match(check.out, /check-route-inventory: OK, docs\/api\/route-inventory\.md matches the controllers/);

		// The date is the page's own: moving it by hand is not a difference.
		writeFileSync(page, written.replace("'2026-12-04'", "'2026-11-30'"));
		assert.equal((await run(['--check', '--root', root])).code, 0);
	});

	test('a page behind the code fails the check by name, and a rewrite catches it up with today’s date', async () => {
		const root = checkout(files());
		await run(['--root', root], '2026-12-01');
		writeFileSync(
			join(root, 'apps/api/src/shop/shop.controller.ts'),
			SHOP.replace(
				'\titems() {}\n',
				"\titems() {}\n\n\t@Get('items/:id')\n\t@Public()\n\t@ApiOperation({ summary: 'One item' })\n\titem() {}\n",
			),
		);

		const check = await run(['--check', '--root', root]);
		assert.equal(check.code, 1);
		assert.equal(
			check.err,
			[
				`check-route-inventory: ${PAGE} differs from what the controllers say:`,
				'  added    GET /shop/items/:id (Shop routes)',
				'check-route-inventory: run `pnpm docs:routes` to rewrite the page from the code.',
			].join('\n'),
		);

		const rewrite = await run(['--root', root], '2026-12-05');
		assert.equal(rewrite.code, 0);
		assert.equal(dateOf(readFileSync(join(root, PAGE), 'utf8')), '2026-12-05');
		assert.equal((await run(['--check', '--root', root])).code, 0);
	});

	test('problems stop both modes, and the page is left alone', async () => {
		const root = checkout({
			...files(),
			'apps/api/src/lost/lost.controller.ts':
				"@Controller('lost')\nexport class Lost {\n\t@Get()\n\tlost() {}\n}\n",
		});
		const write = await run(['--root', root]);
		assert.equal(write.code, 1);
		assert.match(
			write.err,
			/route-inventory: GET \/lost \(apps\/api\/src\/lost\/lost\.controller\.ts\) is in no group/,
		);
		assert.match(write.err, /route-inventory: 1 problem\(s\); the page was not written\.$/);
		const check = await run(['--check', '--root', root]);
		assert.equal(check.code, 1);
		assert.match(check.err, /check-route-inventory: 1 problem\(s\)\.$/);

		const broken = checkout({ ...files(), [TEXT]: '# no front matter\n' });
		const unread = await run(['--check', '--root', broken]);
		assert.equal(unread.code, 1);
		assert.match(unread.err, /the text file does not start with front matter/);
	});

	test('runs from the command line', () => {
		const root = checkout(files());
		const written = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
		assert.equal(written.status, 0, written.stderr);
		const checked = spawnSync(process.execPath, [SCRIPT, '--check', '--root', root], { encoding: 'utf8' });
		assert.equal(checked.status, 0, checked.stderr);
		assert.match(checked.stdout, /check-route-inventory: OK/);
	});
});
