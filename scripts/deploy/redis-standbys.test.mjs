/**
 * Redis standbys and Sentinels (owner pick R3-D a): with copies.redis above 1, the main Redis and each standby on a
 * server of their own and their own port, three Sentinels placed on three servers (Redis's servers first, then the
 * other data servers), the apps given the Sentinels instead of one Redis, each server's settings and the Sentinel's
 * password, and the checks that refuse fewer than three servers. One Redis stays exactly as before.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runChecks } from './layout/checks.mjs';
import { validateLayout } from './layout/layout.mjs';
import { renderLinkConf } from './layout/link.mjs';
import { layoutMemory } from './layout/memory.mjs';
import { PLACEABLE, sentinelServers } from './layout/parts.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const file = (change = {}) => ({
	version: 1,
	environment: 'production',
	servers: {
		'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search'], volume: 100 },
		'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis', 'api', 'worker'] },
		'web-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis', 'shop', 'admin'] },
	},
	copies: { redis: 3 },
	...change,
});
const read = (raw) => {
	const { layout, problems } = validateLayout(raw, { fit: false });
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};
const words = (layout) =>
	runChecks(layout)
		.findings.filter((item) => item.check === 'redis-copies' || item.check === 'part-twice')
		.map((item) => `${item.check}: ${item.wording}`);
const serverOf = (plan, name) =>
	/** @type {import('./layout/plan.mjs').ServerPlan} */ (plan.servers.find((one) => one.name === name));

test('the checks: one copy per server, as many servers as copies.redis, and three servers for the Sentinels', () => {
	assert.deepEqual(words(read(file())), []);
	assert.deepEqual(words(read(file({ copies: { redis: 2 } }))), [
		'redis-copies: redis is placed on db-1, app-1 and web-1, but copies.redis is 2: the main Redis and each standby run on a server of their own.',
	]);
	const two = file({
		servers: {
			'db-1': {
				region: 'blr1',
				size: 's-4vcpu-8gb',
				parts: ['mongo', 'redis', 'search', 'shop', 'admin'],
				volume: 100,
			},
			'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis', 'api', 'worker'] },
		},
		copies: { redis: 2 },
	});
	assert.deepEqual(words(read(two)), [
		'redis-copies: Redis standbys need three Sentinels on three servers, and the layout has 2.',
	]);
	assert.ok(!PLACEABLE.includes('sentinel'), 'a layout never names the Sentinels');
	assert.match(
		validateLayout(
			file({ servers: { a: { region: 'blr1', size: 's-1vcpu-2gb', parts: ['sentinel'] } } }),
		).problems.join(' '),
		/sentinel is not a part/,
	);
});

test('the Sentinels’ places: Redis’s servers first, then the other data servers, then the rest; none for one Redis', () => {
	assert.deepEqual(sentinelServers(read(file()).servers), ['db-1', 'app-1', 'web-1']);
	const twoCopies = read(
		file({
			servers: {
				'web-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['shop', 'admin'] },
				'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis', 'api', 'worker'] },
				'db-2': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['search'], volume: 20 },
				'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis'], volume: 100 },
			},
			copies: { redis: 2 },
		}),
	);
	assert.deepEqual(sentinelServers(twoCopies.servers), ['app-1', 'db-1', 'db-2']);
	assert.deepEqual(
		sentinelServers(read(file({ servers: { 'db-1': file().servers['db-1'] }, copies: {} })).servers),
		[],
	);
});

