import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { CONSOLE_ENV_FILE, CONSOLE_KEY_NAMES, buildConsoleEnv, writeConsoleEnv } from './env.mjs';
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
		'CONSOLE_OPS_TOKEN_DEV',
		'CONSOLE_OPS_TOKEN_LOCAL',
		'CONSOLE_OPS_TOKEN_PRODUCTION',
		'CONSOLE_OPS_TOKEN_STAGING',
		'GOOGLE_SEARCH_CONSOLE_KEY',
	]);
	assert.deepEqual(built.extra, ['CONSOLE_SENTRY_KEY']);
	assert.match(built.text, /^CONSOLE_DO_READ_TOKEN=test-value-1$/m);
	assert.doesNotMatch(built.text, /CONSOLE_CF_WRITE_TOKEN/);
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
