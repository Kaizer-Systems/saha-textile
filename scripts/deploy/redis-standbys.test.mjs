/**
 * Redis standbys and Sentinels (owner pick R3-D a): with copies.redis above 1, the main Redis and each standby on a
 * server of their own and their own port, three Sentinels placed on three servers (Redis's servers first, then the
 * other data servers), the apps given the Sentinels instead of one Redis, each server's settings and the Sentinel's
 * password, and the checks that refuse fewer than three servers. One Redis stays exactly as before. Then the scripts on
 * a server: a standby that leads after a failure, and a rotated password that reaches Redis and its Sentinels.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
	assert.match(wave, /if runs redis-sentinel; then DATA_SECRET_FILES\+=' redis-sentinel-password'; fi/);
	assert.match(readFileSync(join(BIN, 'backup.sh'), 'utf8'), /sed -n 's\/\^role:\/\/p'\)" != slave \]\] && return 0/);
	for (const script of ['backup.sh', 'lib.sh', 'move-step.sh']) {
		for (const line of readFileSync(join(BIN, script), 'utf8')
			.split('\n')
			.filter((one) => one.includes('redis-cli ') && !one.trim().startsWith('#'))) {
			assert.match(
				line,
				/redis-cli -p "\$\{?(REDIS_PORT:-6379\}|port|SENTINEL_PORT)"/,
				`${script}: ${line.trim()}`,
			);
		}
	}
	assert.match(readFileSync(join(BIN, 'lib.sh'), 'utf8'), /-x CONFIG SET masterauth >\/dev\/null &&\n/);
});

/** Runs bash with bin/lib.sh loaded, a folder of its own as the server, and these commands first on its path. */
function onServer(script, { commands = {}, env = {}, dir = mkdtempSync(join(tmpdir(), 'redis-standbys-')) } = {}) {
	const bin = join(dir, 'bin');
	mkdirSync(bin, { recursive: true });
	for (const [name, body] of Object.entries(commands)) {
		writeFileSync(join(bin, name), body);
		chmodSync(join(bin, name), 0o755);
	}
	const run = spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\n${script}`], {
		encoding: 'utf8',
		env: {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`,
			SAHA_TEXTILE_ROOT: join(dir, 'root'),
			D: dir,
			...env,
		},
	});
	return { ...run, dir };
}
/** One function of a script that cannot be loaded by itself. */
const functionOf = (script, name) =>
	new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm').exec(readFileSync(join(BIN, script), 'utf8'))[0];

test('a deploy after a failure: a standby that the Sentinels made the main has nothing to copy', () => {
	const synced = (info, replica = '--replicaof db-1 6379') =>
		onServer(
			`${functionOf('deploy-wave.sh', 'redis_synced')}
RELEASE=r1; HEALTH_TIMEOUT=1
layout_value() { printf '%s' "$REPLICA"; }
compose_for() { printf "$INFO"; }
redis_synced && echo in-step || echo behind`,
			{ env: { INFO: info, REPLICA: replica } },
		).stdout;
	assert.equal(synced('role:slave\\r\\nmaster_link_status:up\\r\\n'), 'in-step\n');
	assert.equal(synced('role:master\\r\\nconnected_slaves:1\\r\\n'), 'in-step\n');
	assert.equal(synced('role:slave\\r\\nmaster_link_status:down\\r\\n'), 'behind\n');
	assert.equal(synced(''), 'behind\n', 'Redis did not answer');
	assert.equal(synced('', '--replica-announce-ip db-1'), 'in-step\n', 'the layout’s main is not asked');
});

test('rotation: the Redis password where Redis runs, the Sentinels’ own with a restart, both put back the same way', () => {
	const rotate = (services, script) => {
		const dir = mkdtempSync(join(tmpdir(), 'redis-standbys-'));
		for (const [folder, value] of [
			['root/data-secrets', 'old'],
			['release/secrets', 'new'],
		]) {
			mkdirSync(join(dir, folder), { recursive: true });
			for (const name of ['redis-password', 'redis-sentinel-password'])
				writeFileSync(join(dir, folder, name), `${value}-${name}\n`);
		}
		const run = onServer(
			`release_services() { printf ' %s ' "$SERVICES"; }
change_redis_password() { echo "redis from $(cat "$2") to $(cat "$DATA_SECRETS/redis-password")" >>"$D/did"; }
restart_data_service() { echo "restart $2" >>"$D/did"; }
${script}`,
			{ dir, env: { SERVICES: services } },
		);
		const read = (path) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : '');
		return {
			...run,
			did: read('did').split('\n').slice(0, -1),
			held: () => read('root/data-secrets/redis-sentinel-password'),
		};
	};
	const both = 'rotate_data_secrets "$D/release" "$D/before" 0 "redis-password redis-sentinel-password"';
	const changed = rotate('redis redis-sentinel', both);
	assert.equal(changed.status, 0, changed.stderr);
	assert.deepEqual(changed.did, ['redis from old-redis-password to new-redis-password', 'restart redis-sentinel']);
	assert.equal(changed.held(), 'new-redis-sentinel-password\n');
	// The third Sentinel's server holds the Redis password's file and no Redis.
	const third = rotate('redis-sentinel', both);
	assert.equal(third.status, 0, third.stderr);
	assert.deepEqual(third.did, ['restart redis-sentinel']);
	const back = rotate(
		'redis redis-sentinel',
		`${both} && : >"$D/did" && restore_data_secrets "$D/release" "$D/before"`,
	);
	assert.equal(back.status, 0, back.stderr);
	assert.deepEqual(back.did, ['redis from new-redis-password to old-redis-password', 'restart redis-sentinel']);
	assert.equal(back.held(), 'old-redis-sentinel-password\n');
});

