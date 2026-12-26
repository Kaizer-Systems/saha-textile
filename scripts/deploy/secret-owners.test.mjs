/**
 * Who may read each secret file on a server (lib.sh secret_owner and own_secrets, run by deploy.sh and by a layout's
 * stage wave on the release's secrets/ and env/ before any container starts, and by sync_data_secrets on
 * data-secrets/): each file belongs to the user its container runs as and is readable by that user alone (0400).
 * Compose mounts a secret as the file itself, so a root-owned 0600 file stops MongoDB's first start, leaves the API with
 * no settings and the scaler with no operations key.
 *
 * Each server's release is written as a layout writes it, for one server and for three, and its files are owned as a
 * server owns them: as root, on a Docker volume, so the owners and modes are Linux's also on a Mac, where Docker
 * Desktop shows every shared file as readable. Then every service that mounts a secret (its compose file, resolved by
 * Compose) reads it as the user its image runs as, and another user cannot. The users are checked against the images.
 * The Docker parts are skipped where Docker is not installed.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

import { validateLayout } from './layout/layout.mjs';
import { buildPlan } from './layout/plan.mjs';
import { writeServerRelease } from './layout/split.mjs';
import { ROOT } from './plan-layout.mjs';

const BIN = join(ROOT, 'docker/production/bin');
const PARTS = join(ROOT, 'docker/production/parts');
const DIGEST = `@sha256:${'a'.repeat(64)}`;
const part = (name) => readFileSync(join(PARTS, `${name}.yaml`), 'utf8');
/** The first image a part names outright (not through a release setting). */
const imageOf = (name) => /image: ([^\s$]\S*)/.exec(part(name))?.[1] ?? name;
const DOCKERFILE = readFileSync(join(ROOT, 'docker/images/Dockerfile'), 'utf8');
const NODE_IMAGE = /^ARG NODE_IMAGE=(\S+)$/m.exec(DOCKERFILE)?.[1] ?? 'node';
const MONGO_IMAGE = imageOf('mongo');
const REDIS_IMAGE = imageOf('redis');
const SEARCH_IMAGE = imageOf('search');
const TUNNEL_IMAGE = imageOf('portal');
const SCALER_DOCKERFILE = readFileSync(join(ROOT, 'docker/server-scaler/Dockerfile'), 'utf8');

/**
 * The rule, said once more: the API's and the scaler's settings to node, the database's files to mongodb, a tunnel's
 * token to nonroot, the rest (env/rotation.env too) to root.
 */
const ownerOf = (file) =>
	['api.env', 'scaler.env'].includes(file)
		? 1000
		: file.startsWith('mongo-')
			? 999
			: file.endsWith('-tunnel-token')
				? 65532
				: 0;

/**
 * How each service that mounts a secret reads it: an image with the same user, and that user. The API and the worker
 * run the API image and the scaler its own (each the node image with USER node), MongoDB reads its _FILE settings
 * after dropping to mongodb, Redis and its Sentinels run as root (the part's `sh -c` keeps the image's entrypoint from
 * dropping to redis), search runs as root, and cloudflared as distroless's nonroot user (its image has no shell, so
 * another image reads as that user).
 */
const READERS = {
	api: { image: NODE_IMAGE, user: 'node' },
	worker: { image: NODE_IMAGE, user: 'node' },
	mongo: { image: MONGO_IMAGE, user: 'mongodb' },
	redis: { image: REDIS_IMAGE, user: 'root' },
	'redis-sentinel': { image: REDIS_IMAGE, user: 'root' },
	meilisearch: { image: SEARCH_IMAGE, user: 'root' },
	'portal-tunnel': { image: NODE_IMAGE, user: '65532' },
	'console-tunnel': { image: NODE_IMAGE, user: '65532' },
	scaler: { image: NODE_IMAGE, user: 'node' },
};

