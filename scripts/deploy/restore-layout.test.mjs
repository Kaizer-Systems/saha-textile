/**
 * bin/restore.sh on every kind of server that runs the database: one server with everything, a layout's data-only
 * server (no API copy, its database's name in secrets/data.env), and a member of a database of several members. Docker
 * is a stand-in that plays the tools container, the database's container and an API copy, and keeps every call.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const A = 'db-1.mongo.production.internal:27017';
const B = 'db-2.mongo.production.internal:27018';

/**
 * docker: the release's services, the tools container (it hands out the backup's archive for the stamp it is asked
 * for, and keeps what it was given on standard input), the database's container (it keeps what it was sent, with the
 * database's name and the members it was given), and an API copy (it keeps the command it ran).
 */
const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.STAND_IN;
const args = process.argv.slice(2);
const services = JSON.parse(fs.readFileSync(path.join(dir, 'services.json'), 'utf8'));
const log = (name, line) => fs.appendFileSync(path.join(dir, name + '.log'), line + '\\n');
const input = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
if (args[0] === 'exec') {
	// docker exec -i <container> <command…>: the API copy's own command.
	log('api', args.slice(2).join(' '));
	process.exit(0);
}
const tail = args.slice(args.indexOf('--file') + 2);
if (tail[0] === 'config') { console.log(services.join('\\n')); process.exit(0); }
if (tail[0] === 'ps') { if (services.includes(tail.at(-1))) console.log(tail.at(-1) + '-1'); process.exit(0); }
if (tail.includes('run')) {
	// The tools container: the identity arrives on standard input, the stamp is the script's argument.
	log('tools', 'identity=' + input().trim() + ' stamp=' + tail.at(-1));
	process.stdout.write('ARCHIVE-OF-' + tail.at(-1));
	process.exit(0);
}
if (tail[0] === 'exec') {
	const given = tail.filter((arg) => arg.startsWith('DATABASE=') || arg.startsWith('MEMBERS=')).join(' ');
	log('mongo', given + ' <- ' + input());
	process.exit(0);
}
process.exit(0);
`;

/** A server running these services, with these settings files, and the database's members (none: one member). */
function server({ services, api = null, data = null, members = [] }) {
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
	writeFileSync(join(dir, 'services.json'), JSON.stringify(services));
	writeFileSync(join(bin, 'docker'), DOCKER);
	chmodSync(join(bin, 'docker'), 0o755);
	const identity = join(dir, 'identity.txt');
	writeFileSync(identity, 'IDENTITY-FOR-TESTS-ONLY\n');
	const run = (args, confirm = 'yes') =>
		spawnSync('bash', [join(release, 'bin', 'restore.sh'), ...args], {
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH}`,
				SAHA_TEXTILE_ROOT: root,
				STAND_IN: dir,
				CONFIRM_REPLACE_DATA: confirm,
			},
		});
	const lines = (name) =>
		existsSync(join(dir, `${name}.log`))
			? readFileSync(join(dir, `${name}.log`), 'utf8')
					.split('\n')
					.slice(0, -1)
			: [];
	return {
		identity,
		restore: (stamp = '2026-12-01T21-00-04Z', confirm = 'yes') => run([stamp, identity], confirm),
		search: () => run(['search']),
		state: () => ({ tools: lines('tools'), mongo: lines('mongo'), api: lines('api') }),
	};
}

const STAMP = '2026-12-01T21-00-04Z';
/** What one running API copy is asked to do (the stand-in names a service's first copy `<service>-1`). */
const REBUILD = 'api-1 node dist/rebuild-search-index.js';

test('one server with everything: the database by the API’s own name for it, then the search index', () => {
	const s = server({ services: ['mongo', 'redis', 'api', 'ops'], api: 'PORT=4000\nMONGODB_DB_NAME=shop\n' });
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, 'Restoring MongoDB\nRebuilding the search index\nRestore finished\n');
	assert.deepEqual(s.state(), {
		tools: [`identity=IDENTITY-FOR-TESTS-ONLY stamp=${STAMP}`],
		// One member: no members are named, so the restore goes to this member's own port.
		mongo: [`DATABASE=shop MEMBERS= <- ARCHIVE-OF-${STAMP}`],
		api: [REBUILD],
	});
});

