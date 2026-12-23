import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
	CLOUDFLARE_RANGES,
	cloudflareRanges,
	createServer,
	describePlan,
	destroyServer,
	FIRST_BOOT_PARTS,
	fillMarkers,
	firewallRules,
	firstBootValues,
	renderFirstBoot,
	ROOT,
	serverOf,
	ServerError,
	shapeFirstBoot,
	SINGLE_SERVER_PARTS,
} from './servers.mjs';

const template = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyNotReal owner@laptop';
const RANGES = [
	'173.245.48.0/20',
	'103.21.244.0/22',
	'103.22.200.0/22',
	'103.31.4.0/22',
	'141.101.64.0/18',
	'2400:cb00::/32',
];
const values = {
	ADMIN_USER: 'saha-textile-admin',
	ADMIN_SSH_KEY: KEY,
	DEPLOY_SSH_KEY: KEY.replace('owner@laptop', 'deploy'),
	ADMIN_PASSWORD_HASH: '$6$saltsalt$notarealhashnotarealhash',
	TUNNEL_TOKEN: 'test-tunnel-token-not-real-0123456789abcdefghijklmnop',
	RECEIVE_RELEASE_B64: Buffer.from('#!/bin/sh\n').toString('base64'),
	OBSERVER_SSH_KEY: KEY.replace('owner@laptop', 'observer'),
	OBSERVE_B64: Buffer.from('#!/bin/sh\n').toString('base64'),
};

/** A stand-in for doctl that records each call and answers from `answers` by its first two words. */
function doctl(answers = {}) {
	const calls = [];
	const exec = async (cmd, args) => {
		calls.push([cmd, ...args].join(' '));
		const key = args.slice(0, 3).join(' ');
		return { stdout: answers[key] ?? '[]' };
	};
	return { calls, exec };
}

test('one server per environment, production never removable', () => {
	assert.equal(serverOf('staging').name, 'saha-textile-staging');
	assert.equal(serverOf('production').size, 's-2vcpu-4gb', 'created with the 80 GB disk (SC1)');
	assert.equal(serverOf('production').runsAt, 's-4vcpu-8gb');
	assert.equal(serverOf('production').removable, false);
	assert.throws(() => serverOf('qa'), /No server is planned for qa/);
});

