/**
 * bin/restore.sh on every kind of server that runs the database: one server with everything, a layout's data-only
 * server (no API copy, its database's name in secrets/data.env), and a member of a database of several members. A
 * restore reads the whole copy before anything is touched, stops the apps, saves the database as it stands, and leaves
 * a way back when it stops half-way. Docker is the stand-in (stand-in-docker.mjs), which plays the bucket, the copies
 * and MongoDB's own tools and keeps what was done to the data, in order.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';
import { holdServer, installDocker, installSystem, serverLock } from './stand-in-docker.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const A = 'db-1.mongo.production.internal:27017';
const B = 'db-2.mongo.production.internal:27018';
const STAMP = '2026-12-01T21-00-04Z';
const MONTHLY = '2026-08-01T21-00-04Z';
const NAMED = 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=shop_app\n';
const RESTORE = '/opt/saha-textile/current/bin/restore.sh';

/** A line of `aws s3 ls --recursive` for each object, 2048 bytes each. */
const listing = (...objects) => objects.map((object) => `2026-12-01 21:00:09       2048 ${object}\n`).join('');
/** A whole copy's objects: the database, and the mark bin/backup.sh writes last. */
const whole = (copy) => [`${copy}/mongo.archive.gz.age`, `${copy}/whole`];

/** A server running these services, with these settings files, the database's members (none: one), and the bucket. */
function server({ services, api = null, data = null, members = [], bucket = listing(...whole(`daily/${STAMP}`)) }) {
	const dir = mkdtempSync(join(tmpdir(), 'restore-layout-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'secrets'));
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	if (api !== null) writeFileSync(join(release, 'secrets', 'api.env'), api);
	if (data !== null) writeFileSync(join(release, 'secrets', 'data.env'), data);
	if (members.length > 0)
		writeFileSync(
			join(release, 'layout', 'server.env'),
			`LAYOUT_SERVER=db-1\nMONGO_MEMBER_HOST=${members[0]}\nMONGO_MEMBERS=${members.join(',')}\n`,
		);
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	const docker = installDocker({ dir, bin, services, copies: { api: 2 }, folder: release });
	installSystem({ dir, bin });
	writeFileSync(join(dir, 'listing'), bucket);
	const identity = join(dir, 'identity.txt');
	writeFileSync(identity, 'IDENTITY-FOR-TESTS-ONLY\n');
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		BOOT_STARTED: join(dir, 'boot.started'),
		BOOT_TIMEOUT: '1',
	};
	const run = (args, more = { CONFIRM_REPLACE_DATA: 'yes' }) =>
		spawnSync('bash', [join(release, 'bin', 'restore.sh'), ...args], {
			encoding: 'utf8',
			env: { ...env, ...more },
		});
	return {
		dir,
		root,
		release,
		env,
		identity,
		docker,
		run,
		restore: (copy = STAMP, more = {}) => run([copy, identity], { CONFIRM_REPLACE_DATA: 'yes', ...more }),
		/** Makes the events that begin with these words fail from now on (none: every one works). */
		fail: (...events) => writeFileSync(join(dir, 'fails'), `${events.join('\n')}\n`),
		events: docker.events,
		restoring: () => existsSync(join(root, 'restoring')),
	};
}

const FULL = { services: ['mongo', 'api', 'worker', 'ops'], api: `PORT=4000\n${NAMED}` };
const RUNNING = ['api-1', 'api-2', 'mongo-1', 'ops-1', 'worker-1'];
/** The time of the safety copy a run took, from what it said. */
const safetyOf = (run) => /Saving the database as it stands now: (\S+)\n/.exec(run.stdout)[1];

test('one server with everything: the copy read first, a safety copy, the data replaced, then the apps and search', () => {
	const s = server(FULL);
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	const safety = safetyOf(run);
	assert.match(safety, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/);
	assert.deepEqual(s.events(), [
		`downloaded daily/${STAMP} with IDENTITY-FOR-TESTS-ONLY`,
		`read the copy to its end: ARCHIVE-OF-daily/${STAMP}`,
		'looked into the copy',
		'shut the apps out',
		'saved the data',
		`uploaded daily/${safety}/mongo.archive.gz.age <- DUMP`,
		`marked daily/${safety}/whole`,
		'emptied the database',
		// One member: no members are named, so the restore goes to this member's own port.
		`replaced the data of shop.* with ARCHIVE-OF-daily/${STAMP}`,
		'let the apps in',
		'ran the release steps r1',
		'rebuilt search',
	]);
	// The apps had stopped before the safety copy was taken, and are the same containers again.
	const log = s.docker.log();
	assert.ok(log.indexOf(' stop api worker') > 0 && log.indexOf(' stop api worker') < log.indexOf('mongodump'));
	assert.deepEqual(s.docker.running(), RUNNING);
	assert.match(run.stdout, new RegExp(`Restore finished: the database is as it was in daily/${STAMP}\\.\n`));
	assert.match(
		run.stdout,
		new RegExp(`it is kept as the copy ${safety}\\.\nDelete the identity file from this server now\\.\n$`),
	);
	assert.ok(!s.restoring() && !existsSync(join(s.root, 'restore-work')), 'nothing of the copy is left on the server');
	assert.equal(serverLock(s.root), '');
	assert.doesNotMatch(run.stdout + run.stderr + log, /IDENTITY-FOR-TESTS-ONLY/);
});

test('a copy that cannot be read, or ends before its data does, changes nothing: the shop keeps serving', () => {
	for (const [event, words] of [
		['downloaded', /could not be downloaded and decrypted: nothing was changed\. Is it the right identity file\?/],
		['read the copy', /The copy is not whole: it ends before its data does\. Nothing was changed\./],
	]) {
		const s = server(FULL);
		s.fail(event);
		const run = s.restore();
		assert.equal(run.status, 1);
		assert.match(run.stderr, words);
		assert.ok(!s.events().some((line) => /shut|saved|emptied|replaced/.test(line)), event);
		assert.doesNotMatch(s.docker.log(), / stop /);
		assert.deepEqual(s.docker.running(), RUNNING);
		assert.ok(!s.restoring() && !existsSync(join(s.root, 'restore-work')));
	}
	// Another database's copy, a time with no copy, a bucket that does not answer.
	const other = server(FULL);
	writeFileSync(join(other.dir, 'copy-holds'), 'archive prelude `another.products`');
	assert.match(
		other.restore().stderr,
		/The copy holds nothing of the database this server uses\. Nothing was changed\./,
	);
	assert.match(
		other.restore('2026-12-02T21-00-04Z').stderr,
		/The bucket holds no copy of the database from 2026-12-02T21-00-04Z, in daily\/ or in monthly\/\./,
	);
	writeFileSync(join(other.dir, 'bucket-off'), '');
	assert.match(other.restore().stderr, /The backup bucket could not be read\./);
	assert.deepEqual(other.docker.running(), RUNNING);
});

test('a monthly copy is found by its time alone, or named with its folder; the daily one comes first', () => {
	const s = server({
		...FULL,
		bucket: listing(...whole(`monthly/${MONTHLY}`), ...whole(`monthly/${STAMP}`), ...whole(`daily/${STAMP}`)),
	});
	for (const [asked, taken] of [
		[MONTHLY, `monthly/${MONTHLY}`],
		[STAMP, `daily/${STAMP}`],
		[`monthly/${STAMP}`, `monthly/${STAMP}`],
	]) {
		const before = s.events().length;
		const run = s.restore(asked);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(s.events()[before], `downloaded ${taken} with IDENTITY-FOR-TESTS-ONLY`);
	}
});

test('an unmarked copy: one from before the marks with a warning, a backup that failed only when asked for', () => {
	const old = `daily/${STAMP}/mongo.archive.gz.age`;
	for (const bucket of [listing(old), listing(old, ...whole('daily/2026-12-20T21-00-04Z'))]) {
		const s = server({ ...FULL, bucket });
		const run = s.restore();
		assert.equal(run.status, 0, run.stderr);
		assert.match(
			run.stderr,
			/^WARNING: The copy daily\/\S+ has no mark that it is whole: either it is older than the marks/,
		);
	}
	const s = server({ ...FULL, bucket: listing(...whole('daily/2026-11-20T21-00-04Z'), old) });
	const refused = s.restore();
	assert.equal(refused.status, 1);
	assert.match(
		refused.stderr,
		/has no mark that it is whole: its backup failed\. Choose another, or set CONFIRM_COPY_NOT_WHOLE=yes/,
	);
	assert.deepEqual(s.events(), []);
	assert.equal(s.restore(STAMP, { CONFIRM_COPY_NOT_WHOLE: 'yes' }).status, 0);
});

test('no safety copy, no restore: the apps are started again and nothing was changed, unless it is left out on purpose', () => {
	const s = server(FULL);
	s.fail('uploaded');
	const run = s.restore();
	assert.equal(run.status, 1);
	assert.match(run.stderr, /The safety copy could not be made \(CONFIRM_NO_SAFETY_COPY=yes goes on without one\)\./);
	assert.match(run.stderr, /The database was not changed: starting the apps again\./);
	assert.ok(!s.events().some((line) => /emptied|replaced/.test(line)));
	assert.equal(s.events().at(-1), 'let the apps in');
	assert.deepEqual(s.docker.running(), RUNNING);
	assert.ok(!s.restoring());
	const without = s.restore(STAMP, { CONFIRM_NO_SAFETY_COPY: 'yes' });
	assert.equal(without.status, 0, without.stderr);
	assert.match(without.stderr, /No safety copy is taken: there is no way back from this restore but another copy\./);
});

test('stopped half-way: the apps stay stopped, whatever happens to the server, and it says how to go back', () => {
	const s = server(FULL);
	s.fail('replaced the data');
	const run = s.restore();
	assert.equal(run.status, 1);
	const safety = safetyOf(run);
	assert.match(run.stderr, /The restore stopped half-way: the database is not whole, so the apps stay stopped\./);
	assert.ok(run.stderr.endsWith(`  sudo CONFIRM_REPLACE_DATA=yes ${RESTORE} ${safety} ${s.identity}\n`), run.stderr);
	const stopped = ['mongo-1', 'ops-1'];
	assert.deepEqual(s.docker.running(), stopped);
	assert.equal(serverLock(s.root), '', 'the lock is free, and the note keeps every other change away');
	// The server starts again: the database comes back, the apps do not, and it is reported.
	s.docker.reboot();
	const boot = spawnSync('bash', [join(s.release, 'bin', 'boot.sh')], { encoding: 'utf8', env: s.env });
	assert.equal(boot.status, 0, boot.stderr);
	assert.deepEqual(s.docker.running(), stopped);
	const report = () => readFileSync(join(s.root, 'status', 'last-boot-failed'), 'utf8');
	assert.match(report(), /its apps stay stopped: a restore had not finished\./);
	assert.equal(spawnSync('bash', [join(s.release, 'bin', 'boot.sh'), '--check'], { env: s.env }).status, 1);
	assert.ok(report(), 'the ten-minute look keeps it');
	// Nothing else changes the server, or saves this data as a backup; nor does the operator start the apps on it.
	const receive = (line) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input: `${line}\n`, env: s.env });
	for (const line of ['restart api', 'rollback']) {
		if (line === 'rollback') spawnSync('ln', ['-s', s.release, join(s.root, 'previous')]);
		assert.match(receive(line).stderr, /^FAILED: A restore has not finished on this server: finish it first/, line);
	}
	assert.match(
		s.run(['resume']).stderr,
		/stopped half-way, so its data is not whole: run it again, or put the safety copy back/,
	);
	// The way back: no safety copy is taken of the half-replaced data, and a second stop still names the first one.
	writeFileSync(join(s.dir, 'listing'), listing(...whole(`daily/${STAMP}`), ...whole(`daily/${safety}`)));
	const again = s.restore();
	assert.equal(again.status, 1);
	assert.ok(again.stderr.endsWith(` ${safety} ${s.identity}\n`), again.stderr);
	s.fail();
	const before = s.events().length;
	const back = s.restore(safety);
	assert.equal(back.status, 0, back.stderr);
	assert.match(back.stdout, /An earlier restore stopped half-way here: no new safety copy of its data is taken\./);
	assert.ok(!s.events().slice(before).includes('saved the data'));
	assert.deepEqual(s.docker.running(), RUNNING);
	assert.ok(!s.restoring() && !existsSync(join(s.root, 'status', 'last-boot-failed')));
});