test('a layout’s data-only server: the name from secrets/data.env, the database restored, and where to rebuild search', () => {
	const s = server({ services: ['mongo', 'ops'], data: 'MONGODB_DB_NAME=shop_data\nMONGODB_USERNAME=app\n' });
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		run.stdout,
		[
			'Restoring MongoDB',
			'Restore finished: the database is back.',
			'This server runs no API copy, so the search index still shows the products as they were before.',
			'Rebuild it on a server that runs the API: sudo /opt/saha-textile/current/bin/restore.sh search',
			'',
		].join('\n'),
	);
	const state = s.state();
	assert.deepEqual(state.mongo, [`DATABASE=shop_data MEMBERS= <- ARCHIVE-OF-${STAMP}`]);
	// No API copy here: nothing was asked of one.
	assert.deepEqual(state.api, []);
});

test('a member of a database of several members: restored through the set, so the write reaches its primary', () => {
	const s = server({ services: ['mongo', 'ops'], data: 'MONGODB_DB_NAME=shop\n', members: [A, B] });
	const run = s.restore();
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(s.state().mongo, [`DATABASE=shop MEMBERS=${A},${B} <- ARCHIVE-OF-${STAMP}`]);
	// What the database's container does with them, as the script says it: the set by its members, else its own port.
	const script = readFileSync(join(BIN, 'restore.sh'), 'utf8');
	assert.match(script, /if \[ -n "\$MEMBERS" \]; then where="--host=rs0\/\$MEMBERS"\n\t\telse where="--port=/);
	assert.match(script, /mongorestore --quiet \$where [^\n]*\\\n[^\n]*--drop --nsInclude "\$DATABASE\.\*"/);
});

test('the API’s settings win where a server has both files', () => {
	const s = server({
		services: ['mongo', 'api', 'ops'],
		api: 'MONGODB_DB_NAME=from_api\n',
		data: 'MONGODB_DB_NAME=from_data\n',
	});
	assert.equal(s.restore().status, 0);
	assert.match(s.state().mongo[0], /^DATABASE=from_api /);
});

test('search only: on a server that runs the API it rebuilds the index and touches no data; elsewhere it says where', () => {
	const app = server({ services: ['api', 'ops'], api: 'MONGODB_DB_NAME=shop\n' });
	// No confirmation is asked: the index is rebuilt from the database and replaces no data.
	const rebuilt = app.search();
	assert.equal(rebuilt.status, 0, rebuilt.stderr);
	assert.equal(rebuilt.stdout, 'Rebuilding the search index\nSearch index rebuilt\n');
	assert.deepEqual(app.state(), { tools: [], mongo: [], api: [REBUILD] });
	const data = server({ services: ['mongo', 'ops'], data: 'MONGODB_DB_NAME=shop\n' });
	const refused = data.search();
	assert.equal(refused.status, 1);
	assert.match(
		refused.stderr,
		/^FAILED: This server runs no API copy: run restore\.sh search on a server that does\.\n$/,
	);
	assert.deepEqual(data.state(), { tools: [], mongo: [], api: [] });
});

test('refused before anything is read or replaced: no confirmation, no identity, no database here, no name for it', () => {
	const nothing = { tools: [], mongo: [], api: [] };
	const full = server({ services: ['mongo', 'api', 'ops'], api: 'MONGODB_DB_NAME=shop\n' });
	const unconfirmed = full.restore(STAMP, '');
	assert.equal(unconfirmed.status, 1);
	assert.match(unconfirmed.stderr, /Set CONFIRM_REPLACE_DATA=yes: this replaces the database\./);
	writeFileSync(full.identity, '');
	assert.match(full.restore().stderr, /The identity file is missing\./);
	assert.deepEqual(full.state(), nothing);

	const app = server({ services: ['api', 'worker', 'ops'], api: 'MONGODB_DB_NAME=shop\n' });
	const noDatabase = app.restore();
	assert.equal(noDatabase.status, 1);
	assert.match(noDatabase.stderr, /This server runs no database: run the restore on a server that runs MongoDB\./);
	assert.deepEqual(app.state(), nothing);

	const noFiles = server({ services: ['mongo', 'ops'] });
	const unnamed = noFiles.restore();
	assert.equal(unnamed.status, 1);
	assert.match(unnamed.stderr, /neither secrets\/api\.env nor secrets\/data\.env/);
	assert.deepEqual(noFiles.state(), nothing);

	// A file with no name in it: the restore's filter would otherwise match every database in the archive.
	const blank = server({ services: ['mongo', 'ops'], data: 'MONGODB_USERNAME=app\n' });
	const blankName = blank.restore();
	assert.equal(blankName.status, 1);
	assert.match(blankName.stderr, /MONGODB_DB_NAME is not set in secrets\/data\.env/);
	assert.deepEqual(blank.state(), nothing);
});
