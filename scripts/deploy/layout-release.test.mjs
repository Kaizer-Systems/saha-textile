import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { defaultLayout, loadLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, searchKeyFor, setEnvLines, writeServerRelease } from './layout/split.mjs';
import { SecretsError } from '../secrets/inventory.mjs';
import { main, readFacts, readInfisical, ROOT } from './plan-layout.mjs';

// Every made-up value carries this marker, so a test can prove no value reaches a message.
const MARK = 'zzmadeup';
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const AGENT_KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const EXAMPLES = join(ROOT, 'docker/production/layouts/examples');
const example = (name) =>
	/** @type {import('./layout/layout.mjs').Layout} */ (
		loadLayout({ root: ROOT, environment: 'production', file: join(EXAMPLES, `${name}.yaml`) }).layout
	);

/** A whole release folder as scripts/secrets writes it, with made-up values. */
function wholeRelease(dir, { agent = false } = {}) {
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	mkdirSync(join(release, 'public'));
	cpSync(join(ROOT, 'docker/production/bin'), join(release, 'bin'), { recursive: true });
	cpSync(join(ROOT, 'docker/production/nginx'), join(release, 'nginx'), { recursive: true });
	cpSync(join(ROOT, 'docker/production/required-secrets.txt'), join(release, 'required-secrets.txt'));
	cpSync(join(ROOT, 'docker/production/compose.yaml'), join(release, 'compose.yaml'));
	writeFileSync(join(release, 'release.env'), `API_IMAGE=registry.test/api${DIGEST}\nDEPLOY_ENV=production\n`);
	writeFileSync(join(release, 'rotation.txt'), 'rotate\n');
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		`MONGODB_HOST=mongo\nREDIS_HOST=${MARK}-redis.example\nMEILISEARCH_HOST=\nMONGODB_DB_NAME=saha_textile_prod\nMONGODB_USERNAME=saha_textile_app\nMEILISEARCH_API_KEY=${MARK}old\n`,
	);
	writeFileSync(
		join(release, 'secrets', 'meilisearch.toml'),
		`env = "production"\nmaster_key = "${MARK}-master-key-0123456789abcdef"\n`,
	);
	for (const name of [
		'backup.env',
		'mongo-keyfile',
		'mongo-root-username',
		'mongo-root-password',
		'mongo-app-password',
		'redis-password',
		'origin.pem',
		'origin.key',
	]) {
		writeFileSync(join(release, 'secrets', name), `${MARK}-${name}\n`);
	}
	writeFileSync(join(release, 'secrets', 'mongo-monitor-password'), '');
	if (agent) {
		mkdirSync(join(release, 'agent', 'env'), { recursive: true });
		writeFileSync(join(release, 'agent', 'compose.yaml'), 'services: {}\n');
		writeFileSync(join(release, 'agent', 'env', 'agent.env'), `AGENT_KEY=${MARK}\n`);
	}
	return release;
}

const certificate = { ca: 'CA\n', cert: 'CERT\n', key: `${MARK}-KEY\n` };
const addresses = { 'web-1': '10.0.0.11', 'app-1': '10.0.0.12', 'db-1': '10.0.0.21' };

test('env files: read, set, and the search key Meilisearch would make', () => {
	assert.deepEqual(
		[...envLines('A=1\n# c\nB=x=y\nA=2\n')],
		[
			['A', '2'],
			['B', 'x=y'],
		],
	);
	assert.equal(
		setEnvLines(
			'A=1\nB=2\n\n',
			new Map([
				['A', '3'],
				['C', '4'],
			]),
		),
		'B=2\nA=3\nC=4\n',
	);
	assert.equal(setEnvLines('', new Map([['A', '1']])), 'A=1\n');
	// The value Meilisearch v1.16 gave this id under this master key (checked against a running server).
	assert.equal(
		searchKeyFor('master_key = "zzmadeup-master-key-0123456789abcdef"\n', '8d5b0a6e-6c43-4c7c-9b8e-2a1f3c4d5e6f'),
		'784d64068b02db7f6fca975eec4d1f3b37bc68763a5ead2dce0522967728dab6',
	);
	assert.throws(() => searchKeyFor('env = "x"\n', 'u'), /no master_key/);
});

