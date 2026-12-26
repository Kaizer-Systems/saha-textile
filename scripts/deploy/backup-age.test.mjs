/**
 * A backup that is too old, or was never made, is reported like one that failed (bin/backup-check.sh, run by the
 * server's ten-minute timer through bin/reboot-check.sh): through status/last-backup-failed, which the server agent
 * sends and the Release Console alerts on. Docker is a stand-in that plays the release's services and the bucket's
 * listing and keeps every call. Every age here is hours away from its limit, so nothing depends on how long a run takes.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');

/** docker: the release's services, and the bucket's listing from the tools container (or a failure to read it). */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const world = JSON.parse(fs.readFileSync(path.join(dir, 'world.json'), 'utf8'));
const tail = process.argv.slice(2).slice(process.argv.slice(2).indexOf('--file') + 2);
fs.appendFileSync(path.join(dir, 'calls.log'), (tail[0] === 'config' ? 'services' : tail.includes('run') ? 'bucket' : tail.join(' ')) + '\\n');
if (tail[0] === 'config') { console.log(world.services.join('\\n')); process.exit(0); }
if (tail.includes('run')) {
	if (world.bucket === null) process.exit(1);
	process.stdout.write(world.bucket.map((key) => '2026-12-01 21:00:09       1024 ' + key).join('\\n') + '\\n');
}
process.exit(0);
`;

/** A time `hours` ago, as backup.sh names its copies. */
const stampAgo = (hours) =>
	new Date(Date.now() - hours * 3_600_000)
		.toISOString()
		.replace(/\.\d+Z$/, 'Z')
		.replace(/:/g, '-');
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;

/**
 * A server: its environment, the services its release runs, its status files, the copies in the bucket (null: the
 * bucket cannot be read) and the limit its release.env names, when it names one.
 */
function server({
	environment = 'production',
	services = ['mongo', 'redis', 'api'],
	status = {},
	bucket = [],
	limit,
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'backup-age-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(root, 'status'));
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`DEPLOY_ENV=${environment}\n${limit === undefined ? '' : `BACKUP_MAX_AGE_HOURS=${limit}\n`}`,
	);
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	for (const [name, text] of Object.entries(status)) writeFileSync(join(root, 'status', name), `${text}\n`);
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	const world = (change = {}) =>
		writeFileSync(join(dir, 'world.json'), JSON.stringify({ services, bucket, ...change }));
	world();
	writeFileSync(join(bin, 'docker'), DOCKER);
	chmodSync(join(bin, 'docker'), 0o755);
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		SAHA_TEXTILE_ROOT: root,
		STAND_IN: dir,
		REBOOT_FLAG: join(dir, 'no-reboot-asked-for'),
	};
	const run = (script) => spawnSync('bash', [join(release, 'bin', script), release], { encoding: 'utf8', env });
	const file = (name) =>
		existsSync(join(root, 'status', name)) ? readFileSync(join(root, 'status', name), 'utf8') : null;
	return {
		world,
		check: () => run('backup-check.sh'),
		tenMinutes: () => run('reboot-check.sh'),
		file,
		write: (name, text) => writeFileSync(join(root, 'status', name), `${text}\n`),
		/** The report in status/last-backup-failed: its time and its words, as the server agent reads them. */
		report: () => {
			const text = file('last-backup-failed');
			if (text === null) return null;
			const [at, ...words] = text.trimEnd().split(' ');
			assert.match(at, STAMP);
			return words.join(' ');
		},
		calls: () =>
			existsSync(join(dir, 'calls.log'))
				? readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').slice(0, -1)
				: [],
	};
}

/** A whole copy's objects in the bucket: the database, and the mark bin/backup.sh writes last. */
const copyOf = (stamp) => [`daily/${stamp}/mongo.archive.gz.age`, `daily/${stamp}/whole`];
const copy = (hours) => copyOf(stampAgo(hours));

test('a recent backup of its own: nothing to report, and nothing asked of Docker or the bucket', () => {
	const s = server({ status: { 'last-backup': stampAgo(5) } });
	const run = s.check();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, '');
	assert.equal(s.report(), null);
	assert.deepEqual(s.calls(), []);
});

test('its own backup is old and so is the bucket’s newest: reported once, with the newest copy and the limit', () => {
	const newest = stampAgo(50);
	const s = server({
		status: { 'last-backup': stampAgo(80) },
		bucket: [
			...copy(80),
			...copyOf(newest),
			`daily/${newest}/redis.rdb.age`,
			// Newer, and unmarked: a backup that stopped half-way is no backup.
			`daily/${stampAgo(2)}/mongo.archive.gz.age`,
		],
	});
	const run = s.check();
	assert.equal(run.status, 0, run.stderr);
	const words = `No backup of the database in the last 30 hours (BACKUP_MAX_AGE_HOURS): the newest is ${newest}.`;
	assert.equal(run.stdout, `${words}\n`);
	assert.equal(s.report(), words);
	assert.deepEqual(s.calls(), ['services', 'bucket']);
	// The next ten minutes: the same report stands, written once (one alert for it).
	const first = s.file('last-backup-failed');
	assert.equal(s.check().stdout, '');
	assert.equal(s.file('last-backup-failed'), first);
});

test('a server that saves nothing itself: another member’s recent copy in the bucket counts, and is asked for once', () => {
	const saved = stampAgo(6);
	const s = server({ services: ['mongo'], bucket: [...copy(40), ...copyOf(saved)] });
	assert.equal(s.check().status, 0);
	assert.equal(s.report(), null);
	assert.equal(s.file('last-backup-seen'), `${saved}\n`);
	assert.deepEqual(s.calls(), ['services', 'bucket']);
	// Until that copy is itself too old, the bucket is not asked again.
	assert.equal(s.check().status, 0);
	assert.deepEqual(s.calls(), ['services', 'bucket']);
});

test('no backup anywhere: not late on a server watched for less than the limit, reported once it has been', () => {
	const s = server({ bucket: [] });
	assert.equal(s.check().status, 0);
	assert.equal(s.report(), null);
	assert.match(s.file('backup-watch-since'), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\n$/);
	// The same server, 40 hours on, still with no backup.
	s.write('backup-watch-since', stampAgo(40));
	const run = s.check();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		s.report(),
		'No backup of the database in the last 30 hours (BACKUP_MAX_AGE_HOURS): none has been made.',
	);
});

test('the bucket cannot be read while this server’s own backup is old: reported, and it says so', () => {
	const old = stampAgo(72);
	const s = server({ status: { 'last-backup': old }, bucket: null });
	assert.equal(s.check().status, 0);
	assert.equal(
		s.report(),
		`No backup of the database in the last 30 hours (BACKUP_MAX_AGE_HOURS): the newest is ${old}. The backup bucket could not be read.`,
	);
});

test('one report a day: a failure written under a day ago stays as it is, an older one is written again', () => {
	const nightly = `${stampAgo(3)} FAILED: The bucket refused the upload.`;
	const s = server({ status: { 'last-backup': stampAgo(60), 'last-backup-failed': nightly }, bucket: copy(60) });
	assert.equal(s.check().status, 0);
	// The nightly script's own report says more, and the console has alerted on it.
	assert.equal(s.file('last-backup-failed'), `${nightly}\n`);
	s.write('last-backup-failed', `${stampAgo(30)} FAILED: The bucket refused the upload.`);
	assert.equal(s.check().status, 0);
	assert.match(s.report(), /^No backup of the database in the last 30 hours/);
});

test('recent again: the report this check wrote is removed, the nightly script’s own is left for it', () => {
	const ours = `${stampAgo(2)} No backup of the database in the last 30 hours (BACKUP_MAX_AGE_HOURS): none has been made.`;
	const s = server({ status: { 'last-backup': stampAgo(1), 'last-backup-failed': ours } });
	assert.equal(s.check().status, 0);
	assert.equal(s.file('last-backup-failed'), null);
	const theirs = `${stampAgo(2)} FAILED: The bucket refused the upload.`;
	s.write('last-backup-failed', theirs);
	assert.equal(s.check().status, 0);
	assert.equal(s.file('last-backup-failed'), `${theirs}\n`);
});

test('the limit is the release’s own setting: BACKUP_MAX_AGE_HOURS, in whole hours', () => {
	// Five hours old: recent under the 30 hours of a release that names no limit, old under a limit of 2.
	const five = stampAgo(5);
	const strict = server({
		status: { 'last-backup': five },
		bucket: copyOf(five),
		limit: 2,
	});
	assert.equal(strict.check().status, 0);
	assert.equal(
		strict.report(),
		`No backup of the database in the last 2 hours (BACKUP_MAX_AGE_HOURS): the newest is ${five}.`,
	);
	const loose = server({ status: { 'last-backup': stampAgo(100) }, limit: 200 });
	assert.equal(loose.check().status, 0);
	assert.equal(loose.report(), null);
	for (const bad of ['0', 'soon', '1.5', '-3']) {
		const refused = server({ status: { 'last-backup': five }, limit: bad }).check();
		assert.equal(refused.status, 1, bad);
		assert.match(
			refused.stderr,
			/^FAILED: BACKUP_MAX_AGE_HOURS in release\.env must be whole hours, from 1 to 9999\.\n$/,
		);
	}
});

test('only where the nightly backup runs: production, on a server that runs MongoDB or Redis', () => {
	for (const environment of ['staging', 'development']) {
		const s = server({ environment, status: { 'last-backup': stampAgo(500) } });
		assert.equal(s.check().status, 0);
		assert.equal(s.report(), null, environment);
		assert.deepEqual(s.calls(), [], environment);
	}
	const apps = server({ services: ['api', 'storefront', 'edge'], bucket: copy(500) });
	assert.equal(apps.check().status, 0);
	assert.equal(apps.report(), null);
	// It asked what the release runs, and not the bucket.
	assert.deepEqual(apps.calls(), ['services']);
	const cache = server({ services: ['redis'], bucket: copy(500) });
	assert.equal(cache.check().status, 0);
	assert.match(cache.report(), /^No backup of the database in the last 30 hours/);
});

test('the server’s ten-minute timer runs it: bin/reboot-check.sh checks the backup’s age whether or not a reboot waits', () => {
	const s = server({ status: { 'last-backup': stampAgo(90) }, bucket: copy(90) });
	const run = s.tenMinutes();
	assert.equal(run.status, 0, run.stderr);
	assert.match(s.report(), /^No backup of the database in the last 30 hours/);
	// A check that cannot run (a limit that is not a number) never stops the reboot rule.
	const bad = server({ status: { 'last-backup': stampAgo(90) }, limit: 'soon' });
	assert.equal(bad.tenMinutes().status, 0);
	const script = readFileSync(join(BIN, 'reboot-check.sh'), 'utf8');
	assert.match(script, /\nbash "\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/backup-check\.sh" "\$RELEASE" \|\| true\n/);
	// It comes before the line that ends the run when no reboot waits.
	assert.ok(script.indexOf('backup-check.sh" "$RELEASE"') < script.indexOf('[[ -f "$FLAG" ]] || exit 0'));
});
