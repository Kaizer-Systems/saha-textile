import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';

const SCRIPT = join(ROOT, 'scripts/deploy/install-infisical.sh');
const text = readFileSync(SCRIPT, 'utf8');

/**
 * Runs the installer with a stand-in curl that serves `archive` from disk instead of GitHub.
 * @param {string} script  the installer's text
 * @param {string} archive
 */
function install(script, archive) {
	const dir = mkdtempSync(join(tmpdir(), 'install-infisical-'));
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	// Copies the archive to the file named after -o; never reaches the network.
	writeFileSync(join(bin, 'curl'), `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp '${archive}' "$2"\n`);
	chmodSync(join(bin, 'curl'), 0o755);
	writeFileSync(join(dir, 'install.sh'), script);
	const result = spawnSync('bash', [join(dir, 'install.sh')], {
		encoding: 'utf8',
		env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, RUNNER_TEMP: dir, GITHUB_PATH: join(dir, 'github-path') },
	});
	return { ...result, dir };
}

test('the Infisical CLI is pinned by version and by its archive’s SHA-256', () => {
	assert.match(text, /^VERSION=\d+\.\d+\.\d+$/m);
	assert.match(text, /^SHA256=[0-9a-f]{64}$/m);
	assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
});

test('an archive that is not the pinned one stops the job before anything is unpacked', () => {
	const dir = mkdtempSync(join(tmpdir(), 'install-infisical-archive-'));
	try {
		writeFileSync(join(dir, 'archive.tar.gz'), 'not the release archive');
		const run = install(text, join(dir, 'archive.tar.gz'));
		try {
			assert.equal(run.status, 1);
			assert.match(run.stderr, /FAILED: the Infisical CLI archive does not match its pinned checksum\./);
			assert.ok(!existsSync(join(run.dir, 'github-path')));
		} finally {
			rmSync(run.dir, { recursive: true, force: true });
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the pinned archive is unpacked, its CLI answers, and its folder joins the job’s PATH', () => {
	const dir = mkdtempSync(join(tmpdir(), 'install-infisical-archive-'));
	try {
		writeFileSync(join(dir, 'infisical'), '#!/bin/sh\necho "infisical version test"\n', { mode: 0o755 });
		assert.equal(spawnSync('tar', ['-czf', join(dir, 'archive.tar.gz'), '-C', dir, 'infisical']).status, 0);
		const sha = createHash('sha256')
			.update(readFileSync(join(dir, 'archive.tar.gz')))
			.digest('hex');
		const run = install(text.replace(/^SHA256=.*$/m, `SHA256=${sha}`), join(dir, 'archive.tar.gz'));
		try {
			assert.equal(run.status, 0, run.stderr);
			assert.match(run.stdout, /^Infisical CLI \d+\.\d+\.\d+ installed and checked\.$/m);
			assert.equal(readFileSync(join(run.dir, 'github-path'), 'utf8'), `${join(run.dir, 'infisical-cli')}\n`);
			assert.ok(existsSync(join(run.dir, 'infisical-cli', 'infisical')));
		} finally {
			rmSync(run.dir, { recursive: true, force: true });
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
