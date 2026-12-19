/**
 * The deploy's side of the server's scaler (scaler design §1, §2): its settings file in each server's release, its
 * folder and rules on the server once a release is live (lib.sh sync_scaler), the host helper's systemd unit (the same
 * text in first-boot.yaml and lib.sh), and its image kept with the others.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { defaultLayout, loadLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const LIB = join(ROOT, 'docker/production/bin/lib.sh');

test('each server that runs a part that scales gets the scaler’s settings: the API’s operations key only', () => {
	const dir = mkdtempSync(join(tmpdir(), 'scaler-split-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'OPS_TOKEN=ops-made-up\nMONGODB_PASSWORD=never-here\n');
	const layout = defaultLayout('production');
	const plan = buildPlan(layout);
	writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'one'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'one', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=ops-made-up\n');
	assert.equal(statSync(join(dir, 'one', 'env', 'scaler.env')).mode & 0o777, 0o600);
	// A release with no API settings: the key is blank, and /ops answers nothing.
	const bare = join(dir, 'bare');
	mkdirSync(join(bare, 'secrets'), { recursive: true });
	writeFileSync(join(bare, 'release.env'), 'DEPLOY_ENV=production\n');
	writeServerRelease({
		release: bare,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'two'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'two', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=\n');
	writeFileSync(join(bare, 'secrets', 'api.env'), 'MONGODB_DB_NAME=x\n');
	writeServerRelease({
		release: bare,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'three'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'three', 'env', 'scaler.env'), 'utf8'), 'OPS_TOKEN=\n');
	// The tools server runs nothing that scales: no settings file.
	const tools = defaultLayout('tools');
	const toolsPlan = buildPlan(tools);
	writeServerRelease({
		release: bare,
		plan: toolsPlan,
		server: toolsPlan.servers[0],
		copies: tools.copies,
		layoutText: 'x\n',
		out: join(dir, 'tools'),
		root: ROOT,
	});
	assert.ok(!existsSync(join(dir, 'tools', 'env')));
	// Grouped: the database server has none either.
	const grouped = loadLayout({
		root: ROOT,
		environment: 'production',
		file: join(ROOT, 'docker/production/layouts/examples/grouped.yaml'),
	}).layout;
	assert.ok(grouped);
	assert.deepEqual(
		buildPlan(grouped).servers.map((server) => [
			server.name,
			server.parts.some((part) => ['shop', 'api', 'admin', 'worker'].includes(part)),
		]),
		[
			['web-1', true],
			['app-1', true],
			['db-1', false],
		],
	);
});

/** A server root and a live release, with stand-in chown, chgrp and systemctl that log what they are asked. */
function server() {
	const dir = mkdtempSync(join(tmpdir(), 'scaler-sync-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'layout'), { recursive: true });
	mkdirSync(join(release, 'env'));
	mkdirSync(join(release, 'bin'));
	mkdirSync(bin);
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'layout', 'scaling.json'), '{"every":30}\n');
	writeFileSync(join(release, 'env', 'scaler.env'), 'OPS_TOKEN=x\n');
	writeFileSync(join(release, 'bin', 'scaler-host.sh'), 'exit 0\n');
	for (const name of ['chown', 'chgrp', 'systemctl']) {
		writeFileSync(
			join(bin, name),
			`#!/bin/sh\necho "${name} $*" >>"${join(dir, 'calls.log')}"\n[ -f "${join(dir, `refuse-${name}`)}" ] && exit 1\nexit 0\n`,
		);
		chmodSync(join(bin, name), 0o755);
	}
	const unit = join(dir, 'saha-textile-scaler-host.service');
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, SCALER_HOST_UNIT: unit };
	const sync = () =>
		spawnSync('bash', ['-c', `source "${LIB}"\nsync_scaler "${release}"`], { encoding: 'utf8', env });
	const calls = () => (existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8') : '');
	return { dir, root, release, unit, sync, calls };
}

