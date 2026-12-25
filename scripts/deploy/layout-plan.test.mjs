import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	addAliases,
	bindVolume,
	dropVolumes,
	fillLink,
	keepDependsOn,
	readPart,
	renderCompose,
	serviceOf,
	setCopies,
} from './layout/compose.mjs';
import { EDGE_PORT, digitalOceanFirewall, firewallPlan, serverTags } from './layout/firewall.mjs';
import { defaultLayout, loadLayout, validateLayout } from './layout/layout.mjs';
import { PRIVATE_ADDRESS, renderLinkConf } from './layout/link.mjs';
import { searchKeyUid } from './layout/parts.mjs';
import { applyMove, buildPlan, describePlan } from './layout/plan.mjs';
import { LayoutError } from './layout/yaml.mjs';
import { ROOT } from './plan-layout.mjs';

const EXAMPLES = join(ROOT, 'docker/production/layouts/examples');
const example = (name, environment = 'production') => {
	const { layout } = loadLayout({ root: ROOT, environment, file: join(EXAMPLES, `${name}.yaml`) });
	assert.ok(layout, name);
	return layout;
};
const serverOf = (plan, name) => {
	const server = plan.servers.find((item) => item.name === name);
	assert.ok(server, name);
	return server;
};
const docker = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

test("one server: today's compose.yaml, word for word, and today's plan", () => {
	for (const environment of ['production', 'staging', 'development']) {
		const plan = buildPlan(defaultLayout(environment));
		const [server] = plan.servers;
		assert.equal(server.link, false);
		assert.equal(server.edge, true);
		assert.deepEqual(server.outbound, []);
		assert.deepEqual(server.aliases, {});
		assert.deepEqual(server.env, {});
		assert.equal(
			renderCompose(server, { copies: { api: 2, shop: 2 }, root: ROOT }),
			readFileSync(join(ROOT, 'docker/production/compose.yaml'), 'utf8'),
		);
	}
	const plan = buildPlan(example('one-server'));
	assert.equal(plan.verdict, 'go');
	// The API's search key has a fixed id on one server too (F-MEILI).
	assert.equal(plan.searchKeyUid, searchKeyUid('production'));
	assert.deepEqual(
		plan.waves.map((wave) => wave.name),
		['data', 'steps', 'apps', 'edges'],
	);
});

test('scenario 2 (grouped): links, names, certificates, secrets, images and waves', () => {
	const plan = buildPlan(example('grouped'));
	assert.equal(plan.multi, true);
	const web = serverOf(plan, 'web-1');
	const app = serverOf(plan, 'app-1');
	const db = serverOf(plan, 'db-1');
	assert.deepEqual(web.outbound, [
		{ part: 'api', server: 'app-1', port: 4000, names: ['api', 'api.production.internal'] },
	]);
	assert.deepEqual(
		app.outbound.map((out) => `${out.part}>${out.server}:${out.names.join(',')}`),
		[
			'mongo>db-1:mongo.production.internal',
			'redis>db-1:redis.production.internal',
			'search>db-1:search.production.internal',
			'shop>web-1:storefront,shop.production.internal',
		],
	);
	assert.deepEqual(
		db.inbound.map((item) => `${item.part}:${item.port}<${item.from}`),
		['mongo:27017<app-1', 'redis:6379<app-1', 'search:7700<app-1'],
	);
	assert.deepEqual(db.aliases.mongo, ['mongo.production.internal', 'db-1.mongo.production.internal']);
	assert.deepEqual(db.certificate, [
		'db-1.production.internal',
		'mongo.production.internal',
		'redis.production.internal',
		'search.production.internal',
		'db-1.mongo.production.internal',
		'db-1.redis.production.internal',
		'db-1.search.production.internal',
	]);
	assert.deepEqual(app.env, {
		MONGODB_HOST: 'mongo.production.internal',
		REDIS_HOST: 'redis.production.internal',
		MEILISEARCH_HOST: 'http://search.production.internal:7700',
	});
	assert.deepEqual(web.secrets, [
		'origin.pem',
		'origin.key',
		'origin-ca.pem',
		'cloudflare-client-ca.pem',
		'do-dns-token',
	]);
	assert.ok(db.secrets.includes('data.env') && !db.secrets.includes('api.env'));
	assert.deepEqual(app.images, ['API_IMAGE', 'OPS_IMAGE']);
	assert.equal(db.dataVolume, '/mnt/saha_textile_production_db_1_data');
	assert.equal(web.dataVolume, null);
	assert.deepEqual(plan.waves, [
		{ name: 'data', servers: ['db-1'] },
		{ name: 'steps', servers: ['app-1'] },
		{ name: 'apps', servers: ['app-1'] },
		{ name: 'apps', servers: ['web-1'] },
		{ name: 'edges', servers: ['web-1', 'app-1'] },
	]);
	assert.match(plan.searchKeyUid ?? '', /^[0-9a-f-]{36}$/);
	const words = describePlan(plan, { today: '2026-12-06' });
	assert.equal(words.at(-1), 'Plan: go.');
	assert.ok(words.includes('  db-1 (blr1, s-4vcpu-8gb, 100 GB volume): mongo, redis and search + link'));
	assert.ok(words.includes('  ✓ every guideline is met'));
});