test('the first-boot file is filled in full, and odd values are refused', () => {
	const out = renderFirstBoot(template, values);
	assert.ok(!out.includes('@@'), 'every marker is filled');
	assert.match(out, /^#cloud-config/);
	assert.match(out, /command="sudo -n \/opt\/saha-textile\/bin\/receive-release.sh" ssh-ed25519/);
	assert.throws(() => renderFirstBoot(template, { ...values, TUNNEL_TOKEN: "a'b" }), /line break or a quote/);
	assert.throws(() => renderFirstBoot(template, { ...values, ADMIN_USER: 'x\ny' }), /line break or a quote/);
	const { TUNNEL_TOKEN: _left, ...missing } = values;
	assert.throws(() => renderFirstBoot(template, missing), /TUNNEL_TOKEN unfilled/);
});

test('first-boot values come from the terminal, checked and never echoed', () => {
	const read = (path) => (path.endsWith('.sh') ? '#!/bin/sh\n' : `${KEY}\n`);
	const env = {
		SERVER_ADMIN_SSH_KEY_FILE: '/k/admin.pub',
		SERVER_DEPLOY_SSH_KEY_FILE: '/k/deploy.pub',
		SERVER_OBSERVER_SSH_KEY_FILE: '/k/observer.pub',
		SERVER_ADMIN_PASSWORD_HASH: values.ADMIN_PASSWORD_HASH,
		SERVER_TUNNEL_TOKEN: values.TUNNEL_TOKEN,
	};
	const got = firstBootValues(env, read);
	assert.equal(got.ADMIN_USER, 'saha-textile-admin');
	assert.equal(Buffer.from(got.RECEIVE_RELEASE_B64, 'base64').toString(), '#!/bin/sh\n');
	assert.equal(Buffer.from(got.OBSERVE_B64, 'base64').toString(), '#!/bin/sh\n');
	assert.ok(got.OBSERVER_SSH_KEY.startsWith('ssh-'));
	assert.throws(
		() =>
			firstBootValues({ ...env, SERVER_OBSERVER_SSH_KEY_FILE: '' }, (path) =>
				path === '' ? 'not a key' : read(path),
			),
		/SERVER_OBSERVER_SSH_KEY_FILE/,
	);
	assert.throws(() => firstBootValues({ ...env, SERVER_ADMIN_PASSWORD_HASH: 'plain' }, read), /SHA-512 crypt/);
	assert.throws(() => firstBootValues({ ...env, SERVER_TUNNEL_TOKEN: '' }, read), /SERVER_TUNNEL_TOKEN/);
	assert.throws(() => firstBootValues(env, () => 'not a key'), /not one public SSH key/);
	try {
		firstBootValues({ ...env, SERVER_ADMIN_PASSWORD_HASH: 'plain' }, read);
	} catch (error) {
		assert.ok(!String(error.message).includes(values.TUNNEL_TOKEN));
	}
});

test('the firewall lets in 443 from Cloudflare only', () => {
	const rules = firewallRules([...RANGES, 'junk', '']);
	assert.equal(rules.count, RANGES.length);
	assert.match(rules.inbound, /^protocol:tcp,ports:443,address:173\.245\.48\.0\/20/);
	assert.ok(!rules.inbound.includes('ports:22'));
	assert.throws(() => firewallRules(['junk']), /could not be read/);
});

test('the plan touches nothing and holds no value', () => {
	const text = describePlan('staging').join('\n');
	assert.match(text, /saha-textile-staging/);
	assert.match(text, /443 from Cloudflare/);
	assert.ok(!text.includes(values.TUNNEL_TOKEN));
	assert.ok(!text.includes('resize'), 'only production is resized');
});

test('production is created small, and the plan says how to resize it without growing its disk', () => {
	const text = describePlan('production').join('\n');
	assert.match(text, /droplet saha-textile-production, s-2vcpu-4gb/);
	assert.match(text, /resize it to s-4vcpu-8gb, CPU and RAM only/);
	assert.match(text, /doctl compute droplet-action resize <id> --size s-4vcpu-8gb --wait/);
	assert.ok(!text.includes('--resize-disk '), 'the disk is never grown');
});

test('create sets up the droplet and its firewall, and refuses an existing droplet', async () => {
	const { calls, exec } = doctl({
		'compute ssh-key list': JSON.stringify([{ public_key: KEY, fingerprint: 'aa:bb' }]),
	});
	await createServer('staging', { values, ranges: RANGES, exec, template });
	const create = calls.find((c) => c.includes('droplet create'));
	assert.match(create, /saha-textile-staging --region blr1 --size s-2vcpu-4gb/);
	assert.match(create, /--ssh-keys aa:bb/);
	assert.match(create, /--enable-monitoring/);
	assert.ok(
		!calls.join('\n').includes(values.TUNNEL_TOKEN),
		'the token goes in the user-data file, never an argument',
	);
	assert.ok(calls.some((c) => c.includes('firewall create --name saha-textile-staging')));
	const busy = doctl({ 'compute droplet list': JSON.stringify([{ id: 1 }]) });
	await assert.rejects(
		createServer('staging', { values, ranges: RANGES, exec: busy.exec, template }),
		/already exists/,
	);
	assert.ok(!busy.calls.some((c) => c.includes('droplet create')));
});

test('destroy removes staging but never production', async () => {
	const { calls, exec } = doctl({
		'compute firewall list': JSON.stringify([{ id: 'fw1', name: 'saha-textile-staging' }]),
	});
	await destroyServer('staging', { exec });
	assert.ok(calls.some((c) => c.includes('droplet delete saha-textile-staging --force')));
	assert.ok(calls.some((c) => c.includes('firewall delete fw1 --force')));
	await assert.rejects(destroyServer('production', { exec }), ServerError);
});

test('first-boot parts: a block stays only for a server that runs its part, and the part lines go', () => {
	const text = [
		'a',
		'  # first-boot part mongo: why',
		'  m',
		'  # end of first-boot part mongo',
		'# first-boot part volume',
		'v',
		'# end of first-boot part volume',
		'z',
	].join('\n');
	assert.equal(shapeFirstBoot(text, ['mongo']), 'a\n  m\nz');
	assert.equal(shapeFirstBoot(text, []), 'a\nz');
	assert.equal(shapeFirstBoot('plain\n', []), 'plain\n');
	assert.throws(
		() => shapeFirstBoot('# first-boot part cache\n# end of first-boot part cache', []),
		/cache is not a/,
	);
	assert.throws(
		() => shapeFirstBoot('# first-boot part mongo\n# first-boot part edge\n# end of first-boot part edge', []),
		/edge starts inside the part mongo/,
	);
	assert.throws(() => shapeFirstBoot('# end of first-boot part edge', []), /edge ends where it never started/);
	assert.throws(
		() => shapeFirstBoot('# first-boot part mongo\n# end of first-boot part edge', ['mongo']),
		/edge ends where it never started/,
	);
	assert.throws(() => shapeFirstBoot('# first-boot part edge\nx', ['edge']), /edge never ends/);
	assert.equal(fillMarkers('@@A@@ @@B@@', { A: 'x' }), 'x @@B@@');
	assert.deepEqual(SINGLE_SERVER_PARTS, ['mongo', 'edge', 'backup']);
	assert.deepEqual(FIRST_BOOT_PARTS, ['mongo', 'edge', 'backup', 'volume', 'private']);
});

test("today's one server: MongoDB's host settings and the edge, no volume or private firewall", () => {
	const out = renderFirstBoot(template, values);
	assert.doesNotMatch(out, /^\s*# (end of )?first-boot part /m);
	// MongoDB 8.0+ (tcmalloc-performance page): THP always, defrag defer+madvise, max_ptes_none 0, before Docker.
	assert.match(out, /echo always \| tee \/sys\/kernel\/mm\/transparent_hugepage\/enabled/);
	assert.match(out, /echo defer\+madvise \| tee \/sys\/kernel\/mm\/transparent_hugepage\/defrag/);
	assert.match(out, /echo 0 \| tee \/sys\/kernel\/mm\/transparent_hugepage\/khugepaged\/max_ptes_none/);
	assert.match(out, /Before=docker\.service\n/);
	assert.match(out, /\[systemctl, enable, --now, saha-textile-transparent-huge-pages\.service\]/);
	assert.match(out, /vm\.swappiness = 1\n/);
	assert.match(out, /ATTR\{queue\/read_ahead_kb\}="16"/);
	assert.match(out, /\[ufw, allow, 443\/tcp\]/);
	assert.match(out, /saha-textile-renew-certs\.timer\]/);
	// The nightly backup (plan §11): 02:30 IST, before the 04:00 IST reboot check; a missed night runs after boot.
	assert.match(out, /OnCalendar=\*-\*-\* 21:00:00 UTC\n {6}RandomizedDelaySec=10min\n {6}Persistent=true\n/);
	assert.match(out, /ExecStart=\/opt\/saha-textile\/bin\/nightly-backup\.sh\n/);
	assert.match(out, /\[systemctl, enable, --now, saha-textile-backup\.timer\]/);
	assert.doesNotMatch(out, /saha-textile-data-volume|saha-textile-private-firewall|DATA_VOLUME|PRIVATE_PORTS/);
	// Docker's and Cloudflare's sources in deb822 form, as Docker's Ubuntu page writes Docker's.
	assert.match(
		out,
		/tee \/etc\/apt\/sources\.list\.d\/docker\.sources <<EOF\n {4}Types: deb\n {4}URIs: https:\/\/download\.docker\.com\/linux\/ubuntu\n {4}Suites: \$\(\. \/etc\/os-release && echo "\$\{UBUNTU_CODENAME:-\$VERSION_CODENAME\}"\)\n {4}Components: stable\n {4}Architectures: \$\(dpkg --print-architecture\)\n {4}Signed-By: \/etc\/apt\/keyrings\/docker\.asc\n {4}EOF\n/,
	);
	assert.match(
		out,
		/cloudflared\.sources <<EOF\n {4}Types: deb\n {4}URIs: https:\/\/pkg\.cloudflare\.com\/cloudflared\n {4}Suites: any\n {4}Components: main\n {4}Signed-By: \/usr\/share\/keyrings\/cloudflare-main\.gpg\n/,
	);
	assert.doesNotMatch(out, /docker\.list|cloudflared\.list/);
	assert.match(out, /docker-ce docker-ce-cli containerd\.io docker-buildx-plugin docker-compose-plugin cloudflared/);
	// Each piece of the shell in it reads as shell.
	for (const script of [...out.matchAll(/^ {4}content: \|\n((?: {6}.*\n|\n)+)/gm)].map((m) => m[1])) {
		const body = script.replace(/^ {6}/gm, '');
		if (!body.startsWith('#!')) continue;
		assert.equal(spawnSync('sh', ['-n'], { input: body }).status, 0, body);
	}
});

test("create adds the admin's key when DigitalOcean lacks it and updates a firewall that exists", async () => {
	const { calls, exec } = doctl({
		'compute ssh-key create': JSON.stringify([{ fingerprint: 'cc:dd' }]),
		'compute firewall list': JSON.stringify([{ id: 'fw9', name: 'saha-textile-staging' }]),
	});
	await createServer('staging', { values, ranges: RANGES, exec, template });
	assert.ok(calls.some((c) => c.includes('ssh-key create saha-textile-staging-admin --public-key ssh-ed25519 ')));
	assert.match(calls.find((c) => c.includes('droplet create')) ?? '', /--ssh-keys cc:dd/);
	assert.ok(calls.some((c) => c.includes('firewall update fw9 --name saha-textile-staging')));
	// Answers that are not lists count as none.
	const odd = doctl({ 'compute droplet list': '{}', 'compute ssh-key list': '{}', 'compute firewall list': '{}' });
	odd.exec = ((inner) => async (cmd, args) => {
		const answer = await inner(cmd, args);
		return args[2] === 'create' && args[1] === 'ssh-key'
			? { stdout: JSON.stringify([{ fingerprint: 'ee' }]) }
			: answer;
	})(odd.exec);
	await createServer('staging', { values, ranges: RANGES, exec: odd.exec, template });
	const plain = doctl({ 'compute droplet list': '', 'compute ssh-key list': '', 'compute firewall list': '' });
	plain.exec = ((inner) => async (cmd, args) =>
		args[1] === 'ssh-key' && args[2] === 'create' ? { stdout: '[{"fingerprint":"ff"}]' } : inner(cmd, args))(
		plain.exec,
	);
	await createServer('staging', { values, ranges: RANGES, exec: plain.exec });
	const destroyed = doctl({ 'compute firewall list': '' });
	await destroyServer('development', { exec: destroyed.exec });
	assert.ok(!destroyed.calls.some((c) => c.includes('firewall delete')));
});

test("Cloudflare's ranges are read from both lists, an unreadable list counting as none", async () => {
	/** @type {string[]} */
	const asked = [];
	const ranges = await cloudflareRanges(async (url) => {
		asked.push(url);
		return url.endsWith('v4')
			? { ok: true, text: async () => '173.245.48.0/20\n103.21.244.0/22' }
			: { ok: false, text: async () => 'never read' };
	});
	assert.deepEqual(asked, CLOUDFLARE_RANGES);
	assert.deepEqual(ranges, ['173.245.48.0/20', '103.21.244.0/22', '']);
});

test('as a command: plan touches nothing, create and destroy need --yes, and no doctl means a plain message', () => {
	const script = join(ROOT, 'scripts/server/servers.mjs');
	const empty = mkdtempSync(join(tmpdir(), 'servers-no-doctl-'));
	// No doctl on the path and no first-boot values: nothing can reach DigitalOcean.
	const run = (/** @type {string[]} */ args) =>
		spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: empty, HOME: empty } });
	try {
		const plan = run(['plan', 'staging']);
		assert.equal(plan.status, 0);
		assert.match(plan.stdout, /Server for staging: droplet saha-textile-staging/);
		const unsure = run(['create', 'staging']);
		assert.equal(unsure.status, 1);
		assert.match(unsure.stderr, /Nothing was done\. create changes your DigitalOcean account: add --yes\./);
		assert.match(run(['create', 'staging', '--yes']).stderr, /SERVER_ADMIN_PASSWORD_HASH must be/);
		assert.match(run(['destroy', 'staging', '--yes']).stderr, /doctl failed; run `doctl auth list`/);
		assert.match(run(['remove']).stderr, /Use: plan\|create\|destroy/);
		assert.match(run([]).stderr, /Use: plan\|create\|destroy/);
	} finally {
		rmSync(empty, { recursive: true, force: true });
	}
});

