import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FirstBootError } from './first-boot.mjs';
import { hostKey, layoutServerFirstBoot, layoutServerKeys, layoutSshHost } from './layout-keys.mjs';
import { createRunner } from './runner.mjs';
import { ServerError } from '../server/servers.mjs';
import { withHostKey } from '../server/layout-first-boot.mjs';
import { ROOT } from '../secrets/inventory.mjs';

/** A layout server's own keys and first boot (the lead's 7 Dec follow-up h), with ssh-keygen and Infisical stood in. */

const PRIVATE = [
	'-----BEGIN OPENSSH PRIVATE KEY-----',
	'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
	'QyNTUxOQAAACBleGFtcGxlLW9ubHktZXhhbXBsZS1vbmx5LWV4YW1wbGUtb25seQAAAJg=',
	'-----END OPENSSH PRIVATE KEY-----',
	'',
].join('\n');
const ADMIN = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleOnlyExampleOnlyExampleOnlyExample admin@example';
const TOKEN = 'eyJhIjoiZXhhbXBsZS1vbmx5LXRva2VuLWZvci10ZXN0cyJ9eyJhIjoiZXhhbXBsZSJ9';
const GROUPED = readFileSync(join(ROOT, 'docker/production/layouts/examples/grouped.yaml'), 'utf8');

/** A stand-in for ssh-keygen: an OpenSSH-shaped private half and a made-up public half, named after the file. */
function keygen() {
	const made = [];
	const exec = async (_cmd, args) => {
		const file = args[args.indexOf('-f') + 1];
		made.push(file.split('/').pop());
		writeFileSync(file, PRIVATE);
		writeFileSync(
			`${file}.pub`,
			`ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${file.endsWith('host_key') ? 'Host' : 'Kind'}ExampleOnlyExampleOnlyExampleOnly ${args[args.indexOf('-C') + 1]}\n`,
		);
		return { stdout: '' };
	};
	return { exec, made };
}

test('a layout server’s SSH name goes through its own tunnel', () => {
	assert.equal(layoutSshHost('production', 'db-3', 'sahatextile.com'), 'ssh-production-db-3.sahatextile.com');
});

test('its deploy and host keys are made once, and three of its four names saved; no private half comes back', async () => {
	const home = mkdtempSync(join(tmpdir(), 'rc-layout-keys-'));
	const { exec, made } = keygen();
	const saves = [];
	const save = async (body) => {
		saves.push(body);
		return { folder: `/servers/${body.server}`, saved: Object.keys(body.names) };
	};
	const input = { project: 'saha-textile', environment: 'production', server: 'db-3', zone: 'sahatextile.com' };
	const out = await layoutServerKeys(input, { home, exec, save });
	await layoutServerKeys(input, { home, exec, save });
	assert.deepEqual(made, ['deploy_key', 'host_key']);
	assert.ok(existsSync(join(home, '.release-console/servers/saha-textile-production-db-3/host_key')));
	assert.deepEqual(saves[0], {
		environment: 'production',
		server: 'db-3',
		names: {
			SSH_HOST: 'ssh-production-db-3.sahatextile.com',
			SSH_KNOWN_HOSTS:
				'ssh-production-db-3.sahatextile.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostExampleOnlyExampleOnlyExampleOnly',
			DEPLOY_SSH_KEY: PRIVATE,
		},
	});
	assert.deepEqual(out.saved, ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'DEPLOY_SSH_KEY']);
	assert.equal(out.folder, '/servers/db-3');
	assert.match(out.deployPublicKey, /^ssh-ed25519 \S+ deploy@saha-textile-production-db-3$/);
	assert.match(out.hostPublicKey, /^ssh-ed25519 \S+ host@saha-textile-production-db-3$/);
	assert.ok(!JSON.stringify(out).includes('PRIVATE KEY'));
	// Refusals name what is wrong, before anything is made.
	for (const [bad, words] of [
		[{ ...input, environment: 'tools' }, /^Name the environment/],
		[{ ...input, server: 'DB 3' }, /not a server of a layout/],
		[{ ...input, project: '../x' }, /not a project and environment/],
		[{ ...input, zone: 'no zone' }, /Cloudflare zone/],
		[{ ...input, zone: undefined }, /Cloudflare zone/],
	])
		await assert.rejects(
			layoutServerKeys(bad, { home, exec, save }),
			(e) => e instanceof FirstBootError && words.test(e.message),
		);
	await assert.rejects(layoutServerKeys(undefined, { home, exec, save }), FirstBootError);
	assert.equal((await hostKey('saha-textile', 'production-db-3', { home, exec })).privateKey, PRIVATE);
});

