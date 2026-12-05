import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FirstBootError } from './first-boot.mjs';
import { main, toolsFirstBoot } from './tools-first-boot.mjs';

const ADMIN = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleOnlyExampleOnlyExampleOnlyExample admin@example';
const TOKEN = 'eyJhIjoiZXhhbXBsZS1vbmx5LXRva2VuLWZvci10ZXN0cyJ9eyJhIjoiZXhhbXBsZSJ9';
const HASH = '$6$saltsalt$hashhashhash';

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

function setUp() {
	const home = mkdtempSync(join(tmpdir(), 'tools-first-boot-'));
	writeFileSync(join(home, 'admin.pub'), `${ADMIN}\n`);
	const env = {
		TOOLS_ADMIN_SSH_KEY_FILE: join(home, 'admin.pub'),
		TOOLS_ADMIN_PASSWORD_HASH: HASH,
		TOOLS_TUNNEL_TOKEN: TOKEN,
	};
	return { home, env, clean: () => rmSync(home, { recursive: true, force: true }) };
}

test('fills every marker: the admin, the deploy key, the SSH tunnel, the volume and the receive script', async () => {
	const s = setUp();
	try {
		const made = await toolsFirstBoot(s.env, { home: s.home, exec: keygen });
		assert.doesNotMatch(made.userData, /@@[A-Z0-9_]+@@/);
		assert.match(made.userData, /^#cloud-config/);
		assert.match(made.userData, /scsi-0DO_Volume_saha-textile-release-console-data/);
		assert.match(
			made.userData,
			/command="sudo -n \/opt\/saha-textile-release-console\/bin\/receive-console\.sh" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDeploy/,
		);
		assert.match(made.userData, /- name: 'saha-textile-admin'/);
		const script =
			/receive-console\.sh\n\s+permissions: '0755'\n\s+owner: root:root\n\s+encoding: b64\n\s+content: '([^']+)'/.exec(
				made.userData,
			);
		assert.match(
			Buffer.from(String(script?.[1]), 'base64').toString(),
			/tools server's deploy user's only command/,
		);
		assert.equal(
			made.deployKeyFile,
			join(s.home, '.release-console', 'servers', 'saha-textile-tools', 'deploy_key'),
		);
		const named = await toolsFirstBoot(
			{ ...s.env, TOOLS_ADMIN_USER: 'owner', TOOLS_VOLUME_NAME: 'console-data-2' },
			{ home: s.home, exec: keygen },
		);
		assert.match(named.userData, /- name: 'owner'/);
		assert.match(named.userData, /scsi-0DO_Volume_console-data-2/);
	} finally {
		s.clean();
	}
});

test('refuses a value of the wrong shape, naming it, never printing it', async () => {
	const s = setUp();
	const refused = (env, words) =>
		assert.rejects(toolsFirstBoot({ ...s.env, ...env }, { home: s.home, exec: keygen }), words);
	try {
		await refused({ TOOLS_ADMIN_USER: 'Root!' }, /TOOLS_ADMIN_USER/);
		writeFileSync(join(s.home, 'bad.pub'), 'not a key');
		await refused({ TOOLS_ADMIN_SSH_KEY_FILE: join(s.home, 'bad.pub') }, /not one public SSH key/);
		await refused({ TOOLS_ADMIN_PASSWORD_HASH: 'plain' }, /TOOLS_ADMIN_PASSWORD_HASH/);
		await refused({ TOOLS_TUNNEL_TOKEN: 'short' }, /TOOLS_TUNNEL_TOKEN/);
		await refused({ TOOLS_VOLUME_NAME: 'Bad Volume' }, /TOOLS_VOLUME_NAME/);
		// A template with a marker nobody fills stops it.
		const root = mkdtempSync(join(tmpdir(), 'tools-first-boot-root-'));
		try {
			const read = (p) => (p.endsWith('first-boot.yaml') ? 'x: @@SOMETHING_ELSE@@' : readFileSync(p, 'utf8'));
			await assert.rejects(toolsFirstBoot(s.env, { home: s.home, exec: keygen, read }), FirstBootError);
			const huge = (p) => (p.endsWith('first-boot.yaml') ? 'x'.repeat(70 * 1024) : readFileSync(p, 'utf8'));
			await assert.rejects(toolsFirstBoot(s.env, { home: s.home, exec: keygen, read: huge }), /over 64 KB/);
			const broken = (p) => {
				if (p.endsWith('first-boot.yaml')) throw new Error('unreadable');
				return readFileSync(p, 'utf8');
			};
			await assert.rejects(toolsFirstBoot(s.env, { home: s.home, exec: keygen, read: broken }), /unreadable/);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	} finally {
		s.clean();
	}
});

test('writes the file 0600 and says where the deploy key is', async () => {
	const s = setUp();
	try {
		const out = join(s.home, 'user-data.yaml');
		const lines = await main(['--out', out], s.env, { home: s.home, exec: keygen });
		assert.equal(statSync(out).mode & 0o777, 0o600);
		assert.match(lines[1], /saha-textile-tools\/deploy_key/);
		assert.ok(lines.every((l) => !l.includes(TOKEN)));
		await assert.rejects(main([], s.env), /--out <file>/);
	} finally {
		s.clean();
	}
});
