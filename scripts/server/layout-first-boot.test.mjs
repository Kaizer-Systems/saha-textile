import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadLayout } from '../deploy/layout/layout.mjs';
import { buildPlan } from '../deploy/layout/plan.mjs';
import { LayoutError } from '../deploy/layout/yaml.mjs';
import {
	TEMPLATE,
	VOLUME_NAME_MAX,
	command,
	dataVolumeName,
	firstBootParts,
	layoutFirstBoot,
	layoutFirstBootTemplate,
	layoutValues,
	main,
} from './layout-first-boot.mjs';
import { ROOT, ServerError, renderFirstBoot } from './servers.mjs';

const EXAMPLES = join(ROOT, 'docker/production/layouts/examples');
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyNotReal owner@laptop';
const TOKEN = 'test-tunnel-token-not-real-0123456789abcdefghijklmnop';
const values = {
	ADMIN_USER: 'saha-textile-admin',
	ADMIN_SSH_KEY: KEY,
	DEPLOY_SSH_KEY: KEY.replace('owner@laptop', 'deploy'),
	OBSERVER_SSH_KEY: KEY.replace('owner@laptop', 'observer'),
	ADMIN_PASSWORD_HASH: '$6$saltsalt$notarealhashnotarealhash',
	TUNNEL_TOKEN: TOKEN,
	RECEIVE_RELEASE_B64: Buffer.from('#!/bin/sh\n').toString('base64'),
	OBSERVE_B64: Buffer.from('#!/bin/sh\n').toString('base64'),
};
/** The terminal's variables, as `pnpm server:create` reads them, with made-up keys. */
const env = {
	SERVER_ADMIN_SSH_KEY_FILE: '/k/admin.pub',
	SERVER_DEPLOY_SSH_KEY_FILE: '/k/deploy.pub',
	SERVER_OBSERVER_SSH_KEY_FILE: '/k/observer.pub',
	SERVER_ADMIN_PASSWORD_HASH: values.ADMIN_PASSWORD_HASH,
	SERVER_TUNNEL_TOKEN: TOKEN,
};
const read = (/** @type {string} */ path) => (path.endsWith('.sh') ? '#!/bin/sh\n' : `${KEY}\n`);
const example = (/** @type {string} */ name) => join(EXAMPLES, `${name}.yaml`);
const made = (/** @type {string} */ name, /** @type {string} */ server, environment = 'production') =>
	layoutFirstBoot({ environment, server, file: example(name) }, values);

/** Every shell script written by the file, as the server would read it. */
function scripts(userData) {
	return [...userData.matchAll(/^ {4}content: \|\n((?: {6}.*\n|\n)+)/gm)]
		.map((match) => match[1].replace(/^ {6}/gm, ''))
		.filter((body) => body.startsWith('#!'));
}

test("no layout file: each environment's one server gets exactly today's first boot", () => {
	const template = readFileSync(join(ROOT, TEMPLATE), 'utf8');
	for (const environment of ['production', 'staging', 'development']) {
		const out = layoutFirstBoot({ environment, server: `saha-textile-${environment}` }, values);
		assert.deepEqual(out.parts, ['mongo', 'edge', 'backup']);
		assert.equal(out.userData, renderFirstBoot(template, values));
		// Today's first boot plus, since 7 Dec 2026, the nightly backup's timer (plan §11).
		assert.match(out.userData, /\[systemctl, enable, --now, saha-textile-backup\.timer\]/);
	}
	// The same arrangement written in a file differs only by the line naming the server.
	const written = made('one-server', 'saha-textile-production');
	assert.deepEqual(written.parts, ['mongo', 'edge', 'backup']);
	assert.equal(
		written.userData,
		renderFirstBoot(template, values).replace(
			'#cloud-config\n',
			"#cloud-config\n# saha-textile-production, in production's layout: runs mongo, redis, search, api, worker, shop, admin and edge; first-boot parts: mongo, edge and backup.\n",
		),
	);
});

