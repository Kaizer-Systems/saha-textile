/**
 * Parts on several servers (round 3, R3-E d): an app or web part on more than one server, each with its own copies.
 * The link carries several addresses for it; each server's edge sends visitors to its own copies first and lists the
 * other servers' as backup; the other servers reach a server's copies through the same list as its edge, so a copy
 * taken out, or stopping within its grace, gets no new connection from them either (note 8). The link settings pass
 * nginx -t in the link's pinned image.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runChecks } from './layout/checks.mjs';
import { validateLayout } from './layout/layout.mjs';
import { renderLinkConf } from './layout/link.mjs';
import { buildPlan } from './layout/plan.mjs';
import { envLines, writeServerRelease } from './layout/split.mjs';
import { parseYaml } from './layout/yaml.mjs';
import { checkLinks, linkImage } from './layout-check.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');

/** The shop, the admin and the API on two web servers; the data on its own. */
const TEXT = `version: 1
environment: production
servers:
  web-1: { region: blr1, size: s-4vcpu-8gb, parts: [shop, admin, api] }
  web-2: { region: blr1, size: s-4vcpu-8gb, parts: [shop, admin, api, worker] }
  db-1: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, redis, search], volume: 100 }
copies:
  api: 2
  shop: 2
accepted: []
`;
const layoutOf = (text = TEXT) => {
	const { layout, problems } = validateLayout(parseYaml(text), { fit: false });
	assert.deepEqual(problems, []);
	return /** @type {import('./layout/layout.mjs').Layout} */ (layout);
};

test('the checks: an app or web part on several servers is allowed; Redis on two needs its copies and Sentinels', () => {
	const layout = layoutOf();
	assert.ok(!runChecks(layout).findings.some((item) => item.check === 'part-twice'));
	const redis = layoutOf(TEXT.replace('parts: [shop, admin, api] }', 'parts: [shop, admin, api, redis] }'));
	assert.deepEqual(
		runChecks(redis)
			.findings.filter((item) => item.check === 'part-twice' || item.check === 'redis-copies')
			.map((item) => item.wording),
		[
			'redis is placed on web-1 and db-1, but copies.redis is 1: the main Redis and each standby run on a server of their own.',
		],
	);
});

test('the plan: each server its own copies first, the others’ as backup through the link; the steps once', () => {
	const plan = buildPlan(layoutOf());
	const server = (name) =>
		/** @type {import('./layout/plan.mjs').ServerPlan} */ (plan.servers.find((one) => one.name === name));
	const web1 = server('web-1');
	assert.deepEqual(
		web1.outbound.filter((out) => ['shop', 'admin', 'api'].includes(out.part)),
		[
			{ part: 'shop', server: 'web-2', port: 4200, names: ['shop.production.internal'] },
			{ part: 'admin', server: 'web-2', port: 8080, names: ['admin.production.internal'] },
			{ part: 'api', server: 'web-2', port: 4000, names: ['api.production.internal'] },
		],
	);
	assert.deepEqual(web1.backups, [
		'storefront:shop.production.internal:4200',
		'admin:admin.production.internal:8080',
		'api:api.production.internal:4000',
	]);
	// A server that runs none of a part reaches every one: one listener, several addresses.
	const db = server('db-1');
	assert.deepEqual(
		db.outbound.filter((out) => out.part === 'api').map((out) => out.server),
		['web-1', 'web-2'],
	);
	assert.deepEqual(db.backups, []);
	const conf = renderLinkConf(db, {
		environment: 'production',
		addresses: { 'web-1': '10.0.0.11', 'web-2': '10.0.0.12', 'db-1': '10.0.0.21' },
	});
	assert.match(
		conf,
		/# Out: api on web-1, web-2, as api and api\.production\.internal\.\n\tupstream out_4000 \{\n\t\tserver 10\.0\.0\.11:4000 max_fails=1 fail_timeout=10s;\n\t\tserver 10\.0\.0\.12:4000 max_fails=1 fail_timeout=10s;\n\t\}\n\tserver \{\n\t\tlisten 4000;\n\t\tproxy_pass out_4000;\n\t\tproxy_next_upstream on;\n\t\tproxy_next_upstream_tries 2;\n\t\tproxy_next_upstream_timeout 10s;\n\t\tproxy_ssl on;\n\t\tproxy_ssl_name api\.production\.internal;\n\t\}/,
	);
	// The release steps run once, from the first server with the API.
	assert.deepEqual(plan.waves.find((wave) => wave.name === 'steps')?.servers, ['web-1']);
});