/** Every file a release's secrets/ can carry. */
const RELEASE_FILES = {
	'api.env':
		'MONGODB_DB_NAME=shop\nMONGODB_USERNAME=shop_app\nREDIS_SENTINEL_PASSWORD=sentinel-password\nOPS_TOKEN=ops-token\nSHOP_SERVER_TOKEN=shop-token\n',
	'backup.env': 'BACKUP_BUCKET=saha-textile-backups\n',
	'mongo-keyfile': 'a2V5a2V5a2V5\n',
	'mongo-root-username': 'root\n',
	'mongo-root-password': 'root-password\n',
	'mongo-app-password': 'app-password\n',
	'mongo-monitor-password': 'monitor-password\n',
	'redis-password': 'redis-password\n',
	'meilisearch.toml': 'master_key = "0123456789abcdef0123"\n',
	'portal-tunnel-token': 'portal-token\n',
	'console-tunnel-token': 'console-token\n',
	'console.env': 'INFISICAL_CLIENT_ID=console\n',
	'portal-service.env': 'PORTAL_ACCESS_TEAM=saha-textile\n',
	'cloudflare-dns-token': 'dns-token\n',
};

const sourceLib = (script, ...args) =>
	spawnSync('bash', ['-c', `source "${join(BIN, 'lib.sh')}"; ${script}`, 'lib', ...args], { encoding: 'utf8' });

test('secret_owner: the API’s and the scaler’s settings to node, the database’s files to mongodb, a tunnel’s token to nonroot, the rest to root', () => {
	const names = [
		...Object.keys(RELEASE_FILES),
		'data.env',
		'ops-lock.env',
		'storefront.env',
		'redis-sentinel-password',
		'scaler.env',
		'rotation.env',
	];
	const owners = sourceLib('for name; do printf "%s %s\\n" "$name" "$(secret_owner "$name")"; done', ...names);
	assert.equal(owners.status, 0, owners.stderr);
	assert.equal(owners.stdout, names.map((name) => `${name} ${ownerOf(name)}\n`).join(''));
	// Only root gives a file away: run as anyone else (the production proof on a Mac), nothing changes.
	if (process.getuid?.() !== 0) {
		const dir = mkdtempSync(join(tmpdir(), 'owners-'));
		writeFileSync(join(dir, 'api.env'), 'A=1\n');
		chmodSync(join(dir, 'api.env'), 0o644);
		assert.equal(sourceLib('own_secrets "$1" "$1/env"', dir).status, 0);
		assert.equal(statSync(join(dir, 'api.env')).mode & 0o777, 0o644);
	}
	assert.equal(sourceLib('own_secrets /no/such/folder').status, 0);
});