test('sync_scaler: the scaler’s folder and rules, the host helper installed and restarted; its settings already its own', () => {
	const s = server();
	const settingsMode = statSync(join(s.release, 'env', 'scaler.env')).mode;
	const first = s.sync();
	assert.equal(first.status, 0, first.stderr);
	assert.equal(first.stderr, '');
	for (const name of ['host', 'requests', 'out']) assert.ok(existsSync(join(s.root, 'scaler', name)), name);
	assert.ok(existsSync(join(s.root, 'status')), 'status, which the scaler reads');
	assert.equal(readFileSync(join(s.root, 'scaler', 'host', 'layout.json'), 'utf8'), '{"every":30}\n');
	assert.equal(statSync(join(s.root, 'scaler', 'host', 'layout.json')).mode & 0o777, 0o644);
	// The settings file was given to the scaler's user before it started (own_secrets, secret-owners.test.mjs).
	assert.equal(statSync(join(s.release, 'env', 'scaler.env')).mode, settingsMode);
	const calls = s.calls();
	assert.match(calls, /chown 1000:1000 .*\/scaler\/requests .*\/scaler\/out/);
	assert.doesNotMatch(calls, /chgrp|scaler\.env/);
	assert.match(
		calls,
		/systemctl daemon-reload\nsystemctl enable saha-textile-scaler-host\.service\nsystemctl try-restart saha-textile-scaler-host\.service\nsystemctl start saha-textile-scaler-host\.service\n/,
	);
	// The unit is first-boot.yaml's, word for word.
	const firstBoot = readFileSync(join(ROOT, 'docker/production/first-boot.yaml'), 'utf8');
	const block =
		/path: \/etc\/systemd\/system\/saha-textile-scaler-host\.service\n {4}permissions: '0644'\n {4}content: \|\n((?: {6}.*\n)+)/.exec(
			firstBoot,
		)?.[1];
	assert.ok(block);
	assert.equal(readFileSync(s.unit, 'utf8'), block.replace(/^ {6}/gm, ''));
	assert.match(firstBoot, /- \[systemctl, enable, --now, saha-textile-scaler-host\.service\]/);
	// The second time the unit is already there: only the restart.
	writeFileSync(join(s.dir, 'calls.log'), '');
	assert.equal(s.sync().status, 0);
	assert.doesNotMatch(s.calls(), /daemon-reload/);
	assert.match(s.calls(), /try-restart/);
});

