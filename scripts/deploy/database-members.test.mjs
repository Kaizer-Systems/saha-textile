/**
 * The database's members (F-MONGO-SET; owner pick R3-C a): the layout's `neverLeads` and copies.mongo, the members'
 * ports and the plan checks against the live release's layout, each server's links and settings, the compose file's
 * port, and bin/mongo-members.js (the reconcile and the rolling restart) run in a stand-in mongosh against a replica
 * set kept in memory.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import { runChecks } from './layout/checks.mjs';
import { emitLayout, validateLayout } from './layout/layout.mjs';
import { renderLinkConf } from './layout/link.mjs';
import { buildPlan } from './layout/plan.mjs';
import { mongoMembers } from './layout/parts.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { parseYaml, yamlText } from './layout/yaml.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const DIGEST = `@sha256:${'a'.repeat(64)}`;

/** Three servers with a member each (the third small and never leading), the apps on the first two. */
const file = (change = {}) => ({
	version: 1,
	environment: 'production',
	servers: {
		'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search', 'api'], volume: 50 },
		'db-2': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'worker', 'shop', 'admin'], volume: 50 },
		'db-3': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], volume: 50, neverLeads: true },
	},
	copies: { mongo: 3 },
	...change,
});
const read = (raw) => {
	const { layout, problems } = validateLayout(raw, { fit: false });
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};
const words = (layout, previous = null) =>
	runChecks(layout, { previous })
		.findings.filter((item) => item.check.startsWith('mongo-'))
		.map((item) => `${item.check}: ${item.wording}`);

