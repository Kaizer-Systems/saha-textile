import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DRILLS } from './drills.mjs';
import {
	DB_NAME,
	HOSTS,
	ROOT,
	appPassword,
	clean,
	deployStandIns,
	layoutServers,
	logs,
	main,
	mark,
	must,
	openDoors,
	parseArgs,
	primaryDoor,
	reaches,
	readPlan,
	startHostHelpers,
	realIo,
	runDrills,
	secret,
	seed,
	waitFor,
	watcherMatrices,
	watcherReports,
	writeWholeRelease,
} from './run.mjs';
import { standIns } from './stand-in.mjs';

const servers = standIns(['split-a', 'split-b', 'split-c']);
const DIGEST = `sha256:${'a'.repeat(64)}`;

/**
 * A scripted machine for the run: docker and pnpm answer from the script below, while node (plan-layout.mjs), bash
 * (internal-tls.sh) and openssl really run, so the releases and the plan are the real ones. Every call is recorded.
 */
function machine(overrides = {}) {
	/** @type {Array<{ command: string, args: string[], options?: object }>} */
	const calls = [];
	const settings = {
		dockerInfo: 0,
		leftovers: ['saha-textile-split-a', 'other-container'],
		networks: ['saha-textile-split-lan', 'saha-textile-split-public', 'bridge'],
		volumes: ['saha-textile-split-a-docker'],
		reports: '[]',
		reportStatus: 0,
		matrix: '',
		duplicates: 0,
		pages: () => 200,
		mongo: ['m1'],
		listed: 'saha-textile-api-1 Up 2 minutes\n',
		helper: 1,
		ncpu: 16,
		...overrides,
	};
	const answer = (stdout = '', status = 0) => ({ status, stdout, stderr: status ? 'it went wrong' : '' });
	const docker = (/** @type {string[]} */ args) => {
		if (args[0] === 'ps') return answer(settings.leftovers.join('\n'));
		if (args[0] === 'network' && args[1] === 'ls') return answer(settings.networks.join('\n'));
		if (args[0] === 'volume' && args[1] === 'ls') return answer(settings.volumes.join('\n'));
		if (args[0] === 'inspect') return answer(`127.0.0.1:5056/x@${DIGEST}\n`);
		if (args[0] === 'info') return answer(`${settings.ncpu}\n`);
		if (args[0] !== 'exec') return answer();
		const inner = args.filter((arg) => !arg.startsWith('--interactive') && !arg.startsWith('--detach')).slice(2);
		if (inner[0] === 'docker' && inner[1] === 'info') return answer('', settings.dockerInfo);
		if (inner[0] === 'cat') return answer(settings.matrix, settings.matrix === 'none' ? 1 : 0);
		if (inner[0] === 'pgrep') return answer('', settings.helper);
		if (inner[0] === 'docker' && inner[1] === 'ps') {
			if (inner.includes('--all')) return answer(settings.listed);
			const service = /service=(.+)$/.exec(inner.at(-1) ?? '')?.[1];
			return answer(service === 'mongo' ? settings.mongo.join('\n') : `${service}-1`);
		}
		if (inner[0] === 'docker' && inner[1] === 'logs')
			return { status: 0, stdout: 'last line\n', stderr: 'an error line\n' };
		if (inner.includes('mongosh') && inner.includes('-u'))
			return answer(`noise\n${settings.reports}\n`, settings.reportStatus);
		if (inner.includes('mongosh')) return answer('split-b.mongo.staging.internal:27018\n');
		return answer();
	};
	/** @type {import('./run.mjs').Io} */
	const io = {
		run: (command, args, options) => {
			calls.push({ command, args, options });
			if (command === 'docker') return docker(args);
			if (command === 'pnpm') return answer();
			if (args[0] === 'scripts/docker-room.mjs') return answer();
			if (command === 'node' && args[0] === 'scripts/assert-no-duplicates.mjs') {
				return {
					...answer('assert-no-duplicates: OK (9 checks)\n', settings.duplicates),
					stderr: 'could not reach',
				};
			}
			const ran = spawnSync(command, args, {
				cwd: options?.cwd ?? ROOT,
				encoding: 'utf8',
				input: options?.input,
			});
			return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
		},
		get: async () => settings.pages(),
		sleep: async () => {},
		log: () => {},
		random: () => 0.99,
	};
	return { calls, io, settings };
}

