import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { acceptanceLines, list, runChecks, verdictOf } from './layout/checks.mjs';
import { CHECKS } from './layout/checks-list.mjs';
import {
	defaultLayout,
	emitLayout,
	isPublic,
	loadLayout,
	placements,
	validateLayout,
	warningIds,
} from './layout/layout.mjs';
import {
	PARTS,
	dataVolumePath,
	internalName,
	memberName,
	memoryOfSize,
	partOfService,
	searchKeyUid,
	serverName,
} from './layout/parts.mjs';
import { LayoutError, parseYaml } from './layout/yaml.mjs';
import { ROOT } from './plan-layout.mjs';

/** A layout file's object, with changes. */
const file = (change = {}) => ({
	version: 1,
	environment: 'production',
	servers: {
		'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop', 'admin'] },
		'app-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['api', 'worker'] },
		'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search'], volume: 100 },
	},
	...change,
});
const valid = (raw) => {
	const { layout, problems } = validateLayout(raw);
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};
const problemsOf = (raw, expect) => validateLayout(raw, expect).problems.join('\n');
/** A layout read as a live one is (its memory not fitted again): for checks that are not about memory. */
const unfitted = (raw) => {
	const { layout, problems } = validateLayout(raw, { fit: false });
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};

test('the parts table: names, members, sizes and the search key id', () => {
	assert.equal(internalName('mongo', 'production'), 'mongo.production.internal');
	assert.equal(memberName('mongo', 'db-1', 'staging'), 'db-1.mongo.staging.internal');
	assert.equal(serverName('app-1', 'production'), 'app-1.production.internal');
	assert.equal(dataVolumePath('production', 'db-1'), '/mnt/saha_textile_production_db_1_data');
	assert.equal(memoryOfSize('s-2vcpu-4gb'), 4096);
	assert.equal(memoryOfSize('s-1vcpu-512mb-10gb'), 512);
	assert.equal(memoryOfSize('c-2'), null);
	assert.equal(partOfService('meilisearch'), 'search');
	assert.equal(partOfService('nothing'), null);
	const uid = searchKeyUid('production');
	assert.match(uid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	assert.equal(searchKeyUid('production'), uid);
	assert.notEqual(searchKeyUid('staging'), uid);
	assert.ok(isPublic('api') && !isPublic('worker'));
	assert.deepEqual(
		warningIds(),
		Object.keys(CHECKS).filter((id) => CHECKS[id].level === 'warn'),
	);
	assert.equal(list([]), '');
	assert.equal(list(['a', 'b', 'c']), 'a, b and c');
	assert.equal(PARTS.edge.kind, 'edge');
});

test('takes a good layout, with copies and accepted warnings, and names the defaults', () => {
	const layout = valid(
		file({
			copies: { api: 3 },
			accepted: [{ check: 'copies-one', by: 'owner', date: '2026-12-06', reason: 'a test', warning: 'w' }],
		}),
	);
	assert.deepEqual(layout.copies, { api: 3, shop: 2 });
	assert.equal(layout.servers[2].volume, 100);
	assert.equal(layout.servers[0].volume, null);
	assert.equal(placements(layout).get('mongo'), 'db-1');
	assert.deepEqual(valid(file({ copies: {} })).copies, { api: 2, shop: 2 });
});

test('refuses a broken layout, with words that name the setting', () => {
	assert.match(validateLayout('text').problems[0], /holds version/);
	const cases = [
		[file({ extra: 1 }), 'extra is not a setting'],
		[file({ version: 2 }), 'version must be 1'],
		[file({ environment: 'qa' }), 'environment must be one of'],
		[file({ servers: {} }), 'at least one server'],
		[file({ servers: [] }), 'at least one server'],
		[
			file({
				servers: Object.fromEntries(
					Array.from({ length: 21 }, (_, i) => [
						`s-${i}`,
						{ region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop'] },
					]),
				),
			}),
			'at most 20',
		],
		[file({ servers: { Web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop'] } } }), 'lower-case'],
		[file({ servers: { web: 'shop' } }), 'in { }'],
		[file({ servers: { web: { region: 'BLR', size: 's-1vcpu-1gb', parts: ['shop'] } } }), 'region must be'],
		[file({ servers: { web: { region: 'blr1', size: 'X', parts: ['shop'] } } }), 'size must be'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop'], volume: 0 } } }), 'volume is'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: [] } } }), 'at least one part'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['edge'] } } }), 'leave edge out'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['cdn'] } } }), 'cdn is not a part'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: [3] } } }), '3 is not a part'],
		[file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop', 'shop'] } } }), 'listed twice'],
		[
			file({ servers: { web: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop'], ip: 'x' } } }),
			'ip is not a setting',
		],
		[file({ copies: 2 }), 'copies must be written'],
		[file({ copies: { api: 9 } }), 'copies.api must be'],
		[file({ copies: { link: 2 } }), 'copies: link is not a setting a layout knows.'],
		[file({ accepted: {} }), 'must be a list'],
		[file({ accepted: ['x'] }), 'write check, by'],
		[
			file({ accepted: [{ check: 'part-missing', by: 'o', date: '2026-12-06', reason: 'abc', warning: 'w' }] }),
			'must name a warning',
		],
		[
			file({ accepted: [{ check: 'copies-one', by: ' ', date: '2026-12-06', reason: 'abc', warning: 'w' }] }),
			'by names',
		],
		[file({ accepted: [{ check: 'copies-one', by: 'o', date: 'today', reason: 'abc', warning: 'w' }] }), 'date is'],
		[
			file({ accepted: [{ check: 'copies-one', by: 'o', date: '2026-12-06', reason: '', warning: 'w' }] }),
			'reason says',
		],
		[
			file({ accepted: [{ check: 'copies-one', by: 'o', date: '2026-12-06', reason: 'abc', warning: '' }] }),
			"warning's exact",
		],
		[
			file({
				accepted: [{ check: 'copies-one', by: 'o', date: '2026-12-06', reason: 'abc', warning: 'w', x: 1 }],
			}),
			'x is not',
		],
		[
			file({
				accepted: [
					{ check: 'copies-one', by: 'o', date: '2026-12-06', reason: 'abc', warning: 'w' },
					{ check: 'copies-one', by: 'p', date: '2026-12-07', reason: 'abcd', warning: 'w' },
				],
			}),
			'accepted twice',
		],
		[
			{
				version: 1,
				environment: 'tools',
				servers: { t: { region: 'blr1', size: 's-1vcpu-2gb', parts: ['api'] } },
			},
			'runs only portal and console',
		],
	];
	for (const [raw, words] of cases) assert.match(problemsOf(raw), new RegExp(words), words);
	assert.match(problemsOf(file(), { environment: 'staging' }), /staging's layout file, but it says/);
});

test("today's arrangement, written out, and loading a file or none", () => {
	const production = defaultLayout('production');
	assert.equal(production.servers[0].name, 'saha-textile-production');
	assert.equal(production.servers[0].size, 's-4vcpu-8gb');
	assert.equal(production.source, 'default');
	assert.deepEqual(defaultLayout('tools').servers[0].parts, ['portal', 'console']);
	assert.throws(() => defaultLayout('qa'), LayoutError);
	const loaded = loadLayout({ root: ROOT, environment: 'staging' });
	assert.equal(loaded.layout?.source, 'default');
	assert.deepEqual(validateLayout(parseYaml(loaded.text)).layout?.servers, loaded.layout?.servers);

	const dir = mkdtempSync(join(tmpdir(), 'layout-'));
	const path = join(dir, 'production.yaml');
	const layout = valid(
		file({
			accepted: [
				{
					check: 'copies-one',
					by: 'Moulik P',
					date: '2026-12-06',
					reason: 'testing: "one" copy',
					warning: 'One copy.',
				},
			],
		}),
	);
	writeFileSync(path, emitLayout(layout));
	const back = loadLayout({ root: ROOT, environment: 'production', file: path });
	assert.deepEqual({ ...back.layout, source: 'file' }, layout);
	assert.equal(emitLayout(/** @type {import('./layout/layout.mjs').Layout} */ (back.layout)), back.text);
	writeFileSync(path, 'version: [\n');
	assert.match(loadLayout({ root: ROOT, environment: 'production', file: path }).problems[0], /not closed/);
	writeFileSync(path, 'version: 1\n');
	assert.match(loadLayout({ root: ROOT, environment: 'production', file: path }).problems.join(' '), /environment/);
	assert.throws(() => loadLayout({ root: ROOT, environment: 'production', file: join(dir, 'none.yaml') }), /ENOENT/);
});

test('the guideline checks: every stop', () => {
	const ids = (layout, context) => runChecks(layout, context).findings.map((item) => `${item.level}:${item.check}`);
	const twice = valid(file());
	twice.servers[0].parts.push('portal');
	twice.servers[1].parts.push('portal');
	assert.ok(ids(twice).includes('stop:part-twice'));
	// The database on two servers is its members' count, not a part placed twice.
	const members = valid(file());
	members.servers[0].parts.push('mongo');
	assert.deepEqual(
		ids(members).filter((id) => id.endsWith('part-twice') || id.endsWith('mongo-members')),
		['stop:mongo-members'],
	);
	const missing = valid(file({ servers: { a: { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'] } } }));
	assert.equal(ids(missing).filter((id) => id === 'stop:part-missing').length, 6);
	const layout = valid(file());
	const facts = {
		servers: {
			'web-1': { folder: true, address: false, reachable: false },
			'app-1': { folder: false },
			'db-2': { folder: true },
		},
	};
	const found = runChecks(layout, { facts }).findings;
	assert.deepEqual(
		found.filter((item) => item.level === 'stop').map((item) => item.wording),
		[
			'web-1 has no PRIVATE_IP in /servers/web-1.',
			'web-1 cannot be reached.',
			'app-1 has no /servers/app-1 folder in Infisical.',
			'db-1 has no /servers/db-1 folder in Infisical.',
		],
	);
	const moving = runChecks(layout, {
		facts: {
			running: { mongo: 'db-0', redis: 'db-1' },
			dataSizeGb: { mongo: 14 },
			servers: { 'web-1': {}, 'app-1': {}, 'db-1': { diskFreeGb: 18 } },
		},
	}).findings.map((item) => item.wording);
	assert.ok(
		moving.includes(
			"mongo runs on db-0, but the layout puts it on db-1: move it first (the Deploy workflow's move action, part mongo).",
		),
	);
	assert.ok(moving.includes('db-1 has 18 GB free; mongo needs 1.5 × 14 GB = 21 GB.'));
	const roomy = runChecks(layout, {
		facts: {
			running: { search: 'db-0' },
			dataSizeGb: { search: 1 },
			servers: { 'web-1': {}, 'app-1': {}, 'db-1': { diskFreeGb: 18 } },
		},
	}).findings;
	assert.ok(!roomy.some((item) => item.check === 'move-disk'));

	const previous = valid(file());
	previous.servers[2].volume = null;
	const lost = valid(file());
	assert.match(
		runChecks(lost, { previous }).findings.find((item) => item.check === 'volume-change')?.wording ?? '',
		/db-1 would get a volume while it runs mongo, redis and search: move them/,
	);
	const one = valid(file({ servers: { 'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo'] } } }));
	const before = valid(
		file({ servers: { 'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo'], volume: 9 } } }),
	);
	assert.match(
		runChecks(one, { previous: before }).findings.find((item) => item.check === 'volume-change')?.wording ?? '',
		/lose its volume while it runs mongo: move it/,
	);
	const other = valid(file({ servers: { 'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis'] } } }));
	assert.ok(!runChecks(other, { previous: before }).findings.some((item) => item.check === 'volume-change'));
	assert.ok(
		!runChecks(layout, {
			previous: valid(file({ servers: { 'x-1': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'] } } })),
		}).findings.some((item) => item.check === 'volume-change'),
	);
});

test('the guideline checks: every warning, its acceptance, and when one has ended', () => {
	const layout = unfitted(
		file({
			servers: {
				'web-1': { region: 'sgp1', size: 's-1vcpu-1gb', parts: ['shop', 'admin', 'console'] },
				'app-1': { region: 'blr1', size: 'c-2', parts: ['api', 'worker'] },
				'db-1': { region: 'sgp1', size: 's-1vcpu-2gb', parts: ['mongo', 'redis', 'search'] },
			},
			copies: { api: 1, shop: 1 },
		}),
	);
	const { findings, notes } = runChecks(layout, { facts: { peaksMb: { mongo: 1900, redis: 300, shop: 100 } } });
	assert.deepEqual(
		findings.map((item) => item.wording),
		[
			'api and worker on app-1 (blr1) and mongo, redis and search on db-1 (sgp1) would be in different regions.',
			'shop on web-1 (sgp1) and api on app-1 (blr1) would be in different regions.',
			"console runs on web-1 beside production's shop and admin.",
			'db-1 has 2 GB; its parts used 2.1 GB at peak last week.',
			'One copy of the API instead of two.',
			'One copy of the shop instead of two.',
			'mongo, redis and search on db-1 would sit on a server with no attached volume.',
		],
	);
	assert.ok(notes.includes("Not checked: app-1's memory (its size c-2 names none)."));
	assert.equal(verdictOf(findings, layout), 'stop');
	assert.equal(verdictOf(findings, { ...layout, source: 'default' }), 'go');
	assert.equal(verdictOf([], layout), 'go');

	const accepted = findings.map((item) => ({
		check: item.check,
		by: 'owner',
		date: '2026-12-06',
		reason: 'on purpose',
		warning: item.wording,
	}));
	const all = runChecks({ ...layout, accepted }, { facts: { peaksMb: { mongo: 1900, redis: 300, shop: 100 } } });
	assert.ok(all.findings.every((item) => item.accepted));
	assert.equal(verdictOf(all.findings, layout), 'go');

	const ended = runChecks({ ...valid(file()), accepted: [accepted[4]] }).findings.find(
		(item) => item.check === 'acceptance-ended',
	);
	assert.match(ended?.wording ?? '', /The accepted copies-one warning no longer applies/);

	const staging = runChecks(
		unfitted(
			file({
				environment: 'staging',
				servers: { a: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['console', 'shop'] } },
			}),
		),
	).findings;
	assert.ok(!staging.some((item) => item.check === 'console-with-shop'));
	const alone = runChecks(
		valid(file({ servers: { t: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['console', 'portal'] } } })),
	).findings;
	assert.ok(!alone.some((item) => item.check === 'console-with-shop'));
	const tools = runChecks(
		valid({
			version: 1,
			environment: 'tools',
			servers: { t: { region: 'blr1', size: 's-1vcpu-1gb', parts: ['portal'] } },
		}),
	);
	assert.deepEqual(tools.findings, []);

	const lines = acceptanceLines(findings[0], '2026-12-06');
	assert.equal(lines[0], '  - check: api-db-same-region');
	assert.match(lines[4], /^ {4}warning: "api and worker on app-1/);
	const quoted = acceptanceLines({ ...findings[0], wording: 'a "b" \\c' }, '2026-12-06');
	const parsed = /** @type {{ a: { warning: string }[] }} */ (parseYaml(`a:\n${quoted.join('\n')}\n`));
	assert.equal(parsed.a[0].warning, 'a "b" \\c');
});
