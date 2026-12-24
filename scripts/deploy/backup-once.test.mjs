/**
 * One backup per database (F-BACKUP-ONCE): bin/backup.sh saves the database once however many of its members run,
 * nightly under the environment's `backup` lock and not again when tonight's copy is in the bucket, before a change
 * only from the first member's server, and reads a database of several members from a secondary. A copy is marked whole
 * last, after every step ended well, and only a whole one counts. Docker is a stand-in that plays the containers, the
 * bucket and the API's /ops/locks, and keeps every call.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const KEY = 'ops-key-for-tests-only';
const A = 'db-1.mongo.production.internal:27017';
const B = 'db-2.mongo.production.internal:27018';

/**
 * docker: the services in world.json, a dump or an RDB from exec, the bucket's listing and uploads, the API's locks.
 * A dump and its upload run at once (a pipe), so what each does is appended to a log of its own. The lock's renewer
 * calls it while the backup runs too, so world.json is replaced whole (written beside it, then renamed over it), never
 * read half-written, and only a take or a release writes it: a renewal changes nothing here.
 */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
const file = path.join(dir, 'world.json');
const world = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => { fs.writeFileSync(file + '.' + process.pid, JSON.stringify(world)); fs.renameSync(file + '.' + process.pid, file); };
const log = (name, line) => fs.appendFileSync(path.join(dir, name + '.log'), line + '\\n');
const input = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const tail = args.slice(args.indexOf('--file') + 2);
log('calls', tail.join(' '));
if (tail[0] === 'config') { console.log(world.services.join('\\n')); process.exit(0); }
if (tail[0] === 'exec') {
	const script = tail.join(' ');
	if (script.includes('run.js')) { input(); console.log(world.restoring ? 'restoring' : 'open'); process.exit(0); }
	if (script.includes('mongodump') && world.dumpFails) { process.stdout.write('HALF A DUMP'); process.exit(1); }
	log('execs', tail.filter((arg) => arg.startsWith('DATABASE=') || arg.startsWith('MEMBERS=')).join(' '));
	if (tail.join(' ').includes('INFO replication')) process.stdout.write('role:' + (world.role || 'master') + '\\r\\n');
	else process.stdout.write(tail.includes('mongo') ? 'DUMP' : 'RDB');
	process.exit(0);
}
const url = tail.find((arg) => arg.startsWith('http://'));
if (url) {
	const config = input();
	const [, name, action] = /locks\\/([a-z]+)\\/([a-z]+)$/.exec(url);
	const body = JSON.parse(/data = "(.*)"/.exec(config)[1].replace(/\\\\"/g, '"'));
	const held = world.locks[name];
	let code = 204, answer = null;
	if (action === 'take') {
		world.takes.push(body);
		if (held) { code = 409; answer = { holder: held.holder, kind: held.kind, until: held.until }; }
		else { world.locks[name] = { holder: body.holder, kind: body.kind, token: 'tk' }; code = 200; answer = { token: 'tk', until: 'later' }; }
		save();
	} else if (action === 'release') { if (held && held.token === body.token) delete world.locks[name]; world.released.push(name); save(); }
	else code = 200;
	process.stdout.write((answer ? JSON.stringify(answer) : '') + '\\n' + code);
	process.exit(0);
}
const script = tail.find((arg) => arg.includes('aws ') || arg.includes('age ')) || '';
if (script.includes('aws s3 ls')) process.stdout.write(world.listing.join('\\n') + '\\n');
else if (script.includes('printf "%s')) log('uploads', tail.at(-2) + ' = ' + tail.at(-1));
else if (script.includes('age -r')) { log('uploads', tail.at(-1) + ' <- ' + input()); if (world.uploadFails) process.exit(1); }
else if (script.includes('monthly')) log('uploads', 'monthly');
process.exit(0);
`;

/** A server running these services, its member and the database's members (none: one member), the bucket's listing. */
function server({ services = ['mongo'], member = A, members = [A, B], key = KEY, locks = {}, listing = [] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'backup-once-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'secrets'));
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(release, 'secrets', 'data.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	writeFileSync(join(release, 'secrets', 'ops-lock.env'), `OPS_TOKEN=${key}\n`);
	if (members.length > 0) {
		writeFileSync(
			join(release, 'layout', 'server.env'),
			`LAYOUT_SERVER=${member.split('.')[0]}\nMONGO_MEMBER_HOST=${member}\nMONGO_MEMBERS=${members.join(',')}\n`,
		);
	}
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	const world = { services, locks, listing, takes: [], released: [] };
	writeFileSync(join(dir, 'world.json'), JSON.stringify(world));
	writeFileSync(join(bin, 'docker'), DOCKER);
	// The renewer's long waits are short here, so it does not renew in a tight loop; every other wait is none.
	writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n[ "$1" -ge 30 ] && exec /bin/sleep 1\nexit 0\n');
	for (const name of ['docker', 'sleep']) chmodSync(join(bin, name), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, STAND_IN: dir };
	const backup = (...args) =>
		spawnSync('bash', [join(release, 'bin', 'backup.sh'), release, ...args], { encoding: 'utf8', env });
	const lines = (name) =>
		existsSync(join(dir, `${name}.log`))
			? readFileSync(join(dir, `${name}.log`), 'utf8')
					.split('\n')
					.slice(0, -1)
			: [];
	const state = () => ({
		...JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')),
		calls: lines('calls'),
		execs: lines('execs'),
		uploads: lines('uploads'),
	});
	return { root, release, env, backup, state };
}

/** A bucket folder's time, `hours` ago, as backup.sh names them. */
const stampAgo = (hours) =>
	new Date(Date.now() - hours * 3_600_000)
		.toISOString()
		.replace(/\.\d+Z$/, 'Z')
		.replace(/:/g, '-');

test('one member: saved every night and before a change, from its own port, with no lock to ask for', () => {
	const s = server({ services: ['mongo', 'redis'], members: [], key: '' });
	const run = s.backup();
	assert.equal(run.status, 0, run.stderr);
	assert.match(
		run.stdout,
		/^Backing up MongoDB\nBacking up Redis\nBackup finished: \d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\n$/,
	);
	const state = s.state();
	assert.deepEqual(
		state.execs,
		['DATABASE=shop MEMBERS=', '', ''],
		'the database from its own port, then Redis (its role, then its file)',
	);
	assert.equal(state.uploads.length, 3);
	assert.match(state.uploads[0], /^daily\/[^/]+\/mongo\.archive\.gz\.age <- DUMP$/);
	assert.match(state.uploads[1], /^daily\/[^/]+\/redis\.rdb\.age <- RDB$/);
	assert.match(state.uploads[2], /^daily\/[^/]+\/whole = mongo\.archive\.gz\.age redis\.rdb\.age$/, 'marked last');
	assert.deepEqual(state.takes, []);
	assert.ok(
		!state.calls.some((call) => call.includes('aws s3 ls')),
		'a single member never looks for tonight’s copy',
	);
	assert.equal(readFileSync(join(s.root, 'status', 'last-backup'), 'utf8').trim(), run.stdout.split(': ')[1].trim());
	assert.match(readFileSync(join(s.release, 'bin', 'backup.sh'), 'utf8'), /where="--port=\$\{MONGO_PORT:-27017\}"/);
	assert.equal(s.backup('now').status, 0);
	assert.equal(s.state().uploads.length, 6);
});

test('several members, nightly: one server saves the database under the backup lock, from a secondary, and marks it', () => {
	const s = server({
		listing: [
			`2026-12-01 21:00:04 0 daily/${stampAgo(30)}/database-nightly`,
			`2026-12-01 21:00:05 21 daily/${stampAgo(30)}/whole`,
			// Tonight's try from another server, which failed after the database's part: it does not count.
			`2026-12-02 21:00:04 0 daily/${stampAgo(1)}/database-nightly`,
		],
	});
	const run = s.backup();
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /^The backup lock is held for this change\nBacking up MongoDB\nBackup finished: /);
	const state = s.state();
	assert.equal(state.takes.length, 1);
	assert.equal(state.takes[0].kind, 'backup');
	assert.match(state.takes[0].holder, /^db-1:backup:\d+$/);
	assert.deepEqual(state.execs, [`DATABASE=shop MEMBERS=${A},${B}`]);
	assert.match(
		readFileSync(join(s.release, 'bin', 'backup.sh'), 'utf8'),
		/where="--host=rs0\/\$MEMBERS --readPreference=\$READ_FROM"/,
	);
	assert.match(state.calls.join('\n'), /-e READ_FROM=secondaryPreferred /);
	assert.equal(state.uploads.length, 3);
	assert.match(state.uploads[1], /^daily\/[^/]+\/database-nightly = /);
	assert.match(state.uploads[2], /^daily\/[^/]+\/whole = mongo\.archive\.gz\.age$/);
	assert.deepEqual(state.released, ['backup'], 'given back when done');
	assert.deepEqual(state.locks, {});
});

test('several members, nightly: another server holds the lock, or tonight’s copy is already in the bucket', () => {
	const held = server({
		locks: {
			backup: { holder: 'db-2:backup:12', kind: 'backup', token: 'theirs', until: '2026-12-16T21:02:00.000Z' },
		},
	});
	const run = held.backup();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		run.stdout,
		'Another server is saving the database: db-2:backup:12 (backup) until 2026-12-16T21:02:00.000Z.\nNothing for this server to save this time.\n',
	);
	assert.deepEqual(held.state().execs, []);
	assert.ok(!existsSync(join(held.root, 'status', 'last-backup')));
	// Tonight's copy, made by another member's server an hour ago: Redis still saved here.
	const saved = server({
		services: ['mongo', 'redis'],
		listing: [
			`2026-12-16 20:00:04 0 daily/${stampAgo(30)}/database-nightly`,
			`2026-12-16 21:00:04 9 daily/${stampAgo(1)}/mongo.archive.gz.age`,
			`2026-12-16 21:00:04 0 daily/${stampAgo(1)}/database-nightly`,
			`2026-12-16 21:00:05 21 daily/${stampAgo(1)}/whole`,
		],
	});
	const tonight = saved.backup();
	assert.equal(tonight.status, 0, tonight.stderr);
	assert.match(
		tonight.stdout,
		/The database was saved tonight already \(\d{4}-[^)]+\)\.\nBacking up Redis\nBackup finished/,
	);
	assert.deepEqual(saved.state().execs, ['', ''], 'Redis only: its role, then its file');
	// A Redis standby's server saves no Redis: the main's server does.
	const standby = server({ services: ['redis'], members: [] });
	const world = JSON.parse(readFileSync(join(standby.root, '..', 'world.json'), 'utf8'));
	writeFileSync(join(standby.root, '..', 'world.json'), JSON.stringify({ ...world, role: 'slave' }));
	const skipped = standby.backup();
	assert.equal(skipped.status, 0, skipped.stderr);
	assert.equal(
		skipped.stdout,
		"This server's Redis is a standby: the main's server saves Redis.\nNothing for this server to save this time.\n",
	);
	assert.deepEqual(saved.state().released, ['backup']);
});

test('before a change: only the first member’s server saves the database, with no lock to wait for', () => {
	const first = server();
	const run = first.backup('now');
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /^Backing up MongoDB\nBackup finished/);
	assert.deepEqual(first.state().takes, []);
	assert.equal(first.state().uploads.length, 2, 'the copy and its mark, no nightly mark');
	const second = server({ member: B });
	const skipped = second.backup('now');
	assert.equal(
		skipped.stdout,
		"The database's first member's server saves it before the change; not this one.\nNothing for this server to save this time.\n",
	);
	assert.deepEqual(second.state().execs, []);
	// The deploy, a layout's data wave and a move ask for that copy; the nightly timer for the nightly one.
	for (const [script, words] of [
		['deploy.sh', /backup\.sh" "\$\(readlink "\$CURRENT"\)" now/],
		['deploy-wave.sh', /backup\.sh" "\$\(readlink "\$CURRENT"\)" now/],
		['move-step.sh', /backup\.sh" "\$\(api_release\)" now/],
	]) {
		assert.match(readFileSync(join(BIN, script), 'utf8'), words, script);
	}
	assert.match(
		readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8'),
		/bash "\$release\/bin\/backup\.sh" "\$release" >"\$log"/,
	);
});

test('a step that fails leaves the copy unmarked, and none is made of data a restore has not finished', () => {
	const change = (s, more) => {
		const file = join(s.root, '..', 'world.json');
		writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...more }));
	};
	for (const fault of ['dumpFails', 'uploadFails']) {
		const s = server({ services: ['mongo', 'redis'], members: [], key: '' });
		change(s, { [fault]: true });
		assert.notEqual(s.backup().status, 0, fault);
		assert.ok(!s.state().uploads.some((line) => line.includes('/whole')), fault);
		assert.ok(!existsSync(join(s.root, 'status', 'last-backup')), fault);
	}
	// In the tools container a failing `age` fails the upload: the shell answers for every part of a pipe.
	const script = readFileSync(join(BIN, 'backup.sh'), 'utf8');
	assert.match(script, /set -o pipefail\n\s+age -r "\$BACKUP_AGE_RECIPIENT" \| aws s3 cp -/);
	const here = server({ members: [], key: '' });
	writeFileSync(join(here.root, 'restoring'), 'Replacing the database\n');
	assert.match(here.backup().stderr, /^FAILED: A restore has not finished on this server, so its data is not saved/);
	const elsewhere = server();
	change(elsewhere, { restoring: true });
	const refused = elsewhere.backup();
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /A restore of the database is running on another server, so it is not saved now\./);
	for (const s of [here, elsewhere]) assert.deepEqual(s.state().uploads, []);
});

test('a restore’s safety copy: the database alone, from the primary, on whichever server, under the name it is given', () => {
	const s = server({ services: ['mongo', 'redis'], member: B });
	writeFileSync(join(s.root, 'restoring'), 'Pausing\n');
	const run = spawnSync('bash', [join(s.release, 'bin', 'backup.sh'), s.release, 'safety'], {
		encoding: 'utf8',
		env: { ...s.env, BACKUP_STAMP: '2026-12-16T10-00-00Z' },
	});
	assert.equal(run.status, 0, run.stderr);
	const state = s.state();
	assert.deepEqual(state.uploads, [
		'daily/2026-12-16T10-00-00Z/mongo.archive.gz.age <- DUMP',
		'daily/2026-12-16T10-00-00Z/whole = mongo.archive.gz.age',
	]);
	assert.match(state.calls.join('\n'), /-e READ_FROM=primary /);
	assert.ok(!existsSync(join(s.root, 'status', 'last-backup')), 'it does not stand for the nightly backup');
});