test('the data back but a release step failed: the apps wait, and `resume` goes on from there', () => {
	const s = server(FULL);
	s.fail('ran the release steps');
	const run = s.restore();
	assert.equal(run.status, 1);
	assert.match(
		run.stderr,
		new RegExp(`The data is whole, but the apps are not started: .* then run: sudo ${RESTORE} resume`),
	);
	assert.deepEqual(s.docker.running(), ['mongo-1', 'ops-1']);
	s.fail();
	const resumed = s.run(['resume']);
	assert.equal(resumed.status, 0, resumed.stderr);
	assert.deepEqual(s.events().slice(-3), ['let the apps in', 'ran the release steps r1', 'rebuilt search']);
	assert.deepEqual(s.docker.running(), RUNNING);
	assert.ok(!s.restoring());
});

test('never beside another change: one on this server, one elsewhere, a deploy in waves', async () => {
	const s = server(FULL);
	const holder = await holdServer(join(BIN, 'lib.sh'), s.root);
	assert.match(s.restore().stderr, /Another change is running on this server: try again once it has finished\./);
	await holder.kill();
	writeFileSync(join(s.root, 'deploying'), 'x\n');
	assert.match(s.restore().stderr, /A release is being deployed here: try again once it is live\./);
	const away = server(FULL);
	writeFileSync(join(away.release, 'secrets', 'ops-lock.env'), 'OPS_TOKEN=not-a-real-key\n');
	writeFileSync(join(away.dir, 'env-lock'), '{"holder":"web-2:deploy:77","kind":"deploy","until":"soon"}\n409');
	assert.match(
		away.restore().stderr,
		/Another change holds the environment: web-2:deploy:77 \(deploy\) until soon\./,
	);
	for (const each of [s, away]) {
		assert.ok(!each.events().some((line) => /shut|saved|emptied/.test(line)));
		assert.deepEqual(each.docker.running(), RUNNING);
	}
});