test("one server: the whole release, today's compose file, the layout recorded, its agent kept", () => {
	const dir = mkdtempSync(join(tmpdir(), 'split-'));
	const release = wholeRelease(dir, { agent: true });
	const layout = defaultLayout('production');
	const plan = buildPlan(layout);
	const out = join(dir, 'out');
	const { notes } = writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out,
		root: ROOT,
	});
	assert.deepEqual(notes, []);
	assert.equal(
		readFileSync(join(out, 'compose.yaml'), 'utf8'),
		readFileSync(join(ROOT, 'docker/production/compose.yaml'), 'utf8'),
	);
	// The release's own settings, the search copy's port and its key's fixed id, then the memory fitted to this
	// server's size (memory.mjs), then that size itself, which the deploy holds the machine to.
	assert.equal(
		readFileSync(join(out, 'release.env'), 'utf8'),
		`${readFileSync(join(release, 'release.env'), 'utf8')}SEARCH_PORT=7700\nSEARCH_KEY_UID=${plan.searchKeyUid}\n${Object.entries(
			/** @type {import('./layout/memory.mjs').ServerMemory} */ (plan.servers[0].memory).settings,
		)
			.map(([name, value]) => `${name}=${value}\n`)
			.join('')}SERVER_SIZE=s-4vcpu-8gb\nSERVER_MEMORY_MB=8192\n`,
	);
	assert.match(readFileSync(join(out, 'release.env'), 'utf8'), /^MONGO_CACHE_GB=1\.5$/m);
	// One server too: the API's search key is the fixed id's (F-MEILI); nothing else of its settings changes.
	const toml = readFileSync(join(release, 'secrets', 'meilisearch.toml'), 'utf8');
	assert.equal(
		readFileSync(join(out, 'secrets', 'api.env'), 'utf8'),
		readFileSync(join(release, 'secrets', 'api.env'), 'utf8')
			.replace(/^MEILISEARCH_API_KEY=.*\n/m, '')
			.concat(`MEILISEARCH_API_KEY=${searchKeyFor(toml, /** @type {string} */ (plan.searchKeyUid))}\n`),
	);
	assert.ok(!existsSync(join(out, 'layout', 'server.env')));
	assert.equal(readFileSync(join(out, 'layout', 'layout.yaml'), 'utf8'), 'x\n');
	assert.ok(existsSync(join(out, 'agent', 'env', 'agent.env')));
	assert.equal(statSync(join(out, 'secrets', 'mongo-keyfile')).mode & 0o777, 0o600);
	assert.throws(
		() =>
			writeServerRelease({
				release,
				plan,
				server: plan.servers[0],
				copies: layout.copies,
				layoutText: '',
				out,
				root: ROOT,
			}),
		/must be empty/,
	);
});