test('the layout: neverLeads on a server, copies.mongo 3 or 5, written back as it was read', () => {
	const layout = read(file());
	assert.equal(layout.servers[2].neverLeads, true);
	assert.equal(layout.servers[0].neverLeads, undefined);
	assert.equal(layout.copies.mongo, 3);
	assert.match(
		emitLayout(layout),
		/db-3: \{ region: blr1, size: s-1vcpu-2gb, parts: \[mongo\], volume: 50, neverLeads: true \}/,
	);
	assert.doesNotMatch(
		emitLayout(
			read(file({ servers: { a: { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'], neverLeads: false } } })),
		),
		/neverLeads/,
	);
	assert.deepEqual(
		validateLayout(
			file({ servers: { a: { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'], neverLeads: 'yes' } } }),
		).problems,
		['Server a: neverLeads is true or false.'],
	);
	// The file reads true and false as such, and text that would read so is written in quotes.
	assert.deepEqual(parseYaml('a: true\nb: false\nc: "true"\n'), { a: true, b: false, c: 'true' });
	assert.equal(yamlText('false'), '"false"');
	assert.equal(yamlText('trueish'), 'trueish');
	assert.deepEqual(mongoMembers(layout.servers, 'production'), [
		{ server: 'db-1', host: 'db-1.mongo.production.internal', port: 27017, neverLeads: false },
		{ server: 'db-2', host: 'db-2.mongo.production.internal', port: 27018, neverLeads: false },
		{ server: 'db-3', host: 'db-3.mongo.production.internal', port: 27019, neverLeads: true },
	]);
});

test('the plan checks: members counted, two that can lead, neverLeads only on a member of a set', () => {
	assert.deepEqual(words(read(file())), []);
	assert.deepEqual(words(read(file({ copies: { mongo: 5 } }))), [
		'mongo-members: mongo is placed on db-1, db-2 and db-3, but copies.mongo is 5: the database runs one member on each of 5 servers.',
	]);
	const one = file({ copies: {} });
	assert.deepEqual(words(read(one)), [
		'mongo-members: mongo is placed on db-1, db-2 and db-3, but copies.mongo is 1: the database runs one member on each of 1 server.',
	]);
	const alone = file({
		servers: { 'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'shop'], neverLeads: true } },
		copies: {},
	});
	assert.deepEqual(words(read(alone)), [
		'mongo-members: db-1 is marked neverLeads, but a database of one member always leads.',
	]);
	const stray = file();
	stray.servers['web-1'] = { region: 'blr1', size: 's-1vcpu-2gb', parts: ['shop'], neverLeads: true };
	assert.deepEqual(words(read(stray)), ['mongo-members: web-1 is marked neverLeads but runs no database member.']);
	const followers = file();
	followers.servers['db-2'].neverLeads = true;
	assert.deepEqual(words(read(followers)), [
		"mongo-members: Only 1 of the database's 3 members can lead: at least two must, so mark fewer neverLeads.",
	]);
});

test('against the live layout: a member kept, and every kept member on its own port', () => {
	const today = read(file());
	// Two members added at the end, then the last two removed again: both fine.
	const five = file({ copies: { mongo: 5 } });
	five.servers['db-4'] = { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], volume: 50 };
	five.servers['db-5'] = { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], volume: 50 };
	assert.deepEqual(words(read(five), today), []);
	assert.deepEqual(words(today, read(five)), []);
	// One member grows to three, keeping the first.
	const single = file({ servers: { 'db-1': file().servers['db-1'] }, copies: {} });
	assert.deepEqual(words(today, read(single)), []);
	// A member in the middle removed: the one after it would change port.
	const gap = file({ copies: { mongo: 3 } });
	delete gap.servers['db-2'];
	gap.servers['db-4'] = { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], volume: 50 };
	assert.deepEqual(words(read(gap), today), [
		"mongo-ports: db-3's database member would move from port 27019 to 27018: keep today's members in their order, add new members at the end and remove them only from the end.",
	]);
	// None kept.
	const fresh = file({
		servers: {
			'db-7': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search', 'api'] },
			'db-8': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'worker', 'shop', 'admin'] },
			'db-9': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'] },
		},
	});
	assert.deepEqual(words(read(fresh), today), [
		"mongo-members: None of today's database members (db-1, db-2 and db-3) stays: keep at least one, so the new members copy its data.",
	]);
	// One member to one member on another server is a move (its own check), not this one.
	const moved = file({
		servers: {
			'db-7': {
				region: 'blr1',
				size: 's-4vcpu-8gb',
				parts: ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'],
			},
		},
		copies: {},
	});
	assert.deepEqual(words(read(moved), read(single)), []);
	// A set is never a move: where one member runs now says nothing about the others.
	const facts = { running: { mongo: 'db-3', redis: 'db-1' } };
	assert.ok(!runChecks(today, { facts }).findings.some((item) => item.check === 'data-move'));
	assert.ok(!runChecks(read(single), { facts, previous: today }).findings.some((item) => item.check === 'data-move'));
	assert.ok(runChecks(read(single), { facts }).findings.some((item) => item.check === 'data-move'));
});

test('the plan: each server reaches every other member on its port; the apps name them all', () => {
	const layout = read(file());
	const plan = buildPlan(layout);
	const server = (name) =>
		/** @type {import('./layout/plan.mjs').ServerPlan} */ (plan.servers.find((one) => one.name === name));
	assert.deepEqual(
		plan.members.map((member) => `${member.host}:${member.port}${member.neverLeads ? ' never leads' : ''}`),
		[
			'db-1.mongo.production.internal:27017',
			'db-2.mongo.production.internal:27018',
			'db-3.mongo.production.internal:27019 never leads',
		],
	);
	const mongoOut = (name) => server(name).outbound.filter((out) => out.part === 'mongo');
	assert.deepEqual(mongoOut('db-1'), [
		{ part: 'mongo', server: 'db-2', port: 27018, names: ['db-2.mongo.production.internal'] },
		{ part: 'mongo', server: 'db-3', port: 27019, names: ['db-3.mongo.production.internal'] },
	]);
	assert.deepEqual(
		mongoOut('db-3').map((out) => out.port),
		[27017, 27018],
	);
	assert.deepEqual(
		server('db-3').inbound.find((item) => item.part === 'mongo'),
		{ part: 'mongo', port: 27019, from: ['db-1', 'db-2'] },
	);
	assert.deepEqual(server('db-1').aliases.mongo, ['mongo.production.internal', 'db-1.mongo.production.internal']);
	assert.equal(
		server('db-1').env.MONGODB_HOSTS,
		'db-1.mongo.production.internal:27017,db-2.mongo.production.internal:27018,db-3.mongo.production.internal:27019',
	);
	assert.equal(server('db-3').env.MONGODB_HOSTS, undefined, 'a server with no app names no members');
	const conf = renderLinkConf(server('db-3'), {
		environment: 'production',
		addresses: { 'db-1': '10.0.0.1', 'db-2': '10.0.0.2', 'db-3': '10.0.0.3' },
	});
	assert.match(conf, /listen 27018;\n\t\tproxy_pass 10\.0\.0\.2:27018;/);
	assert.match(conf, /listen 37019 ssl;\n\t\tset \$part mongo:27019;/);
	// One member: no list, as before.
	const single = buildPlan(
		read(
			file({
				servers: {
					'db-1': file().servers['db-1'],
					'web-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['worker', 'shop', 'admin'] },
				},
				copies: {},
			}),
		),
	);
	assert.equal(single.servers[0].env.MONGODB_HOSTS, undefined);
	assert.equal(single.members.length, 1);
	assert.throws(
		() => buildPlan(layout, { moving: { part: 'mongo', from: 'db-1', to: 'db-2', phase: 'join' } }),
		/adding and removing members, not by a move/,
	);
});

test('each member server’s release: its name and port, every member, the ones that never lead, the port in compose', () => {
	const dir = mkdtempSync(join(tmpdir(), 'members-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`API_IMAGE=registry.test/api${DIGEST}\nSTOREFRONT_IMAGE=registry.test/shop${DIGEST}\nADMIN_IMAGE=registry.test/admin${DIGEST}\nDEPLOY_ENV=production\n`,
	);
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		'MONGODB_HOST=mongo\nMONGODB_HOSTS=\nREDIS_HOST=redis\nMEILISEARCH_HOST=\nMONGODB_DB_NAME=saha_textile_prod\nMONGODB_USERNAME=app\n',
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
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
			addresses: { 'db-1': '10.0.0.1', 'db-2': '10.0.0.2', 'db-3': '10.0.0.3' },
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		return out;
	};
	const third = write('db-3');
	const settings = envLines(readFileSync(join(third, 'layout', 'server.env'), 'utf8'));
	assert.equal(settings.get('MONGO_MEMBER_HOST'), 'db-3.mongo.production.internal:27019');
	assert.equal(
		settings.get('MONGO_MEMBERS'),
		'db-1.mongo.production.internal:27017,db-2.mongo.production.internal:27018,db-3.mongo.production.internal:27019',
	);
	assert.equal(settings.get('MONGO_NEVER_LEADS'), 'db-3.mongo.production.internal:27019');
	assert.equal(envLines(readFileSync(join(third, 'release.env'), 'utf8')).get('MONGO_PORT'), '27019');
	const compose = readFileSync(join(third, 'compose.yaml'), 'utf8');
	assert.match(compose, /--auth --port \$\{MONGO_PORT:-27017\}/);
	assert.match(compose, /'--port', '\$\{MONGO_PORT:-27017\}'/);
	const first = write('db-1');
	assert.equal(
		envLines(readFileSync(join(first, 'layout', 'server.env'), 'utf8')).get('MONGO_NEVER_LEADS'),
		'db-3.mongo.production.internal:27019',
	);
	assert.equal(
		envLines(readFileSync(join(first, 'secrets', 'api.env'), 'utf8')).get('MONGODB_HOSTS'),
		'db-1.mongo.production.internal:27017,db-2.mongo.production.internal:27018,db-3.mongo.production.internal:27019',
	);
	// The one-server compose file and the parts agree on the port (the parts test compares the whole file).
	assert.match(
		readFileSync(join(ROOT, 'docker/production/compose.yaml'), 'utf8'),
		/MONGO_PORT: \$\{MONGO_PORT:-27017\}/,
	);
});

// ---- bin/mongo-members.js in a stand-in mongosh -----------------------------------------------------------------

const SCRIPT = readFileSync(join(BIN, 'mongo-members.js'), 'utf8');
const A = 'db-1.mongo.production.internal:27017';
const B = 'db-2.mongo.production.internal:27018';
const C = 'db-3.mongo.production.internal:27019';

/**
 * A replica set in memory: its config and primary, each member's state (2 secondary, 5 copying), which members are
 * stopped, each member's process number (a restart moves it on), and every change made, in order.
 */
function world({
	config = null,
	primary = null,
	local = null,
	states = {},
	others = {},
	join = 2,
	back = 2,
	elect = true,
} = {}) {
	const w = {
		config,
		primary,
		local,
		states: { ...states },
		down: new Set(),
		process: /** @type {Record<string, number>} */ ({}),
		timers: /** @type {Record<string, { left: number, then: () => void }>} */ ({}),
		others,
		changes: /** @type {string[]} */ ([]),
		users: /** @type {Record<string, string>} */ ({}),
		roles: /** @type {Record<string, string>} */ ({}),
		monitor: /** @type {string | undefined} */ (undefined),
	};
	const inSet = (host) => Boolean(w.config?.members.some((member) => member.host === host));
	const stateOf = (host) => (host === w.primary ? 1 : (w.states[host] ?? 2));
	const after = (host, left, then) => {
		w.timers[host] = { left, then };
	};
	w.tick = () => {
		for (const [host, timer] of Object.entries(w.timers)) {
			timer.left -= 1;
			if (timer.left === 0) {
				delete w.timers[host];
				timer.then();
			}
		}
	};
	w.command = (host, command) => {
		if (w.down.has(host)) throw new Error('not reachable');
		const [name] = Object.keys(command);
		if (name === 'hello') {
			return {
				isWritablePrimary: w.primary === host,
				...(inSet(host) && w.primary ? { primary: w.primary } : {}),
				secondary: inSet(host) && stateOf(host) === 2,
				// A new object each time, as the driver's ObjectId is: compared by its text only.
				topologyVersion: { processId: ((id) => ({ toString: () => id }))(`${host}#${w.process[host] ?? 0}`) },
			};
		}
		if (name === 'replSetGetStatus') {
			if (!inSet(host)) throw new Error('no replset config has been received');
			return { members: w.config.members.map((member) => ({ name: member.host, state: stateOf(member.host) })) };
		}
		if (name === 'replSetGetConfig') {
			if (w.others[host]) return { config: w.others[host] };
			if (!inSet(host)) throw new Error('no replset config has been received');
			return { config: structuredClone(w.config) };
		}
		if (name === 'replSetInitiate') {
			w.config = { ...structuredClone(command.replSetInitiate), version: 1 };
			w.primary = host;
			w.changes.push(`initiate on ${host}`);
			return { ok: 1 };
		}
		if (name === 'replSetReconfig') {
			if (!command.force && w.primary !== host) throw new Error('not primary');
			const before = w.config;
			w.config = structuredClone(command.replSetReconfig);
			for (const member of w.config.members) {
				if (before.members.some((old) => old.host === member.host)) continue;
				const renamed = before.members.find((old) => old._id === member._id);
				if (renamed) {
					if (w.primary === renamed.host || command.force) w.primary = member.host;
					if (w.local === renamed.host) w.local = member.host;
					continue;
				}
				w.states[member.host] = 5;
				if (join > 0) after(member.host, join, () => (w.states[member.host] = 2));
			}
			const summary = w.config.members.map((member) => `${member.host.slice(0, 4)}/${member.priority ?? 1}`);
			w.changes.push(
				`reconfig v${w.config.version}${command.force ? ' (force)' : ''} by ${host.slice(0, 4)}: ${summary.join(' ')}`,
			);
			return { ok: 1 };
		}
		if (name === 'replSetStepDown') {
			const next = elect
				? w.config.members.find(
						(member) => member.host !== host && (member.priority ?? 1) > 0 && stateOf(member.host) === 2,
					)
				: null;
			w.changes.push(`step down ${host.slice(0, 4)}`);
			if (next) {
				w.primary = next.host;
				w.states[host] = 2;
			}
			throw new Error('connection closed');
		}
		if (name === 'shutdown') {
			w.down.add(host);
			w.changes.push(`shutdown ${host.slice(0, 4)}`);
			if (back > 0) {
				after(host, back, () => {
					w.down.delete(host);
					w.process[host] = (w.process[host] ?? 0) + 1;
				});
			}
			throw new Error('connection closed');
		}
		throw new Error(`no stand-in for ${name}`);
	};
	w.database = (name) => ({
		getUser: (user) => w.users[`${name}.${user}`],
		createUser: (spec) => (w.users[`${name}.${spec.user}`] = `created ${spec.pwd}`),
		updateUser: (user, spec) => (w.users[`${name}.${user}`] = `updated ${spec.pwd}`),
		getRole: (role) => w.roles[role],
		createRole: (spec) => (w.roles[spec.role] = 'created'),
		updateRole: (role) => (w.roles[role] = 'updated'),
	});
	return w;
}

/** Runs the script as mongosh would for MEMBER, its settings in the environment. */
function mongosh(w, env) {
	const printed = [];
	const secrets = {
		'mongo-root-username': 'root\n',
		'mongo-root-password': 'p@ss:word\n',
		'mongo-app-password': 'app-password\n',
	};
	const connection = (host) => ({
		adminCommand: (command) => w.command(typeof host === 'function' ? host() : host, command),
		hello: () => w.command(typeof host === 'function' ? host() : host, { hello: 1 }),
		getSiblingDB: (name) => w.database(name),
	});
	const uris = [];
	class Mongo {
		constructor(uri) {
			uris.push(uri);
			this.host = /@([^/]+)\//.exec(uri)[1];
		}
		getDB() {
			return connection(this.host);
		}
	}
	const fs = {
		readFileSync: (path) => (basename(path) === 'mongo-monitor-password' ? w.monitor : secrets[basename(path)]),
		existsSync: () => w.monitor !== undefined,
	};
	const context = {
		db: env.MODE === 'roll' ? undefined : connection(() => w.local ?? env.MEMBER),
		Mongo,
		sleep: () => w.tick(),
		print: (line) => printed.push(line),
		require: () => fs,
		process: { env: { APP_DATABASE: 'shop', APP_USER: 'app', ...env } },
		encodeURIComponent,
	};
	let error = null;
	try {
		vm.runInNewContext(SCRIPT, context, { filename: 'mongo-members.js' });
	} catch (caught) {
		error = caught instanceof Error || (caught && caught.message) ? caught.message : String(caught);
	}
	return { printed, error, uris };
}

const members = (hosts, priorities = {}) => ({
	_id: 'rs0',
	version: 1,
	members: hosts.map((host, id) => ({ _id: id, host, priority: priorities[host] ?? 1, votes: 1 })),
});
const SET = { MODE: 'prepare', MEMBERS: [A, B, C].join(','), NEVER_LEADS: C };

test('one member: started once, renamed when its name changed, its logins set', () => {
	const fresh = world();
	assert.equal(mongosh(fresh, { MODE: 'prepare', MEMBER: 'mongo:27017' }).error, null);
	assert.deepEqual(fresh.changes, ['initiate on mongo:27017']);
	assert.deepEqual(fresh.users, { 'shop.app': 'created app-password' });
	assert.deepEqual(fresh.roles, {});
	// Again: nothing to start; the login is updated; the monitor login made once its password is set.
	fresh.monitor = 'monitor-password\n';
	assert.equal(mongosh(fresh, { MODE: 'prepare', MEMBER: 'mongo:27017' }).error, null);
	assert.deepEqual(fresh.changes, ['initiate on mongo:27017']);
	assert.equal(fresh.users['shop.app'], 'updated app-password');
	assert.equal(fresh.users['admin.saha_textile_monitor'], 'created monitor-password');
	mongosh(fresh, { MODE: 'prepare', MEMBER: 'mongo:27017' });
	assert.equal(fresh.users['admin.saha_textile_monitor'], 'updated monitor-password');
	assert.equal(fresh.roles.saha_textile_monitor_role, 'updated');
	// Its first layout: the member takes its server's name, as the primary, or by force when it cannot find itself.
	const named = world({ config: members(['mongo:27017']), primary: 'mongo:27017', local: 'mongo:27017' });
	assert.equal(mongosh(named, { MODE: 'prepare', MEMBER: A }).error, null);
	assert.deepEqual(named.changes, ['reconfig v2 by mong: db-1/1']);
	const lost = world({ config: members(['mongo:27017']), primary: null, local: 'mongo:27017' });
	assert.equal(mongosh(lost, { MODE: 'prepare', MEMBER: A }).error, null);
	assert.deepEqual(lost.changes, ['reconfig v2 (force) by mong: db-1/1']);
	const stuck = world({ config: members([A]), primary: null });
	assert.equal(mongosh(stuck, { MODE: 'prepare', MEMBER: A }).error, 'The replica set has no primary.');
});

test('a set: started only on the first member, each other member added by the primary in its own wave', () => {
	const w = world({ join: 3 });
	assert.equal(mongosh(w, { ...SET, MEMBER: A }).error, null);
	assert.deepEqual(w.changes, ['initiate on db-1.mongo.production.internal:27017']);
	const second = mongosh(w, { ...SET, MEMBER: B });
	assert.equal(second.error, null);
	assert.deepEqual(second.printed, [`Database: ${B} added; copying the data`]);
	assert.equal(w.states[B], 2, 'it waited until the copy was done');
	// The password goes into the address encoded, and the connection is to that member only.
	assert.match(
		second.uris[0],
		/^mongodb:\/\/root:p%40ss%3Aword@db-1\.mongo\.production\.internal:27017\/admin\?authSource=admin&directConnection=true/,
	);
	assert.equal(mongosh(w, { ...SET, MEMBER: C }).error, null);
	assert.deepEqual(w.changes.slice(1), [
		'reconfig v2 by db-1: db-1/1 db-2/1',
		'reconfig v3 by db-1: db-1/1 db-2/1 db-3/0',
	]);
	// A single server's member becomes the set's first: renamed for its server, then the others join it.
	const grown = world({ config: members(['mongo:27017']), primary: 'mongo:27017', local: 'mongo:27017' });
	assert.equal(mongosh(grown, { ...SET, MEMBER: A }).error, null);
	grown.local = null;
	assert.equal(mongosh(grown, { ...SET, MEMBER: B }).error, null);
	assert.deepEqual(grown.changes, ['reconfig v2 by mong: db-1/1', 'reconfig v3 by db-1: db-1/1 db-2/1']);
	// Again from every member: nothing changes.
	for (const member of [A, B, C]) assert.equal(mongosh(w, { ...SET, MEMBER: member }).error, null);
	assert.equal(w.changes.length, 3);
	assert.equal(w.users['shop.app'], 'updated app-password');
});

test('a set: never started twice, nor by a member that is not the first', () => {
	assert.equal(
		mongosh(world(), { ...SET, MEMBER: B }).error,
		`No member of the database answers as its primary, and ${B} is not its first member.`,
	);
	const split = world({ others: { [B]: members([B]) } });
	assert.equal(
		mongosh(split, { ...SET, MEMBER: A }).error,
		`${B} already holds a replica set with no primary: the set is not started again.`,
	);
	assert.deepEqual(split.changes, []);
	// A set whose primary is away for good: the member waits, then says so.
	const away = world({ config: members([A, B]), primary: null });
	assert.equal(
		mongosh(away, { ...SET, MEMBER: B }).error,
		`No member of the database answers as its primary, and ${B} is not its first member.`,
	);
	// A member that cannot copy the data in time.
	const slow = world({ config: members([A]), primary: A, join: 0 });
	assert.equal(
		mongosh(slow, { ...SET, MEMBER: B, JOIN_SECONDS: '3' }).error,
		`${B} did not finish copying the data within 3 seconds.`,
	);
	const frozen = world({ primary: null });
	frozen.command = ((inner) => (host, command) => {
		if (Object.keys(command)[0] === 'replSetInitiate') return { ok: 1 };
		return inner(host, command);
	})(frozen.command);
	assert.equal(mongosh(frozen, { ...SET, MEMBER: A }).error, 'The replica set has no primary.');
});

test('a set: a primary that must not lead steps down first; members the layout dropped go from the last wave', () => {
	// db-1 is marked never-leading while it is the primary: db-2 takes over, then db-1's priority drops.
	const w = world({ config: members([A, B, C], { [C]: 0 }), primary: A });
	assert.equal(mongosh(w, { ...SET, NEVER_LEADS: A, MEMBER: B }).error, null);
	assert.deepEqual(w.changes, ['step down db-1', 'reconfig v2 by db-2: db-1/0 db-2/1 db-3/1']);
	// Too early: no other member can lead yet, so it keeps leading until a later wave.
	const early = world({ config: members([A]), primary: A });
	assert.equal(mongosh(early, { ...SET, NEVER_LEADS: A, MEMBER: A }).error, null);
	assert.deepEqual(early.changes, []);
	// db-4 left the layout: the last member's wave removes it; earlier waves leave it.
	const D = 'db-4.mongo.production.internal:27020';
	const dropped = world({ config: members([A, B, C, D], { [C]: 0 }), primary: A });
	assert.equal(mongosh(dropped, { ...SET, MEMBER: B }).error, null);
	assert.deepEqual(dropped.changes, []);
	const last = mongosh(dropped, { ...SET, MEMBER: C });
	assert.deepEqual(last.printed, [`Database: ${D} removed`]);
	assert.deepEqual(dropped.changes, ['reconfig v2 by db-1: db-1/1 db-2/1 db-3/0']);
	// The member leaving is the primary: it steps down first, or the wave stops when no other member can take over.
	const leaving = world({ config: members([D, A, B, C], { [C]: 0 }), primary: D });
	assert.equal(mongosh(leaving, { ...SET, MEMBER: C }).error, null);
	assert.deepEqual(leaving.changes, ['step down db-4', 'reconfig v2 by db-1: db-1/1 db-2/1 db-3/0']);
	const alone = world({ config: members([D, C], { [C]: 0 }), primary: D });
	assert.equal(
		mongosh(alone, { ...SET, MEMBER: C }).error,
		`${D} leaves the layout but is the primary, and no other member can take over.`,
	);
	const noElection = world({ config: members([D, A, B, C], { [C]: 0 }), primary: D, elect: false });
	assert.equal(
		mongosh(noElection, { ...SET, MEMBER: C }).error,
		`${D} stepped down, but no other member became the primary.`,
	);
	// A member whose primary is another: it asks that one.
	const asks = world({ config: members([A, B, C], { [C]: 0 }), primary: B });
	assert.equal(mongosh(asks, { ...SET, MEMBER: C }).error, null);
	assert.deepEqual(asks.changes, []);
});

test('roll: every member restarted once, secondaries first, then the primary after it steps down', () => {
	const ROLL = { MODE: 'roll', MEMBERS: [A, B, C].join(','), MEMBER: C };
	const w = world({ config: members([A, B, C], { [C]: 0 }), primary: A });
	const run = mongosh(w, ROLL);
	assert.equal(run.error, null);
	assert.deepEqual(w.changes, ['shutdown db-2', 'shutdown db-3', 'step down db-1', 'shutdown db-1']);
	assert.deepEqual(run.printed, [`Database: ${B} restarted`, `Database: ${C} restarted`, `Database: ${A} restarted`]);
	assert.deepEqual(w.process, { [B]: 1, [C]: 1, [A]: 1 });
	assert.equal(w.primary, B);
	assert.equal(
		mongosh(world(), ROLL).error,
		'No member of the database answers as its primary, so none is restarted.',
	);
	const away = world({ config: members([A, B, C]), primary: A });
	away.down.add(B);
	assert.equal(mongosh(away, ROLL).error, `${B} does not answer, so the members are not restarted.`);
	const gone = world({ config: members([A, B, C]), primary: A, back: 0 });
	assert.equal(
		mongosh(gone, { ...ROLL, ROLL_SECONDS: '2' }).error,
		`${B} did not come back within 2 seconds of its restart.`,
	);
});

// ---- The shell side: lib.sh and the live wave, with a stand-in docker ---------------------------------------------

/** A server root with a layout release for one member, and a docker that logs its calls and what it was handed. */
function memberServer({ members = [A, B, C], me = C, neverLeads = [C] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'members-sh-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', '20261216-120000-0123abcd');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'secrets'));
	mkdirSync(join(root, 'data-secrets'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=local\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'secrets', 'data.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	writeFileSync(join(release, 'secrets', 'mongo-keyfile'), 'NEWKEY\n');
	writeFileSync(join(root, 'data-secrets', 'mongo-keyfile'), 'OLDKEY\n');
	writeFileSync(
		join(release, 'layout', 'server.env'),
		`LAYOUT_SERVER=db-3\nLAYOUT_SERVICES=mongo link\nMONGO_MEMBER_HOST=${me}\nMONGO_PORT=27019\nMONGO_MEMBERS=${members.join(',')}\nMONGO_NEVER_LEADS=${neverLeads.join(',')}\n`,
	);
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\nn=$(ls "${dir}" | grep -c '^stdin-')\necho "docker $*" >>"${join(dir, 'calls.log')}"\ncase "$*" in *' ps '*) echo mongo0001 ;; inspect*) echo healthy ;; *' exec '*|*' run '*) cat >"${dir}/stdin-$n.txt" ;; esac\nexit 0\n`,
	);
	chmodSync(join(bin, 'docker'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root };
	const lib = (script) =>
		spawnSync('bash', ['-c', `source "${join(release, 'bin', 'lib.sh')}"\n${script}`], { encoding: 'utf8', env });
	const calls = () => (existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8') : '');
	return { dir, root, release, env, lib, calls };
}

test('ensure_database hands mongo-members.js its member, the members and those that never lead', () => {
	const s = memberServer();
	const run = s.lib(`ensure_database "${s.release}"`);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, 'Preparing the database\n');
	assert.match(
		s.calls(),
		new RegExp(
			`exec -T -e MODE=prepare -e APP_DATABASE=shop -e APP_USER=app -e MEMBER=${C} -e MEMBERS=${[A, B, C].join(',')} -e NEVER_LEADS=${C} mongo sh -c umask 077`,
		),
	);
	assert.match(s.calls(), /mongosh --quiet --port "\$\{MONGO_PORT:-27017\}" --username/);
	assert.equal(readFileSync(join(s.dir, 'stdin-0.txt'), 'utf8'), SCRIPT);
	assert.ok(s.lib(`in_member_set "${s.release}" && last_member "${s.release}"`).status === 0);
	// A single server: its member is mongo:27017 and there is no list.
	const one = memberServer();
	spawnSync('rm', [join(one.release, 'layout', 'server.env')]);
	assert.equal(one.lib(`ensure_database "${one.release}"`).status, 0);
	assert.match(one.calls(), /-e MEMBER=mongo:27017 -e MEMBERS= -e NEVER_LEADS= mongo/);
	assert.equal(one.lib(`in_member_set "${one.release}"`).status, 1);
	const middle = memberServer({ me: B });
	assert.equal(middle.lib(`last_member "${middle.release}"`).status, 1);
});

test('a new keyfile for a set: both keys first, every member restarted from a one-off container, then the new key alone', () => {
	const s = memberServer();
	const before = join(s.dir, 'before');
	const rotate = s.lib(`rotate_data_secrets "${s.release}" "${before}" 0 mongo-keyfile`);
	assert.equal(rotate.status, 0, rotate.stderr);
	assert.equal(readFileSync(join(s.root, 'data-secrets', 'mongo-keyfile'), 'utf8'), "- 'OLDKEY'\n- 'NEWKEY'\n");
	assert.equal(readFileSync(join(before, 'mongo-keyfile'), 'utf8'), 'OLDKEY\n');
	assert.ok(existsSync(join(s.release, '.keyfile-two')));
	assert.doesNotMatch(s.calls(), /restart/, 'nothing restarts until every member holds both keys');
	const roll = s.lib(`roll_database "${s.release}"`);
	assert.equal(roll.stdout, 'Restarting the database members one at a time for the keyfile\n');
	assert.match(
		s.calls(),
		new RegExp(
			`run --rm --no-deps -T --entrypoint sh -e MODE=roll -e MEMBER=${C} -e MEMBERS=${[A, B, C].join(',')} mongo -c umask 077`,
		),
	);
	assert.match(s.calls(), /mongosh --quiet --nodb \/tmp\/members\.js/);
	assert.equal(readFileSync(join(s.dir, 'stdin-0.txt'), 'utf8'), SCRIPT);
	// The data wave rolls them once the last member holds both keys; the live step keeps the new key alone.
	assert.match(
		readFileSync(join(BIN, 'deploy-wave.sh'), 'utf8'),
		/if \[\[ -f "\$RELEASE\/\.keyfile-two" \]\] && last_member "\$RELEASE"; then roll_database "\$RELEASE"; fi/,
	);
	writeFileSync(join(s.dir, 'calls.log'), '');
	const live = spawnSync('bash', [join(s.release, 'bin', 'deploy-wave.sh'), 'live', s.release], {
		encoding: 'utf8',
		env: s.env,
	});
	assert.equal(live.status, 0, live.stderr);
	assert.match(
		live.stdout,
		/data-secrets\/mongo-keyfile holds the new key alone\nRestarting the database members one at a time for the keyfile\n/,
	);
	assert.equal(readFileSync(join(s.root, 'data-secrets', 'mongo-keyfile'), 'utf8'), 'NEWKEY\n');
	assert.ok(!existsSync(join(s.release, '.keyfile-two')));
	// Another member's live step keeps the new key alone and restarts nothing; a release that changed no key does nothing.
	const other = memberServer({ me: A });
	other.lib(`rotate_data_secrets "${other.release}" "${join(other.dir, 'before')}" 0 mongo-keyfile`);
	const quiet = spawnSync('bash', [join(other.release, 'bin', 'deploy-wave.sh'), 'live', other.release], {
		encoding: 'utf8',
		env: other.env,
	});
	assert.equal(quiet.status, 0, quiet.stderr);
	assert.doesNotMatch(quiet.stdout, /Restarting/);
	assert.equal(readFileSync(join(other.root, 'data-secrets', 'mongo-keyfile'), 'utf8'), 'NEWKEY\n');
	const plain = memberServer();
	const untouched = spawnSync('bash', [join(plain.release, 'bin', 'deploy-wave.sh'), 'live', plain.release], {
		encoding: 'utf8',
		env: plain.env,
	});
	assert.doesNotMatch(untouched.stdout, /keyfile/);
	// A single member keeps today's rule: restarted at once only with restart-database.
	const single = memberServer();
	spawnSync('rm', [join(single.release, 'layout', 'server.env')]);
	assert.equal(
		single.lib(`rotate_data_secrets "${single.release}" "${join(single.dir, 'b')}" 1 mongo-keyfile`).status,
		0,
	);
	assert.equal(readFileSync(join(single.root, 'data-secrets', 'mongo-keyfile'), 'utf8'), 'NEWKEY\n');
	assert.match(single.calls(), /docker restart mongo0001/);
});
