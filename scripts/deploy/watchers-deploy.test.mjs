/**
 * The deploy's pieces for the scaler's watchers (B4): the edge's private health listener on a server of several, the
 * receive-release word `rotation` that runs the scaler image's rotate.js, and env/rotation.env, which only root reads.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { addHealthPort, renderCompose } from './layout/compose.mjs';
import { loadLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';
import { serverLock } from './stand-in-docker.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const example = (name) =>
	/** @type {import('./layout/layout.mjs').Layout} */ (
		loadLayout({
			root: ROOT,
			environment: 'production',
			file: join(ROOT, `docker/production/layouts/examples/${name}.yaml`),
		}).layout
	);

test('the edge’s health listener: written and published only on a server of several', () => {
	const dir = mkdtempSync(join(tmpdir(), 'health-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'nginx'), { recursive: true });
	mkdirSync(join(release, 'public'));
	mkdirSync(join(release, 'layout'));
	mkdirSync(bin);
	for (const name of ['edge.conf.template', 'proxy.conf', 'tls-cloudflare.conf', 'edge-cloudflare.conf'])
		writeFileSync(join(release, 'nginx', name), `# ${name}\n`);
	writeFileSync(join(release, 'public', 'storefront.config.json'), '{}\n');
	writeFileSync(join(release, 'release.env'), 'EDGE_PORT=443\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(bin, 'docker'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root };
	const sync = () =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\nsync_edge "${release}"`], { encoding: 'utf8', env });
	const snippet = () => readFileSync(join(root, 'edge', 'snippets', 'private-health.conf'), 'utf8');
	assert.equal(sync().status, 0);
	assert.equal(snippet(), '', 'one server: nothing');
	writeFileSync(join(release, 'layout', 'server.env'), 'LAYOUT_SERVER=web-1\nPRIVATE_IP=10.0.0.11\n');
	assert.equal(sync().status, 0);
	assert.match(
		snippet(),
		/^server \{\n\tlisten 8091;\n[\s\S]*location = \/ready\/api \{\n\t\tproxy_pass http:\/\/api\/health\/ready;/,
	);
	// Published on the private address of a server of several; never on one server.
	const plan = buildPlan(example('grouped'));
	const web = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		plan.servers.find((item) => item.name === 'web-1')
	);
	assert.match(
		renderCompose(web, { copies: example('grouped').copies, root: ROOT }),
		/ {4}ports:\n {6}- '\$\{EDGE_BIND:-0\.0\.0\.0\}:\$\{EDGE_PORT\}:\$\{EDGE_PORT\}'\n {6}- '\$\{PRIVATE_IP:\?the layout sets PRIVATE_IP\}:8091:8091'\n/,
	);
	const one = buildPlan(example('one-server'));
	assert.doesNotMatch(renderCompose(one.servers[0], { copies: example('one-server').copies, root: ROOT }), /8091/);
	assert.deepEqual(one.servers[0].checkedBy, []);
	assert.throws(() => addHealthPort(['  edge:', '    image: x']), /no "ports:" to add its health listener to/);
});

/** A server with a live release that runs the scaler, a stand-in docker that keeps its calls. */
function server({ rotationEnv = true, image = `registry.test/scaler${DIGEST}` } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rotation-word-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'env'), { recursive: true });
	mkdirSync(bin);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), `DEPLOY_ENV=production\nSCALER_IMAGE=${image}\n`);
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	if (rotationEnv) writeFileSync(join(release, 'env', 'rotation.env'), 'CLOUDFLARE_DNS_TOKEN=t\n');
	spawnSync('ln', ['-s', release, join(root, 'current')]);
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\necho "docker $*" >>"${join(dir, 'docker.log')}"\necho 'sahatextile.com: web-2 taken out.'\n`,
	);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	for (const name of ['docker', 'id']) chmodSync(join(bin, name), 0o755);
	const receive = (lines) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], {
			encoding: 'utf8',
			input: `${lines.join('\n')}\n`,
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root },
		});
	const calls = () => (existsSync(join(dir, 'docker.log')) ? readFileSync(join(dir, 'docker.log'), 'utf8') : '');
	return { root, release, receive, calls };
}