test('several servers: each its own secrets only, its link, its address, its agent, generated names', () => {
	const dir = mkdtempSync(join(tmpdir(), 'split-'));
	const release = wholeRelease(dir);
	const layout = example('grouped');
	const plan = buildPlan(layout);
	const agent = {
		image: `registry.test/agent${DIGEST}`,
		settings: new Map([['AGENT_CONSOLE_URL', 'https://console.example.test']]),
		keys: { 'app-1': new Map([['AGENT_KEY', AGENT_KEY]]), 'web-1': null },
		source: 'production (test)',
	};
	const write = (name) => {
		const out = join(dir, name);
		const server = plan.servers.find((item) => item.name === name);
		assert.ok(server);
		return {
			out,
			...writeServerRelease({
				release,
				plan,
				server,
				copies: layout.copies,
				layoutText: 'x\n',
				out,
				addresses,
				certificate,
				agent,
				root: ROOT,
			}),
		};
	};
	const app = write('app-1');
	// ops-lock.env: the API's operations key, for the environment's change lock (F-GLOBAL-LOCK), on every server.
	assert.deepEqual(readdirSync(join(app.out, 'secrets')).sort(), [
		'api.env',
		'backup.env',
		'ops-lock.env',
		'origin.key',
		'origin.pem',
	]);
	const api = envLines(readFileSync(join(app.out, 'secrets', 'api.env'), 'utf8'));
	assert.equal(api.get('MONGODB_HOST'), 'mongo.production.internal');
	assert.equal(api.get('MEILISEARCH_HOST'), 'http://search.production.internal:7700');
	assert.equal(api.get('REDIS_HOST'), `${MARK}-redis.example`, 'a value set by hand stays');
	assert.equal(
		api.get('MEILISEARCH_API_KEY'),
		searchKeyFor(
			readFileSync(join(release, 'secrets', 'meilisearch.toml'), 'utf8'),
			/** @type {string} */ (plan.searchKeyUid),
		),
	);
	assert.ok(app.notes.some((note) => note.startsWith('REDIS_HOST is set by hand in Infisical')));
	assert.ok(app.notes.some((note) => note.startsWith('Server agent: in this release for app-1')));
	assert.ok(app.notes.every((note) => !note.includes(MARK)));
	assert.equal(readFileSync(join(app.out, 'secrets', 'backup.env'), 'utf8'), '');
	const server = envLines(readFileSync(join(app.out, 'layout', 'server.env'), 'utf8'));
	assert.equal(server.get('LAYOUT_SERVER'), 'app-1');
	assert.equal(server.get('LAYOUT_SERVICES'), 'api worker edge link');
	assert.equal(server.get('LAYOUT_REACHES'), 'api shop');
	assert.equal(envLines(readFileSync(join(app.out, 'release.env'), 'utf8')).get('PRIVATE_IP'), '10.0.0.12');
	assert.equal(envLines(readFileSync(join(app.out, 'release.env'), 'utf8')).get('AGENT_IMAGE'), agent.image);
	assert.match(readFileSync(join(app.out, 'link', 'nginx.conf'), 'utf8'), /proxy_pass 10\.0\.0\.21:27017;/);
	assert.equal(statSync(join(app.out, 'link', 'certs', 'link.key')).mode & 0o777, 0o600);
	assert.equal(statSync(join(app.out, 'agent', 'env', 'agent.env')).mode & 0o777, 0o600);

	const db = write('db-1');
	assert.deepEqual(readdirSync(join(db.out, 'secrets')).sort(), [
		'backup.env',
		'data.env',
		'meilisearch.toml',
		'mongo-app-password',
		'mongo-keyfile',
		'mongo-monitor-password',
		'mongo-root-password',
		'mongo-root-username',
		'ops-lock.env',
		'redis-password',
	]);
	assert.equal(
		readFileSync(join(db.out, 'secrets', 'data.env'), 'utf8'),
		'MONGODB_DB_NAME=saha_textile_prod\nMONGODB_USERNAME=saha_textile_app\n',
	);
	const dbServer = envLines(readFileSync(join(db.out, 'layout', 'server.env'), 'utf8'));
	assert.equal(dbServer.get('MONGO_MEMBER_HOST'), 'db-1.mongo.production.internal:27017');
	assert.equal(dbServer.get('SEARCH_KEY_UID'), plan.searchKeyUid);
	assert.equal(dbServer.get('DATA_VOLUME_PATH'), '/mnt/saha_textile_production_db_1_data');
	assert.ok(
		db.notes.some((note) => note.includes('could not be read')),
		'no folder: no agent',
	);

	const web = write('web-1');
	// The shop's server-only key (blank here: this release's api.env has none), and nothing else of the API's.
	assert.deepEqual(readdirSync(join(web.out, 'secrets')).sort(), [
		'backup.env',
		'ops-lock.env',
		'origin.key',
		'origin.pem',
		'storefront.env',
	]);
	assert.equal(readFileSync(join(web.out, 'secrets', 'storefront.env'), 'utf8'), 'SHOP_SERVER_TOKEN=\n');
	assert.ok(!existsSync(join(web.out, 'agent')));

	const server1 = plan.servers.find((item) => item.name === 'db-1');
	assert.ok(server1);
	assert.throws(
		() =>
			writeServerRelease({
				release,
				plan,
				server: server1,
				copies: layout.copies,
				layoutText: '',
				out: join(dir, 'x'),
				addresses: {},
				certificate,
				root: ROOT,
			}),
		/db-1 has no private address/,
	);
	assert.throws(
		() =>
			writeServerRelease({
				release,
				plan,
				server: server1,
				copies: layout.copies,
				layoutText: '',
				out: join(dir, 'y'),
				addresses,
				root: ROOT,
			}),
		/needs its link certificate/,
	);
	const noAgent = writeServerRelease({
		release,
		plan,
		server: server1,
		copies: layout.copies,
		layoutText: '',
		out: join(dir, 'z'),
		addresses,
		certificate,
		root: ROOT,
	});
	assert.deepEqual(noAgent.notes, []);
});