test('each layout server keeps only its parts: MongoDB where mongo runs, the edge where a public part runs', () => {
	const web = made('grouped', 'web-1');
	assert.deepEqual(web.parts, ['edge', 'private']);
	assert.match(web.userData, /\[ufw, allow, 443\/tcp\]/);
	assert.match(web.userData, /saha-textile-renew-certs\.timer\]/);
	assert.doesNotMatch(
		web.userData,
		/transparent_hugepage|vm\.swappiness = 1\n|read_ahead_kb|saha-textile-data-volume|saha-textile-backup/,
	);
	assert.match(web.userData, /Other servers reach shop \(4200\) for app-1 here/);
	assert.match(web.userData, /for port in 4200; do/);

	const db = made('grouped', 'db-1');
	assert.deepEqual(db.parts, ['mongo', 'backup', 'volume', 'private']);
	assert.match(db.userData, /OnCalendar=\*-\*-\* 21:00:00 UTC\n/);
	assert.match(db.userData, /^#cloud-config\n# db-1, in production's layout: runs mongo, redis, search and link;/);
	assert.match(db.userData, /saha-textile-transparent-huge-pages\.service/);
	assert.doesNotMatch(db.userData, /443\/tcp|renew-certs/);
	// Its volume, by the name DigitalOcean mounts where the release's DATA_VOLUME_PATH points.
	const plan = buildPlan(
		/** @type {import('../deploy/layout/layout.mjs').Layout} */ (
			loadLayout({ root: ROOT, environment: 'production', file: example('grouped') }).layout
		),
	);
	const dataVolume = /** @type {string} */ (plan.servers.find((server) => server.name === 'db-1')?.dataVolume);
	assert.equal(dataVolume, '/mnt/saha_textile_production_db_1_data');
	assert.equal(`/mnt/${dataVolumeName('production', 'db-1').replace(/-/g, '_')}`, dataVolume);
	assert.match(db.userData, /dev=\/dev\/disk\/by-id\/scsi-0DO_Volume_saha-textile-production-db-1-data\n/);
	assert.match(db.userData, /mnt=\/mnt\/saha_textile_production_db_1_data\n/);
	assert.match(db.userData, /RequiresMountsFor=\/mnt\/saha_textile_production_db_1_data\n/);
	assert.match(db.userData, /mongo \(27017\) for app-1, redis \(6379\) for app-1 and search \(7700\) for app-1/);
	assert.match(db.userData, /for port in 27017 6379 7700; do/);
	assert.doesNotMatch(db.userData, /@@/);

	// Redis alone: its volume and private firewall, no MongoDB settings; a worker alone: nothing extra.
	// Redis on its own server is backed up there; the API's server has nothing to back up.
	assert.deepEqual(made('apart', 'cache-1').parts, ['backup', 'volume', 'private']);
	assert.deepEqual(made('grouped', 'app-1').parts, ['edge', 'private']);
	const worker = made('apart', 'app-2');
	assert.deepEqual(worker.parts, []);
	assert.match(worker.userData, /first-boot parts: none\.\n/);
	// The API with the database: every part.
	assert.deepEqual(made('api-with-database', 'core-1').parts, ['mongo', 'edge', 'backup', 'volume', 'private']);

	for (const out of [web, db, worker]) {
		assert.doesNotMatch(out.userData, /^\s*# (end of )?first-boot part /m);
		for (const body of scripts(out.userData))
			assert.equal(spawnSync('sh', ['-n'], { input: body }).status, 0, body);
	}
});

test('the layout values: names and ports only, and a volume name DigitalOcean accepts', () => {
	const server = /** @type {import('../deploy/layout/plan.mjs').ServerPlan} */ ({
		name: 'db-1',
		parts: ['mongo'],
		edge: false,
		dataVolume: null,
		inbound: [],
	});
	assert.deepEqual(firstBootParts(server), ['mongo', 'backup']);
	assert.deepEqual(layoutValues(server, 'production'), {});
	const long = { ...server, name: 'd'.repeat(48), dataVolume: '/mnt/x' };
	assert.ok(dataVolumeName('production', long.name).length > VOLUME_NAME_MAX);
	assert.throws(() => layoutValues(long, 'production'), /longer than DigitalOcean's 64 characters/);
});

test('refuses what it cannot make, naming the problem', () => {
	assert.throws(() => layoutFirstBootTemplate({ environment: 'qa', server: 'x' }), /Name the environment/);
	assert.throws(
		() => layoutFirstBootTemplate({ environment: 'tools', server: 'tools-1' }),
		/pnpm console:first-boot/,
	);
	assert.throws(
		() => layoutFirstBootTemplate({ environment: 'production', server: 'web-9', file: example('grouped') }),
		/Name one of the layout's servers: web-1, app-1, db-1\./,
	);
	assert.throws(
		() => layoutFirstBootTemplate({ environment: 'staging', server: 'web-1', file: example('grouped') }),
		(error) => error instanceof LayoutError && /not valid: This is staging's layout file/.test(error.message),
	);
	// A file over DigitalOcean's 64 KB user data.
	const root = mkdtempSync(join(tmpdir(), 'layout-first-boot-'));
	try {
		mkdirSync(join(root, 'docker/production'), { recursive: true });
		writeFileSync(join(root, TEMPLATE), `#cloud-config\n# ${'x'.repeat(70 * 1024)}\n`);
		assert.throws(
			() => layoutFirstBoot({ root, environment: 'staging', server: 'saha-textile-staging' }, values),
			(error) => error instanceof ServerError && /over 64 KB/.test(error.message),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('the command: a preview with the secrets left out, or the filled file written 0600, printing names only', () => {
	const dir = mkdtempSync(join(tmpdir(), 'layout-first-boot-out-'));
	try {
		/** @type {string[]} */
		const printed = [];
		const io = { env, read, stdout: (/** @type {string} */ text) => printed.push(text) };
		assert.deepEqual(main(['production', 'db-1', '--preview', '--layout', example('grouped')], io), []);
		assert.match(printed[0], /'@@TUNNEL_TOKEN@@'/);
		assert.match(printed[0], /scsi-0DO_Volume_saha-textile-production-db-1-data/);

		const out = join(dir, 'db-1.yaml');
		const lines = main(['production', 'db-1', '--layout', example('grouped'), '--out', out], io);
		assert.equal(statSync(out).mode & 0o777, 0o600);
		assert.match(readFileSync(out, 'utf8'), new RegExp(TOKEN));
		assert.deepEqual(lines, [
			`Wrote db-1's first-boot file to ${out} (0600): paste it as the droplet's user data.`,
			'First-boot parts: mongo, backup, volume and private.',
			'Attach its volume saha-textile-production-db-1-data when you create the droplet.',
		]);
		const worker = main(
			['production', 'app-2', '--out', join(dir, 'app-2.yaml'), '--layout', example('apart')],
			io,
		);
		assert.equal(worker[1], 'First-boot parts: none.');
		assert.equal(worker.length, 2);
		assert.ok([...printed, ...lines, ...worker].every((text) => !text.includes(TOKEN)));

		assert.throws(() => main(['production'], io), /Use: pnpm layout:first-boot/);
		assert.throws(() => main(['production', 'db-1', '--layout', example('grouped')], io), /--out <file>/);
		assert.throws(() => main(['production', 'db-1', '--layout'], io), /--layout needs a value/);
		assert.throws(
			() => main(['production', 'db-1', '--layout', example('grouped'), '--out'], io),
			/--out needs a value/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('as a command: what went wrong, never another error’s own words', () => {
	/** @type {string[]} */
	const said = [];
	const io = {
		env,
		read,
		stdout: (/** @type {string} */ text) => said.push(text),
		stderr: (/** @type {string} */ line) => said.push(line),
	};
	assert.equal(command(['production', 'web-1', '--preview', '--layout', example('grouped')], io), 0);
	assert.equal(command(['qa', 'web-1', '--preview'], io), 1);
	assert.equal(said.at(-1), 'FAILED: Name the environment: development, staging, production, tools.');
	assert.equal(
		command(['production', 'web-1', '--layout', example('grouped'), '--out', '/no/such/folder/x.yaml'], io),
		1,
	);
	assert.equal(said.at(-1), 'FAILED: unexpected failure (ENOENT).');
	const broken = {
		...io,
		stdout: () => {
			throw new TypeError('a value that must not be printed');
		},
	};
	assert.equal(
		command(
			['production', 'saha-textile-production', '--out', join(tmpdir(), 'layout-first-boot-written.yaml')],
			broken,
		),
		1,
	);
	assert.equal(said.at(-1), 'FAILED: unexpected failure (TypeError).');
	rmSync(join(tmpdir(), 'layout-first-boot-written.yaml'), { force: true });

	const preview = spawnSync(
		process.execPath,
		[
			join(ROOT, 'scripts/server/layout-first-boot.mjs'),
			'production',
			'web-1',
			'--preview',
			'--layout',
			example('grouped'),
		],
		{ encoding: 'utf8' },
	);
	assert.equal(preview.status, 0);
	assert.match(preview.stdout, /^#cloud-config\n# web-1, in production's layout/);
	const refused = spawnSync(
		process.execPath,
		[join(ROOT, 'scripts/server/layout-first-boot.mjs'), 'tools', 'tools-1'],
		{
			encoding: 'utf8',
		},
	);
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /FAILED: The tools server has its own first boot/);
});