test('each server’s release names its edge’s backups; sync_edge and the link read them', () => {
	const dir = mkdtempSync(join(tmpdir(), 'parts-several-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'secrets', 'api.env'), 'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=app\n');
	writeFileSync(join(release, 'secrets', 'meilisearch.toml'), 'master_key = "0123456789abcdef0123"\n');
	const layout = layoutOf();
	const plan = buildPlan(layout);
	const out = join(dir, 'web-2');
	writeServerRelease({
		release,
		plan,
		server: /** @type {import('./layout/plan.mjs').ServerPlan} */ (
			plan.servers.find((one) => one.name === 'web-2')
		),
		copies: layout.copies,
		layoutText: TEXT,
		out,
		addresses: { 'web-1': '10.0.0.11', 'web-2': '10.0.0.12', 'db-1': '10.0.0.21' },
		certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
		root: ROOT,
	});
	assert.equal(
		envLines(readFileSync(join(out, 'layout', 'server.env'), 'utf8')).get('EDGE_BACKUPS'),
		'storefront:shop.production.internal:4200 admin:admin.production.internal:8080 api:api.production.internal:4000',
	);
	assert.match(
		readFileSync(join(out, 'link', 'nginx.conf'), 'utf8'),
		/include \/etc\/nginx\/link\/upstreams\/storefront\.conf;/,
	);
});

test('the link: its lists written before it starts, reloaded with the edge’s when a copy goes out of traffic', () => {
	const dir = mkdtempSync(join(tmpdir(), 'link-lists-'));
	const root = join(dir, 'root');
	const release = join(root, 'releases', 'r1');
	const bin = join(dir, 'bin');
	mkdirSync(join(release, 'link', 'certs'), { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(release, 'link', 'nginx.conf'), 'include /etc/nginx/link/upstreams/api.conf;\n');
	for (const name of ['ca.pem', 'link.pem', 'link.key']) writeFileSync(join(release, 'link', 'certs', name), 'x\n');
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\necho "docker $*" >>"${join(dir, 'docker.log')}"\ncase "$*" in *' ps '*) echo link0001 ;; esac\nexit 0\n`,
	);
	chmodSync(join(bin, 'docker'), 0o755);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root };
	const sh = (script) =>
		spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"\n${script}`], { encoding: 'utf8', env });
	assert.equal(sh(`sync_link "${release}"`).status, 0);
	for (const [service, port] of [
		['storefront', 4200],
		['api', 4000],
		['admin', 8080],
	]) {
		assert.match(
			readFileSync(join(root, 'link', 'upstreams', `${service}.conf`), 'utf8'),
			new RegExp(`^server ${service}:${port} resolve max_fails=3 fail_timeout=10s;$`, 'm'),
		);
	}
	assert.equal(
		sh(`write_upstream api saha-textile-api-2 saha-textile-api-1:down && reload_edge "${release}"`).status,
		0,
	);
	assert.match(
		readFileSync(join(root, 'link', 'upstreams', 'api.conf'), 'utf8'),
		/server saha-textile-api-1:4000 resolve down;/,
	);
	assert.match(
		readFileSync(join(dir, 'docker.log'), 'utf8'),
		/exec -T link sh -c nginx -t -q -c \/etc\/nginx\/link\/nginx\.conf && nginx -s reload -c \/etc\/nginx\/link\/nginx\.conf/,
	);
	// A link that does not take the lists keeps its own, with a warning; a link that reads none is not reloaded.
	writeFileSync(
		join(bin, 'docker'),
		`#!/bin/sh\ncase "$*" in *' ps '*) echo link0001 ;; *' exec '*) exit 1 ;; esac\nexit 0\n`,
	);
	assert.match(sh(`reload_edge "${release}"`).stderr, /The link did not take its new list of copies/);
	writeFileSync(join(root, 'link', 'nginx.conf'), 'stream {}\n');
	assert.equal(sh(`reload_edge "${release}"`).stderr, '');
	assert.ok(existsSync(join(root, 'edge', 'snippets', 'upstreams', 'api.conf')));
});

test(
	'links for real: a part on two servers, its lists included, passes nginx -t in the pinned image',
	{
		skip:
			spawnSync('docker', ['image', 'inspect', linkImage(ROOT)], { encoding: 'utf8' }).status !== 0 &&
			'the link image is not on this machine',
	},
	() => {
		const root = mkdtempSync(join(tmpdir(), 'parts-several-root-'));
		mkdirSync(join(root, 'docker/production/layouts'), { recursive: true });
		mkdirSync(join(root, 'scripts/deploy'), { recursive: true });
		cpSync(join(ROOT, 'scripts/deploy/internal-tls.sh'), join(root, 'scripts/deploy/internal-tls.sh'));
		writeFileSync(join(root, 'docker/production/layouts/production.yaml'), TEXT);
		const out = [];
		const err = [];
		const status = checkLinks({
			root,
			image: linkImage(ROOT),
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
		});
		assert.equal(status, 0, [...out, ...err].join('\n'));
		assert.match(out.at(-1) ?? '', /pass nginx -t in \S+ \(3 servers/);
	},
);