test('a layout’s data-only server: the name from secrets/data.env, and what to run where the apps are', () => {
	const s = server({ services: ['mongo', 'ops'], data: 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n' });
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	assert.match(
		run.stdout,
		new RegExp(`This server runs no API copy\\. On each server that runs the apps: sudo ${RESTORE} resume\n`),
	);
	// No API copy here: nothing was asked of one.
	assert.ok(!s.events().some((line) => /steps|search/.test(line)));
	assert.equal(s.events().at(-1), 'let the apps in');
});

test('the other servers of a layout: `pause` before the restore, `resume` after it', () => {
	const s = server({ services: ['api', 'worker', 'ops'], api: NAMED });
	const paused = s.run(['pause']);
	assert.equal(paused.status, 0, paused.stderr);
	assert.deepEqual(s.docker.running(), ['ops-1']);
	assert.ok(s.restoring());
	const backup = spawnSync('bash', [join(s.release, 'bin', 'backup.sh'), s.release], {
		encoding: 'utf8',
		env: s.env,
	});
	assert.match(backup.stderr, /A restore has not finished on this server/);
	const resumed = s.run(['resume']);
	assert.equal(resumed.status, 0, resumed.stderr);
	assert.deepEqual(s.docker.running(), ['api-1', 'api-2', 'ops-1', 'worker-1']);
	assert.deepEqual(s.events(), ['ran the release steps r1', 'rebuilt search'], 'no database here to ask');
	assert.ok(!s.restoring());
});

test('a member of a database of several members: restored through the set, so the write reaches its primary', () => {
	const s = server({ services: ['mongo', 'ops'], data: NAMED, members: [A, B] });
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	assert.ok(s.events().includes(`replaced the data of shop.* on ${A},${B} with ARCHIVE-OF-daily/${STAMP}`));
	// What the database's container does with them, as the script says it: the set by its members, else its own port;
	// a document that cannot be written ends the restore instead of being counted and passed over.
	const script = readFileSync(join(BIN, 'restore.sh'), 'utf8');
	assert.match(script, /if \[ -n "\$MEMBERS" \]; then where="--host=rs0\/\$MEMBERS"\n\t\telse where="--port=/);
	assert.match(script, /--quiet --drop --stopOnError --nsInclude "\$DATABASE\.\*"/);
	// The login is shut, and the database emptied, on the primary, wherever it is.
	assert.match(s.docker.stdin(), /@\$\{hello\.primary\}\/admin\?authSource=admin&directConnection=true/);
});

test('the API’s settings win where a server has both files', () => {
	const s = server({ ...FULL, data: 'MONGODB_DB_NAME=from_data\nMONGODB_USERNAME=app\n' });
	assert.equal(s.restore().status, 0);
	assert.ok(s.events().some((line) => line.startsWith('replaced the data of shop.*')));
});

test('search only: on a server that runs the API it rebuilds the index and touches no data; elsewhere it says where', () => {
	const app = server({ services: ['api', 'ops'], api: NAMED });
	// No confirmation is asked: the index is rebuilt from the database and replaces no data.
	const rebuilt = app.run(['search'], {});
	assert.equal(rebuilt.status, 0, rebuilt.stderr);
	assert.equal(rebuilt.stdout, 'Rebuilding the search index\nSearch index rebuilt\n');
	assert.deepEqual(app.events(), ['rebuilt search']);
	const data = server({ services: ['mongo', 'ops'], data: NAMED });
	const refused = data.run(['search'], {});
	assert.equal(refused.status, 1);
	assert.match(
		refused.stderr,
		/^FAILED: This server runs no API copy: run restore\.sh search on a server that does\.\n$/,
	);
	assert.deepEqual(data.events(), []);
});

test('refused before anything is read or replaced: no confirmation, no identity, no time, no database or name here', () => {
	const refused = (s, run, words) => {
		assert.equal(run.status, 1);
		assert.match(run.stderr, words);
		assert.deepEqual(s.events(), []);
		assert.doesNotMatch(s.docker.log(), / stop | run /);
	};
	const full = server(FULL);
	refused(
		full,
		full.restore(STAMP, { CONFIRM_REPLACE_DATA: '' }),
		/Set CONFIRM_REPLACE_DATA=yes: this replaces the database\./,
	);
	refused(full, full.restore('../daily'), /Name the copy by its folder in the bucket/);
	writeFileSync(full.identity, '');
	refused(full, full.restore(), /The identity file is missing\./);
	const app = server({ services: ['api', 'worker', 'ops'], api: NAMED });
	refused(app, app.restore(), /This server runs no database: run the restore on a server that runs MongoDB\./);
	const noFiles = server({ services: ['mongo', 'ops'] });
	refused(noFiles, noFiles.restore(), /neither secrets\/api\.env nor secrets\/data\.env/);
	// A file with no name in it: the restore's filter would otherwise match every database in the archive.
	const blank = server({ services: ['mongo', 'ops'], data: 'MONGODB_USERNAME=app\n' });
	refused(blank, blank.restore(), /MONGODB_DB_NAME is not set in secrets\/data\.env/);
	const nobody = server({ services: ['mongo', 'ops'], data: 'MONGODB_DB_NAME=shop\n' });
	refused(nobody, nobody.restore(), /MONGODB_USERNAME is not set in secrets\/data\.env/);
});