test('from one server to grouped: forwarding, DNS, moves listed, and leaving servers retired', () => {
	const plan = buildPlan(example('grouped'), { previous: defaultLayout('production') });
	const old = serverOf(plan, 'saha-textile-production');
	assert.equal(old.leaving, true);
	assert.deepEqual(old.forwards, ['api', 'shop', 'admin']);
	assert.deepEqual(old.services, ['edge', 'link']);
	assert.deepEqual(
		plan.dns.map((item) => `${item.host}>${item.to}`),
		['API_HOST>app-1', 'STOREFRONT_HOST>web-1', 'ADMIN_HOST>web-1'],
	);
	const kinds = plan.changes.map((change) => change.kind);
	for (const kind of ['new-server', 'server-leaves', 'data-move', 'part-moves', 'dns', 'link'])
		assert.ok(kinds.includes(kind), kind);
	const back = buildPlan(example('grouped'), { previous: example('apart') });
	assert.deepEqual(back.waves.at(-1), { name: 'retire', servers: ['app-2', 'cache-1', 'search-1'] });
	assert.equal(serverOf(back, 'app-2').link, false);
	assert.ok(
		describePlan(back, { today: '2026-12-06' }).includes('  app-2 (blr1, s-2vcpu-4gb): leaves: its parts stop'),
	);
	assert.ok(back.changes.some((change) => change.words === 'app-2 leaves the layout; its parts stop.'));
	const removed = validateLayout({
		version: 1,
		environment: 'production',
		servers: { a: { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop'] } },
		copies: { api: 1, shop: 3 },
	}).layout;
	const changed = buildPlan(/** @type {any} */ (removed), { previous: defaultLayout('production') });
	assert.ok(
		changed.changes.some((change) => change.words === 'mongo no longer runs (it ran on saha-textile-production).'),
	);
	assert.ok(changed.changes.some((change) => change.words === 'shop: 2 → 3 copies.'));
	assert.ok(changed.changes.some((change) => change.words === 'api: 2 → 1 copies.'));
	const added = buildPlan(example('grouped'), {
		previous: changed.servers.length ? /** @type {any} */ (removed) : null,
	});
	assert.ok(added.changes.some((change) => change.words === 'mongo is new, on db-1.'));
});

test('a plan that stops says so, with the lines to accept its warnings', () => {
	const layout = example('grouped');
	const plan = buildPlan({ ...layout, copies: { api: 1, shop: 2 } }, { facts: { running: { mongo: 'db-0' } } });
	assert.equal(plan.verdict, 'stop');
	const words = describePlan(plan, { today: '2026-12-06' });
	assert.ok(words.some((line) => line.startsWith('  ✗ stops: mongo runs on db-0')));
	assert.ok(words.includes('  ! warns: One copy of the API instead of two.'));
	assert.ok(words.includes('    date: 2026-12-06'));
	assert.equal(words.at(-1), 'Plan: stopped. Nothing was deployed.');
	const accepted = buildPlan(example('one-server'));
	assert.ok(
		describePlan(accepted, { today: 'x' }).some((line) => line.startsWith('      accepted by owner on 2026-12-06')),
	);
	const defaults = describePlan(buildPlan(defaultLayout('staging')), { today: 'x' });
	assert.match(defaults[0], /no layout file/);
	assert.ok(!defaults.some((line) => line.includes('To go ahead anyway')));
});

test('a server that cannot hold its parts stops the plan, also where no layout file was read', () => {
	const layout = defaultLayout('production');
	assert.equal(buildPlan(layout).verdict, 'go');
	const plan = buildPlan({ ...layout, servers: [{ ...layout.servers[0], size: 's-2vcpu-4gb' }] });
	assert.equal(plan.verdict, 'stop');
	const words = describePlan(plan, { today: 'x' });
	assert.ok(words.some((line) => line.includes('(s-2vcpu-4gb) cannot hold its parts')));
	assert.equal(words.at(-1), 'Plan: stopped. Nothing was deployed.');
});

test('a move: the joining copy, then the staying copy, reached by member names', () => {
	const join = buildPlan(example('grouped'), { moving: { part: 'mongo', from: 'db-1', to: 'app-1', phase: 'join' } });
	const app = serverOf(join, 'app-1');
	const db = serverOf(join, 'db-1');
	assert.deepEqual(app.aliases.mongo, ['app-1.mongo.production.internal']);
	assert.deepEqual(db.aliases.mongo, ['mongo.production.internal', 'db-1.mongo.production.internal']);
	assert.equal(app.services[0], 'mongo');
	assert.ok(app.secrets.includes('mongo-keyfile') && app.secrets.includes('data.env'));
	// app-1 already reached mongo on db-1: one listener, both names.
	assert.deepEqual(app.outbound.find((out) => out.part === 'mongo')?.names, [
		'mongo.production.internal',
		'db-1.mongo.production.internal',
	]);
	// db-1 reaches the API for the environment's change lock (F-GLOBAL-LOCK), and the joining copy by its member name.
	assert.deepEqual(db.outbound, [
		{ part: 'api', server: 'app-1', port: 4000, names: ['api', 'api.production.internal'] },
		{ part: 'mongo', server: 'app-1', port: 27017, names: ['app-1.mongo.production.internal'] },
	]);
	assert.ok(app.certificate.includes('app-1.mongo.production.internal'));
	assert.deepEqual(join.moving, { part: 'mongo', from: 'db-1', to: 'app-1', phase: 'join' });

	const tools = {
		...example('grouped'),
		servers: [
			...example('grouped').servers,
			{ name: 'db-2', region: 'blr1', size: 's-1vcpu-1gb', parts: [], volume: 10 },
		],
	};
	const sw = buildPlan(tools, { moving: { part: 'redis', from: 'db-2', to: 'db-1', phase: 'switch' } });
	const db2 = serverOf(sw, 'db-2');
	assert.deepEqual(db2.aliases.redis, ['db-2.redis.production.internal']);
	assert.equal(db2.dataVolume, '/mnt/saha_textile_production_db_2_data');
	assert.deepEqual(db2.services, ['redis', 'link']);
	assert.throws(
		() => applyMove(sw.servers, { part: 'api', from: 'db-1', to: 'db-2', phase: 'join' }, 'production'),
		LayoutError,
	);
	assert.throws(
		() => applyMove(sw.servers, { part: 'mongo', from: 'db-1', to: 'nope', phase: 'join' }, 'production'),
		LayoutError,
	);
	assert.throws(
		() => applyMove(sw.servers, { part: 'mongo', from: 'db-1', to: 'db-1', phase: 'join' }, 'production'),
		LayoutError,
	);
	const again = buildPlan(example('grouped'), {
		moving: { part: 'search', from: 'db-1', to: 'app-1', phase: 'switch' },
	});
	assert.equal(serverOf(again, 'db-1').parts.filter((part) => part === 'search').length, 1);
});

test('the compose pieces: depends_on, copies, names, volumes, the link', () => {
	assert.deepEqual(readPart('#: note\n# header\n\nservices:\n  a:\n    x: 1\n\n\n'), {
		preamble: ['# header'],
		sections: [{ key: 'services', line: 'services:', body: ['  a:', '    x: 1'] }],
	});
	assert.throws(() => serviceOf(['  # nothing']), LayoutError);
	const block = [
		'  api:',
		'    scale: 2',
		'    depends_on:',
		'      mongo: { condition: service_healthy }',
		'      redis:',
		'        condition: service_healthy',
		'    networks: [private]',
	];
	assert.deepEqual(keepDependsOn(block, new Set(['mongo', 'redis'])), block);
	assert.deepEqual(keepDependsOn(block, new Set(['redis'])), [
		'  api:',
		'    scale: 2',
		'    depends_on:',
		'      redis:',
		'        condition: service_healthy',
		'    networks: [private]',
	]);
	assert.deepEqual(keepDependsOn(block, new Set()), ['  api:', '    scale: 2', '    networks: [private]']);
	assert.deepEqual(keepDependsOn(['  e:', '    depends_on:', '      # a note', '      a: {}'], new Set(['a'])), [
		'  e:',
		'    depends_on:',
		'      a: {}',
	]);
	assert.deepEqual(keepDependsOn(['  e:', '    depends_on: [a, b]'], new Set(['a', 'b'])), [
		'  e:',
		'    depends_on: [a, b]',
	]);
	assert.deepEqual(keepDependsOn(['  e:', '    depends_on: [a, b]'], new Set(['b'])), [
		'  e:',
		'    depends_on: [b]',
	]);
	assert.deepEqual(keepDependsOn(['  e:', '    depends_on: [a, b]', '    x: 1'], new Set()), ['  e:', '    x: 1']);
	assert.deepEqual(keepDependsOn(['  e:'], new Set()), ['  e:']);
	assert.deepEqual(setCopies(block, 1)[1], '    scale: 1');
	assert.deepEqual(addAliases(['  m:', '    networks: [private]'], ['a', 'b']), [
		'  m:',
		'    networks:',
		'      private:',
		'        aliases:',
		'          - a',
		'          - b',
	]);
	assert.throws(() => addAliases(['  m:'], ['a']), /no "networks: \[private\]"/);
	assert.deepEqual(dropVolumes(['  ops:', '    volumes:', '      - a:/a', '      - b:/b', '    x: 1']), [
		'  ops:',
		'    x: 1',
	]);
	assert.deepEqual(dropVolumes(['  ops:']), ['  ops:']);
	assert.deepEqual(
		bindVolume(['  mongo_data:']).at(-1),
		'      device: ${DATA_VOLUME_PATH:?the layout sets DATA_VOLUME_PATH}/mongo_data',
	);
	assert.throws(() => bindVolume(['  a:', '    x: 1']), LayoutError);
	const link = [
		'  link:',
		'    networks:',
		'      private:',
		'        aliases:',
		"          - '@@ALIASES@@'",
		'    ports:',
		"      - '@@PORTS@@'",
	];
	assert.deepEqual(fillLink(link, /** @type {any} */ ({ outbound: [], inbound: [] })), [
		'  link:',
		'    networks: [private]',
	]);
	assert.deepEqual(
		fillLink(link, /** @type {any} */ ({ outbound: [{ names: ['x'] }], inbound: [{ port: 4000 }] })).slice(-3),
		['          - x', '    ports:', "      - '${PRIVATE_IP:?the layout sets PRIVATE_IP}:4000:14000'"],
	);
	const server = serverOf(buildPlan(example('grouped')), 'web-1');
	assert.throws(
		() =>
			renderCompose(server, {
				copies: { api: 2, shop: 2 },
				read: (part) =>
					part === 'ops'
						? 'profiles:\n  x: 1\n'
						: readFileSync(join(ROOT, `docker/production/parts/${part}.yaml`), 'utf8'),
			}),
		/parts\/ops\.yaml has a profiles section/,
	);
});

test(
	'every generated compose file is one Docker Compose accepts',
	{ skip: !docker && 'Docker is not installed' },
	() => {
		const dir = mkdtempSync(join(tmpdir(), 'layout-compose-'));
		const env = {
			...process.env,
			SAHA_TEXTILE_ROOT: '/opt/saha-textile',
			...Object.fromEntries(
				[
					'API_IMAGE',
					'STOREFRONT_IMAGE',
					'ADMIN_IMAGE',
					'OPS_IMAGE',
					'PORTAL_IMAGE',
					'PORTAL_ANSWERS_IMAGE',
					'CONSOLE_IMAGE',
				].map((name) => [name, 'registry.test/x@sha256:0']),
			),
			DEPLOY_ENV: 'production',
			STOREFRONT_HOST: 'shop.test',
			ADMIN_HOST: 'admin.test',
			API_HOST: 'api.test',
			EDGE_PORT: '443',
			CDN_HOST: 'cdn.test',
			SPACES_HOST: 'spaces.test',
			CCAVENUE_HOST: 'pay.test',
			PRIVATE_IP: '10.0.0.5',
			DATA_VOLUME_PATH: '/mnt/data',
		};
		for (const [name, environment] of [['apart'], ['grouped'], ['api-with-database'], ['tools', 'tools']]) {
			const plan = buildPlan(example(name, environment), {
				moving: name === 'grouped' ? { part: 'mongo', from: 'db-1', to: 'app-1', phase: 'join' } : null,
			});
			for (const server of plan.servers) {
				const folder = join(dir, name, server.name);
				mkdirSync(join(folder, 'secrets'), { recursive: true });
				mkdirSync(join(folder, 'public'));
				for (const secret of ['api.env', 'backup.env', 'console.env', 'portal-service.env'])
					writeFileSync(join(folder, 'secrets', secret), '');
				writeFileSync(join(folder, 'public', 'storefront.env'), '');
				writeFileSync(
					join(folder, 'compose.yaml'),
					renderCompose(server, { copies: { api: 2, shop: 2 }, root: ROOT }),
				);
				const result = spawnSync(
					'docker',
					['compose', '-f', 'compose.yaml', '--profile', 'ops', 'config', '--quiet'],
					{ cwd: folder, env, encoding: 'utf8' },
				);
				assert.equal(result.status, 0, `${name}/${server.name}: ${result.stderr}`);
			}
		}
		assert.ok(readdirSync(join(dir, 'grouped')).length === 3);
	},
);

test("the link's settings: out over TLS to private addresses, in with client certificates", () => {
	const plan = buildPlan(example('grouped'));
	const addresses = { 'web-1': '10.0.0.11', 'app-1': '10.0.0.12', 'db-1': '10.0.0.21' };
	const app = renderLinkConf(serverOf(plan, 'app-1'), { environment: 'production', addresses });
	assert.match(
		app,
		/# Out: mongo on db-1, as mongo\.production\.internal\.\n\tserver \{\n\t\tlisten 27017;\n\t\tproxy_pass 10\.0\.0\.21:27017;\n\t\tproxy_ssl on;\n\t\tproxy_ssl_name mongo\.production\.internal;/,
	);
	// A public part through the same list of copies as the edge (lib.sh writes upstreams/api.conf); data parts by name.
	assert.match(
		app,
		/# In: api here, for web-1, db-1\.\n\tupstream in_api \{\n\t\tzone in_api 64k;\n\t\tinclude \/etc\/nginx\/link\/upstreams\/api\.conf;\n\t\}\n\tserver \{\n\t\tlisten 14000 ssl;\n\t\tproxy_pass in_api;/,
	);
	const db = renderLinkConf(serverOf(plan, 'db-1'), { environment: 'production', addresses });
	assert.match(db, /# In: mongo here, for app-1\.\n\tserver \{\n\t\tlisten 37017 ssl;\n\t\tset \$part mongo:27017;/);
	// Every link asks for a name again a second after an answer it could not use (the running link below shows it).
	for (const conf of [app, db])
		assert.match(conf, /\n\tresolver 127\.0\.0\.11 valid=5s ipv6=off;\n\t# [^\n]+\n\tresolver_timeout 1s;\n/);
	assert.match(app, /ssl_verify_client on;/);
	assert.throws(
		() => renderLinkConf(serverOf(plan, 'app-1'), { environment: 'production', addresses: { 'db-1': '8.8.8.8' } }),
		/db-1 has no private address/,
	);
	const lone = renderLinkConf(/** @type {any} */ ({ name: 'x', outbound: [], inbound: [] }), {
		environment: 'staging',
		addresses: {},
	});
	assert.match(lone, /Nothing crosses servers/);
	for (const good of ['10.0.0.1', '172.16.5.4', '172.31.255.255', '192.168.1.1'])
		assert.ok(PRIVATE_ADDRESS.test(good), good);
	for (const bad of ['172.32.0.1', '8.8.8.8', '10.0.0.256', '192.169.0.1'])
		assert.ok(!PRIVATE_ADDRESS.test(bad), bad);
});

/**
 * A stand-in for the server's own resolver, which Docker's DNS asks about a name no container answers to: every
 * question gets a failure (code 2) and no record.
 */
const FAILING_RESOLVER = `const socket = require('dgram').createSocket('udp4');
socket.on('message', (question, from) => {
	// The header is 12 bytes; the name's labels end at a zero byte, and the type and class follow in 4 more.
	let end = 12;
	while (question[end]) end += question[end] + 1;
	const answer = Buffer.from(question.subarray(0, end + 5));
	answer[2] = 0x81; answer[3] = 0x82;
	answer.writeUInt16BE(0, 6); answer.writeUInt16BE(0, 8); answer.writeUInt16BE(0, 10);
	socket.send(answer, from.port, from.address);
}).bind(53);
`;

test(
	'a running link asks for a public part’s copies again a second after the server’s resolver answered a failure',
	{ skip: !docker && 'Docker is not installed', timeout: 120_000 },
	() => {
		// app-1's link of the grouped example, as a release holds it: its settings, its certificate, and the API's list
		// by name as bin/lib.sh writes it at first. No container answers to `api` here, so Docker's DNS passes the link's
		// question on to the server's resolver, which is the stand-in.
		const server = serverOf(buildPlan(example('grouped')), 'app-1');
		const dir = mkdtempSync(join(tmpdir(), 'link-resolver-'));
		const tls = (args) => {
			const made = spawnSync('bash', [join(ROOT, 'scripts/deploy/internal-tls.sh'), ...args], {
				encoding: 'utf8',
			});
			assert.equal(made.status, 0, made.stderr);
		};
		tls(['ca', join(dir, 'authority'), 'production']);
		tls(['issue', join(dir, 'authority'), join(dir, 'link', 'certs'), ...server.certificate]);
		const conf = renderLinkConf(server, {
			environment: 'production',
			addresses: { 'web-1': '10.0.0.11', 'app-1': '10.0.0.12', 'db-1': '10.0.0.21' },
		});
		assert.deepEqual(conf.match(/upstreams\/\w+\.conf/g), ['upstreams/api.conf']);
		writeFileSync(join(dir, 'link', 'nginx.conf'), conf);
		mkdirSync(join(dir, 'link', 'upstreams'));
		writeFileSync(
			join(dir, 'link', 'upstreams', 'api.conf'),
			'server api:4000 resolve max_fails=3 fail_timeout=10s;\n',
		);
		writeFileSync(join(dir, 'resolver.js'), FAILING_RESOLVER);
		const image = /^\s+image: (\S+)$/m.exec(
			readFileSync(join(ROOT, 'docker/production/parts/link.yaml'), 'utf8'),
		)?.[1];
		const nodeImage = /^ARG NODE_IMAGE=(\S+)$/m.exec(
			readFileSync(join(ROOT, 'docker/images/Dockerfile'), 'utf8'),
		)?.[1];
		assert.ok(image && nodeImage);
		const tag = `saha-textile-link-test-${process.pid}`;
		const run = (args) => spawnSync('docker', args, { encoding: 'utf8' });
		const names = [`${tag}-resolver`, `${tag}-link`];
		try {
			assert.equal(run(['network', 'create', tag]).status, 0);
			const resolver = run([
				'run',
				'-d',
				'--name',
				names[0],
				'--network',
				tag,
				'-v',
				`${join(dir, 'resolver.js')}:/resolver.js:ro`,
				nodeImage,
				'node',
				'/resolver.js',
			]);
			assert.equal(resolver.status, 0, resolver.stderr);
			const address = run([
				'inspect',
				'--format',
				'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
				names[0],
			]).stdout.trim();
			const link = run([
				'run',
				'-d',
				'--name',
				names[1],
				'--network',
				tag,
				// The resolver Docker's DNS asks, for this container, about a name it does not know itself.
				'--dns',
				address,
				'-v',
				`${join(dir, 'link')}:/etc/nginx/link:ro`,
				image,
				'nginx',
				'-c',
				'/etc/nginx/link/nginx.conf',
				'-g',
				'daemon off;',
			]);
			assert.equal(link.status, 0, link.stderr);
			// The link's own lines, each with Nginx's time: wait for the second one.
			const wrote = () => run(['logs', names[1]]).stderr;
			const heard = () =>
				[
					...wrote().matchAll(/^(\S+) (\S+) \[error\] .* api could not be resolved \(2: Server failure\)$/gm),
				].map(([, day, time]) => Date.parse(`${day.replaceAll('/', '-')}T${time}Z`));
			for (let i = 0; i < 150 && heard().length < 2; i += 1) spawnSync('sleep', ['0.1']);
			const [first, second] = heard();
			assert.ok(second, `the link asked for the API's copies a second time. It wrote:\n${wrote()}`);
			// A second apart by the setting (a little more on a busy machine); 30 with Nginx's own limit.
			assert.ok(second - first < 10_000, `asked again ${(second - first) / 1000} s later. It wrote:\n${wrote()}`);
		} finally {
			run(['rm', '-f', ...names]);
			run(['network', 'rm', tag]);
		}
	},
);

test('the Cloud Firewall: the edge from Cloudflare, each link port from its named servers only', () => {
	const plan = buildPlan(example('grouped'));
	const db = firewallPlan(serverOf(plan, 'db-1'), 'production');
	assert.deepEqual(db, {
		server: 'db-1',
		name: 'saha-textile-production-db-1',
		tag: 'saha-textile-production-db-1',
		inbound: [
			{ port: 27017, from: { servers: ['app-1'], tags: ['saha-textile-production-app-1'] } },
			{ port: 6379, from: { servers: ['app-1'], tags: ['saha-textile-production-app-1'] } },
			{ port: 7700, from: { servers: ['app-1'], tags: ['saha-textile-production-app-1'] } },
		],
	});
	const web = firewallPlan(serverOf(plan, 'web-1'), 'production');
	assert.deepEqual(web.inbound[0], { port: EDGE_PORT, from: { cloudflare: true } });
	const ranges = [
		'173.245.48.0/20',
		'103.21.244.0/22',
		'103.22.200.0/22',
		'103.31.4.0/22',
		'141.101.64.0/18',
		'2400:cb00::/32',
		'junk',
	];
	const body = digitalOceanFirewall(web, ranges);
	assert.deepEqual(body.inbound_rules[0], {
		protocol: 'tcp',
		ports: '443',
		sources: { addresses: ranges.slice(0, 6) },
	});
	// The edge's private health listener, for the other servers' watchers (several servers only).
	assert.deepEqual(body.inbound_rules[1], {
		protocol: 'tcp',
		ports: '8091',
		sources: { tags: ['saha-textile-production-app-1', 'saha-textile-production-db-1'] },
	});
	assert.deepEqual(serverOf(plan, 'web-1').checkedBy, ['app-1', 'db-1']);
	assert.deepEqual(serverOf(plan, 'db-1').checkedBy, [], 'no edge, nothing to ask');
	assert.deepEqual(body.inbound_rules[2], {
		protocol: 'tcp',
		ports: '4200',
		sources: { tags: ['saha-textile-production-app-1'] },
	});
	assert.equal(body.outbound_rules.length, 3);
	assert.throws(() => digitalOceanFirewall(web, ['1.1.1.1/32']), /ranges could not be read/);
	assert.equal(digitalOceanFirewall(db, []).inbound_rules.length, 3);
	assert.deepEqual(serverTags('staging', 'a'), ['saha-textile', 'saha-textile-staging', 'saha-textile-staging-a']);
});