test('the plan: each copy and Sentinel on its own port, the apps given the Sentinels, every one reached through the link', () => {
	const plan = buildPlan(read(file()));
	assert.deepEqual(
		plan.redises.map((copy) => `${copy.host}:${copy.port}`),
		[
			'db-1.redis.production.internal:6379',
			'app-1.redis.production.internal:6380',
			'web-1.redis.production.internal:6381',
		],
	);
	assert.deepEqual(
		plan.sentinels.map((one) => `${one.host}:${one.port}`),
		[
			'db-1.sentinel.production.internal:26379',
			'app-1.sentinel.production.internal:26380',
			'web-1.sentinel.production.internal:26381',
		],
	);
	const app = serverOf(plan, 'app-1');
	assert.deepEqual(app.env, {
		MONGODB_HOST: 'mongo.production.internal',
		REDIS_SENTINELS:
			'db-1.sentinel.production.internal:26379,app-1.sentinel.production.internal:26380,web-1.sentinel.production.internal:26381',
		REDIS_MASTER_NAME: 'saha-textile',
		MEILISEARCH_HOST: 'http://search.production.internal:7700',
	});
	assert.ok(app.services.includes('redis-sentinel'));
	assert.deepEqual(app.aliases['redis-sentinel'], ['app-1.sentinel.production.internal']);
	assert.ok(app.secrets.includes('redis-sentinel-password'));
	assert.ok(app.certificate.includes('app-1.sentinel.production.internal'));
	assert.deepEqual(
		app.outbound
			.filter((out) => out.part === 'redis' || out.part === 'sentinel')
			.map((out) => `${out.part}@${out.server}:${out.port}`),
		['redis@db-1:6379', 'redis@web-1:6381', 'sentinel@db-1:26379', 'sentinel@web-1:26381'],
	);
	assert.deepEqual(
		serverOf(plan, 'db-1').inbound.filter((item) => item.part === 'sentinel'),
		[{ part: 'sentinel', port: 26379, from: ['app-1', 'web-1'] }],
	);
	const conf = renderLinkConf(serverOf(plan, 'db-1'), {
		environment: 'production',
		addresses: { 'db-1': '10.0.0.1', 'app-1': '10.0.0.2', 'web-1': '10.0.0.3' },
	});
	assert.match(conf, /listen 36379 ssl;\n\t\tset \$part redis-sentinel:26379;/);
	assert.match(conf, /listen 16379 ssl;\n\t\tset \$part redis:6379;/);
	assert.ok(
		serverOf(plan, 'db-1').memory?.ceilings.some((item) => item.service === 'redis-sentinel' && item.mb === 16),
	);
	assert.ok(
		layoutMemory(read(file())).every((memory) => memory.ceilings.some((item) => item.service === 'redis-sentinel')),
	);
	assert.throws(
		() => buildPlan(read(file()), { moving: { part: 'redis', from: 'db-1', to: 'web-1', phase: 'join' } }),
		/adding and removing standbys, not by a move/,
	);
	// A Sentinel on a server with no data part still deploys in the data wave.
	const third = buildPlan(
		read(
			file({
				servers: {
					'db-1': file().servers['db-1'],
					'app-1': file().servers['app-1'],
					'web-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['shop', 'admin'] },
				},
				copies: { redis: 2 },
			}),
		),
	);
	assert.deepEqual(third.waves.find((wave) => wave.name === 'data')?.servers, ['db-1', 'app-1', 'web-1']);
	assert.ok(serverOf(third, 'web-1').services.includes('redis-sentinel'));
	// One Redis: exactly as before.
	const one = buildPlan(
		read(
			file({
				servers: {
					'db-1': file().servers['db-1'],
					'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['api', 'worker', 'shop', 'admin'] },
				},
				copies: {},
			}),
		),
	);
	assert.equal(serverOf(one, 'app-1').env.REDIS_HOST, 'redis.production.internal');
	assert.equal(serverOf(one, 'app-1').env.REDIS_SENTINELS, undefined);
	assert.deepEqual(one.sentinels, []);
	assert.ok(!one.servers.some((server) => server.services.includes('redis-sentinel')));
});