test('sync_scaler never fails a deploy: each problem is one warning, and a release without the scaler cleans up', () => {
	const s = server();
	for (const name of ['chown', 'chgrp', 'systemctl']) writeFileSync(join(s.dir, `refuse-${name}`), '');
	const warned = s.sync();
	assert.equal(warned.status, 0);
	assert.match(warned.stderr, /WARNING: The scaler cannot write its requests/);
	assert.match(warned.stderr, /WARNING: The scaler host helper could not be installed/);
	// A release from before the scaler: no rules, no settings, no helper script.
	const old = server();
	assert.equal(old.sync().status, 0);
	spawnSync('rm', [
		'-rf',
		join(old.release, 'layout', 'scaling.json'),
		join(old.release, 'env'),
		join(old.release, 'bin', 'scaler-host.sh'),
	]);
	writeFileSync(join(old.dir, 'calls.log'), '');
	assert.equal(old.sync().stderr, '');
	assert.ok(!existsSync(join(old.root, 'scaler', 'host', 'layout.json')));
	assert.doesNotMatch(old.calls(), /chgrp|enable|systemctl start /);
	// On this computer (a local release): nothing.
	const local = server();
	writeFileSync(join(local.release, 'release.env'), 'DEPLOY_ENV=local\n');
	assert.equal(local.sync().status, 0);
	assert.ok(!existsSync(join(local.root, 'scaler')));
	// No systemd at all: the folder and rules only.
	const plain = server();
	const noSystemd = spawnSync(
		'bash',
		[
			'-c',
			`source "${LIB}"\ncommand() { [ "$2" != systemctl ] && builtin command "$@"; }\nsync_scaler "${plain.release}"`,
		],
		{
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${join(plain.dir, 'bin')}:${process.env.PATH}`,
				SAHA_TEXTILE_ROOT: plain.root,
				SCALER_HOST_UNIT: plain.unit,
			},
		},
	);
	assert.equal(noSystemd.status, 0, noSystemd.stderr);
	assert.ok(existsSync(join(plain.root, 'scaler', 'host', 'layout.json')));
	assert.doesNotMatch(plain.calls(), /systemctl/);
});

test('the deploy keeps the scaler’s image with the others, and the scaler follows every release, rollback included', () => {
	const deploy = readFileSync(join(ROOT, 'docker/production/bin/deploy.sh'), 'utf8');
	assert.equal(
		deploy.match(/for image in API_IMAGE STOREFRONT_IMAGE ADMIN_IMAGE OPS_IMAGE AGENT_IMAGE SCALER_IMAGE; do/g)
			?.length,
		2,
	);
	assert.match(deploy, /\nsync_scaler "\$RELEASE"\n/);
	assert.match(
		readFileSync(join(ROOT, 'docker/production/bin/deploy-wave.sh'), 'utf8'),
		/\n\tsync_scaler "\$RELEASE"\n/,
	);
	assert.match(readFileSync(join(ROOT, 'docker/production/bin/rollback.sh'), 'utf8'), /\nsync_scaler "\$target"\n/);
});

const DIGEST = `@sha256:${'b'.repeat(64)}`;

test('the scaler part: on a server that runs a part that scales, once the release names its image; at the last address', async () => {
	const { DEFAULT_PRIVATE_SUBNET, DEFAULT_PRIVATE_GATEWAY, lastAddress, renderCompose } =
		await import('./layout/compose.mjs');
	// parts/base.yaml's own defaults.
	const base = readFileSync(join(ROOT, 'docker/production/parts/base.yaml'), 'utf8');
	assert.ok(base.includes(`\${PRIVATE_SUBNET:-${DEFAULT_PRIVATE_SUBNET}}`));
	assert.ok(base.includes(`\${PRIVATE_GATEWAY:-${DEFAULT_PRIVATE_GATEWAY}}`));
	assert.equal(lastAddress('172.30.0.0/24'), '172.30.0.254');
	assert.equal(lastAddress('10.250.250.0/24'), '10.250.250.254');
	assert.equal(lastAddress('192.168.1.64/26'), '192.168.1.126');
	for (const bad of ['172.30.0.0/30', '172.30.0.0/7', '300.1.1.1/24', 'x'])
		assert.throws(() => lastAddress(bad), /PRIVATE_SUBNET must be an IPv4 network from \/8 to \/29/, bad);
	const layout = defaultLayout('production');
	const plan = buildPlan(layout);
	assert.doesNotMatch(renderCompose(plan.servers[0], { copies: layout.copies, root: ROOT }), /\n {2}scaler:\n/);
	const compose = renderCompose(plan.servers[0], { copies: layout.copies, scaler: true, root: ROOT });
	assert.match(compose, /\n {2}scaler:\n[\s\S]*?read_only: true\n[\s\S]*?cap_drop:\n {6}- ALL\n/);
	assert.match(compose, /ipv4_address: \$\{PRIVATE_SCALER_ADDRESS:\?the deploy sets PRIVATE_SCALER_ADDRESS\}/);
	// What it reads and writes: its rules, its requests and state, who is out and the last scale (read only).
	const scalerBlock = compose.slice(compose.indexOf('\n  scaler:\n'), compose.indexOf('\n  ops:\n'));
	for (const mount of [
		'./env/scaler.env:/run/secrets/scaler.env:ro',
		'${SAHA_TEXTILE_ROOT}/scaler/host:/scaler/host:ro',
		'${SAHA_TEXTILE_ROOT}/scaler/requests:/scaler/requests',
		'${SAHA_TEXTILE_ROOT}/scaler/out:/scaler/out',
		'${SAHA_TEXTILE_ROOT}/status:/host/status:ro',
		'/proc:/host/proc:ro',
		'/sys/fs/cgroup:/host/sys/fs/cgroup:ro',
	])
		assert.ok(scalerBlock.includes(`      - ${mount}\n`), mount);
	assert.doesNotMatch(compose.slice(compose.indexOf('\n  scaler:\n'), compose.indexOf('\n  ops:\n')), /docker\.sock/);
	// The release decides.
	const dir = mkdtempSync(join(tmpdir(), 'scaler-part-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	const write = (env, out, server = plan.servers[0], use = plan, copies = layout.copies) => {
		writeFileSync(join(release, 'release.env'), env);
		writeServerRelease({ release, plan: use, server, copies, layoutText: 'x\n', out: join(dir, out), root: ROOT });
		return {
			compose: readFileSync(join(dir, out, 'compose.yaml'), 'utf8'),
			env: readFileSync(join(dir, out, 'release.env'), 'utf8'),
		};
	};
	const on = write(`DEPLOY_ENV=production\nSCALER_IMAGE=registry.test/scaler${DIGEST}\n`, 'on');
	assert.match(on.compose, /\n {2}scaler:\n/);
	assert.match(on.env, /^PRIVATE_SCALER_ADDRESS=172\.30\.0\.254$/m);
	const own = write(
		`SCALER_IMAGE=registry.test/scaler${DIGEST}\nPRIVATE_SUBNET=10.250.250.0/24\nPRIVATE_GATEWAY=10.250.250.1\n`,
		'own',
	);
	assert.match(own.env, /^PRIVATE_SCALER_ADDRESS=10\.250\.250\.254$/m);
	assert.throws(
		() => write(`SCALER_IMAGE=registry.test/scaler${DIGEST}\nPRIVATE_GATEWAY=172.30.0.254\n`, 'clash'),
		/PRIVATE_GATEWAY is 172\.30\.0\.254, the scaler's address/,
	);
	// No image by digest: no scaler, no address.
	for (const [env, out] of [
		['DEPLOY_ENV=production\n', 'none'],
		['SCALER_IMAGE=registry.test/scaler:latest\n', 'tag'],
	]) {
		const off = write(env, out);
		assert.doesNotMatch(off.compose, /\n {2}scaler:\n/, out);
		assert.doesNotMatch(off.env, /PRIVATE_SCALER_ADDRESS/, out);
	}
	// A server that runs nothing that scales never gets one.
	const tools = defaultLayout('tools');
	const toolsPlan = buildPlan(tools);
	const quiet = write(
		`SCALER_IMAGE=registry.test/scaler${DIGEST}\n`,
		'tools',
		toolsPlan.servers[0],
		toolsPlan,
		tools.copies,
	);
	assert.doesNotMatch(quiet.compose, /\n {2}scaler:\n/);
	// Docker Compose takes it.
	const docker = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;
	if (docker) {
		mkdirSync(join(dir, 'on', 'public'), { recursive: true });
		writeFileSync(join(dir, 'on', 'public', 'storefront.env'), '');
		writeFileSync(join(dir, 'on', 'secrets', 'api.env'), '');
		writeFileSync(join(dir, 'on', 'secrets', 'backup.env'), '');
		const checked = spawnSync(
			'docker',
			['compose', '-f', 'compose.yaml', '--env-file', 'release.env', '--profile', 'ops', 'config', '--quiet'],
			{
				cwd: join(dir, 'on'),
				encoding: 'utf8',
				env: {
					...process.env,
					SAHA_TEXTILE_ROOT: '/opt/saha-textile',
					...Object.fromEntries(
						['API_IMAGE', 'STOREFRONT_IMAGE', 'ADMIN_IMAGE', 'OPS_IMAGE'].map((name) => [
							name,
							`registry.test/x${DIGEST}`,
						]),
					),
					DEPLOY_ENV: 'production',
					STOREFRONT_HOST: 'shop.test',
					ADMIN_HOST: 'admin.test',
					API_HOST: 'api.test',
					EDGE_PORT: '443',
					CDN_HOST: 'cdn.test',
					SPACES_HOST: 'spaces.test',
					CCAVENUE_HOST: 'pay.test',
				},
			},
		);
		assert.equal(checked.status, 0, checked.stderr);
	}
});

test('the edge sends its scaler lines only where a scaler runs, and the deploy replaces the scaler, never doubles it', () => {
	const dir = mkdtempSync(join(tmpdir(), 'scaler-edge-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'nginx'), { recursive: true });
	mkdirSync(join(release, 'public'));
	mkdirSync(bin);
	for (const name of ['edge.conf.template', 'proxy.conf', 'tls-cloudflare.conf', 'edge-cloudflare.conf'])
		writeFileSync(join(release, 'nginx', name), `# ${name}\n`);
	writeFileSync(join(release, 'public', 'storefront.config.json'), '{}\n');
	writeFileSync(join(release, 'release.env'), 'EDGE_PORT=443\nPRIVATE_SCALER_ADDRESS=172.30.0.254\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(dir, 'services'), 'edge\nscaler\n');
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\necho "docker $*" >>"${join(dir, 'docker.log')}"\ncase "$*" in\n*"config --services"*) cat "${join(dir, 'services')}" ;;\nesac\nexit 0\n`,
	);
	chmodSync(join(bin, 'docker'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root };
	const sh = (script) => spawnSync('bash', ['-c', `source "${LIB}"\n${script}`], { encoding: 'utf8', env });
	const line = () => readFileSync(join(root, 'edge', 'snippets', 'scaler-log.conf'), 'utf8');
	assert.equal(sh(`sync_edge "${release}"`).status, 0);
	assert.equal(
		line(),
		'access_log syslog:server=172.30.0.254:5514,tag=edge_upstream,nohostname edge_upstream if=$upstream_used;\n',
	);
	assert.equal(sh(`swap_apps "${release}" no-edge`).status, 0);
	assert.match(readFileSync(join(dir, 'docker.log'), 'utf8'), /up --detach --no-deps --force-recreate scaler/);
	writeFileSync(join(dir, 'services'), 'edge\n');
	assert.equal(sh(`sync_edge "${release}"`).status, 0);
	assert.equal(line(), '');
	// The edge file includes the line in each public server, and the format is the scaler's.
	const template = readFileSync(join(ROOT, 'docker/production/nginx/edge.conf.template'), 'utf8');
	assert.equal(template.match(/\n\tinclude \/etc\/nginx\/snippets\/scaler-log\.conf;\n/g)?.length, 3);
	assert.match(template, /map \$upstream_addr \$upstream_used \{\n\t""\s+0;\n\tdefault 1;\n\}/);
	assert.ok(
		template.includes(
			`log_format edge_upstream escape=json '{"part":"$proxy_host","copy":"$upstream_addr","seconds":"$upstream_response_time","upstream_status":"$upstream_status","status":$status}';`,
		),
	);
});

test('the shop’s server key for the API’s /internal routes: server-only, from the API’s settings; the edge never passes them', () => {
	const dir = mkdtempSync(join(tmpdir(), 'shop-key-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'SHOP_SERVER_TOKEN=shop-made-up\nOPS_TOKEN=ops\n');
	const layout = defaultLayout('production');
	const plan = buildPlan(layout);
	writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'one'),
		root: ROOT,
	});
	assert.equal(
		readFileSync(join(dir, 'one', 'secrets', 'storefront.env'), 'utf8'),
		'SHOP_SERVER_TOKEN=shop-made-up\n',
	);
	assert.equal(statSync(join(dir, 'one', 'secrets', 'storefront.env')).mode & 0o777, 0o600);
	// Never in the shop's public settings, which the browser's config comes from.
	assert.ok(!readFileSync(join(dir, 'one', 'compose.yaml'), 'utf8').includes('SHOP_SERVER_TOKEN='));
	assert.match(
		readFileSync(join(dir, 'one', 'compose.yaml'), 'utf8'),
		/\n {2}storefront:\n[\s\S]*?env_file:\n {6}- \.\/public\/storefront\.env\n(?: {6}#.*\n)* {6}- path: \.\/secrets\/storefront\.env\n {8}required: false\n/,
	);
	// A release with no API settings: blank, and the shop works as before.
	writeFileSync(join(release, 'secrets', 'api.env'), 'OPS_TOKEN=ops\n');
	writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'two'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'two', 'secrets', 'storefront.env'), 'utf8'), 'SHOP_SERVER_TOKEN=\n');
	spawnSync('rm', [join(release, 'secrets', 'api.env')]);
	writeServerRelease({
		release,
		plan,
		server: plan.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'three'),
		root: ROOT,
	});
	assert.equal(readFileSync(join(dir, 'three', 'secrets', 'storefront.env'), 'utf8'), 'SHOP_SERVER_TOKEN=\n');
	// A server without the shop has none.
	const tools = defaultLayout('tools');
	const toolsPlan = buildPlan(tools);
	writeServerRelease({
		release,
		plan: toolsPlan,
		server: toolsPlan.servers[0],
		copies: tools.copies,
		layoutText: 'x\n',
		out: join(dir, 'tools'),
		root: ROOT,
	});
	assert.ok(!existsSync(join(dir, 'tools', 'secrets', 'storefront.env')));
	// The edge answers 404 for /internal/ on every public host.
	const template = readFileSync(join(ROOT, 'docker/production/nginx/edge.conf.template'), 'utf8');
	assert.equal(template.match(/\n\tlocation \^~ \/internal\/ \{\n\t\treturn 404;\n\t\}\n/g)?.length, 3);
});