test('a Sentinel signs in again to every copy: once a rotation is live, and later when it holds a copy for down', () => {
	const signs = (when, { flags = 'slave', port = '26379', answer = 'OK' } = {}) => {
		const run = onServer(
			`layout_value() { printf '%s' "$PORT_HERE"; }
exec_one() { shift 2; "$@"; }
sentinel_signs_in r1 ${when}`,
			{
				env: { PORT_HERE: port, SENTINEL_PORT: port, FLAGS: flags, ANSWER: answer },
				commands: {
					'redis-cli': `#!/usr/bin/env bash
case "$*" in
*'SENTINEL MASTER'*) printf 'name\\nsaha-textile\\nflags\\nmaster\\n' ;;
*'SENTINEL REPLICAS'*) printf 'name\\ndb-1:6379\\nflags\\n%s\\n' "$FLAGS" ;;
*'SENTINEL SET'*) echo "$* < $(cat)" >>"$D/did"; echo "$ANSWER" ;;
esac
`,
				},
			},
		);
		const did = join(run.dir, 'did');
		return { status: run.status, did: existsSync(did) ? readFileSync(did, 'utf8') : '' };
	};
	const set = /^-p 26379 --no-auth-warning -x SENTINEL SET saha-textile auth-pass < \n$/;
	assert.match(signs('always').did, set);
	assert.deepEqual(signs('if-down'), { status: 0, did: '' });
	assert.match(signs('if-down', { flags: 's_down,slave' }).did, set);
	assert.equal(signs('always', { answer: 'ERR No such master with that name' }).status, 1);
	assert.deepEqual(signs('always', { port: '' }), { status: 0, did: '' }, 'no Sentinel on this server');
	// Live runs after every server's data wave, so by then every copy has the password; the ten-minute look is the net.
	const live = functionOf('deploy-wave.sh', 'wave_live');
	assert.ok(
		live.indexOf('sentinel_signs_in "$RELEASE" always') < live.indexOf('rm -rf "$CERTS_BEFORE" "$DATA_BEFORE"'),
	);
	assert.match(readFileSync(join(BIN, 'reboot-check.sh'), 'utf8'), /^sentinel_signs_in "\$RELEASE" if-down \|\|/m);
});

test('a Sentinel’s start: its settings once, its passwords from the server’s files every time', () => {
	const part = readFileSync(join(ROOT, 'docker/production/parts/sentinel.yaml'), 'utf8');
	const command = / {6}- >-\n((?: {8}.*\n)+)/
		.exec(part)[1]
		.replace(/\n {8}/g, ' ')
		.trim()
		.replaceAll('$$', '$');
	assert.match(command, / && exec redis-sentinel \/data\/sentinel\.conf$/);
	const dir = mkdtempSync(join(tmpdir(), 'sentinel-'));
	const conf = join(dir, 'sentinel.conf');
	const start = (redis, own) => {
		writeFileSync(join(dir, 'sentinel-redis-password'), `${redis}\n`);
		writeFileSync(join(dir, 'redis-sentinel-password'), `${own}\n`);
		const here = command.replaceAll('/run/secrets/', `${dir}/`).replaceAll('/data/', `${dir}/`);
		const run = spawnSync('sh', ['-c', here.replace(/exec redis-sentinel .*$/, 'true')], {
			encoding: 'utf8',
			env: { ...process.env, SENTINEL_PORT: '26379', SENTINEL_ANNOUNCE: 'db-1', REDIS_MAIN: 'db-1 6379' },
		});
		assert.equal(run.status, 0, run.stderr);
		return readFileSync(conf, 'utf8').trim().split('\n');
	};
	const first = start('redis-1', 'own-1');
	assert.ok(first.includes('sentinel monitor saha-textile db-1 6379 2'));
	const passwords = (redis, own) => [
		`requirepass ${own}`,
		`sentinel sentinel-pass ${own}`,
		`sentinel auth-pass saha-textile ${redis}`,
	];
	assert.deepEqual(first.slice(-3), passwords('redis-1', 'own-1'));
	// What it wrote as it learned: another main, the other Sentinels, and its own password as a user.
	const learned = [
		'port 26379',
		'user default on sanitize-payload #0123 ~* &* +@all',
		'requirepass "own-1"',
		'sentinel monitor saha-textile app-1 6380 2',
		'sentinel sentinel-pass "own-1"',
		'sentinel auth-pass saha-textile redis-1',
		'sentinel known-sentinel saha-textile web-1 26381 0a1b',
	];
	writeFileSync(conf, `${learned.join('\n')}\n`);
	assert.deepEqual(start('redis-2', 'own-2'), [learned[0], learned[3], learned[6], ...passwords('redis-2', 'own-2')]);
});