test('a forwarding server and a joining copy say so in their releases', () => {
	const dir = mkdtempSync(join(tmpdir(), 'split-'));
	const release = wholeRelease(dir);
	const layout = example('grouped');
	const forward = buildPlan(layout, { previous: defaultLayout('production') });
	const old = forward.servers.find((item) => item.name === 'saha-textile-production');
	assert.ok(old);
	const one = writeServerRelease({
		release,
		plan: forward,
		server: old,
		copies: layout.copies,
		layoutText: '',
		out: join(dir, 'old'),
		addresses,
		certificate,
		root: ROOT,
	});
	assert.ok(one.notes.includes('saha-textile-production forwards api, shop and admin for this release only.'));
	const join1 = buildPlan(layout, { moving: { part: 'mongo', from: 'db-1', to: 'app-1', phase: 'join' } });
	const app = join1.servers.find((item) => item.name === 'app-1');
	assert.ok(app);
	writeServerRelease({
		release,
		plan: join1,
		server: app,
		copies: layout.copies,
		layoutText: '',
		out: join(dir, 'join'),
		addresses,
		certificate,
		root: ROOT,
	});
	const settings = envLines(readFileSync(join(dir, 'join', 'layout', 'server.env'), 'utf8'));
	assert.equal(settings.get('MOVE_JOINING'), 'mongo');
	// An api.env without the hosts or the database's names: the layout's names are added, the database's left blank.
	writeFileSync(join(release, 'secrets', 'api.env'), 'NODE_ENV=production\n');
	const plan = buildPlan(layout);
	for (const name of ['app-1', 'db-1']) {
		const server = plan.servers.find((item) => item.name === name);
		assert.ok(server);
		writeServerRelease({
			release,
			plan,
			server,
			copies: layout.copies,
			layoutText: '',
			out: join(dir, `bare-${name}`),
			addresses,
			certificate,
			root: ROOT,
		});
	}
	assert.equal(
		envLines(readFileSync(join(dir, 'bare-app-1', 'secrets', 'api.env'), 'utf8')).get('MONGODB_HOST'),
		'mongo.production.internal',
	);
	assert.equal(
		readFileSync(join(dir, 'bare-db-1', 'secrets', 'data.env'), 'utf8'),
		'MONGODB_DB_NAME=\nMONGODB_USERNAME=\n',
	);
	assert.equal(settings.get('MONGO_MEMBER_HOST'), 'app-1.mongo.production.internal:27017');
});

/** Runs main() and keeps what it printed. */
function run(argv, extra = {}) {
	const out = [];
	const err = [];
	const code = main(argv, {
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line),
		today: '2026-12-06',
		...extra,
	});
	return { code, out: out.join('\n'), err: err.join('\n') };
}