test('its first boot runs the layout’s parts for it, with its own keys and its host key set in advance', async () => {
	const home = mkdtempSync(join(tmpdir(), 'rc-layout-first-boot-'));
	const { exec } = keygen();
	const hash = async () => '$6$salt$hash';
	const input = {
		project: 'saha-textile',
		environment: 'production',
		server: 'db-1',
		layout: GROUPED,
		adminKey: ADMIN,
		password: 'example only words',
		tunnelToken: TOKEN,
	};
	const out = await layoutServerFirstBoot(input, { home, exec, hash });
	assert.ok(out.parts.includes('mongo'));
	assert.match(
		out.userData,
		/^ssh_deletekeys: true\nssh_genkeytypes: \[\]\nssh_keys:\n {2}ed25519_private: \|\n {4}-----BEGIN OPENSSH PRIVATE KEY-----\n/m,
	);
	assert.match(out.userData, /^ {2}ed25519_public: 'ssh-ed25519 \S+ host@saha-textile-production-db-1'$/m);
	assert.ok(
		out.userData.includes(`command="sudo -n /opt/saha-textile/bin/receive-release.sh" ${out.deployPublicKey}`),
	);
	assert.ok(!/@@[A-Z0-9_]+@@/.test(out.userData));
	// Its own admin user too.
	const named = await layoutServerFirstBoot({ ...input, adminUser: 'owner' }, { home, exec, hash });
	assert.ok(named.userData.includes("- name: 'owner'"));
	for (const [bad, words] of [
		[{ ...input, adminUser: 'Owner!' }, /not a user name/],
		[{ ...input, adminKey: 'nope' }, /not an SSH public key/],
		[{ ...input, adminKey: 7 }, /not an SSH public key/],
		[{ ...input, tunnelToken: 'short' }, /tunnel token/],
		[{ ...input, tunnelToken: undefined }, /tunnel token/],
		[{ ...input, layout: ' ' }, /layout file’s text/],
		[{ ...input, layout: 7 }, /layout file’s text/],
		[{ ...input, layout: 'x'.repeat(64 * 1024 + 1) }, /layout file’s text/],
		// The layout's own words: a server it does not have.
		[{ ...input, server: 'db-9' }, /^Name one of the layout's servers/],
	])
		await assert.rejects(
			layoutServerFirstBoot(bad, { home, exec, hash }),
			(e) => e instanceof FirstBootError && words.test(e.message),
		);
	await assert.rejects(
		layoutServerFirstBoot(input, { home, exec, hash: async () => Promise.reject(new RangeError('odd')) }),
		RangeError,
	);
	await assert.rejects(layoutServerFirstBoot(input, { root: '/nowhere', home, exec, hash }), { code: 'ENOENT' });
	// A checkout without the template: not the request's mistake, so its own error goes on.
	const bare = mkdtempSync(join(tmpdir(), 'rc-layout-root-'));
	mkdirSync(join(bare, 'docker/production/bin'), { recursive: true });
	writeFileSync(join(bare, 'docker/production/bin/receive-release.sh'), '#!/bin/sh\n');
	writeFileSync(join(bare, 'docker/production/bin/observe.sh'), '#!/bin/sh\n');
	await assert.rejects(layoutServerFirstBoot(input, { root: bare, home, exec, hash }), { code: 'ENOENT' });
});

test('the host key goes in once, as an ed25519 pair, and keeps the file under 64 KB', () => {
	const file = '#cloud-config\nssh_pwauth: false\nusers: []\n';
	const pub = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostExampleOnlyExampleOnlyExampleOnly host@x';
	assert.equal(
		withHostKey(file, { privateKey: PRIVATE, publicKey: `${pub}\n` })
			.split('\n')
			.slice(0, 7)
			.join('\n'),
		"#cloud-config\nssh_pwauth: false\n# The server's own SSH host key, made on the owner's Mac (scripts/release-console/layout-keys.mjs), so the\n# deploy's known_hosts line is right from the first boot.\nssh_deletekeys: true\nssh_genkeytypes: []\nssh_keys:",
	);
	assert.throws(() => withHostKey(file, { privateKey: 'nope', publicKey: pub }), ServerError);
	assert.throws(() => withHostKey(file, { privateKey: PRIVATE, publicKey: 'ssh-rsa AAAA x' }), ServerError);
	assert.throws(
		() => withHostKey('#cloud-config\n', { privateKey: PRIVATE, publicKey: pub }),
		/no single ssh_pwauth/,
	);
	assert.throws(
		() => withHostKey(`${file}${'#'.repeat(64 * 1024)}\n`, { privateKey: PRIVATE, publicKey: pub }),
		/over 64 KB/,
	);
});

test('the Mac helper’s routes refuse a request that is not a layout server’s, and a body too long', async () => {
	const token = 'layout-keys-test-token';
	const server = createRunner(token).listen(0, '127.0.0.1');
	await new Promise((resolve) => server.once('listening', resolve));
	const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
	const post = (path, body) =>
		fetch(`http://127.0.0.1:${port}${path}`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body,
		});
	try {
		const keys = await post('/layout/server-keys', JSON.stringify({ environment: 'nowhere' }));
		assert.equal(keys.status, 400);
		assert.match((await keys.json()).message, /^Name the environment/);
		const boot = await post('/layout/first-boot', '');
		assert.equal(boot.status, 400);
		assert.equal((await post('/layout/first-boot', 'x'.repeat(128 * 1024 + 1))).status, 413);
	} finally {
		server.close();
	}
});
