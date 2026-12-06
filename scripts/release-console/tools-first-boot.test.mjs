import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FirstBootError } from './first-boot.mjs';
import { command, main, toolsFirstBoot } from './tools-first-boot.mjs';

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
		// Docker's and Cloudflare's apt sources in deb822 form, Docker's packages as its Ubuntu page lists them, no
		// MongoDB settings (no database here), and SSH's listeners applied at once through ssh.socket.
		assert.match(made.userData, /tee \/etc\/apt\/sources\.list\.d\/docker\.sources <<EOF\n {4}Types: deb\n/);
		assert.match(
			made.userData,
			/Suites: \$\(\. \/etc\/os-release && echo "\$\{UBUNTU_CODENAME:-\$VERSION_CODENAME\}"\)/,
		);
		assert.match(
			made.userData,
			/cloudflared\.sources <<EOF\n {4}Types: deb\n {4}URIs: https:\/\/pkg\.cloudflare\.com\/cloudflared\n/,
		);
		assert.doesNotMatch(made.userData, /docker\.list|cloudflared\.list|transparent_hugepage/);
		assert.match(made.userData, /containerd\.io docker-buildx-plugin docker-compose-plugin cloudflared/);
		// Docker waits for the console's volume, so the console never starts on an empty folder in its place.
		assert.match(
			made.userData,
			/docker\.service\.d\/60-saha-textile-console-volume\.conf\n(?: {4}.*\n)+ {6}RequiresMountsFor=\/mnt\/saha_textile_release_console_data\n/,
		);
		assert.match(made.userData, /mnt=\/mnt\/saha_textile_release_console_data\n/);
		assert.match(
			made.userData,
			/then systemctl stop ssh\.service && systemctl restart ssh\.socket; else systemctl restart ssh\.service; fi/,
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

/** A home with the admin's own key and the tools deploy key already made, so nothing runs ssh-keygen. */
function madeHome() {
	const home = mkdtempSync(join(tmpdir(), 'tools-first-boot-home-'));
	mkdirSync(join(home, '.ssh'));
	writeFileSync(join(home, '.ssh', 'id_ed25519.pub'), `${ADMIN}\n`);
	const keys = join(home, '.release-console', 'servers', 'saha-textile-tools');
	mkdirSync(keys, { recursive: true });
	writeFileSync(join(keys, 'deploy_key'), 'private (test)');
	writeFileSync(
		join(keys, 'deploy_key.pub'),
		'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDeployDeployDeployDeployDeployDeployDeploy deploy@test\n',
	);
	return home;
}

test("the admin's own key by default, a deploy key made once, and a missing hash or token named", async () => {
	const home = madeHome();
	try {
		const env = { TOOLS_ADMIN_PASSWORD_HASH: HASH, TOOLS_TUNNEL_TOKEN: TOKEN };
		const made = await toolsFirstBoot(env, { home });
		assert.match(made.userData, /- 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleOnly/);
		assert.match(made.deployPublicKey, /deploy@test$/);
		await assert.rejects(toolsFirstBoot({ TOOLS_TUNNEL_TOKEN: TOKEN }, { home }), /TOOLS_ADMIN_PASSWORD_HASH/);
		await assert.rejects(toolsFirstBoot({ TOOLS_ADMIN_PASSWORD_HASH: HASH }, { home }), /TOOLS_TUNNEL_TOKEN/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test('as a command: the file written and where the deploy key is, or why not, never another error’s words', async () => {
	const home = madeHome();
	try {
		const env = { TOOLS_ADMIN_PASSWORD_HASH: HASH, TOOLS_TUNNEL_TOKEN: TOKEN };
		/** @type {string[]} */
		const said = [];
		const io = { env, deps: { home }, stdout: (line) => said.push(line), stderr: (line) => said.push(line) };
		assert.equal(await command(['--out', join(home, 'user-data.yaml')], io), 0);
		assert.match(said[0], /^Wrote the tools server's first-boot file/);
		assert.equal(await command([], io), 1);
		assert.equal(said.at(-1), 'Use: pnpm console:first-boot -- --out <file>');
		assert.equal(await command(['--out', join(home, 'no', 'such', 'folder', 'x.yaml')], io), 1);
		assert.equal(said.at(-1), 'Unexpected failure (ENOENT).');
		const thrower = {
			...io,
			stdout: () => {
				throw new TypeError('a value that must not be printed');
			},
		};
		assert.equal(await command(['--out', join(home, 'again.yaml')], thrower), 1);
		assert.equal(said.at(-1), 'Unexpected failure (TypeError).');

		// The real command, in a home of its own: no ssh-keygen, no account touched.
		const run = spawnSync(
			process.execPath,
			[join(import.meta.dirname, 'tools-first-boot.mjs'), '--out', join(home, 'cli.yaml')],
			{ encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, ...env } },
		);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /saha-textile-tools\/deploy_key/);
		assert.ok(!run.stdout.includes(TOKEN));
		assert.equal(statSync(join(home, 'cli.yaml')).mode & 0o777, 0o600);
		const refused = spawnSync(process.execPath, [join(import.meta.dirname, 'tools-first-boot.mjs')], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, HOME: home },
		});
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /Use: pnpm console:first-boot -- --out <file>/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