test('receive-release `rotation`: the scaler image’s rotate.js with the root-only settings, under the server’s lock', () => {
	const s = server();
	const run = s.receive(['rotation web-2 out', 'scaler', 'web-2 failed three checks', '203.0.113.7', 'shop admin']);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, 'sahatextile.com: web-2 taken out.\n');
	assert.equal(
		s.calls(),
		`docker run --rm --env-file ${s.release}/env/rotation.env registry.test/scaler${DIGEST} node dist/rotate.js web-2 out 203.0.113.7 shop admin\n`,
	);
	assert.equal(serverLock(s.root), '', 'the server lock given back');
	const lines = (change) => ['rotation web-2 in', 'scaler', 'web-2 healthy again', '203.0.113.7', 'shop', ...change];
	for (const [request, words] of [
		[['rotation Web out', 'scaler', 'why it is', '1.2.3.4', 'shop'], 'Name the server as the layout names it.'],
		[['rotation web-2 sideways', 'scaler', 'why it is', '1.2.3.4', 'shop'], 'Say out or in.'],
		[
			['rotation web-2 out', 'scaler', 'why it is', 'web-2', 'shop'],
			"The server's public address is an IPv4 address.",
		],
		[
			['rotation web-2 out', 'scaler', 'why it is', '1.2.3.4', 'shop mongo'],
			'Its public parts are shop, api and admin.',
		],
		[['rotation web-2 out', 'scaler', 'why it is'], "Give the server's public address."],
		[['rotation web-2 out', 'scaler', 'why it is', '1.2.3.4'], 'Name its public parts.'],
	]) {
		assert.match(s.receive(request).stderr, new RegExp(words.replace(/[.']/g, '\\$&')), words);
	}
	assert.equal(s.receive(lines([])).status, 0);
	assert.match(server({ rotationEnv: false }).receive(lines([])).stderr, /its release has no env\/rotation\.env/);
	assert.match(server({ image: 'registry.test/scaler:latest' }).receive(lines([])).stderr, /names no scaler image/);
	// While a release is deployed in waves, it waits like any change.
	const busy = server();
	writeFileSync(join(busy.root, 'deploying'), 'x\n');
	assert.match(
		busy.receive(lines([])).stderr,
		/A release is being deployed to this server: change the rotation once it is live\./,
	);
});

test('env/rotation.env: the zone’s DNS token, the zone and the hosts, root only, on a scaler server of several only', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rotation-env-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`DEPLOY_ENV=production\nSCALER_IMAGE=registry.test/scaler${DIGEST}\nSTOREFRONT_HOST=shop.test\nAPI_HOST=api.shop.test\nADMIN_HOST=admin.shop.test\n`,
	);
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		'CLOUDFLARE_ZONE_ID=zone-1\nMONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n',
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	writeFileSync(join(release, 'secrets', 'cloudflare-dns-token'), 'dns-token\n');
	const write = (layout, name, tag) => {
		const plan = buildPlan(layout);
		const out = join(dir, tag);
		writeServerRelease({
			release,
			plan,
			server: /** @type {import('./layout/plan.mjs').ServerPlan} */ (
				plan.servers.find((item) => item.name === name)
			),
			copies: layout.copies,
			layoutText: 'x\n',
			out,
			addresses: Object.fromEntries(plan.servers.map((one, index) => [one.name, `10.0.0.${index + 1}`])),
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		return join(out, 'env', 'rotation.env');
	};
	const file = write(example('grouped'), 'web-1', 'web');
	assert.deepEqual(Object.fromEntries(envLines(readFileSync(file, 'utf8'))), {
		CLOUDFLARE_DNS_TOKEN: 'dns-token',
		CLOUDFLARE_ZONE_ID: 'zone-1',
		STOREFRONT_HOST: 'shop.test',
		API_HOST: 'api.shop.test',
		ADMIN_HOST: 'admin.shop.test',
	});
	assert.equal(statSync(file).mode & 0o777, 0o600);
	// A data server of several runs the scaler for its watcher, so it gets them too.
	assert.ok(existsSync(write(example('grouped'), 'db-1', 'db')));
	assert.ok(!existsSync(write(example('one-server'), 'saha-textile-production', 'one')), 'one server: none');
	spawnSync('rm', [join(release, 'secrets', 'cloudflare-dns-token'), join(release, 'secrets', 'api.env')]);
	const empty = write(example('grouped'), 'web-1', 'web-empty');
	assert.equal(envLines(readFileSync(empty, 'utf8')).get('CLOUDFLARE_DNS_TOKEN'), '');
	assert.equal(envLines(readFileSync(empty, 'utf8')).get('CLOUDFLARE_ZONE_ID'), '');
	writeFileSync(join(release, 'release.env'), `DEPLOY_ENV=production\nSCALER_IMAGE=registry.test/scaler${DIGEST}\n`);
	writeFileSync(join(release, 'secrets', 'api.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	assert.equal(
		envLines(readFileSync(write(example('grouped'), 'web-1', 'web-no-hosts'), 'utf8')).get('API_HOST'),
		'',
	);
});

test('every server of several runs the scaler for its watcher, a data server too: its key, its rotation settings, its memory', () => {
	const dir = mkdtempSync(join(tmpdir(), 'watcher-everywhere-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		`DEPLOY_ENV=production\nSCALER_IMAGE=registry.test/scaler${DIGEST}\nSTOREFRONT_HOST=shop.test\nAPI_HOST=api.shop.test\nADMIN_HOST=admin.shop.test\n`,
	);
	writeFileSync(
		join(release, 'secrets', 'api.env'),
		'OPS_TOKEN=ops-key\nMONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n',
	);
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	writeFileSync(join(release, 'secrets', 'cloudflare-dns-token'), 'dns-token\n');
	const layout = example('grouped');
	const plan = buildPlan(layout);
	const db = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		plan.servers.find((item) => item.name === 'db-1')
	);
	const out = join(dir, 'db-1');
	writeServerRelease({
		release,
		plan,
		server: db,
		copies: layout.copies,
		layoutText: 'x\n',
		out,
		addresses: Object.fromEntries(plan.servers.map((one, index) => [one.name, `10.0.0.${index + 1}`])),
		certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
		root: ROOT,
	});
	// 1. Its rotation settings, root only, as on every server of several that runs the scaler.
	assert.equal(statSync(join(out, 'env', 'rotation.env')).mode & 0o777, 0o600);
	// 3. The API's operations key for its scaler, which reaches http://api:4000 through its link.
	assert.equal(envLines(readFileSync(join(out, 'env', 'scaler.env'), 'utf8')).get('OPS_TOKEN'), 'ops-key');
	assert.match(readFileSync(join(out, 'compose.yaml'), 'utf8'), /\n {2}scaler:\n/);
	assert.ok(
		db.outbound.some((item) => item.part === 'api' && item.names.includes('api')),
		'api answers here, through the link',
	);
	// Its 96 MB are counted beside the data parts.
	assert.ok(db.memory?.ceilings.some((item) => item.service === 'scaler' && item.mb === 96));
	const web = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		plan.servers.find((item) => item.name === 'web-1')
	);
	// And wherever a part that scales runs, taken from MongoDB's figure where it runs, else from the apps' share.
	assert.ok(web.memory?.ceilings.some((item) => item.service === 'scaler' && item.mb === 96));
	// 4. Its public parts, as the host helper's self.json takes them: the parts it runs, never the ones it forwards.
	assert.equal(
		envLines(readFileSync(join(out, 'layout', 'server.env'), 'utf8')).get('LAYOUT_PARTS'),
		'mongo redis search',
	);
});