test('plan-layout: plan, servers, where, compose and firewall', (context) => {
	const plain = run(['plan', 'production']);
	assert.equal(plain.code, 0);
	assert.match(plain.out, /no layout file/);
	const grouped = run(['plan', 'production', '--layout', join(EXAMPLES, 'grouped.yaml'), '--json']);
	assert.equal(JSON.parse(grouped.out).servers.length, 3);
	const dir = mkdtempSync(join(tmpdir(), 'cli-'));
	// The lines to accept a warning carry today in India: at 20:00 UTC it is half past one the next night there.
	const warned = join(dir, 'warned.yaml');
	writeFileSync(warned, readFileSync(join(EXAMPLES, 'grouped.yaml'), 'utf8').replace('api: 2', 'api: 1'));
	context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-31T20:00:00Z') });
	const night = run(['plan', 'production', '--layout', warned], { today: undefined });
	context.mock.timers.reset();
	assert.match(night.out, /^ {4}date: 2027-04-01$/m);
	const bad = join(dir, 'bad.yaml');
	writeFileSync(
		bad,
		'version: 1\nenvironment: production\nservers:\n  a: { region: blr1, size: s-1vcpu-1gb, parts: [shop], copies: 3 }\n',
	);
	const refused = run(['plan', 'production', '--layout', bad]);
	assert.equal(refused.code, 1);
	assert.match(refused.err, /copies is not a setting/);
	const one = join(dir, 'one.yaml');
	writeFileSync(
		one,
		'version: 1\nenvironment: production\nservers:\n  a: { region: blr1, size: s-1vcpu-2gb, parts: [shop] }\n',
	);
	const stopped = run(['plan', 'production', '--layout', one, '--previous', join(EXAMPLES, 'grouped.yaml')]);
	assert.equal(stopped.code, 1);
	assert.match(stopped.out, /Plan: stopped/);
	const facts = join(dir, 'facts');
	mkdirSync(join(facts, 'status'), { recursive: true });
	writeFileSync(join(facts, 'facts.json'), JSON.stringify({ servers: { 'db-1': { folder: true, address: true } } }));
	writeFileSync(
		join(facts, 'status', 'db-1.txt'),
		'reachable\nrunning mongo\ndisk-free-gb 40\ndata-gb mongo 2.5\nimage mongo mongo:9.0.4\n',
	);
	writeFileSync(join(facts, 'status', 'web-1.txt'), 'unreachable\n');
	writeFileSync(join(facts, 'status', 'notes.md'), 'ignored\n');
	assert.deepEqual(readFacts(facts), {
		servers: {
			'db-1': { folder: true, address: true, reachable: true, diskFreeGb: 40 },
			'web-1': { reachable: false },
		},
		running: { mongo: 'db-1' },
		dataSizeGb: { mongo: 2.5 },
	});
	assert.deepEqual(readFacts(undefined), {});
	const noStatus = join(dir, 'nostatus');
	mkdirSync(noStatus);
	assert.deepEqual(readFacts(noStatus), {});
	const withFacts = run(['plan', 'production', '--layout', join(EXAMPLES, 'grouped.yaml'), '--facts', facts]);
	assert.equal(withFacts.code, 1);
	assert.match(withFacts.out, /web-1 cannot be reached|app-1 has no \/servers/);
	writeFileSync(join(facts, 'facts.json'), '{');
	assert.match(run(['plan', 'production', '--facts', facts]).err, /facts\.json is not valid JSON/);

	assert.deepEqual(
		run(['servers', 'production', '--layout', join(EXAMPLES, 'grouped.yaml')]).out,
		'web-1\napp-1\ndb-1',
	);
	assert.equal(run(['where', 'production', 'redis', '--layout', join(EXAMPLES, 'grouped.yaml')]).out, 'db-1');
	// A live layout that wouldn't be accepted any more still says its servers, so a rollback, a restart or a key rotation can reach
	// them; what would be deployed is refused as before.
	const tight = join(dir, 'tight.yaml');
	writeFileSync(
		tight,
		readFileSync(join(EXAMPLES, 'one-server.yaml'), 'utf8').replace('size: s-4vcpu-8gb', 'size: s-2vcpu-4gb'),
	);
	assert.equal(run(['servers', 'production', '--layout', tight]).out, 'saha-textile-production');
	assert.equal(run(['where', 'production', 'redis', '--layout', tight]).out, 'saha-textile-production');
	assert.match(run(['gather', 'production', '--layout', tight]).err, /gather needs --private/);
	for (const command of ['plan', 'compose', 'firewall', 'prepare']) {
		const refused = run([command, 'production', '--layout', tight]);
		assert.equal(refused.code, 1, command);
		assert.match(refused.err, /cannot hold its parts/, command);
	}
	assert.match(run(['where', 'production', 'nothing']).err, /does not place nothing/);
	assert.match(run(['where', 'production']).err, /does not place a part/);
	assert.equal(
		run(['compose', 'production', 'saha-textile-production']).out + '\n',
		readFileSync(join(ROOT, 'docker/production/compose.yaml'), 'utf8'),
	);
	assert.match(
		run(['compose', 'production', 'web-9']).err,
		/Name one of the layout's servers: saha-textile-production/,
	);
	const firewall = JSON.parse(run(['firewall', 'production', '--layout', join(EXAMPLES, 'grouped.yaml')]).out);
	assert.equal(firewall.length, 3);
	const ranges = join(dir, 'ranges.txt');
	writeFileSync(
		ranges,
		['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18'].join('\n'),
	);
	assert.equal(
		JSON.parse(run(['firewall', 'production', '--ranges', ranges]).out)[0].inbound_rules[0].sources.addresses
			.length,
		5,
	);
});

test('plan-layout: refusals and usage', () => {
	assert.match(run([]).err, /Usage/);
	assert.match(run(['plan', 'qa']).err, /Name the environment/);
	assert.match(run(['plan', 'production', '--layout']).err, /--layout needs a value/);
	assert.match(run(['plan', 'production', '--layout', '--json']).err, /--layout needs a value/);
	assert.match(run(['gather', 'production']).err, /gather needs --private/);
	assert.match(run(['prepare', 'production']).err, /prepare needs --release/);
	assert.match(run(['move', 'production', 'mongo']).err, /move needs <part>/);
	assert.throws(() => run(['plan', 'production', '--previous', '/no/such/file.yaml']), /ENOENT/);
	const dir = mkdtempSync(join(tmpdir(), 'cli-'));
	const bad = join(dir, 'bad.yaml');
	writeFileSync(bad, 'version: 2\n');
	assert.match(run(['plan', 'production', '--previous', bad]).err, /is not valid: /);
});