test('the deploy owns the release’s files before anything reads them, and data-secrets after each copy', () => {
	const deploy = readFileSync(join(BIN, 'deploy.sh'), 'utf8');
	// One server: right after the checks (the release folder's, then the machine's size and clock, which read no secret),
	// before the data services' copies are made and before any container starts.
	assert.match(
		deploy,
		/\ncheck_inputs\n(?:#.*\n)*check_server_size "\$RELEASE"\n(?:#.*\n)*check_clock "\$RELEASE"\n(?:#.*\n)*own_secrets "\$SECRETS" "\$RELEASE\/env"\nsync_data_secrets\n/,
	);
	assert.match(deploy, /\tdone\n\town_secrets "\$DATA_SECRETS"\n\}\n/);
	// A layout: every server's stage wave, after its checks and before any wave starts a container.
	assert.match(
		readFileSync(join(BIN, 'deploy-wave.sh'), 'utf8'),
		/\nwave_stage\(\) \{\n\tcheck_layout_release\n(?:\t#.*\n)*\tcheck_server_size "\$RELEASE"\n(?:\t#.*\n)*\tcheck_clock "\$RELEASE"\n(?:\t#.*\n)*\town_secrets "\$SECRETS" "\$RELEASE\/env"\n/,
	);
});

// ---- On Linux, in the images ------------------------------------------------------------------------------------

const dockerHere = spawnSync('docker', ['version'], { encoding: 'utf8' }).status === 0;
const skip = !dockerHere && 'Docker is not installed';
// SAHA_TEXTILE_ROOT for Compose, as bin/lib.sh sets it on a server.
const docker = (args, input = '') =>
	spawnSync('docker', args, {
		encoding: 'utf8',
		input,
		timeout: 300_000,
		env: { ...process.env, SAHA_TEXTILE_ROOT: '/opt/saha-textile' },
	});

/**
 * A Docker volume holding <files> owned as the files arrive on a server (root's 0600, receive-release.sh unpacks them
 * as root) and then, unless `own` is false, as the deploy owns them (lib.sh own_secrets, as root). Answers each file's
 * name, owner and mode, sorted.
 */
function volumeOf(volume, files, own = true) {
	const lines = Object.entries(files)
		.map(([name, text]) => `${name} ${Buffer.from(text).toString('base64')}\n`)
		.join('');
	const made = docker(
		[
			'run',
			'--rm',
			'-i',
			'-v',
			`${volume}:/s`,
			'-v',
			`${BIN}:/st-bin:ro`,
			'--entrypoint',
			'bash',
			MONGO_IMAGE,
			'-c',
			`while read -r name data; do printf %s "$data" | base64 -d >"/s/$name"; chmod 0600 "/s/$name"; done
			${own ? 'source /st-bin/lib.sh && own_secrets /s' : ':'}
			cd /s && stat -c '%n %u %a' * | sort`,
		],
		lines,
	);
	assert.equal(made.status, 0, made.stderr);
	return made.stdout;
}

/** Which of <files> in <volume> the user can read with the image: `<file> read` or `<file> shut`, one a line. */
const readsAs = (volume, image, user, files) =>
	docker([
		'run',
		'--rm',
		'--user',
		user,
		'-v',
		`${volume}:/v:ro`,
		'--entrypoint',
		'sh',
		image,
		'-c',
		'for f; do if cat "/v/$f" >/dev/null 2>&1; then echo "$f read"; else echo "$f shut"; fi; done',
		'sh',
		...files,
	]);

/** Each server's release for a layout, written as the deploy job writes it (scripts/deploy/layout/split.mjs). */
function serverReleases(raw) {
	const dir = mkdtempSync(join(tmpdir(), 'owners-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(
		join(release, 'release.env'),
		['API', 'STOREFRONT', 'ADMIN', 'OPS', 'PORTAL', 'PORTAL_ANSWERS', 'CONSOLE', 'SCALER']
			.map((name) => `${name}_IMAGE=registry.test/${name.toLowerCase()}${DIGEST}\n`)
			.join('') +
			['STOREFRONT_HOST', 'ADMIN_HOST', 'API_HOST', 'CDN_HOST', 'SPACES_HOST', 'CCAVENUE_HOST']
				.map((name) => `${name}=${name.toLowerCase().replace('_host', '')}.saha-textile.test\n`)
				.join('') +
			['SITE_URL', 'API_URL', 'ADMIN_URL'].map((name) => `${name}=https://saha-textile.test\n`).join('') +
			'DEPLOY_ENV=production\nEDGE_PORT=443\n',
	);
	for (const [name, text] of Object.entries(RELEASE_FILES)) writeFileSync(join(release, 'secrets', name), text);
	const { layout, problems } = validateLayout(raw, { fit: false });
	assert.deepEqual(problems, []);
	const plan = buildPlan(/** @type {import('./layout/layout.mjs').Layout} */ (layout));
	return plan.servers.map((server) => {
		const out = join(dir, server.name);
		writeServerRelease({
			release,
			plan,
			server,
			copies: /** @type {import('./layout/layout.mjs').Layout} */ (layout).copies,
			layoutText: 'x\n',
			out,
			addresses: { 'data-1': '10.0.0.1', 'web-1': '10.0.0.2', 'tools-1': '10.0.0.3' },
			certificate: { ca: 'CA\n', cert: 'CERT\n', key: 'KEY\n' },
			root: ROOT,
		});
		mkdirSync(join(out, 'public'), { recursive: true });
		writeFileSync(join(out, 'public', 'storefront.env'), '');
		return { name: server.name, out };
	});
}

/** A server's compose file as Compose resolves it. */
function composeConfig(out) {
	const config = docker([
		'compose',
		'--project-directory',
		out,
		'--env-file',
		join(out, 'release.env'),
		'-f',
		join(out, 'compose.yaml'),
		'config',
		'--format',
		'json',
	]);
	assert.equal(config.status, 0, config.stderr);
	return JSON.parse(config.stdout);
}

/** Every secret each service mounts on that server, by the host file's name. */
function mountsOf(out) {
	const { services, secrets } = composeConfig(out);
	/** @type {Record<string, string[]>} */
	const mounts = {};
	for (const [service, settings] of Object.entries(services)) {
		if (!settings.secrets) continue;
		mounts[service] = settings.secrets.map((secret) => basename(secrets[secret.source].file));
	}
	return mounts;
}

/** Three servers: the database and the apps, the shop and the portal, the console; Redis with its Sentinels. */
const THREE_SERVERS = {
	version: 1,
	environment: 'production',
	servers: {
		'data-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search', 'api', 'worker'] },
		'web-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['shop', 'admin', 'redis', 'portal'] },
		'tools-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['redis', 'console'] },
	},
	copies: { redis: 3 },
};

test(
	'each server’s secret files on Linux: its reader’s alone (0400), read by every service that mounts them, shut to anyone else',
	{ skip, timeout: 600_000 },
	(t) => {
		const tag = `saha-textile-owners-${process.pid}`;
		const volumes = [];
		t.after(() => {
			if (volumes.length > 0) docker(['volume', 'rm', '-f', ...volumes]);
		});
		const servers = [
			// One server: the first production deploy, every part on it.
			...serverReleases({
				version: 1,
				environment: 'production',
				servers: {
					'data-1': {
						region: 'blr1',
						size: 's-4vcpu-8gb',
						parts: ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin', 'portal', 'console'],
					},
				},
			}).map((server) => ({ ...server, name: 'one server' })),
			...serverReleases(THREE_SERVERS),
		];
		const seen = new Set();
		for (const server of servers) {
			const files = Object.fromEntries(
				readdirSync(join(server.out, 'secrets')).map((name) => [
					name,
					readFileSync(join(server.out, 'secrets', name), 'utf8'),
				]),
			);
			const volume = `${tag}-${volumes.length}`;
			volumes.push(volume);
			assert.equal(
				volumeOf(volume, files),
				Object.keys(files)
					.sort()
					.map((name) => `${name} ${ownerOf(name)} 400\n`)
					.join(''),
				server.name,
			);
			const mounts = mountsOf(server.out);
			for (const [service, mounted] of Object.entries(mounts)) {
				const reader = READERS[/** @type {keyof typeof READERS} */ (service)];
				assert.ok(
					reader,
					`${service} mounts a secret: name the user it runs as in READERS and in lib.sh secret_owner`,
				);
				const read = readsAs(volume, reader.image, reader.user, mounted);
				assert.equal(read.status, 0, read.stderr);
				assert.equal(
					read.stdout,
					mounted.map((file) => `${file} read\n`).join(''),
					`${server.name}: ${service}`,
				);
				for (const file of mounted) seen.add(`${service} ${file}`);
			}
			const stranger = readsAs(volume, NODE_IMAGE, '4242:4242', Object.keys(files));
			assert.equal(
				stranger.stdout,
				Object.keys(files)
					.map((file) => `${file} shut\n`)
					.join(''),
				server.name,
			);
		}
		// Every part that mounts a secret was read: the apps, the database, Redis and its Sentinels, search, the tunnels.
		assert.deepEqual([...seen].sort(), [
			'api api.env',
			'console-tunnel console-tunnel-token',
			'meilisearch meilisearch.toml',
			'mongo mongo-app-password',
			'mongo mongo-keyfile',
			'mongo mongo-monitor-password',
			'mongo mongo-root-password',
			'mongo mongo-root-username',
			'portal-tunnel portal-tunnel-token',
			'redis redis-password',
			'redis-sentinel redis-password',
			'redis-sentinel redis-sentinel-password',
			'worker api.env',
		]);
	},
);

test(
	'the stage wave: each env/ file a container mounts is its user’s before the apps wave starts it; env/rotation.env is root’s alone',
	{ skip, timeout: 300_000 },
	(t) => {
		const check = `saha-textile-owners-${process.pid}-stage`;
		t.after(() => docker(['volume', 'rm', '-f', check]));
		// A server of three runs the scaler for its watcher, so it carries both env/ files.
		const tools = serverReleases(THREE_SERVERS).find((server) => server.name === 'tools-1');
		assert.ok(tools);
		const mounted = Object.entries(composeConfig(tools.out).services).flatMap(([service, settings]) =>
			(settings.volumes ?? [])
				.filter((volume) => volume.type === 'bind' && /\/env\/[^/]+$/.test(volume.source))
				.map((volume) => ({ service, file: basename(volume.source) })),
		);
		assert.deepEqual(mounted, [{ service: 'scaler', file: 'scaler.env' }]);
		// The release as receive-release.sh leaves it (root's, its files 0600), then the stage wave, as root, on Linux.
		// What the stage wave leaves is what the apps wave's scaler meets: its files are copied out with their owners.
		const staged = docker([
			'run',
			'--rm',
			'-v',
			`${tools.out}:/src:ro`,
			'-v',
			`${check}:/check`,
			'--entrypoint',
			'bash',
			MONGO_IMAGE,
			'-c',
			`set -e
			release=/opt/saha-textile/releases/20261219-040000-0123abcd
			mkdir -p /opt/saha-textile/releases && cp -R /src "$release" && chown -R 0:0 "$release"
			chmod 0600 "$release"/env/* "$release"/secrets/*
			PULL_IMAGES=0 SAHA_TEXTILE_ROOT=/opt/saha-textile bash "$release/bin/deploy-wave.sh" stage "$release" >/dev/null
			cp -p "$release"/env/* /check/
			cd "$release/env" && stat -c '%n %u %a' * | sort`,
		]);
		assert.equal(staged.status, 0, staged.stderr);
		assert.equal(staged.stdout, 'rotation.env 0 400\nscaler.env 1000 400\n');
		for (const { service, file } of mounted) {
			const reader = READERS[/** @type {keyof typeof READERS} */ (service)];
			assert.ok(
				reader,
				`${service} mounts an env/ file: name the user it runs as in READERS and in lib.sh secret_owner`,
			);
			assert.equal(readsAs(check, reader.image, reader.user, [file]).stdout, `${file} read\n`, service);
		}
		// The zone's DNS token is never the scaler's to read, nor anyone else's.
		assert.equal(
			readsAs(check, READERS.scaler.image, READERS.scaler.user, ['rotation.env']).stdout,
			'rotation.env shut\n',
		);
		assert.equal(
			readsAs(check, NODE_IMAGE, '4242:4242', ['scaler.env', 'rotation.env']).stdout,
			'scaler.env shut\nrotation.env shut\n',
		);
	},
);

test(
	'as the files arrive (root’s, 0600) MongoDB’s user and the API’s cannot read them; data-secrets are owned on every copy',
	{ skip, timeout: 300_000 },
	(t) => {
		const volume = `saha-textile-owners-${process.pid}-arrived`;
		t.after(() => docker(['volume', 'rm', '-f', volume]));
		const files = { 'api.env': RELEASE_FILES['api.env'], 'mongo-root-password': 'root-password\n' };
		assert.equal(volumeOf(volume, files, false), 'api.env 0 600\nmongo-root-password 0 600\n');
		assert.equal(
			readsAs(volume, MONGO_IMAGE, 'mongodb', ['mongo-root-password']).stdout,
			'mongo-root-password shut\n',
		);
		assert.equal(readsAs(volume, NODE_IMAGE, 'node', ['api.env']).stdout, 'api.env shut\n');

		// sync_data_secrets on a database server: the first copies come owned, and a copy left root's 0600 is fixed.
		const [server] = serverReleases({
			version: 1,
			environment: 'production',
			servers: { 'data-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search', 'api'] } },
		});
		const synced = docker([
			'run',
			'--rm',
			'-v',
			`${server.out}:/src:ro`,
			'--entrypoint',
			'bash',
			MONGO_IMAGE,
			'-c',
			`cp -R /src /r && chown -R 0:0 /r && export SAHA_TEXTILE_ROOT=/st && source /r/bin/deploy.sh /r
			own_secrets "$SECRETS"
			install -d -m 0700 /st/data-secrets && cp /r/secrets/mongo-root-password /st/data-secrets/ && chmod 0600 /st/data-secrets/mongo-root-password
			sync_data_secrets >/dev/null
			cd /st/data-secrets && stat -c '%n %u %a' * | sort`,
		]);
		assert.equal(synced.status, 0, synced.stderr);
		assert.equal(
			synced.stdout,
			[
				'meilisearch.toml 0 400',
				'mongo-app-password 999 400',
				'mongo-keyfile 999 400',
				'mongo-monitor-password 999 400',
				'mongo-root-password 999 400',
				'mongo-root-username 999 400',
				'redis-password 0 400',
				'',
			].join('\n'),
		);
	},
);

