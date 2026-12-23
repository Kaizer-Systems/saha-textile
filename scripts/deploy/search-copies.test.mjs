/**
 * Search copies and the API's search key (F-MEILI, R2-D): a copy on each of up to three servers, each on its own port
 * (7700 plus its place), the apps given every copy with their own server's first, and the key with a fixed id on one
 * server as on several, made by the search server from that id so every copy with the same master key accepts it.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runChecks } from './layout/checks.mjs';
import { validateLayout } from './layout/layout.mjs';
import { renderLinkConf } from './layout/link.mjs';
import { searchKeyUid } from './layout/parts.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, searchKeyFor, writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const MASTER = 'master_key = "0123456789abcdef0123"\n';

/** Search on the two data servers, the apps on a third. */
const file = (change = {}) => ({
	version: 1,
	environment: 'production',
	servers: {
		'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search'], volume: 50 },
		'db-2': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['search', 'api'], volume: 50 },
		'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['worker', 'shop', 'admin'] },
	},
	copies: { search: 2 },
	...change,
});
const read = (raw) => {
	const { layout, problems } = validateLayout(raw, { fit: false });
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};
const searchWords = (layout, facts = {}) =>
	runChecks(layout, { facts })
		.findings.filter((item) => ['search-copies', 'part-twice', 'data-move'].includes(item.check))
		.map((item) => `${item.check}: ${item.wording}`);

test('the checks: as many servers as copies.search, never part-twice, never a move', () => {
	assert.deepEqual(searchWords(read(file())), []);
	assert.deepEqual(searchWords(read(file({ copies: {} }))), [
		'search-copies: search is placed on db-1 and db-2, but copies.search is 1: each search copy runs on a server of its own.',
	]);
	assert.deepEqual(searchWords(read(file({ copies: { search: 3 } }))), [
		'search-copies: search is placed on db-1 and db-2, but copies.search is 3: each search copy runs on a server of its own.',
	]);
	assert.deepEqual(searchWords(read(file()), { running: { search: 'db-2' } }), []);
});

test('the plan: each app server reaches every copy on its own port, its own first; one copy changes nothing', () => {
	const layout = read(file());
	const plan = buildPlan(layout);
	const server = (name) =>
		/** @type {import('./layout/plan.mjs').ServerPlan} */ (plan.servers.find((one) => one.name === name));
	assert.deepEqual(
		server('app-1').outbound.filter((out) => out.part === 'search'),
		[
			{ part: 'search', server: 'db-1', port: 7700, names: ['db-1.search.production.internal'] },
			{ part: 'search', server: 'db-2', port: 7701, names: ['db-2.search.production.internal'] },
		],
	);
	assert.equal(
		server('app-1').env.MEILISEARCH_HOSTS,
		'http://db-1.search.production.internal:7700,http://db-2.search.production.internal:7701',
	);
	assert.equal(
		server('db-2').env.MEILISEARCH_HOSTS,
		'http://db-2.search.production.internal:7701,http://db-1.search.production.internal:7700',
		'its own copy first',
	);
	assert.equal(server('db-2').env.MEILISEARCH_HOST, 'http://search.production.internal:7700', 'kept as today');
	assert.deepEqual(
		server('db-2').inbound.find((item) => item.part === 'search'),
		{ part: 'search', port: 7701, from: ['app-1'] },
	);
	const conf = renderLinkConf(server('db-2'), {
		environment: 'production',
		addresses: { 'db-1': '10.0.0.1', 'db-2': '10.0.0.2', 'app-1': '10.0.0.3' },
	});
	assert.match(conf, /listen 17701 ssl;\n\t\tset \$part meilisearch:7701;/);
	assert.equal(plan.searchKeyUid, searchKeyUid('production'));
	assert.throws(
		() => buildPlan(layout, { moving: { part: 'search', from: 'db-1', to: 'app-1', phase: 'join' } }),
		/adding and removing copies, not by a move/,
	);
	const one = buildPlan(
		read(
			file({
				servers: { ...file().servers, 'db-2': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['api'] } },
				copies: {},
			}),
		),
	);
	const app = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		one.servers.find((item) => item.name === 'app-1')
	);
	assert.equal(app.env.MEILISEARCH_HOSTS, undefined);
	assert.deepEqual(
		app.outbound.filter((out) => out.part === 'search'),
		[{ part: 'search', server: 'db-1', port: 7700, names: ['search.production.internal'] }],
	);
});

