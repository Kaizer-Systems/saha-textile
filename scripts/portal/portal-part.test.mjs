import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { readPart } from '../deploy/layout/compose.mjs';
import { PARTS } from '../deploy/layout/parts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

/**
 * A compose file's service as its settings: each four-space key with its value and the lines under it, comments
 * left out (`key` → text).
 */
function settingsOf(text, service) {
	const lines = text.split('\n').filter((line) => !/^\s*#/.test(line));
	const start = lines.indexOf(`  ${service}:`);
	assert.ok(start >= 0, `no service ${service}`);
	/** @type {Record<string, string>} */
	const out = {};
	let key = '';
	for (const line of lines.slice(start + 1)) {
		if (line !== '' && !line.startsWith('    ')) break;
		const head = /^ {4}([<a-z_]+[a-z_]*):\s?(.*)$/.exec(line);
		if (head) {
			key = String(head[1]);
			out[key] = String(head[2]);
		} else if (line.trim()) out[key] += `\n${line.trim()}`;
	}
	return out;
}

const PART = read('docker/production/parts/portal.yaml');
const COMPOSE = read('docker/developer-portal/compose.yaml');

test('one portal part: the layout part and the portal’s own compose file give every service the same settings', () => {
	// What depends on where it runs is left out: the network, Compose's names, and the token file's place.
	const shared = {
		portal: ['volumes', 'read_only', 'tmpfs', 'cap_drop', 'mem_limit', 'cpus'],
		'portal-service': ['volumes', 'read_only', 'cap_drop', 'mem_limit', 'cpus'],
		'portal-tunnel': ['image', 'command', 'depends_on', 'secrets', 'read_only', 'cap_drop', 'mem_limit', 'cpus'],
	};
	for (const [service, keys] of Object.entries(shared)) {
		const part = settingsOf(PART, service);
		const own = settingsOf(COMPOSE, service);
		for (const key of keys) assert.equal(part[key], own[key], `${service}.${key} differs`);
		// The part takes restart, no-new-privileges and the local log driver from x-hardened; the file says them.
		assert.equal(part['<<'], '*hardened');
		assert.equal(own.restart, 'unless-stopped');
		assert.equal(own.security_opt, '\n- no-new-privileges:true');
		assert.match(own.logging, /^\ndriver: local/);
		assert.match(part.networks, /^\[private\]$/);
		assert.match(own.networks, /^\[portal\]$/);
	}
	assert.equal(settingsOf(PART, 'portal').image, '${PORTAL_IMAGE}');
	assert.match(settingsOf(COMPOSE, 'portal').image, /^\$\{PORTAL_IMAGE:\?/);
	assert.equal(settingsOf(PART, 'portal-service').image, '${PORTAL_ANSWERS_IMAGE}');
	assert.match(
		read('docker/production/parts/base.yaml'),
		/x-hardened: &hardened\n {2}restart: unless-stopped\n {2}security_opt:\n {4}- no-new-privileges:true\n {2}logging:\n {4}driver: local\n/,
	);
});

test('both keep the guides for admin staff on their own volume, read-only (brief B)', () => {
	assert.match(settingsOf(PART, 'portal').volumes, /^\n- portal_guides:\/srv\/guides:ro$/m);
	const volumes = readPart(PART).sections.find((section) => section.key === 'volumes');
	assert.deepEqual(volumes?.body, ['  portal_guides:', '  portal_answers:']);
	assert.match(COMPOSE, /\nvolumes:\n {2}portal_guides:\n {4}name: saha_textile_developer_portal_guides\n/);
	// The token: one file each, never in the image or an environment variable.
	assert.match(PART, /secrets:\n {2}portal-tunnel-token:\n {4}file: \.\/secrets\/portal-tunnel-token\n/);
	assert.match(COMPOSE, /secrets:\n {2}portal-tunnel-token:\n {4}file: \.\/env\/tunnel-token\n/);
});

test('the portal’s own program runs in both: one copy on purpose, its data on its volume, its settings in one file', () => {
	const own = settingsOf(COMPOSE, 'portal-service');
	assert.match(own.image, /^\$\{PORTAL_ANSWERS_IMAGE:\?/);
	assert.equal(own.env_file, '\n- path: ./env/answers.env\nrequired: false');
	assert.equal(own.volumes, '\n- portal_answers:/data');
	assert.equal(own.read_only, 'true');
	assert.equal(own.cap_drop, '\n- ALL');
	assert.equal(own.security_opt, '\n- no-new-privileges:true');
	assert.match(own.networks, /^\[portal\]$/);
	// On the tools server the folder sits on the console's DigitalOcean volume, made by receive-console.sh.
	assert.match(
		COMPOSE,
		/ {2}portal_answers:\n {4}name: saha_textile_developer_portal_answers\n {4}driver: local\n {4}driver_opts:\n {6}type: none\n {6}o: bind\n {6}device: \$\{PORTAL_ANSWERS_DATA_PATH:-\/mnt\/saha_textile_release_console_data\/portal-answers\}\n/,
	);
	assert.equal(settingsOf(PART, 'portal-service').env_file, './secrets/portal-service.env');
	assert.equal(PARTS.portal.copies.default, 1);
	// Without the tunnel on this Mac: no Cloudflare in front, so the program is told it is on this computer.
	const local = settingsOf(read('docker/developer-portal/local.compose.yaml'), 'portal-service');
	assert.equal(
		local.environment,
		"\nPORTAL_ANSWERS_ALLOW_LOCAL: '1'\nPORTAL_ACCESS_TEAM: ''\nPORTAL_ACCESS_AUD: ''\nPORTAL_LOGINS: ''",
	);
	assert.doesNotMatch(COMPOSE, /ALLOW_LOCAL/);
});