test('the users the images run as, which secret_owner names', { skip, timeout: 300_000 }, (t) => {
	const output = (args) => {
		const result = docker(args);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	assert.equal(output(['run', '--rm', '--entrypoint', 'id', MONGO_IMAGE, '-u', 'mongodb']), '999');
	assert.equal(output(['run', '--rm', '--entrypoint', 'id', NODE_IMAGE, '-u', 'node']), '1000');
	// The API image (the API and the worker) is the node image run as node.
	assert.match(DOCKERFILE, /FROM \$\{NODE_IMAGE\} AS api\n(?:.*\n)*?USER node\n/);
	// So is the scaler's.
	assert.equal(/^ARG NODE_IMAGE=(\S+)$/m.exec(SCALER_DOCKERFILE)?.[1], NODE_IMAGE);
	assert.match(SCALER_DOCKERFILE, /FROM \$\{NODE_IMAGE\} AS scaler\n(?:.*\n)*?USER node\n/);
	// Redis and its Sentinels start through `sh -c`, so the image's entrypoint keeps root; search runs as root.
	for (const name of ['redis', 'sentinel']) assert.match(part(name), /command:\n\s+- sh\n\s+- -c\n/);
	assert.equal(output(['run', '--rm', REDIS_IMAGE, 'sh', '-c', 'id -u']), '0');
	assert.doesNotMatch(part('search'), /^\s+(?:user|command):/m);
	assert.equal(output(['run', '--rm', SEARCH_IMAGE, '/bin/sh', '-c', 'id -u']), '0');
	// cloudflared: distroless's nonroot user. Pulled in CI; checked here when this machine already has it.
	assert.equal(imageOf('console'), TUNNEL_IMAGE);
	const present = docker(['image', 'inspect', TUNNEL_IMAGE]).status === 0;
	if (!present && !process.env.CI) {
		t.diagnostic(`${TUNNEL_IMAGE} is not on this machine; CI checks its user`);
		return;
	}
	if (!present) output(['pull', '--quiet', TUNNEL_IMAGE]);
	assert.match(
		output(['image', 'inspect', '--format', '{{.Config.User}}', TUNNEL_IMAGE]),
		/^(?:65532(?::65532)?|nonroot)$/,
	);
});
