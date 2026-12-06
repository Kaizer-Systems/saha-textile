import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FirstBootError } from './first-boot.mjs';
import { prepareToolsFirstBoot } from './tools-server.mjs';

/** Made-up values only: no real key, token or password. */
const ADMIN = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleOnlyExampleOnlyExampleOnlyExample admin@example';
const TOKEN = 'eyJhIjoiZXhhbXBsZS1vbmx5LXRva2VuLWZvci10ZXN0cyJ9eyJhIjoiZXhhbXBsZSJ9';
const hash = async () => '$6$saltsalt$hashhashhash';
/** A stand-in for ssh-keygen: writes a made-up key pair where the real one would go. */
const keygen = async (_cmd, args) => {
	const file = args[args.indexOf('-f') + 1];
	writeFileSync(file, 'private (test)');
	writeFileSync(
		`${file}.pub`,
		'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDeployDeployDeployDeployDeployDeployDeploy deploy@test\n',
	);
	return { stdout: '' };
};

test('fills the tools server’s first-boot file with the key the console sent, the hashed password and the tunnel', async () => {
	const home = mkdtempSync(join(tmpdir(), 'tools-server-'));
	try {
		const made = await prepareToolsFirstBoot(
			{
				adminKey: ADMIN,
				password: 'example only words',
				tunnelToken: TOKEN,
				volume: 'saha-textile-release-console-data',
			},
			{ hash, home, exec: keygen },
		);
		assert.match(made.userData, /^#cloud-config/);
		assert.match(made.userData, /AAAAC3NzaC1lZDI1NTE5AAAAIExampleOnly/);
		assert.match(made.userData, /scsi-0DO_Volume_saha-textile-release-console-data/);
		assert.match(made.deployPublicKey, /^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDeploy/);
		assert.deepEqual(Object.keys(made), ['userData', 'deployPublicKey']);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test('hands the file maker exactly what it needs, and refuses an admin key that is not text', async () => {
	let seen;
	const first = async (env, deps) => {
		seen = { env, key: deps.read(env.TOOLS_ADMIN_SSH_KEY_FILE), other: deps.read('/any/other/file') };
		return { userData: '#cloud-config\n', deployPublicKey: 'ssh-ed25519 AAAA deploy', deployKeyFile: '/x' };
	};
	const read = (p) => `read ${p}`;
	assert.deepEqual(
		await prepareToolsFirstBoot(
			{ adminKey: ADMIN, password: 'x', tunnelToken: 7, volume: 7 },
			{ hash, first, read },
		),
		{
			userData: '#cloud-config\n',
			deployPublicKey: 'ssh-ed25519 AAAA deploy',
		},
	);
	assert.equal(seen.key, ADMIN);
	assert.equal(seen.other, 'read /any/other/file');
	assert.equal(seen.env.TOOLS_TUNNEL_TOKEN, '');
	assert.equal(seen.env.TOOLS_VOLUME_NAME, '');
	assert.equal(seen.env.TOOLS_ADMIN_PASSWORD_HASH, '$6$saltsalt$hashhashhash');
	await assert.rejects(prepareToolsFirstBoot({ adminKey: 5 }, { hash, first }), FirstBootError);
	// The real file reader, for any file other than the sent key.
	await assert.rejects(
		prepareToolsFirstBoot(
			{ adminKey: ADMIN, password: 'x' },
			{ hash, first: async (_env, deps) => deps.read('/no/such/file') },
		),
		/ENOENT/,
	);
});