/** A stand-in Infisical folder reader: /servers/<name> for the named servers, the authority, the agents' URL. */
function reader(values = {}) {
	return (environment, folder) => {
		if (folder in values) return values[folder] && new Map(Object.entries(values[folder]));
		return null;
	};
}
const SERVER = (address) => ({
	SSH_HOST: `ssh.${MARK}.test`,
	SSH_KNOWN_HOSTS: `ssh.${MARK}.test ssh-ed25519 AAAA${MARK}`,
	PRIVATE_IP: address,
	DEPLOY_SSH_KEY: `-----BEGIN ${MARK}-----`,
	AGENT_KEY,
});

test('plan-layout: gather writes the private folder, and prepare writes one release per server', () => {
	const dir = mkdtempSync(join(tmpdir(), 'cli-'));
	const tls = join(dir, 'tls');
	assert.equal(spawnSync('bash', [join(ROOT, 'scripts/deploy/internal-tls.sh'), 'ca', tls, 'production']).status, 0);
	const read = reader({
		'servers/web-1': SERVER('10.0.0.11'),
		'servers/app-1': SERVER('10.0.0.12'),
		'servers/db-1': { ...SERVER('10.0.0.21'), DEPLOY_SSH_KEY: '' },
		'internal-tls': {
			CA_CERT: readFileSync(join(tls, 'ca.pem'), 'utf8'),
			CA_KEY: readFileSync(join(tls, 'ca.key'), 'utf8'),
		},
		'release-console-agent': { AGENT_CONSOLE_URL: 'https://console.example.test' },
	});
	const priv = join(dir, 'private');
	const grouped = join(EXAMPLES, 'grouped.yaml');
	const previous = join(dir, 'previous.yaml');
	writeFileSync(previous, readFileSync(join(EXAMPLES, 'one-server.yaml'), 'utf8'));
	const gathered = run(['gather', 'production', '--layout', grouped, '--previous', previous, '--private', priv], {
		read,
	});
	assert.equal(gathered.code, 0);
	assert.ok(!gathered.out.includes(MARK));
	assert.match(gathered.out, /db-1: \/servers\/db-1 has no DEPLOY_SSH_KEY/);
	assert.match(gathered.out, /saha-textile-production: no \/servers\/saha-textile-production folder/);
	assert.match(gathered.out, /Internal authority: found/);
	const config = readFileSync(join(priv, 'ssh', 'config'), 'utf8');
	assert.match(config, /Host web-1\n {2}HostName ssh\.zzmadeup\.test/);
	assert.ok(!config.includes('Host db-1'));
	assert.match(config, /--service-token-id \$\{ACCESS_ID\}/);
	assert.equal(statSync(join(priv, 'servers.json')).mode & 0o777, 0o600);
	assert.deepEqual(JSON.parse(readFileSync(join(priv, 'facts.json'), 'utf8')).servers['web-1'], {
		folder: true,
		address: true,
	});
	assert.match(run(['gather', 'production', '--private', priv], { read }).err, /must be empty/);

	const missing = run(['gather', 'production', '--layout', grouped, '--private', join(dir, 'p2')], {
		read: reader({}),
	});
	assert.match(
		missing.out,
		/web-1: no \/servers\/web-1 folder\.[\s\S]*Internal authority: \/internal-tls has no CA_CERT and CA_KEY\./,
	);

	const release = wholeRelease(dir);
	const images = join(dir, 'images.env');
	writeFileSync(images, `API_IMAGE=registry.test/api${DIGEST}\nAGENT_IMAGE=registry.test/agent${DIGEST}\n`);
	const out = join(dir, 'out');
	const prepared = run([
		'prepare',
		'production',
		'--layout',
		grouped,
		'--release',
		release,
		'--out',
		out,
		'--private',
		priv,
		'--images',
		images,
	]);
	assert.equal(prepared.code, 0, prepared.err);
	assert.deepEqual(readdirSync(out).sort(), ['app-1', 'db-1', 'plan.json', 'servers.txt', 'waves.txt', 'web-1']);
	assert.equal(
		readFileSync(join(out, 'waves.txt'), 'utf8'),
		'data db-1\nsteps app-1\napps app-1\napps web-1\nedges web-1\nedges app-1\n',
	);
	assert.equal(
		spawnSync('bash', [
			join(ROOT, 'scripts/deploy/internal-tls.sh'),
			'check',
			join(out, 'db-1', 'link', 'certs'),
			'mongo.production.internal',
		]).status,
		0,
	);
	assert.ok(prepared.out.includes('Release folders written for 3 servers.'));
	assert.ok(!prepared.out.includes(MARK));
	const ending = join(dir, 'ending');
	const leaving = run([
		'prepare',
		'production',
		'--layout',
		grouped,
		'--previous',
		join(EXAMPLES, 'apart.yaml'),
		'--release',
		release,
		'--out',
		ending,
		'--private',
		priv,
	]);
	assert.equal(leaving.code, 0, leaving.err);
	assert.match(readFileSync(join(ending, 'waves.txt'), 'utf8'), /retire app-2\nretire cache-1\nretire search-1\n$/);
	assert.ok(!readFileSync(join(ending, 'servers.txt'), 'utf8').includes('app-2'));

	const stop = run([
		'prepare',
		'production',
		'--layout',
		grouped,
		'--release',
		release,
		'--out',
		join(dir, 'never'),
		'--private',
		join(dir, 'p2'),
	]);
	assert.equal(stop.code, 1);
	assert.ok(!existsSync(join(dir, 'never')));
	const noCa = join(dir, 'p3');
	assert.equal(
		run(['gather', 'production', '--layout', grouped, '--private', noCa], {
			read: reader({
				'servers/web-1': SERVER('10.0.0.11'),
				'servers/app-1': SERVER('10.0.0.12'),
				'servers/db-1': SERVER('10.0.0.21'),
			}),
		}).code,
		0,
	);
	assert.match(
		run([
			'prepare',
			'production',
			'--layout',
			grouped,
			'--release',
			release,
			'--out',
			join(dir, 'o3'),
			'--private',
			noCa,
		]).err,
		/need the internal authority/,
	);
	assert.throws(
		() =>
			run(
				[
					'prepare',
					'production',
					'--layout',
					grouped,
					'--release',
					release,
					'--out',
					join(dir, 'o4'),
					'--private',
					priv,
				],
				{
					issue: () => {
						throw new Error('issue failed');
					},
				},
			),
		/issue failed/,
	);
	const single = run(['prepare', 'production', '--release', release, '--out', join(dir, 'single')], {
		today: undefined,
	});
	assert.equal(single.code, 0);
	assert.ok(single.out.includes('Release folders written for 1 server.'));
	const lone = run(['gather', 'production', '--private', join(dir, 'p4')], { read });
	assert.ok(!lone.out.includes('Internal authority'));
	// Without its certificate script the link certificates cannot be issued.
	const elsewhere = mkdtempSync(join(tmpdir(), 'root-'));
	const unissued = run(
		[
			'prepare',
			'production',
			'--layout',
			grouped,
			'--release',
			release,
			'--out',
			join(dir, 'o5'),
			'--private',
			priv,
		],
		{ root: elsewhere },
	);
	assert.equal(unissued.code, 2);
	assert.match(unissued.err, /The link certificate for web-1\.production\.internal could not be issued\./);
});