test('each server’s release: its copy’s port and the main it follows, its Sentinel’s settings and password', () => {
	const dir = mkdtempSync(join(tmpdir(), 'redis-standbys-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	const api = (extra) =>
		writeFileSync(
			join(release, 'secrets', 'api.env'),
			`MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\nREDIS_HOST=redis\n${extra}`,
		);
	api('REDIS_SENTINEL_PASSWORD=sentinel-secret\n');
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	const layout = read(file());
	const plan = buildPlan(layout);
	const write = (name, tag = name) => {
		const out = join(dir, tag);
		writeServerRelease({
			release,
			plan,
			server: serverOf(plan, name),
			copies: layout.copies,
			layoutText: 'x\n',
			out,
			addresses: { 'db-1': '10.0.0.1', 'app-1': '10.0.0.2', 'web-1': '10.0.0.3' },
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		return out;
	};
	const main = envLines(readFileSync(join(write('db-1'), 'release.env'), 'utf8'));
	assert.equal(main.get('REDIS_PORT'), '6379');
	assert.equal(
		main.get('REDIS_REPLICA'),
		'--replica-announce-ip db-1.redis.production.internal --replica-announce-port 6379',
	);
	const standby = write('app-1');
	const settings = envLines(readFileSync(join(standby, 'release.env'), 'utf8'));
	assert.equal(
		settings.get('REDIS_REPLICA'),
		'--replicaof db-1.redis.production.internal 6379 --replica-announce-ip app-1.redis.production.internal --replica-announce-port 6380',
	);
	assert.equal(settings.get('SENTINEL_PORT'), '26380');
	assert.equal(settings.get('SENTINEL_ANNOUNCE'), 'app-1.sentinel.production.internal');
	assert.equal(settings.get('REDIS_MAIN'), 'db-1.redis.production.internal 6379');
	assert.equal(readFileSync(join(standby, 'secrets', 'redis-sentinel-password'), 'utf8'), 'sentinel-secret\n');
	const apiEnv = envLines(readFileSync(join(standby, 'secrets', 'api.env'), 'utf8'));
	assert.equal(apiEnv.get('REDIS_MASTER_NAME'), 'saha-textile');
	assert.match(apiEnv.get('REDIS_SENTINELS') ?? '', /^db-1\.sentinel\.production\.internal:26379,/);
	const compose = readFileSync(join(standby, 'compose.yaml'), 'utf8');
	assert.match(compose, /\n {2}redis-sentinel:\n/);
	assert.match(compose, /sentinel monitor saha-textile \$\$REDIS_MAIN 2/);
	assert.match(compose, /--port \$\{REDIS_PORT:-6379\}/);
	assert.match(compose, /\n {2}sentinel-redis-password:\n {4}file: .*\/data-secrets\/redis-password\n/);
	api('');
	assert.throws(() => write('web-1', 'web-blank'), /Redis standbys need REDIS_SENTINEL_PASSWORD in \/api/);
});

test('the scripts: the Sentinel after its standby synced, Redis saved from its main only, every redis-cli on its port', () => {
	const wave = readFileSync(join(BIN, 'deploy-wave.sh'), 'utf8');
	assert.match(wave, /if runs redis-sentinel; then\n\t\tif runs redis; then redis_synced \|\|/);
	assert.match(wave, /grep -q '\^master_link_status:up\$'/);
	assert.match(wave, /if runs redis-sentinel; then DATA_SECRET_FILES\+=' redis-sentinel-password'; fi/);
	assert.match(readFileSync(join(BIN, 'backup.sh'), 'utf8'), /sed -n 's\/\^role:\/\/p'\)" != slave \]\] && return 0/);
	for (const script of ['backup.sh', 'lib.sh', 'move-step.sh']) {
		for (const line of readFileSync(join(BIN, script), 'utf8')
			.split('\n')
			.filter((one) => one.includes('redis-cli ') && !one.trim().startsWith('#'))) {
			assert.match(line, /redis-cli -p "\$\{?(REDIS_PORT:-6379\}|port)"/, `${script}: ${line.trim()}`);
		}
	}
	assert.match(readFileSync(join(BIN, 'lib.sh'), 'utf8'), /-x CONFIG SET masterauth >\/dev\/null &&\n/);
});
