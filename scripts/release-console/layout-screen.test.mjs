import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
	LayoutScreenError,
	asFile,
	digitalOceanFirewall,
	infisicalPlace,
	factsFrom,
	layoutPlan,
	readLayout,
	serverFolders,
} from './layout-screen.mjs';
import { ROOT } from '../secrets/inventory.mjs';

const GROUPED = readFileSync(join(ROOT, 'docker/production/layouts/examples/grouped.yaml'), 'utf8');
const INVENTORY = () => ({ projects: { production: { name: 'saha-textile-production', environment: 'prod' } } });
/** Infisical's /servers folders as the helper's name reader answers them (names and states, never values). */
const FOLDERS = {
	folders: [
		{ folder: 'servers', rows: [] },
		{ folder: 'servers/web-1', rows: [{ name: 'PRIVATE_IP', state: 'set' }] },
		{ folder: 'servers/app-1', rows: [{ name: 'PRIVATE_IP', state: 'empty' }] },
	],
	errors: [],
};

test('a layout file and today’s arrangement, in the file’s shape', () => {
	const grouped = readLayout(GROUPED, 'production');
	assert.deepEqual(grouped.problems, []);
	const file = asFile(/** @type {import('../deploy/layout/layout.mjs').Layout} */ (grouped.layout));
	assert.deepEqual(file.servers['db-1'], {
		region: 'blr1',
		size: 's-4vcpu-8gb',
		parts: ['mongo', 'redis', 'search'],
		volume: 100,
	});
	assert.deepEqual(file.servers['web-1'], { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop', 'admin'] });
	assert.deepEqual(file.copies, { api: 2, shop: 2 });
	const accepted = {
		check: 'copies-one',
		by: 'owner',
		date: '2026-12-07',
		reason: 'One API copy for a day.',
		warning: 'One copy of the API instead of two.',
	};
	const one = readLayout(
		`${GROUPED.replace('accepted: []', 'accepted:')}\n  - check: copies-one\n    by: owner\n    date: "2026-12-07"\n    reason: One API copy for a day.\n    warning: One copy of the API instead of two.\n`,
		'production',
	);
	assert.deepEqual(asFile(/** @type {never} */ (one.layout)).accepted, [accepted]);
	const today = readLayout(null, 'staging');
	assert.deepEqual(Object.keys(asFile(/** @type {never} */ (today.layout)).servers), ['saha-textile-staging']);
	// Broken text says why, with the deploy's own words; a file of another environment is refused.
	assert.match(readLayout('servers: [', 'production').problems[0] ?? '', /Line 1/);
	assert.match(readLayout(GROUPED, 'staging').problems[0] ?? '', /staging's layout file/);
	assert.deepEqual(readLayout(/** @type {never} */ (42), 'production').problems, [
		'The layout file could not be read.',
	]);
});

test('keeps only the facts the checks know', () => {
	assert.deepEqual(factsFrom(null), { answers: {}, facts: {} });
	assert.deepEqual(
		factsFrom({
			servers: {
				'web-1': { reachable: true, diskFreeGb: 18, extra: 1 },
				'app-1': 'no',
				'db-1': { diskFreeGb: -1 },
			},
			running: { mongo: 'db-1', api: 'app-1', redis: 4 },
			dataSizeGb: { mongo: 3, shop: 1, redis: 'x' },
			peaksMb: { search: 1100, edge: 10, api: Number.NaN },
		}),
		{
			answers: { 'web-1': { reachable: true, diskFreeGb: 18 }, 'db-1': {} },
			facts: { running: { mongo: 'db-1' }, dataSizeGb: { mongo: 3 }, peaksMb: { search: 1100 } },
		},
	);
	assert.deepEqual(factsFrom({ servers: [] }), { answers: {}, facts: {} });
});

test('reads which /servers folders exist, names only, or says it could not', async () => {
	const folders = await serverFolders('production', async () => FOLDERS, INVENTORY());
	assert.deepEqual(
		[...(folders ?? new Map())].map(([k, v]) => [k, [...v]]),
		[
			['web-1', ['PRIVATE_IP']],
			['app-1', []],
		],
	);
	assert.equal(await serverFolders('staging', async () => FOLDERS, INVENTORY()), null);
	assert.equal(
		await serverFolders('production', async () => ({ folders: [], errors: [{ folder: 'servers' }] }), INVENTORY()),
		null,
	);
	assert.equal(
		await serverFolders(
			'production',
			async () => {
				throw new Error('Infisical could not be read.');
			},
			INVENTORY(),
		),
		null,
	);
});

test('plans the committed layout, a draft and the live release’s, with the deploy’s own checks', async () => {
	const today = await layoutPlan({ environment: 'production', text: null, previous: null });
	assert.equal(today.source, 'default');
	assert.equal(today.plan?.verdict, 'go');
	assert.deepEqual(
		today.plan?.findings.map((f) => f.check),
		['data-volume'],
	);
	assert.match(today.text, /saha-textile-production: \{ region: blr1/);
	assert.equal(today.previous, null);
	// The owner moved the apps off: a draft, planned against the live release's layout (no file: today's).
	const draft = {
		...asFile(/** @type {never} */ (readLayout(GROUPED, 'production').layout)),
	};
	const moved = await layoutPlan(
		{
			environment: 'production',
			draft,
			previous: { text: null },
			facts: { peaksMb: { search: 9000 }, servers: { 'web-1': { reachable: true } } },
			folders: true,
		},
		{ names: async () => FOLDERS, inventory: INVENTORY },
	);
	assert.equal(moved.source, 'file');
	assert.equal(moved.committed?.servers['saha-textile-production']?.parts.length, 7);
	assert.ok(moved.previous?.servers['saha-textile-production']);
	assert.deepEqual(
		moved.firewall.map((f) => f.server),
		['web-1', 'app-1', 'db-1'],
	);
	const checks = moved.plan?.findings.map((f) => `${f.check}: ${f.wording}`) ?? [];
	assert.ok(checks.includes('server-folder: db-1 has no /servers/db-1 folder in Infisical.'));
	assert.ok(checks.includes('server-address: app-1 has no PRIVATE_IP in /servers/app-1.'));
	assert.ok(checks.some((c) => c.startsWith('server-memory: db-1 has 8 GB')));
	assert.equal(moved.plan?.verdict, 'stop');
	assert.ok(moved.plan?.changes.some((c) => c.kind === 'new-server'));
	// A committed file that is broken: the screen shows why and plans nothing.
	const broken = await layoutPlan({ environment: 'production', text: 'servers: [' });
	assert.equal(broken.layout, null);
	assert.equal(broken.plan, null);
	assert.deepEqual(broken.firewall, []);
	assert.equal(broken.text, '');
	assert.equal(broken.source, 'file');
	// Without the name reader, or without asking for the folders, nothing about Infisical is said.
	const plain = await layoutPlan({
		environment: 'production',
		text: GROUPED,
		previous: { text: GROUPED },
		folders: true,
	});
	const unasked = await layoutPlan(
		{ environment: 'production', text: GROUPED },
		{ names: async () => FOLDERS, inventory: INVENTORY },
	);
	assert.ok(unasked.plan?.notes.includes("Not checked: the servers' /servers folders and whether they answer."));
	assert.ok(plain.plan?.notes.includes("Not checked: the servers' /servers folders and whether they answer."));
});

test('refuses what is not an environment and its layout', async () => {
	await assert.rejects(layoutPlan(null), LayoutScreenError);
	await assert.rejects(layoutPlan({ environment: 'local' }), /Name the environment/);
	await assert.rejects(layoutPlan({ environment: 'production', text: 7 }), /The layout is not a layout file's text/);
	await assert.rejects(
		layoutPlan({ environment: 'production', text: null, previous: { text: 'x'.repeat(70_000) } }),
		/live release's layout is not/,
	);
});

test('names where an environment’s /servers folders are, and makes a Cloud Firewall’s request body', () => {
	assert.deepEqual(infisicalPlace('production', INVENTORY), {
		project: 'saha-textile-production',
		projectId: undefined,
		environment: 'prod',
	});
	assert.equal(infisicalPlace('staging', INVENTORY), null);
	assert.equal(infisicalPlace('production')?.environment, 'prod');
	const ranges = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18'];
	const body = digitalOceanFirewall(
		{ server: 'web-1', name: 'n', tag: 't', inbound: [{ port: 443, from: { cloudflare: true } }] },
		ranges,
	);
	assert.deepEqual(body.inbound_rules, [{ protocol: 'tcp', ports: '443', sources: { addresses: ranges } }]);
});

test('every part’s copies and the scaling block reach the console, and the live layout is read as it ran', async () => {
	const file = GROUPED.replace(
		'accepted: []',
		'scaling:\n  parts:\n    shop: { mode: watch, up: { p95Ms: 900 } }\n  guards: { spareMb: 400 }\naccepted: []',
	)
		.replace('  shop: 2\n', '  shop: 2\n  worker: 2\n  admin: 2\n')
		// Three API copies and two workers need more than 4 GB.
		.replace(/(app-1: .*)s-2vcpu-4gb/, '$1s-4vcpu-8gb');
	const read = readLayout(file, 'production');
	assert.deepEqual(read.problems, []);
	const shaped = asFile(/** @type {never} */ (read.layout));
	assert.deepEqual(shaped.copies, { api: 2, shop: 2, worker: 2, admin: 2 });
	assert.deepEqual(shaped.scaling, {
		parts: { shop: { mode: 'watch', up: { p95Ms: 900 } } },
		guards: { spareMb: 400 },
	});
	// The console's copy is its own: changing it never changes the layout read.
	/** @type {any} */ (shaped.scaling).guards.spareMb = 1;
	assert.equal(/** @type {any} */ (read.layout).scalingFile.guards.spareMb, 400);
	// A file with no block shows none.
	assert.ok(!('scaling' in asFile(/** @type {never} */ (readLayout(GROUPED, 'production').layout))));
	// A database member that never leads keeps its mark.
	const members = readLayout(
		GROUPED.replace(
			/(\n {2}[a-z0-9-]+: \{ region: blr1, size: [a-z0-9-]+, parts: \[[^\]]*mongo[^\]]*\])/,
			'$1, neverLeads: true',
		),
		'production',
		{ fit: false },
	);
	const marked = Object.values(asFile(/** @type {never} */ (members.layout)).servers).filter((one) => one.neverLeads);
	assert.equal(marked.length, 1);
	// A live layout whose memory no longer fits is still read as it ran; a new one is refused.
	const tight = GROUPED.replace(
		'web-1: { region: blr1, size: s-2vcpu-4gb',
		'web-1: { region: blr1, size: s-1vcpu-1gb',
	);
	assert.match(readLayout(tight, 'production').problems.join(' '), /cannot hold its parts/);
	assert.deepEqual(readLayout(tight, 'production', { fit: false }).problems, []);
	const answer = /** @type {any} */ (
		await layoutPlan({ environment: 'production', text: GROUPED, previous: { text: tight } })
	);
	assert.equal(answer.previous.servers['web-1'].size, 's-1vcpu-1gb');
});