test('plan-layout: the releases of each phase of a move', () => {
	const dir = mkdtempSync(join(tmpdir(), 'cli-'));
	const tls = join(dir, 'tls');
	spawnSync('bash', [join(ROOT, 'scripts/deploy/internal-tls.sh'), 'ca', tls, 'production']);
	const ca = {
		CA_CERT: readFileSync(join(tls, 'ca.pem'), 'utf8'),
		CA_KEY: readFileSync(join(tls, 'ca.key'), 'utf8'),
	};
	const grouped = join(EXAMPLES, 'grouped.yaml');
	const api = join(dir, 'api-with-database.yaml');
	writeFileSync(api, readFileSync(join(EXAMPLES, 'api-with-database.yaml'), 'utf8'));
	const priv = join(dir, 'private');
	const read = reader({
		'servers/web-1': SERVER('10.0.0.11'),
		'servers/app-1': SERVER('10.0.0.12'),
		'servers/db-1': SERVER('10.0.0.21'),
		'servers/core-1': SERVER('10.0.0.31'),
		'internal-tls': ca,
	});
	run(['gather', 'production', '--layout', api, '--previous', grouped, '--private', priv], { read });
	const release = wholeRelease(dir);
	const common = ['--release', release, '--private', priv, '--previous', grouped];
	const joined = run([
		'move',
		'production',
		'mongo',
		'--phase',
		'join',
		'--from',
		'db-1',
		'--to',
		'core-1',
		'--layout',
		api,
		'--out',
		join(dir, 'join'),
		...common,
	]);
	assert.equal(joined.code, 0, joined.err);
	assert.deepEqual(
		readFileSync(join(dir, 'join', 'servers.txt'), 'utf8')
			.split('\n')
			.filter(Boolean)
			.sort(),
		['core-1', 'db-1'],
	);
	const switched = run([
		'move',
		'production',
		'mongo',
		'--phase',
		'switch',
		'--from',
		'db-1',
		'--to',
		'core-1',
		'--layout',
		api,
		'--out',
		join(dir, 'switch'),
		...common,
	]);
	assert.equal(switched.code, 0, switched.err);
	assert.deepEqual(
		readFileSync(join(dir, 'switch', 'servers.txt'), 'utf8')
			.split('\n')
			.filter(Boolean)
			.sort(),
		['core-1', 'db-1'],
	);
	assert.match(
		run([
			'move',
			'production',
			'mongo',
			'--phase',
			'join',
			'--from',
			'db-1',
			'--to',
			'nowhere',
			'--layout',
			api,
			'--out',
			join(dir, 'x'),
			...common,
		]).err,
		/nowhere is in neither/,
	);
	const fromDefault = run([
		'move',
		'production',
		'search',
		'--phase',
		'join',
		'--from',
		'saha-textile-production',
		'--to',
		'db-1',
		'--layout',
		grouped,
		'--release',
		release,
		'--private',
		priv,
		'--out',
		join(dir, 'y'),
	]);
	// The one server of today has no /servers folder in this test's Infisical: the move's plan stops.
	assert.equal(fromDefault.code, 1);
	assert.match(fromDefault.out, /saha-textile-production has no \/servers\/saha-textile-production folder/);
});

