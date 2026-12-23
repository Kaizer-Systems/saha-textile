import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { CONSOLE_ENV_FILE, CONSOLE_KEY_NAMES, REFUSED, buildConsoleEnv, main, writeConsoleEnv } from './env.mjs';
import { CACHE_NOTE } from '../secrets/infisical.mjs';
import { SecretsError } from '../secrets/inventory.mjs';

const ROOT = join(import.meta.dirname, '../..');

/** A temporary root, so the test writes nowhere real. */
const tempRoot = () => mkdtempSync(join(tmpdir(), 'console-env-'));
const project = { name: 'saha-textile-local', environment: 'dev', projectId: 'test-project' };

test('lists the names the console API reads, and reports missing ones by name only', () => {
	const built = buildConsoleEnv(
		new Map([
			['CONSOLE_DO_READ_TOKEN', 'test-value-1'],
			['CONSOLE_CF_WRITE_TOKEN', ''],
			['CONSOLE_SENTRY_KEY', 'test-value-2'],
		]),
		{ source: 'test' },
	);
	assert.deepEqual(built.names, ['CONSOLE_DO_READ_TOKEN', 'CONSOLE_SENTRY_KEY']);
	assert.ok(built.missing.includes('CONSOLE_GITHUB_TOKEN'));
	assert.ok(!built.missing.includes('CONSOLE_CF_WRITE_TOKEN'));
	assert.deepEqual(built.optionalBlank, [
		'CONSOLE_CF_USER_TOKEN',
		'CONSOLE_CF_WRITE_TOKEN',
		'CONSOLE_DO_WRITE_TOKEN',
		'CONSOLE_FLEET_ACCESS_ID',
		'CONSOLE_FLEET_ACCESS_SECRET',
		'CONSOLE_FLEET_URL',
		'CONSOLE_OPS_TOKEN_DEV',
		'CONSOLE_OPS_TOKEN_LOCAL',
		'CONSOLE_OPS_TOKEN_PRODUCTION',
		'CONSOLE_OPS_TOKEN_STAGING',
		'GOOGLE_SEARCH_CONSOLE_KEY',
	]);
	assert.deepEqual(built.extra, ['CONSOLE_SENTRY_KEY']);
	assert.match(built.text, /^CONSOLE_DO_READ_TOKEN=test-value-1$/m);
	assert.doesNotMatch(built.text, /CONSOLE_CF_WRITE_TOKEN/);
	assert.match(built.text, /^# Release Console keys\. Written by pnpm console:env;/m);
	// Deploy tools writes the same file on the console's own server.
	assert.match(buildConsoleEnv(new Map(), { source: 'test', by: 'Deploy tools' }).text, /Written by Deploy tools;/);
});

test('reads the console’s own project, saha-textile-tools, unless told another', () => {
	const root = tempRoot();
	const done = writeConsoleEnv({
		root,
		read: () => new Map([['CONSOLE_GITHUB_TOKEN', 'test-value-7']]),
		readTools: () => new Map(),
	});
	assert.equal(done.ok, true);
	assert.match(done.lines[0], /from Infisical saha-textile-tools \(prod\), folder \/release-console: 1 names\./);
	assert.match(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /saha-textile-tools/);
});

test('by default reads /release-console and /tools of saha-textile-tools with the owner’s login', () => {
	const root = tempRoot();
	const asked = [];
	const done = writeConsoleEnv({
		root,
		notes: new Set([CACHE_NOTE]),
		exportImpl: (where) => {
			asked.push(`${where.projectId} ${where.environment} ${where.folder}`);
			return new Map(
				where.folder === 'tools'
					? []
					: [
							['CONSOLE_GITHUB_TOKEN', 'test-value-9'],
							['CONSOLE_SENTRY_KEY', 'test-value-10'],
						],
			);
		},
	});
	assert.equal(done.ok, true);
	assert.ok(done.lines.includes('  Also in the folder (linked by name on Connections): CONSOLE_SENTRY_KEY'));
	assert.ok(done.lines.includes(`  ${CACHE_NOTE}`));
	assert.deepEqual(asked, [
		'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod release-console',
		'099fe041-075f-4ea3-9e93-7e994fc5e4b3 prod tools',
	]);
});

test('an empty folder never replaces a key file that has keys', () => {
	const root = tempRoot();
	const read = () => new Map([['CONSOLE_GITHUB_TOKEN', 'test-value-8']]);
	writeConsoleEnv({ root, project, read, readTools: () => new Map() });
	const empty = writeConsoleEnv({
		root,
		project,
		read: () => new Map([['CONSOLE_GITHUB_TOKEN', ' ']]),
		readTools: () => new Map(),
	});
	assert.equal(empty.ok, true);
	assert.match(empty.lines[0], /is kept \(1 names\)/);
	assert.match(empty.lines[1], /saha-textile-local \(dev\), folder \/release-console holds no keys yet\./);
	assert.match(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /test-value-8/);
	// A first file may start empty (vendor screens then say Not connected).
	const fresh = tempRoot();
	assert.equal(writeConsoleEnv({ root: fresh, project, read: () => new Map(), readTools: () => new Map() }).ok, true);
	assert.match(readFileSync(join(fresh, CONSOLE_ENV_FILE), 'utf8'), /^# Release Console keys/);
	// A file of comments alone holds no keys, so an empty folder may replace it.
	const blank = tempRoot();
	mkdirSync(join(blank, 'docker/release-console/env'), { recursive: true });
	writeFileSync(join(blank, CONSOLE_ENV_FILE), '# No keys yet\n');
	assert.match(
		writeConsoleEnv({ root: blank, project, read: () => new Map(), readTools: () => new Map() }).lines[0],
		/^Wrote /,
	);
});

test('writes an owner-only file and prints no value', () => {
	const root = tempRoot();
	const { ok, lines } = writeConsoleEnv({
		root,
		project,
		read: () => new Map([['CONSOLE_DO_READ_TOKEN', 'test-value-3']]),
		readTools: () => new Map(),
	});
	assert.equal(ok, true);
	assert.equal(statSync(join(root, CONSOLE_ENV_FILE)).mode & 0o777, 0o600);
	assert.match(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /test-value-3/);
	assert.ok(!lines.join('\n').includes('test-value-3'));
});

test('adds the push key pair from /tools, and writes the rest when /tools cannot be read', () => {
	const root = tempRoot();
	const read = () => new Map([['CONSOLE_DO_READ_TOKEN', 'test-value-5']]);
	const pushed = writeConsoleEnv({
		root,
		project,
		read,
		readTools: () =>
			new Map([
				['CONSOLE_PUSH_PUBLIC_KEY', 'test-public'],
				['CONSOLE_PUSH_PRIVATE_KEY', 'test-private'],
				['CONSOLE_PUSH_SUBJECT', ''],
				['CONSOLE_TUNNEL_TOKEN', 'test-tunnel'],
				['CONSOLE_ORIGIN', 'https://console.example.test/'],
			]),
	});
	const text = readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8');
	assert.match(text, /^CONSOLE_PUSH_PRIVATE_KEY=test-private$/m);
	assert.doesNotMatch(text, /TUNNEL|PUSH_SUBJECT|CONSOLE_ORIGIN/);
	// The console's public address, as this Mac's console reads it (not a secret).
	assert.match(text, /^CONSOLE_PUBLIC_URL=https:\/\/console\.example\.test$/m);
	assert.ok(
		pushed.lines.some((l) =>
			l.includes('Public address from /tools CONSOLE_ORIGIN: written as CONSOLE_PUBLIC_URL'),
		),
	);
	assert.ok(
		pushed.lines.some((l) =>
			l.includes('Push key pair from /tools: CONSOLE_PUSH_PUBLIC_KEY, CONSOLE_PUSH_PRIVATE_KEY'),
		),
	);
	assert.ok(!pushed.lines.some((l) => l.includes('Also in the folder')));
	assert.ok(!pushed.lines.join('\n').includes('test-private'));
	const none = writeConsoleEnv({ root, project, read, readTools: () => new Map() });
	assert.ok(none.lines.some((l) => l.includes('not there yet (push stays off)')));
	assert.ok(none.lines.some((l) => l.includes('has no https CONSOLE_ORIGIN yet')));
	assert.doesNotMatch(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /PUBLIC_URL/);
	const refused = writeConsoleEnv({
		root,
		project,
		read,
		readTools: () => {
			throw new SecretsError('No folder /tools.');
		},
	});
	assert.equal(refused.ok, true);
	assert.ok(
		refused.lines.some((l) => l.includes('could not be read, so push stays off on this Mac. No folder /tools.')),
	);
	assert.match(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /test-value-5/);
});

test('keeps the last file when Infisical cannot be read, and fails when there is none', () => {
	const root = tempRoot();
	const refuse = () => {
		throw new SecretsError('Sign in with: infisical login.');
	};
	assert.equal(writeConsoleEnv({ root, project, read: refuse }).ok, false);
	mkdirSync(join(root, 'docker/release-console/env'), { recursive: true });
	writeFileSync(join(root, CONSOLE_ENV_FILE), 'CONSOLE_DO_READ_TOKEN=test-value-4\n');
	const kept = writeConsoleEnv({ root, project, read: refuse });
	assert.equal(kept.ok, true);
	assert.match(kept.lines[0], /is kept \(1 names\)/);
	assert.ok(!kept.lines.join('\n').includes('test-value-4'));
});

test('names a broken name list or a refused login, keeps the last file, and fails the run', () => {
	const root = tempRoot();
	mkdirSync(join(root, 'docker/release-console/env'), { recursive: true });
	writeFileSync(join(root, CONSOLE_ENV_FILE), 'CONSOLE_DO_READ_TOKEN=test-value-11\n');
	// Before 7 Dec's fix both read "Infisical could not be read" and ended 0, so console:up went on with a stale file.
	const broken = writeConsoleEnv({
		root,
		inventory: () => {
			throw new SecretsError('variable-names.json has no project for tools.');
		},
	});
	assert.equal(broken.ok, false);
	assert.match(
		broken.lines[0],
		/^The name list \(docker\/infisical\/variable-names\.json\) cannot be used, so the key file from .* is kept \(1 names\)\.$/,
	);
	assert.equal(broken.lines[1], '  variable-names.json has no project for tools.');
	const refused = writeConsoleEnv({
		root,
		project,
		read: () => {
			throw new SecretsError(
				'Infisical could not read /release-console (exit 1). Sign in with: infisical login. 403 Forbidden',
			);
		},
	});
	assert.equal(refused.ok, false);
	assert.match(
		refused.lines[0],
		/^Infisical refused your login for Infisical saha-textile-local \(dev\), folder \/release-console, so the key file/,
	);
	assert.match(readFileSync(join(root, CONSOLE_ENV_FILE), 'utf8'), /test-value-11/);
	// With no earlier file the cause is named too.
	const fresh = writeConsoleEnv({
		root: tempRoot(),
		inventory: () => {
			throw new SecretsError('broken');
		},
	});
	assert.deepEqual(fresh, {
		ok: false,
		lines: [
			'The name list (docker/infisical/variable-names.json) cannot be used, and there is no earlier key file. Nothing was written.',
			'  broken',
		],
	});
	assert.ok(REFUSED.test('Infisical hid the value of X'));
	assert.ok(!REFUSED.test('Infisical did not answer within 60 seconds.'));
});

test('the API reads every name this script writes', () => {
	const api = readFileSync(join(ROOT, 'apps/release-console-api/src/keys/console-key-names.ts'), 'utf8');
	for (const name of CONSOLE_KEY_NAMES) assert.match(api, new RegExp(`'${name}'`));
});

test('a read and change pair is complete when either key is filled', async () => {
	const { missingNames } = await import('./env.mjs');
	assert.ok(!missingNames(['CONSOLE_DO_WRITE_TOKEN']).includes('CONSOLE_DO_READ_TOKEN'));
	assert.ok(missingNames([]).includes('CONSOLE_DO_READ_TOKEN'));
	assert.ok(!missingNames([]).includes('CONSOLE_DO_WRITE_TOKEN'));
	assert.ok(!missingNames(['CONSOLE_CF_READ_TOKEN']).includes('CONSOLE_CF_READ_TOKEN'));
});

test('pnpm console:env prints its lines, and ends 1 when it could not do its job', () => {
	const said = [];
	const log = (line) => said.push(line);
	assert.equal(main({ write: () => ({ ok: true, lines: ['Wrote it.'] }), log }), 0);
	assert.equal(main({ write: () => ({ ok: false, lines: ['Refused.'] }), log }), 1);
	assert.equal(
		main({
			write: () => {
				throw new SecretsError('No name list.');
			},
			error: log,
		}),
		1,
	);
	assert.equal(
		main({
			write: () => {
				throw new RangeError('raw words that might hold a value');
			},
			error: log,
		}),
		1,
	);
	assert.deepEqual(said, ['Wrote it.', 'Refused.', 'No name list.', 'Unexpected failure (RangeError).']);
});

test('run as pnpm runs it, without the Infisical CLI it writes nothing and says why', () => {
	const file = join(ROOT, CONSOLE_ENV_FILE);
	const before = existsSync(file) ? statSync(file).mtimeMs : null;
	// No PATH: the Infisical CLI cannot be found, so nothing is read from Infisical and nothing is written.
	const run = spawnSync(process.execPath, [join(ROOT, 'scripts/release-console/env.mjs')], {
		encoding: 'utf8',
		env: { PATH: '' },
	});
	assert.match(run.stdout, /The Infisical CLI is not installed/);
	assert.match(run.stdout, before === null ? /Nothing was written/ : /is kept \(\d+ names\)/);
	assert.equal(existsSync(file) ? statSync(file).mtimeMs : null, before);
});