test('every refusal of a first-boot value, and the files read from disk when no reader is given', () => {
	const read = (path) => (path.endsWith('.sh') ? '#!/bin/sh\n' : path === '' ? 'not a key' : `${KEY}\n`);
	const env = {
		SERVER_DEPLOY_SSH_KEY_FILE: '/k/deploy.pub',
		SERVER_OBSERVER_SSH_KEY_FILE: '/k/observer.pub',
		SERVER_ADMIN_PASSWORD_HASH: values.ADMIN_PASSWORD_HASH,
		SERVER_TUNNEL_TOKEN: values.TUNNEL_TOKEN,
	};
	// No admin key file named: the admin's own ~/.ssh/id_ed25519.pub.
	assert.equal(firstBootValues(env, read).ADMIN_SSH_KEY, KEY);
	assert.throws(() => firstBootValues({ ...env, SERVER_ADMIN_USER: 'Root!' }, read), /SERVER_ADMIN_USER/);
	const { SERVER_TUNNEL_TOKEN: _token, ...noToken } = env;
	assert.throws(() => firstBootValues(noToken, read), /SERVER_TUNNEL_TOKEN/);
	const { SERVER_ADMIN_PASSWORD_HASH: _hash, ...noHash } = env;
	assert.throws(() => firstBootValues(noHash, read), /SHA-512 crypt/);
	const { SERVER_DEPLOY_SSH_KEY_FILE: _deploy, ...noDeploy } = env;
	assert.throws(() => firstBootValues(noDeploy, read), /SERVER_DEPLOY_SSH_KEY_FILE/);
	assert.throws(() => fillMarkers('x', { 'not-a-marker': 'y' }), /not a marker name/);
	assert.match(describePlan('production').at(-1) ?? '', /Production is never removed by a script/);

	const dir = mkdtempSync(join(tmpdir(), 'servers-keys-'));
	try {
		for (const name of ['admin', 'deploy', 'observer']) writeFileSync(join(dir, `${name}.pub`), `${KEY}\n`);
		const got = firstBootValues({
			...env,
			SERVER_ADMIN_SSH_KEY_FILE: join(dir, 'admin.pub'),
			SERVER_DEPLOY_SSH_KEY_FILE: join(dir, 'deploy.pub'),
			SERVER_OBSERVER_SSH_KEY_FILE: join(dir, 'observer.pub'),
		});
		assert.equal(got.DEPLOY_SSH_KEY, KEY);
		assert.equal(
			Buffer.from(got.RECEIVE_RELEASE_B64, 'base64').toString(),
			readFileSync(join(ROOT, 'docker/production/bin/receive-release.sh'), 'utf8'),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('destroy reads an answer that is not a list as no firewall', async () => {
	const { calls, exec } = doctl({ 'compute firewall list': '{}' });
	await destroyServer('staging', { exec });
	assert.ok(!calls.some((c) => c.includes('firewall delete')));
});

test('the nightly backup runs the live production release’s backup.sh and records a failure in one line', () => {
	const body = /\/opt\/saha-textile\/bin\/nightly-backup\.sh\n(?: {4}.*\n)*? {4}content: \|\n((?: {6}.*\n|\n)+)/
		.exec(renderFirstBoot(template, values))?.[1]
		.replace(/^ {6}/gm, '');
	assert.ok(body?.startsWith('#!/bin/sh\n'));
	const root = mkdtempSync(join(tmpdir(), 'nightly-backup-'));
	const script = join(root, 'nightly-backup.sh');
	writeFileSync(script, body ?? '', { mode: 0o755 });
	const run = () =>
		spawnSync('sh', [script], { encoding: 'utf8', env: { PATH: process.env.PATH, SAHA_TEXTILE_ROOT: root } });
	/** A release whose backup.sh says `lines` and ends with `code`, as the live one. */
	const release = (/** @type {string} */ environment, /** @type {string} */ lines, code = 0) => {
		const dir = join(root, 'releases', environment);
		mkdirSync(join(dir, 'bin'), { recursive: true });
		writeFileSync(join(dir, 'release.env'), `DEPLOY_ENV=${environment}\n`);
		writeFileSync(
			join(dir, 'bin', 'backup.sh'),
			`[ "$1" = "${realpathSync(dir)}" ] || exit 9\nprintf '${lines}'\nmkdir -p "$SAHA_TEXTILE_ROOT/status"\n[ ${code} -ne 0 ] || date > "$SAHA_TEXTILE_ROOT/status/last-backup"\nexit ${code}\n`,
		);
		rmSync(join(root, 'current'), { force: true });
		symlinkSync(dir, join(root, 'current'));
	};
	const failed = join(root, 'status', 'last-backup-failed');
	try {
		// Before the first deploy: nothing to back up, nothing written.
		assert.equal(run().status, 0);
		assert.ok(!existsSync(join(root, 'status')));
		// Staging takes no backups, as deploy.sh takes none there.
		release('staging', 'Backing up MongoDB\\n');
		assert.equal(run().stdout, '');
		// Production: a failure names its FAILED line, or the step it stopped in; the next good night clears it.
		release('production', 'Backing up MongoDB\\nFAILED: secrets/backup.env is missing.\\n', 1);
		assert.equal(run().status, 1);
		assert.match(
			readFileSync(failed, 'utf8'),
			/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ FAILED: secrets\/backup\.env is missing\.\n$/,
		);
		release('production', 'Backing up MongoDB\\nBacking up Redis\\n', 3);
		assert.equal(run().status, 3);
		assert.match(readFileSync(failed, 'utf8'), / backup\.sh stopped \(exit 3\) during: Backing up Redis\n$/);
		release('production', '', 2);
		assert.equal(run().status, 2);
		assert.match(readFileSync(failed, 'utf8'), / backup\.sh stopped \(exit 2\)\n$/);
		release('production', 'Backing up MongoDB\\nBackup finished\\n');
		const good = run();
		assert.equal(good.status, 0);
		assert.match(good.stdout, /Backup finished/);
		assert.ok(!existsSync(failed));
		assert.ok(existsSync(join(root, 'status', 'last-backup')));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