test('plan-layout reads Infisical as the deploy identity: a missing folder is null, other failures stop', () => {
	assert.deepEqual([...(readInfisical('staging', 'servers/a', () => new Map([['A', '1']])) ?? [])], [['A', '1']]);
	assert.equal(
		readInfisical('staging', 'servers/a', () => {
			throw new SecretsError('no folder');
		}),
		null,
	);
	assert.throws(
		() =>
			readInfisical('staging', 'servers/a', () => {
				throw new Error('boom');
			}),
		/boom/,
	);
	assert.throws(() => readInfisical('tools', 'servers/a'), /No Infisical project is set up for tools/);
});

test('plan-layout runs as a command, and reads Infisical through its CLI', () => {
	const dir = mkdtempSync(join(tmpdir(), 'cli-'));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	// A stand-in Infisical CLI: /servers/web-1 answers, every other folder is missing.
	writeFileSync(
		join(bin, 'infisical'),
		`#!/usr/bin/env bash\ncase "$*" in *"--path /servers/web-1"*) echo '[{"key":"SSH_HOST","value":"h"},{"key":"PRIVATE_IP","value":"10.0.0.11"}]' ;; *) echo 'Folder not found' >&2; exit 1 ;; esac\n`,
	);
	chmodSync(join(bin, 'infisical'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
	const path = process.env.PATH;
	process.env.PATH = env.PATH;
	try {
		const inside = run(
			['gather', 'production', '--layout', join(EXAMPLES, 'grouped.yaml'), '--private', join(dir, 'in')],
			{ read: undefined },
		);
		assert.match(inside.out, /web-1: \/servers\/web-1 has no SSH_KNOWN_HOSTS, DEPLOY_SSH_KEY\./);
	} finally {
		process.env.PATH = path;
	}
	const result = spawnSync(
		'node',
		[
			join(ROOT, 'scripts/deploy/plan-layout.mjs'),
			'gather',
			'production',
			'--layout',
			join(EXAMPLES, 'grouped.yaml'),
			'--private',
			join(dir, 'p'),
		],
		{ env, encoding: 'utf8' },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		result.stdout,
		/web-1: \/servers\/web-1 has no SSH_KNOWN_HOSTS, DEPLOY_SSH_KEY\.\napp-1: no \/servers\/app-1 folder\./,
	);
	const tools = spawnSync(
		'node',
		[join(ROOT, 'scripts/deploy/plan-layout.mjs'), 'gather', 'tools', '--private', join(dir, 't')],
		{ env, encoding: 'utf8' },
	);
	assert.equal(tools.status, 2);
	assert.match(tools.stderr, /No Infisical project is set up for tools/);
	const plan = spawnSync('node', [join(ROOT, 'scripts/deploy/plan-layout.mjs'), 'plan', 'staging'], {
		encoding: 'utf8',
	});
	assert.equal(plan.status, 0);
});