test('each search server’s release: its port and the key’s id; each API server’s: the key the id makes', () => {
	const dir = mkdtempSync(join(tmpdir(), 'search-copies-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\nMEILISEARCH_API_KEY=old\n',
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), MASTER);
	const layout = read(file());
	const plan = buildPlan(layout);
	const write = (name) => {
		const out = join(dir, name);
		writeServerRelease({
			release,
			plan,
			server: /** @type {import('./layout/plan.mjs').ServerPlan} */ (
				plan.servers.find((one) => one.name === name)
			),
			copies: layout.copies,
			layoutText: 'x\n',
			out,
			addresses: { 'db-1': '10.0.0.1', 'db-2': '10.0.0.2', 'app-1': '10.0.0.3' },
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		return out;
	};
	const second = write('db-2');
	const settings = envLines(readFileSync(join(second, 'release.env'), 'utf8'));
	assert.equal(settings.get('SEARCH_PORT'), '7701');
	assert.equal(settings.get('SEARCH_KEY_UID'), searchKeyUid('production'));
	assert.equal(
		envLines(readFileSync(join(second, 'secrets', 'api.env'), 'utf8')).get('MEILISEARCH_API_KEY'),
		searchKeyFor(MASTER, searchKeyUid('production')),
	);
	assert.match(
		readFileSync(join(second, 'compose.yaml'), 'utf8'),
		/MEILI_HTTP_ADDR: 0\.0\.0\.0:\$\{SEARCH_PORT:-7700\}/,
	);
	assert.match(
		readFileSync(join(second, 'compose.yaml'), 'utf8'),
		/http:\/\/127\.0\.0\.1:\$\{SEARCH_PORT:-7700\}\/health/,
	);
	const apps = write('app-1');
	assert.equal(envLines(readFileSync(join(apps, 'release.env'), 'utf8')).get('SEARCH_PORT'), undefined);
});

test('the one-server deploy makes the key with the fixed id; a release from before it reads the admin key', () => {
	const dir = mkdtempSync(join(tmpdir(), 'search-key-'));
	const release = join(dir, 'release');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`DEPLOY_ENV=production\nSEARCH_KEY_UID=${searchKeyUid('production')}\n`,
	);
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'MONGODB_DB_NAME=shop\nMEILISEARCH_API_KEY=fixed\n');
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\necho "docker $*" >>"${join(dir, 'calls.log')}"\ncase "$*" in *' ops '*) echo admin-key ;; esac\nexit 0\n`,
	);
	chmodSync(join(bin, 'docker'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: join(dir, 'root') };
	const run = () =>
		spawnSync(
			'bash',
			['-c', `source "${join(release, 'bin', 'deploy.sh')}" "$1" && ensure_search_key`, 'x', release],
			{
				encoding: 'utf8',
				env,
			},
		);
	const fixed = run();
	assert.equal(fixed.status, 0, fixed.stderr);
	assert.equal(fixed.stdout, 'Making sure the API search key is there\n');
	assert.match(
		readFileSync(join(dir, 'calls.log'), 'utf8'),
		new RegExp(`exec -T -e KEY_UID=${searchKeyUid('production')} meilisearch`),
	);
	assert.match(
		readFileSync(join(dir, 'calls.log'), 'utf8'),
		/keys="http:\/\/127\.0\.0\.1:\$\{SEARCH_PORT:-7700\}\/keys"/,
	);
	assert.equal(
		readFileSync(join(release, 'secrets', 'api.env'), 'utf8'),
		'MONGODB_DB_NAME=shop\nMEILISEARCH_API_KEY=fixed\n',
	);
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	const before = run();
	assert.equal(before.status, 0, before.stderr);
	assert.equal(before.stdout, 'Reading the search key\n');
	assert.equal(
		readFileSync(join(release, 'secrets', 'api.env'), 'utf8'),
		'MONGODB_DB_NAME=shop\nMEILISEARCH_API_KEY=admin-key\n',
	);
});