const docker = (calls) => calls.filter((call) => call.command === 'docker').map((call) => call.args);

/** The image builds that go through the room check. @param {Parameters<typeof docker>[0]} calls */
const withRoom = (calls) => calls.filter((call) => call.args[0] === 'scripts/docker-room.mjs');

test('the options: run by default, clean and logs, drills by name, keep and skip-build; nothing else', () => {
	assert.deepEqual(parseArgs([]).action, 'run');
	assert.equal(parseArgs(['--', '--keep']).keep, true);
	assert.equal(parseArgs(['run', '--skip-build']).skipBuild, true);
	assert.equal(parseArgs(['clean']).action, 'clean');
	assert.equal(parseArgs(['logs']).action, 'logs');
	assert.deepEqual(
		parseArgs(['--drills=freeze']).drills.map((drill) => drill.id),
		['freeze'],
	);
	assert.equal(parseArgs([]).drills, DRILLS);
	assert.throws(() => parseArgs(['deploy']), /not run, clean or logs/);
	assert.throws(() => parseArgs(['--fast']), /not an option/);
	assert.match(secret(), /^[0-9a-f]{48}$/);
	assert.match(secret(4), /^[0-9a-f]{8}$/);
});

test('the whole release holds the test database, throwaway secrets 0600 and the edge on every address', () => {
	const dir = mkdtempSync(join(tmpdir(), 'split-release-'));
	try {
		const { appPassword: password } = writeWholeRelease(join(dir, 'release'), {
			images: { API_IMAGE: `registry.split.test:5000/saha-textile-api@${DIGEST}` },
			certs: { 'origin.pem': 'PEM' },
		});
		const env = readFileSync(join(dir, 'release', 'release.env'), 'utf8');
		assert.match(env, /^SAHA_TEXTILE_ROOT=\/opt\/saha-textile$/m);
		assert.match(env, /^EDGE_BIND=0\.0\.0\.0$/m);
		assert.match(env, new RegExp(`^API_IMAGE=registry.split.test:5000/saha-textile-api@${DIGEST}$`, 'm'));
		assert.match(env, new RegExp(`^SITE_URL=https://${HOSTS.site}:9443$`, 'm'));
		const api = readFileSync(join(dir, 'release', 'secrets', 'api.env'), 'utf8');
		assert.match(api, new RegExp(`^MONGODB_DB_NAME=${DB_NAME}$`, 'm'));
		assert.match(api, new RegExp(`^MONGODB_PASSWORD=${password}$`, 'm'));
		assert.equal(appPassword(dir), password);
		assert.equal(statSync(join(dir, 'release', 'secrets', 'redis-password')).mode & 0o777, 0o600);
		assert.equal(readFileSync(join(dir, 'release', 'secrets', 'origin.pem'), 'utf8'), 'PEM');
		assert.ok(existsSync(join(dir, 'release', 'bin', 'deploy-wave.sh')));
		writeFileSync(join(dir, 'release', 'secrets', 'api.env'), 'NODE_ENV=production\n');
		assert.throws(() => appPassword(dir), /no MONGODB_PASSWORD/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('a failed command fails with what it was and its last lines', () => {
	const { io } = machine();
	assert.equal(must(io, 'Echo', 'node', ['-e', 'process.stdout.write("hi")']), 'hi');
	assert.throws(
		() => must(io, 'Exit', 'node', ['-e', 'console.error("bad"); process.exit(3)']),
		/Exit failed:\n\s*bad/,
	);
});

test("clean removes only the run's containers, network and volumes", () => {
	const { calls, io } = machine();
	clean(io);
	const args = docker(calls);
	assert.deepEqual(args[1], ['rm', '--force', '--volumes', 'saha-textile-split-a']);
	assert.deepEqual(args[3], ['network', 'rm', 'saha-textile-split-lan', 'saha-textile-split-public']);
	assert.deepEqual(args[5], ['volume', 'rm', '--force', 'saha-textile-split-a-docker']);
	const empty = machine({ leftovers: [], networks: [], volumes: [] });
	clean(empty.io);
	assert.equal(docker(empty.calls).length, 3);
});

test("logs list each server's containers by name and state", () => {
	const lines = [];
	const { io } = machine();
	logs({ ...io, log: (line) => lines.push(line) }, servers.slice(0, 1));
	assert.deepEqual(lines, ['split-a:', '  saha-textile-api-1 Up 2 minutes']);
	const mixed = [];
	const box = machine({
		listed: 'saha-textile-api-1 Up 2 minutes (healthy)\nsaha-textile-shop-1 Up 1 minute (unhealthy)\nsaha-textile-ops-1 Exited (1)\n',
	});
	logs({ ...box.io, log: (line) => mixed.push(line) }, servers.slice(0, 1));
	assert.deepEqual(mixed, [
		'split-a:',
		'  saha-textile-api-1 Up 2 minutes (healthy)',
		'  saha-textile-shop-1 Up 1 minute (unhealthy)',
		'      last line',
		'      an error line',
		'  saha-textile-ops-1 Exited (1)',
		'      last line',
		'      an error line',
	]);
});

test('the layout file names three servers', () => {
	assert.deepEqual(layoutServers(machine().io), ['split-a', 'split-b', 'split-c']);
});

test('waitFor answers as soon as the check is true, or false once the time is up', async () => {
	const { io } = machine();
	let tries = 0;
	assert.equal(await waitFor(io, () => ++tries === 3, 10, 2), true);
	assert.equal(await waitFor(io, () => false, 4, 2), false);
});

test('main cleans and lists on request', async () => {
	const cleaning = machine();
	assert.equal(await main(['clean'], cleaning.io), 0);
	assert.ok(docker(cleaning.calls).some((args) => args[0] === 'rm'));
	const listing = machine();
	assert.equal(await main(['logs'], listing.io), 0);
	assert.equal(docker(listing.calls).filter((args) => args.includes('--all')).length, 3);
});

/** Runs the deploy into a work folder of its own; the folder and the recorded calls back. */
async function deployed(overrides = {}, options = { skipBuild: false }) {
	const work = mkdtempSync(join(tmpdir(), 'split-work-'));
	const box = machine(overrides);
	const out = await deployStandIns(box.io, servers, work, options);
	return { ...box, work, out };
}

test('the deploy starts the network, registry and servers, builds and pins the images, and runs every wave', async () => {
	const { calls, work, out } = await deployed();
	try {
		const args = docker(calls);
		assert.ok(args.some((item) => item[0] === 'network' && item[1] === 'create'));
		// The servers' own small image, and the five of the release, each built only with room to spare.
		assert.equal(args.filter((item) => item[0] === 'build').length, 1);
		assert.equal(withRoom(calls).length, 5);
		const run = args.find((item) => item[0] === 'run' && item.includes('saha-textile-split-b'));
		assert.ok(run?.includes('127.0.0.1:27112:37017'));
		assert.equal(run?.[run.indexOf('--cpuset-cpus') + 1], '2,3');
		assert.ok(
			args.some(
				(item) =>
					item.join(' ') ===
					'exec saha-textile-split-c chown -R 0:0 /opt/saha-textile/releases /opt/saha-textile/certs',
			),
		);
		const release = readFileSync(join(work, 'release', 'release.env'), 'utf8');
		assert.match(
			release,
			new RegExp(`^SCALER_IMAGE=registry.split.test:5000/saha-textile-server-scaler@${DIGEST}$`, 'm'),
		);
		const waves = args
			.filter((item) => item.includes('SAHA_TEXTILE_ROOT=/opt/saha-textile') && item.at(-2) !== undefined)
			.filter((item) => item.some((word) => word.endsWith('deploy-wave.sh')))
			.map((item) => `${item.at(-2)} ${item[1].replace('saha-textile-', '')}`);
		assert.deepEqual(waves.slice(0, 4), ['stage split-a', 'stage split-b', 'stage split-c', 'data split-a']);
		assert.deepEqual(waves.slice(-3), ['live split-a', 'live split-b', 'live split-c']);
		assert.ok(waves.includes('steps split-a'));
		assert.equal(
			args.filter((item) => item.includes('--detach') && item.at(-1)?.endsWith('scaler-host.sh')).length,
			3,
		);
		assert.ok(
			args.some(
				(item) =>
					item.join(' ') ===
					'exec saha-textile-split-a pgrep -f ^bash /opt/saha-textile/current/bin/scaler-host.sh$',
			),
		);
		assert.equal(readPlan(work).members.length, 3);
		const pnpm = calls.filter((call) => call.command === 'pnpm');
		assert.deepEqual(pnpm[0].args, ['turbo', 'run', 'build', '--filter=@saha-textile/adapters-db-mongo^...']);
		const seeding = pnpm[1];
		assert.equal(seeding?.options?.env?.MONGODB_DB_NAME, DB_NAME);
		assert.match(seeding?.options?.env?.MONGODB_URI ?? '', /127\.0\.0\.1:27112\/.*readPreference=primary&/);
		assert.ok(args.some((item) => item.includes('dist/create-first-admin.js')));
		assert.ok(out.client.cert.includes('BEGIN CERTIFICATE'));
		const doors = calls.filter((call) => call.options?.input?.includes('stream {'));
		assert.equal(doors.length, 3);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('the deploy pushes images already built with --skip-build, and stops when a server Docker never starts', async () => {
	const skipped = await deployed({}, { skipBuild: true });
	try {
		assert.equal(docker(skipped.calls).filter((item) => item[0] === 'build').length, 1);
		assert.equal(withRoom(skipped.calls).length, 0);
	} finally {
		rmSync(skipped.work, { recursive: true, force: true });
	}
	await assert.rejects(deployed({ dockerInfo: 1 }), /split-a's Docker did not start/);
});

test('the primary door, and its absence; a seed with no API server is refused', async () => {
	const { io, work } = await deployed();
	try {
		assert.equal(primaryDoor(io, servers, work), 27112);
		const quiet = machine({ mongo: [] });
		assert.throws(() => primaryDoor(quiet.io, servers, work), /No database member names a primary/);
		const plan = readPlan(work);
		for (const server of plan.servers) server.parts = server.parts.filter((part) => part !== 'api');
		writeFileSync(join(work, 'servers', 'plan.json'), JSON.stringify(plan));
		assert.throws(() => seed(io, servers, work), /No server runs the API/);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test("the watchers' reports through the first member that answers; none when no member does", async () => {
	const { work } = await deployed();
	try {
		const rows = '[{"kind":"report","watcher":"split-a","views":[]}]';
		assert.deepEqual(watcherReports(machine({ reports: rows }).io, servers, work, 'split-a'), JSON.parse(rows));
		assert.deepEqual(watcherReports(machine({ reportStatus: 1 }).io, servers, work, ''), []);
		assert.deepEqual(watcherReports(machine({ mongo: [] }).io, servers, work, ''), []);
		assert.deepEqual(watcherReports(machine().io, servers.slice(0, 1), work, 'split-a'), []);
		const blank = machine();
		blank.io.run = (command, args) =>
			command === 'docker' && args.includes('-u')
				? { status: 0, stdout: '', stderr: '' }
				: machine().io.run(command, args);
		assert.deepEqual(watcherReports(blank.io, servers, work, ''), []);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

/** A scaler's state.json with its watcher's verdict on each server. */
const stateWith = (/** @type {Record<string, string>} */ verdicts) =>
	JSON.stringify({
		watchers: { servers: Object.entries(verdicts).map(([server, verdict]) => ({ server, verdict })) },
	});
const onlySplitC = stateWith({ 'split-a': 'well', 'split-b': 'well', 'split-c': 'unwell' });

test("each other server's watcher verdicts from its scaler's state; none while there is no state to read", () => {
	const read = (/** @type {string} */ matrix) => watcherMatrices(machine({ matrix }).io, servers, 'split-c');
	assert.deepEqual(
		read(onlySplitC).map((item) => [item.watcher, item.matrix?.servers.length]),
		[
			['split-a', 3],
			['split-b', 3],
		],
	);
	assert.deepEqual(
		read('none').map((item) => item.matrix),
		[null, null],
	);
	assert.deepEqual(
		read('').map((item) => item.matrix),
		[null, null],
	);
});

const awayRows = JSON.stringify(
	['split-a', 'split-b'].map((watcher) => ({ kind: 'report', watcher, views: [{ server: 'split-c', ok: false }] })),
);

test('the drills: each holds, the other edges answer, everything comes back, then the database checks', async () => {
	const { work } = await deployed();
	try {
		const box = machine({ reports: awayRows, matrix: onlySplitC });
		let checks = 0;
		box.io.run = ((run) => (command, args, options) => {
			// After each drill's hold, the watchers see the server well again.
			if (command === 'docker' && args.includes('-u') && (checks += 1) % 2 === 0) {
				return {
					status: 0,
					stdout: JSON.stringify([
						{ kind: 'report', watcher: 'split-a', views: [{ server: 'split-c', ok: true }] },
					]),
					stderr: '',
				};
			}
			return run(command, args, options);
		})(box.io.run);
		const results = await runDrills(
			box.io,
			servers,
			work,
			DRILLS.filter((drill) => ['freeze', 'edge'].includes(drill.id)),
		);
		assert.ok(
			results.every((result) => result.ok || result.pending),
			JSON.stringify(results.filter((r) => !r.ok)),
		);
		assert.ok(results.some((result) => /2 watchers see split-c unwell/.test(result.words)));
		assert.ok(results.some((result) => /the watchers see split-c well again/.test(result.words)));
		assert.match(results.at(-1)?.words ?? '', /assert-no-duplicates --after-drill/);
		const failing = machine({ duplicates: 1, pages: () => 0 });
		const said = [];
		failing.io.log = (line) => said.push(line);
		const failed = await runDrills(failing.io, servers, work, [DRILLS[1]]);
		assert.ok(said.includes('could not reach'));
		assert.ok(
			failed.some((result) => !result.ok && /No database member names a primary|primary/.test(result.words)),
		);
		assert.equal(failed.at(-1)?.ok, false);
		const thrown = await runDrills(machine().io, servers, work, [
			{ id: 'odd', words: 'an odd drill', act: async () => Promise.reject('not an error') },
		]);
		assert.ok(thrown.some((result) => result.words === 'an odd drill: not an error'));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('the drills: a watcher whose report comes late is waited for, and one alone is never enough', async () => {
	const { work } = await deployed();
	const report = (watcher, ok) => ({ kind: 'report', watcher, views: [{ server: 'split-c', ok }] });
	const away = [report('split-a', false), report('split-b', false)];
	const drill = DRILLS.filter((item) => item.id === 'freeze');
	const verdicts = async (reads, matrix = onlySplitC) => {
		const box = machine({ reports: '[]', matrix });
		let read = 0;
		const words = [];
		box.io.log = (line) => words.push(line);
		box.io.run = ((run) => (command, args, options) => {
			if (command !== 'docker' || !args.includes('-u')) return run(command, args, options);
			read += 1;
			return { status: 0, stdout: JSON.stringify(reads(read)), stderr: '' };
		})(box.io.run);
		const results = await runDrills(box.io, servers, work, drill);
		return {
			seen: results.find((result) => /watchers see split-c unwell/.test(result.words)),
			only: results.find((result) => /would take split-c out/.test(result.words)),
		};
	};
	try {
		const late = await verdicts((read) => (read < 3 ? [away[0]] : read === 3 ? away : [report('split-a', true)]));
		assert.equal(late.seen?.ok, true);
		assert.match(late.seen?.words ?? '', /2 watchers see split-c unwell$/);
		assert.deepEqual(late.only, {
			ok: true,
			words: 'split-c frozen: the watchers would take split-c out, and no other server',
		});
		const alone = await verdicts(() => [away[0], { kind: 'report', watcher: 'split-b', views: [] }]);
		assert.equal(alone.seen?.ok, false);
		assert.match(alone.seen?.words ?? '', /1 watchers see split-c unwell \(0 see it well, 1 do not look at it\)$/);
		// Every server looks unwell, so the frozen one is kept in: the votes are there, and shoppers still go to it.
		const kept = await verdicts(() => away, stateWith({ 'split-a': 'kept', 'split-b': 'kept', 'split-c': 'kept' }));
		assert.equal(kept.seen?.ok, true);
		assert.equal(kept.only?.ok, false);
		assert.match(kept.only?.words ?? '', /\(split-a says split-a kept, split-b kept, split-c kept; split-b says /);
		const silent = await verdicts(() => away, 'none');
		assert.match(silent.only?.words ?? '', /\(split-a says nothing; split-b says nothing\)$/);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('main: a whole run passes, keeps the servers when asked, and fails on a failed check but not a pending one', async () => {
	const work = mkdtempSync(join(tmpdir(), 'split-main-'));
	try {
		const passing = machine();
		passing.io.work = join(work, 'one');
		assert.equal(await main(['--drills=edge'], passing.io), 0);
		const clear = machine();
		clear.io.work = join(work, 'clear');
		assert.equal(await main(['--drills=edge'], clear.io), 0);
		assert.ok(existsSync(join(work, 'one', 'servers', 'plan.json')));
		const failing = machine({ pages: () => 503 });
		failing.io.work = join(work, 'two');
		assert.equal(await main(['--drills=edge', '--keep'], failing.io), 1);
		const removals = docker(failing.calls).filter((args) => args[0] === 'rm');
		assert.equal(removals.length, 1);
		const kept = machine();
		const lines = [];
		kept.io.log = (line) => lines.push(line);
		kept.io.run = ((run) => (command, args, options) =>
			command === 'docker' && args[0] === 'exec' && args.at(-1) === 'info'
				? { status: 1, stdout: '', stderr: '' }
				: run(command, args, options))(kept.io.run);
		kept.settings.dockerInfo = 1;
		await assert.rejects(main(['--keep'], kept.io), /Docker did not start/);
		const keptAt = /^Kept: the servers, and the work folder (.+)$/.exec(lines.at(-1) ?? '')?.[1] ?? '';
		assert.ok(existsSync(join(keptAt, 'servers', 'plan.json')));
		rmSync(keptAt, { recursive: true, force: true });
		const own = machine({ pages: () => 503 });
		own.io.random = () => 0;
		assert.equal(await main(['--drills=edge', '--skip-build'], own.io), 1);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('the real machine runs commands and reads a page through an edge by its name', async () => {
	const io = realIo();
	assert.equal(
		io.run('node', ['-e', 'process.stdout.write(process.env.SPLIT_PROBE ?? "")'], { env: { SPLIT_PROBE: 'yes' } })
			.stdout,
		'yes',
	);
	assert.equal(io.run('node', ['-e', 'process.exit(2)'], { cwd: tmpdir() }).status, 2);
	assert.deepEqual(io.run('saha-textile-split-no-such-command', []), { status: null, stdout: '', stderr: '' });
	await io.sleep(1);
	assert.equal(typeof io.random(), 'number');
	const dir = mkdtempSync(join(tmpdir(), 'split-https-'));
	try {
		spawnSync(
			'openssl',
			[
				'req',
				'-x509',
				'-newkey',
				'rsa:2048',
				'-nodes',
				'-days',
				'1',
				'-subj',
				'/CN=probe',
				'-keyout',
				'k',
				'-out',
				'c',
			],
			{
				cwd: dir,
			},
		);
		const seen = [];
		const server = createServer(
			{ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) },
			(req, res) => {
				seen.push(req.headers.host);
				if (req.url === '/slow') return;
				res.writeHead(req.url === '/en/' ? 200 : 404);
				res.end('ok');
			},
		);
		await new Promise((done) => server.listen(0, '127.0.0.1', done));
		const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
		assert.equal(await io.get({ port, host: HOSTS.site, path: '/en/' }), 200);
		assert.equal(seen[0], `${HOSTS.site}:9443`);
		assert.equal(await io.get({ port, host: HOSTS.site, path: '/x', cert: undefined }), 404);
		assert.equal(await realIo(100).get({ port, host: HOSTS.site, path: '/slow' }), 0);
		server.close();
		server.closeAllConnections();
		assert.equal(await io.get({ port, host: HOSTS.site, path: '/en/' }), 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('as a command: a wrong option fails with its words; logs lists what it can and ends well', () => {
	const command = join(ROOT, 'scripts/split-server/run.mjs');
	const wrong = spawnSync('node', [command, '--fast'], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(wrong.status, 1);
	assert.match(wrong.stderr, /FAILED: --fast is not an option of the run/);
	const listed = spawnSync('node', [command, 'logs'], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(listed.status, 0);
	assert.match(listed.stdout, /^split-a:$/m);
});

test('a member on no stand-in server gets no door, and a plan with no Redis gives the drills no Redis main', async () => {
	const { work } = await deployed();
	try {
		const box = machine();
		await openDoors(box.io, servers.slice(0, 1), work);
		assert.equal(box.calls.filter((call) => call.options?.input).length, 1);
		const plan = readPlan(work);
		plan.redises = [];
		plan.sentinels = [];
		writeFileSync(join(work, 'servers', 'plan.json'), JSON.stringify(plan));
		const results = await runDrills(
			machine().io,
			servers,
			work,
			DRILLS.filter((drill) => drill.id === 'redis-main'),
		);
		assert.ok(results.some((result) => result.pending));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('a result is marked passed, waiting or failed', () => {
	assert.equal(mark({ ok: true }), 'ok  ');
	assert.equal(mark({ ok: false, pending: true }), 'wait');
	assert.equal(mark({ ok: false }), 'FAIL');
});

test('a recovery that fails is a failed check of its own', async () => {
	const { work } = await deployed();
	try {
		const results = await runDrills(machine().io, servers, work, [
			{
				id: 'odd',
				words: 'an odd drill',
				act: async () => ({
					target: '',
					words: 'odd',
					recover: async () => Promise.reject(new Error('no way back')),
				}),
			},
			{
				id: 'odder',
				words: 'an odder drill',
				act: async () => ({ target: '', words: 'odder', recover: async () => Promise.reject('nothing') }),
			},
		]);
		assert.ok(results.some((result) => !result.ok && result.words === 'odd: no way back'));
		assert.ok(results.some((result) => !result.ok && result.words === 'odder: nothing'));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test("an edge is asked only for the public parts it answers for, its own and its link's", async () => {
	const plan = {
		servers: [
			{ name: 'split-a', parts: ['shop', 'admin'], outbound: [{ part: 'api' }] },
			{ name: 'split-b', parts: ['shop'], outbound: [{ part: 'mongo' }] },
		],
	};
	assert.deepEqual([...reaches(plan, 'split-a')].sort(), ['admin', 'api', 'shop']);
	assert.deepEqual([...reaches(plan, 'split-b')].sort(), ['mongo', 'shop']);
	assert.equal(reaches(plan, 'split-z').size, 0);
	const { work } = await deployed();
	try {
		const asked = [];
		const box = machine();
		box.io.get = async ({ port, host }) => {
			asked.push(`${port} ${host}`);
			return 200;
		};
		await runDrills(box.io, servers, work, []);
		assert.ok(asked.includes('9451 admin-split.saha-textile.test'));
		assert.ok(!asked.includes('9452 admin-split.saha-textile.test'));
		assert.ok(asked.includes('9452 api-split.saha-textile.test'));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

test('a host helper that runs is left alone; a missing one is started', () => {
	const running = machine({ helper: 0 });
	startHostHelpers(running.io, servers);
	assert.equal(docker(running.calls).filter((args) => args.includes('--detach')).length, 0);
	const missing = machine({ helper: 1 });
	startHostHelpers(missing.io, servers.slice(0, 1));
	assert.deepEqual(docker(missing.calls).at(-1), [
		'exec',
		'--detach',
		'saha-textile-split-a',
		'env',
		'SAHA_TEXTILE_ROOT=/opt/saha-textile',
		'bash',
		'/opt/saha-textile/current/bin/scaler-host.sh',
	]);
});
