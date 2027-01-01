#!/usr/bin/env node
/**
 * The split-server run (droplet brief R3-F a: "the three-server and pull-the-plug runs nightly and on any layout
 * change"): the production images on three stand-in servers on this machine (stand-in.mjs), deployed from
 * docker/split-server/layout.yaml through the layout's own release folders (scripts/deploy/plan-layout.mjs prepare)
 * and waves (bin/deploy-wave.sh); then the shop through every edge, and the drills (drills.mjs), each followed by the
 * checks: the shop's pages through the other edges, nothing done twice, every job finished within 10 minutes, every
 * address back.
 *
 *   pnpm split-server:proof                     build the images, run everything, tear it all down
 *   pnpm split-server:proof -- --drills=freeze,cut-off --keep    some drills only; leave the servers running
 *   pnpm split-server:proof clean               remove what a run left behind
 *   pnpm split-server:proof logs                each server's containers and their state
 *
 * Throwaway secrets only, a test database name (saha_textile_split_e2e), its own Docker names (saha-textile-split-*)
 * and ports (5056 for the registry, 9451-9453 for the edges, 27111-27113 for the database doors). Test support:
 * nothing shipped imports it.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	DOOR_PORT,
	doorArgs,
	doorConf,
	doorConfArgs,
	doorUri,
	takesOutOnly,
	verdictFits,
	verdictOn,
} from './checks.mjs';
import { chosenDrills, primarySeenBy } from './drills.mjs';
import { serverOfMember } from './stand-in.mjs';
import {
	EDGE,
	PREFIX,
	REGISTRY,
	SERVER_IMAGE,
	SERVER_ROOT,
	inServer,
	joinLanArgs,
	lanArgs,
	mirrorArgs,
	mirrorLanArgs,
	publicArgs,
	registryArgs,
	registryLanArgs,
	serverArgs,
	standIns,
	waveArgs,
	waveOrder,
	writePrivateFolder,
} from './stand-in.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const LAYOUT = 'docker/split-server/layout.yaml';
export const ENVIRONMENT = 'staging';
/** The run's database: a throwaway e2e name, so the demo catalogue's own guard lets it in (never weakened). */
export const DB_NAME = 'saha_textile_split_e2e';
/** The public names the edges answer to, as Cloudflare would send them. */
export const HOSTS = {
	site: 'split.saha-textile.test',
	admin: 'admin-split.saha-textile.test',
	api: 'api-split.saha-textile.test',
};
/** The images the run builds: Dockerfile target or file, and the release.env name each goes into. */
export const IMAGES = [
	{ name: 'api', setting: 'API_IMAGE', build: ['-f', 'docker/images/Dockerfile', '--target', 'api'] },
	{
		name: 'storefront',
		setting: 'STOREFRONT_IMAGE',
		build: ['-f', 'docker/images/Dockerfile', '--target', 'storefront'],
	},
	{ name: 'admin', setting: 'ADMIN_IMAGE', build: ['-f', 'docker/images/Dockerfile', '--target', 'admin'] },
	{ name: 'ops', setting: 'OPS_IMAGE', build: ['-f', 'docker/images/Dockerfile', '--target', 'ops'] },
	{ name: 'server-scaler', setting: 'SCALER_IMAGE', build: ['-f', 'docker/server-scaler/Dockerfile'] },
];
/** The first of the loopback ports each server's database door is reached on. */
export const DOOR = { port: DOOR_PORT, firstHostPort: 27111 };
/** The drills after which the watchers' verdict on the server they took away is read. */
export const WATCHED = ['whole-server', 'freeze', 'cut-off'];
/** How long a drill holds before it is put right, and how long everything has to come back. */
export const HOLD_MS = 45_000;
/**
 * How much longer two watchers may take to say that the server is away. A watcher's report is a database write through
 * the operations address, so it waits for a new main copy when the server taken away held the main one.
 */
export const SEEN_AWAY_MS = 60_000;
export const BACK_MS = 180_000;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {{ run: (command: string, args: string[], options?: { input?: string, env?: Record<string, string>, cwd?: string }) => Ran,
 *   get: (url: { port: number, host: string, path: string, cert?: { cert: string, key: string } }) => Promise<number>,
 *   sleep: (ms: number) => Promise<void>, log: (line: string) => void, random: () => number, work?: string }} Io
 */

/**
 * The run's options from its arguments.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
	const words = argv.filter((arg) => arg !== '--');
	const first = words[0] && !words[0].startsWith('--') ? words[0] : null;
	const action = first ?? 'run';
	if (!['run', 'clean', 'logs'].includes(action)) throw new Error(`${action} is not run, clean or logs.`);
	const rest = first ? words.slice(1) : words;
	for (const arg of rest) {
		if (!/^--(drills=.+|keep|skip-build)$/.test(arg)) throw new Error(`${arg} is not an option of the run.`);
	}
	const drills = rest.find((arg) => arg.startsWith('--drills='))?.slice('--drills='.length);
	return {
		action,
		drills: chosenDrills(drills),
		keep: rest.includes('--keep'),
		skipBuild: rest.includes('--skip-build'),
	};
}

/** A random value of `bytes` bytes, hex. */
export const secret = (bytes = 24) => randomBytes(bytes).toString('hex');

/**
 * The whole release folder (what scripts/secrets release writes from Infisical), with throwaway values, as
 * production-proof's write_release does for one server: release.env, the data services' secrets, api.env with the
 * test database name, the edge's certificates, and the release scripts.
 * @param {string} dir  an empty folder
 * @param {{ images: Record<string, string>, certs: Record<string, string> }} input  release.env image names → pinned
 *   references; certificate file names → their text
 */
export function writeWholeRelease(dir, { images, certs }) {
	mkdirSync(join(dir, 'secrets'), { recursive: true, mode: 0o700 });
	for (const name of ['bin', 'nginx', 'required-secrets.txt']) {
		cpSync(join(ROOT, 'docker/production', name), join(dir, name), { recursive: true });
	}
	const site = `https://${HOSTS.site}:${EDGE.port}`;
	const values = {
		...images,
		DEPLOY_ENV: ENVIRONMENT,
		EDGE_BIND: '0.0.0.0',
		EDGE_PORT: String(EDGE.port),
		STOREFRONT_HOST: HOSTS.site,
		ADMIN_HOST: HOSTS.admin,
		API_HOST: HOSTS.api,
		CDN_HOST: 'cdn-split.saha-textile.test',
		SPACES_HOST: 'sgp1.digitaloceanspaces.com',
		CCAVENUE_HOST: 'test.ccavenue.com',
		SITE_URL: site,
		API_URL: `https://${HOSTS.api}:${EDGE.port}`,
		ADMIN_URL: `https://${HOSTS.admin}:${EDGE.port}`,
		GOOGLE_CLIENT_ID: '',
		FACEBOOK_APP_ID: '',
	};
	writeFileSync(
		join(dir, 'release.env'),
		`SAHA_TEXTILE_ROOT=${SERVER_ROOT}\n${Object.entries(values)
			.map(([name, value]) => `${name}=${value}\n`)
			.join('')}`,
	);
	const appPassword = secret();
	const redisPassword = secret();
	const files = {
		'mongo-keyfile': randomBytes(72).toString('base64'),
		'mongo-root-username': 'split_root',
		'mongo-root-password': secret(),
		'mongo-app-password': appPassword,
		'mongo-monitor-password': secret(),
		'redis-password': redisPassword,
		'meilisearch.toml': `master_key = "${secret()}"\nenv = "production"\nno_analytics = true\n`,
		'cloudflare-dns-token': `split-stand-in-${secret(16)}`,
		'backup.env': '',
		...certs,
	};
	for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'secrets', name), text, { mode: 0o600 });
	const api = {
		NODE_ENV: 'production',
		DEPLOY_ENV: ENVIRONMENT,
		PORT: '4000',
		JWT_ACCESS_SECRET: secret(48),
		JWT_REFRESH_SECRET: secret(48),
		CSRF_SECRET: secret(48),
		COOKIE_SECURE: 'true',
		CORS_ALLOWED_ORIGINS: `${site},https://${HOSTS.admin}:${EDGE.port}`,
		TRUST_PROXY: 'true',
		CLIENT_IP_HEADER: 'cf-connecting-ip',
		NOTIFICATION_PROVIDER: 'msg91',
		MSG91_AUTH_KEY: 'split-only-no-messages-are-sent',
		MONGODB_HOST: 'mongo',
		MONGODB_PORT: '27017',
		MONGODB_REPLICA_SET: 'rs0',
		MONGODB_DB_NAME: DB_NAME,
		MONGODB_USERNAME: 'saha_textile_app',
		MONGODB_PASSWORD: appPassword,
		REDIS_HOST: 'redis',
		REDIS_PORT: '6379',
		REDIS_PASSWORD: redisPassword,
		// The Sentinels' own password (/api REDIS_SENTINEL_PASSWORD), which a layout with standbys needs.
		REDIS_SENTINEL_PASSWORD: secret(),
		MEILISEARCH_HOST: 'http://meilisearch:7700',
		SPACES_KEY: 'split-only',
		SPACES_SECRET: 'split-only-not-a-real-key',
		SPACES_BUCKET: 'saha-textile-split',
		SPACES_CDN_URL: 'https://cdn-split.saha-textile.test',
		OPS_TOKEN: secret(32),
		SHOP_SERVER_TOKEN: secret(32),
		// No CLOUDFLARE_ZONE_ID: the API wants its purge token beside it, and nothing here reaches Cloudflare (the watchers'
		// rotation is refused for want of a zone, after their votes are recorded).
	};
	writeFileSync(
		join(dir, 'secrets', 'api.env'),
		Object.entries(api)
			.map(([name, value]) => `${name}=${value}\n`)
			.join(''),
		{ mode: 0o600 },
	);
	return { appPassword };
}

/**
 * Runs a command and fails with its last lines when it fails; its standard output back.
 * @param {Io} io
 * @param {string} what  words for a failure
 * @param {string} command
 * @param {string[]} args
 * @param {{ input?: string, env?: Record<string, string>, cwd?: string }} [options]
 */
export function must(io, what, command, args, options) {
	const ran = io.run(command, args, options);
	if (ran.status !== 0) {
		const tail = `${ran.stdout}\n${ran.stderr}`.trim().split('\n').slice(-12).join('\n');
		throw new Error(`${what} failed:\n${tail}`);
	}
	return ran.stdout;
}

/** docker, failing with words. @param {Io} io @param {string[]} args @param {string} [what] */
export const docker = (io, args, what = `docker ${args[0]}`) => must(io, what, 'docker', args);

/**
 * Every container, network and volume a run made, gone; never anything without the run's prefix.
 * @param {Io} io
 */
export function clean(io) {
	const names = (/** @type {string[]} */ args) =>
		io
			.run('docker', args)
			.stdout.split('\n')
			.map((line) => line.trim())
			.filter((name) => name.startsWith(`${PREFIX}-`));
	const containers = names(['ps', '--all', '--format', '{{.Names}}']);
	if (containers.length > 0) io.run('docker', ['rm', '--force', '--volumes', ...containers]);
	const networks = names(['network', 'ls', '--format', '{{.Name}}']);
	if (networks.length > 0) io.run('docker', ['network', 'rm', ...networks]);
	const volumes = names(['volume', 'ls', '--format', '{{.Name}}']);
	if (volumes.length > 0) io.run('docker', ['volume', 'rm', '--force', ...volumes]);
	io.log(`Removed ${containers.length} containers and ${volumes.length} volumes.`);
}

/**
 * Each server's containers and their state, names only.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 */
export function logs(io, servers) {
	for (const server of servers) {
		const ran = io.run('docker', inServer(server, ['docker', 'ps', '--all', '--format', '{{.Names}} {{.Status}}']));
		io.log(`${server.name}:`);
		for (const line of `${ran.stdout}`.split('\n').filter(Boolean)) {
			io.log(`  ${line}`);
			// A container that is not up and healthy shows its last lines (the apps never log a secret).
			if (/ \(healthy\)$/.test(line) || /^\S+ Up [^(]*$/.test(line)) continue;
			const tail = io.run('docker', inServer(server, ['docker', 'logs', '--tail', '30', line.split(' ')[0]]));
			for (const out of `${tail.stdout}\n${tail.stderr}`.split('\n').filter(Boolean)) io.log(`      ${out}`);
		}
	}
}

/** The layout's server names, from plan-layout.mjs. @param {Io} io */
export function layoutServers(io) {
	return must(
		io,
		'Reading the layout',
		'node',
		['scripts/deploy/plan-layout.mjs', 'servers', ENVIRONMENT, '--layout', LAYOUT],
		{
			cwd: ROOT,
		},
	)
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
}

/**
 * Waits until `check` is true, every `everyMs`, at most `withinMs`; false when it never was.
 * @param {Io} io
 * @param {() => boolean | Promise<boolean>} check
 */
export async function waitFor(io, check, withinMs, everyMs = 2_000) {
	let waited = 0;
	while (!(await check())) {
		if (waited >= withinMs) return false;
		await io.sleep(everyMs);
		waited += everyMs;
	}
	return true;
}

/**
 * What the run asks of every edge once deployed: the shop in both languages, search, and the admin; `held` ones also
 * through the other edges while a drill holds.
 * @type {Array<{ host: keyof typeof HOSTS, part: string, path: string, words: string, held: boolean }>}
 */
export const FLOWS = [
	{ host: 'site', part: 'shop', path: '/en/', words: 'the shop in English', held: true },
	{ host: 'site', part: 'shop', path: '/bn/', words: 'the shop in Bengali', held: false },
	{ host: 'api', part: 'api', path: '/catalog/search?q=saree', words: 'search', held: true },
	{ host: 'admin', part: 'admin', path: '/', words: 'the admin', held: false },
];

/**
 * The parts a server's edge answers for: its own and those its link reaches (the plan's LAYOUT_REACHES). An edge is
 * asked only for those: Cloudflare sends a public name only to the servers that answer for it.
 * @param {{ servers: Array<{ name: string, parts: string[], outbound: Array<{ part: string }> }> }} plan
 * @param {string} name
 */
export function reaches(plan, name) {
	const server = plan.servers.find((item) => item.name === name);
	return new Set(server ? [...server.parts, ...server.outbound.map((item) => item.part)] : []);
}

/**
 * One flow through one server's edge, with the stand-in Cloudflare client certificate: the status code (0 when
 * nothing answered).
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn} server
 * @param {{ cert: string, key: string }} client
 * @param {{ host: keyof typeof HOSTS, path: string }} [flow]  the shop's Home unless named
 */
export function through(io, server, client, flow = FLOWS[0]) {
	return io.get({ port: server.edgePort, host: HOSTS[flow.host], path: flow.path, cert: client });
}

/**
 * The real input/output: commands through spawnSync, pages through Node's https with the edge's name as SNI.
 * @param {number} [timeoutMs]  how long a page may take before it counts as no answer
 * @returns {Io}
 */
export function realIo(timeoutMs = 15_000) {
	return {
		run: (command, args, options = {}) => {
			const ran = spawnSync(command, args, {
				encoding: 'utf8',
				input: options.input,
				cwd: options.cwd ?? ROOT,
				env: { ...process.env, ...(options.env ?? {}) },
				maxBuffer: 64 * 1024 * 1024,
			});
			// A command that could not start at all has no output and no status.
			return { status: ran.status, stdout: ran.stdout ?? '', stderr: ran.stderr ?? '' };
		},
		get: ({ port, host, path, cert }) =>
			new Promise((done) => {
				const req = httpsRequest(
					{
						host: '127.0.0.1',
						port,
						path,
						servername: host,
						headers: {
							host: `${host}:${EDGE.port}`,
							'cf-connecting-ip': `198.51.100.${1 + Math.floor(Math.random() * 250)}`,
						},
						rejectUnauthorized: false,
						timeout: timeoutMs,
						...(cert ?? {}),
					},
					(res) => {
						res.resume();
						res.on('end', () => done(Number(res.statusCode)));
					},
				);
				req.on('timeout', () => req.destroy());
				req.on('error', () => done(0));
				req.end();
			}),
		sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
		log: (line) => console.log(line),
		random: Math.random,
	};
}

/**
 * The whole run.
 * @param {string[]} argv
 * @param {Io} io
 */
export async function main(argv, io) {
	const options = parseArgs(argv);
	const servers = standIns(layoutServers(io));
	if (options.action === 'clean') {
		clean(io);
		return 0;
	}
	if (options.action === 'logs') {
		logs(io, servers);
		return 0;
	}
	const work = io.work ?? mkdtempSync(join(tmpdir(), `${PREFIX}-`));
	try {
		clean(io);
		await deployStandIns(io, servers, work, options);
		const results = await runDrills(io, servers, work, options.drills);
		const failed = results.filter((result) => !result.ok && !result.pending);
		for (const result of results) io.log(`  ${mark(result)} ${result.words}`);
		io.log(failed.length ? `${failed.length} of ${results.length} failed.` : `Passed ${results.length} checks.`);
		return failed.length ? 1 : 0;
	} finally {
		// Kept servers keep their work folder too (the release folders, the plan, the stand-in client certificate),
		// so what they run can be read and reached afterwards; `clean` does not remove it.
		if (options.keep) io.log(`Kept: the servers, and the work folder ${work}`);
		else clean(io);
		if (!io.work && !options.keep) rmSync(work, { recursive: true, force: true });
	}
}

/**
 * A result's mark in the summary: passed, waiting for something not built yet, or failed.
 * @param {{ ok: boolean, pending?: boolean }} result
 */
export function mark(result) {
	if (result.ok) return 'ok  ';
	return result.pending ? 'wait' : 'FAIL';
}

/**
 * Images, servers, releases and waves.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 * @param {{ skipBuild: boolean }} options
 */
export async function deployStandIns(io, servers, work, options) {
	io.log('Starting the stand-in network, registry and servers');
	docker(io, [
		'build',
		'--quiet',
		'-f',
		'docker/split-server/server.Dockerfile',
		'-t',
		SERVER_IMAGE,
		'docker/split-server',
	]);
	docker(io, lanArgs());
	docker(io, publicArgs());
	docker(io, registryArgs());
	docker(io, registryLanArgs());
	docker(io, mirrorArgs());
	docker(io, mirrorLanArgs());
	// This machine's CPUs as Docker counts them, so each server gets a pair of its own (the layout's 2 vCPU).
	const hostCpus = Number(docker(io, ['info', '--format', '{{.NCPU}}']).trim());
	for (const [index, server] of servers.entries()) {
		const args = serverArgs(server, hostCpus);
		args.splice(args.indexOf('--volume'), 0, '--publish', `127.0.0.1:${DOOR.firstHostPort + index}:${DOOR.port}`);
		docker(io, args);
		docker(io, joinLanArgs(server));
	}
	/** @type {Record<string, string>} */
	const images = {};
	for (const image of IMAGES) {
		const local = `127.0.0.1:${REGISTRY.hostPort}/saha-textile-${image.name}:split`;
		if (!options.skipBuild) {
			io.log(`Building ${image.name}`);
			must(io, `Building ${image.name}`, 'node', [
				'scripts/docker-room.mjs',
				'docker',
				'build',
				'--quiet',
				...image.build,
				'-t',
				local,
				'.',
			]);
		}
		docker(io, ['push', '--quiet', local], `Pushing ${image.name}`);
		const digest = docker(io, ['inspect', '--format', '{{index .RepoDigests 0}}', local]).trim().split('@')[1];
		images[image.setting] = `${REGISTRY.alias}:${REGISTRY.port}/saha-textile-${image.name}@${digest}`;
	}
	const certs = makeCertificates(io, work);
	writeWholeRelease(join(work, 'release'), { images, certs: certs.release });
	must(io, 'The internal authority', 'bash', [
		'scripts/deploy/internal-tls.sh',
		'ca',
		join(work, 'authority'),
		ENVIRONMENT,
	]);
	writePrivateFolder(join(work, 'private'), servers, {
		cert: readFileSync(join(work, 'authority', 'ca.pem'), 'utf8'),
		key: readFileSync(join(work, 'authority', 'ca.key'), 'utf8'),
	});
	io.log('Writing each server its release');
	must(io, 'The plan', 'node', [
		'scripts/deploy/plan-layout.mjs',
		'prepare',
		ENVIRONMENT,
		'--layout',
		LAYOUT,
		'--release',
		join(work, 'release'),
		'--out',
		join(work, 'servers'),
		'--private',
		join(work, 'private'),
	]);
	const id = `20261219-000000-${secret(4)}`;
	for (const server of servers) {
		const ready = await waitFor(
			io,
			() => io.run('docker', inServer(server, ['docker', 'info'])).status === 0,
			180_000,
		);
		if (!ready) throw new Error(`${server.name}'s Docker did not start.`);
		docker(io, inServer(server, ['mkdir', '-p', `${SERVER_ROOT}/releases`, `${SERVER_ROOT}/certs`]));
		docker(io, ['cp', join(work, 'servers', server.name), `${server.container}:${SERVER_ROOT}/releases/${id}`]);
		for (const name of Object.keys(certs.server)) {
			docker(io, ['cp', join(work, 'certs', name), `${server.container}:${SERVER_ROOT}/certs/${name}`]);
		}
		// Root's, as receive-release.sh unpacks a release (--no-same-owner) and first-boot writes the certificates:
		// the data services read their secret files as root with no capabilities, so another owner's 0600 file is shut.
		docker(io, inServer(server, ['chown', '-R', '0:0', `${SERVER_ROOT}/releases`, `${SERVER_ROOT}/certs`]));
		docker(io, inServer(server, ['chmod', '700', `${SERVER_ROOT}/releases`]));
	}
	const shipped = readFileSync(join(work, 'servers', 'servers.txt'), 'utf8')
		.split('\n')
		.filter(Boolean);
	for (const [wave, name] of [
		['stage', ''],
		...waveOrder(readFileSync(join(work, 'servers', 'waves.txt'), 'utf8'), shipped),
	]) {
		for (const server of wave === 'stage' ? servers : servers.filter((item) => item.name === name)) {
			io.log(`Wave ${wave} · ${server.name}`);
			must(io, `Wave ${wave} on ${server.name}`, 'docker', waveArgs(server, id, wave));
		}
	}
	startHostHelpers(io, servers);
	await openDoors(io, servers, work);
	seed(io, servers, work);
	return { id, client: certs.client };
}

/**
 * One setting of the whole release's api.env.
 * @param {string} work
 * @param {string} name
 */
export function apiValue(work, name) {
	const line = readFileSync(join(work, 'release', 'secrets', 'api.env'), 'utf8')
		.split('\n')
		.find((item) => item.startsWith(`${name}=`));
	if (!line) throw new Error(`The release has no ${name}.`);
	return line.slice(name.length + 1);
}

/** The app login's password. @param {string} work */
export const appPassword = (work) => apiValue(work, 'MONGODB_PASSWORD');

/** The run's plan (plan-layout.mjs prepare's plan.json). @param {string} work */
export function readPlan(work) {
	return JSON.parse(readFileSync(join(work, 'servers', 'plan.json'), 'utf8'));
}

/**
 * Each member's server gets a door to its member, published on this machine's loopback (DOOR.firstHostPort plus the
 * server's place), so this machine's checks read the database.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 */
export async function openDoors(io, servers, work) {
	for (const member of readPlan(work).members) {
		const server = servers.find((item) => item.name === member.server);
		if (!server) continue;
		must(io, `The database door on ${server.name}`, 'docker', doorConfArgs(server), {
			input: doorConf(member.port),
		});
		docker(io, doorArgs(server), `The database door on ${server.name}`);
	}
}

/**
 * The door of the server whose member is the primary now: its loopback port.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 */
export function primaryDoor(io, servers, work) {
	const members = readPlan(work).members;
	const ctx = /** @type {import('./drills.mjs').DrillContext} */ ({ docker: (args) => docker(io, args), servers });
	for (const member of members) {
		const primary = primarySeenBy(ctx, member);
		const server = primary ? serverOfMember(primary, servers) : null;
		if (server) return DOOR.firstHostPort + servers.indexOf(server);
	}
	throw new Error('No database member names a primary.');
}

/**
 * The demo catalogue into the run's test database through the primary's door (its own guard checks the name), the
 * search copies rebuilt from it, and the first administrator.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 */
export function seed(io, servers, work) {
	io.log('Seeding the demo catalogue');
	// The seed runs the Mongo adapter's own source through tsx; the workspace packages it imports load from their builds.
	must(io, 'Building the packages the demo catalogue needs', 'pnpm', [
		'turbo',
		'run',
		'build',
		'--filter=@saha-textile/adapters-db-mongo^...',
	]);
	const uri = doorUri({
		hostPort: primaryDoor(io, servers, work),
		password: appPassword(work),
		dbName: DB_NAME,
	}).replace('readPreference=secondaryPreferred', 'readPreference=primary');
	must(
		io,
		'The demo catalogue',
		'pnpm',
		[
			'--filter',
			'@saha-textile/adapters-db-mongo',
			'exec',
			'node',
			'--import',
			'tsx',
			'scripts/seed-demo-catalogue.ts',
		],
		{ env: { MONGODB_URI: uri, MONGODB_DB_NAME: DB_NAME } },
	);
	const api = servers.find((server) =>
		readPlan(work).servers.some((item) => item.name === server.name && item.parts.includes('api')),
	);
	if (!api) throw new Error('No server runs the API.');
	const [copy] = docker(
		io,
		inServer(api, ['docker', 'ps', '--quiet', '--filter', 'label=com.docker.compose.service=api']),
	)
		.split('\n')
		.filter(Boolean);
	docker(
		io,
		inServer(api, ['docker', 'exec', copy, 'node', 'dist/rebuild-search-index.js']),
		'Rebuilding the search copies',
	);
	docker(
		io,
		inServer(api, [
			'docker',
			'exec',
			copy,
			'node',
			'dist/create-first-admin.js',
			'--email',
			'owner@split.saha-textile.test',
		]),
		'The first administrator',
	);
}

/**
 * The watchers' latest reports, read through a door.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 * @param {string} away  a server to read through only if no other answers
 */
export function watcherReports(io, servers, work, away) {
	for (const member of readPlan(work).members.filter(
		(/** @type {{ server: string }} */ item) => item.server !== away,
	)) {
		const server = servers.find((item) => item.name === member.server);
		if (!server) continue;
		const [mongo] = io
			.run(
				'docker',
				inServer(server, ['docker', 'ps', '--quiet', '--filter', 'label=com.docker.compose.service=mongo']),
			)
			.stdout.split('\n')
			.filter(Boolean);
		if (!mongo) continue;
		const ran = io.run(
			'docker',
			inServer(server, [
				'docker',
				'exec',
				mongo,
				'mongosh',
				'--quiet',
				'--port',
				String(member.port),
				'-u',
				'saha_textile_app',
				'-p',
				appPassword(work),
				'--authenticationDatabase',
				DB_NAME,
				DB_NAME,
				'--eval',
				'db.getMongo().setReadPref("secondaryPreferred"); JSON.stringify(db.serverWatches.find({ kind: "report" }).toArray())',
			]),
		);
		if (ran.status === 0) return JSON.parse(ran.stdout.trim().split('\n').at(-1) || '[]');
	}
	return [];
}

/**
 * What the watcher of each server still there decided about every server: its scaler's state.json, null while it
 * cannot be read.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} away
 * @returns {Array<{ watcher: string, matrix: { servers: Array<{ server: string, verdict: string }> } | null }>}
 */
export function watcherMatrices(io, servers, away) {
	return servers
		.filter((server) => server.name !== away)
		.map((server) => {
			const ran = io.run('docker', inServer(server, ['cat', `${SERVER_ROOT}/scaler/out/state.json`]));
			return {
				watcher: server.name,
				matrix: ran.status === 0 && ran.stdout ? JSON.parse(ran.stdout).watchers : null,
			};
		});
}

/** The host helper's command line inside a server, as its systemd unit runs it (lib.sh scaler_host_unit). */
export const HOST_HELPER = `bash ${SERVER_ROOT}/current/bin/scaler-host.sh`;

/**
 * Each server's host helper (the scaler's hands, and its watcher's self.json), started where it does not run: after
 * the deploy, and after a drill that restarted a whole server. On a droplet systemd starts it at every boot; the
 * stand-in servers have no systemd (lib.sh sync_scaler skips without systemctl).
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 */
export function startHostHelpers(io, servers) {
	for (const server of servers) {
		const running = io.run('docker', inServer(server, ['pgrep', '-f', `^${HOST_HELPER}$`])).status === 0;
		if (running) continue;
		docker(
			io,
			inServer(server, ['env', `SAHA_TEXTILE_ROOT=${SERVER_ROOT}`, ...HOST_HELPER.split(' ')], { detach: true }),
		);
	}
}

/**
 * The stand-in for Cloudflare's certificates (production-proof's make_certificates): an origin authority and the
 * edge's certificate for the three names, and Cloudflare's pull client. Release secrets and the servers' own files.
 * @param {Io} io
 * @param {string} work
 */
export function makeCertificates(io, work) {
	const dir = join(work, 'certs');
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const ssl = (/** @type {string[]} */ args) => must(io, 'openssl', 'openssl', args, { cwd: dir });
	ssl([
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'2',
		'-subj',
		'/CN=Split Origin CA',
		'-keyout',
		'origin-ca.key',
		'-out',
		'origin-ca.pem',
	]);
	ssl([
		'req',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-subj',
		`/CN=${HOSTS.site}`,
		'-keyout',
		'origin.key',
		'-out',
		'origin.csr',
	]);
	writeFileSync(
		join(dir, 'san.ext'),
		`subjectAltName=${Object.values(HOSTS)
			.map((host) => `DNS:${host}`)
			.join(',')}\n`,
	);
	ssl([
		'x509',
		'-req',
		'-in',
		'origin.csr',
		'-CA',
		'origin-ca.pem',
		'-CAkey',
		'origin-ca.key',
		'-CAcreateserial',
		'-days',
		'2',
		'-extfile',
		'san.ext',
		'-out',
		'origin.pem',
	]);
	ssl([
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'2',
		'-subj',
		'/CN=Split Pull Client',
		'-keyout',
		'client.key',
		'-out',
		'client.pem',
	]);
	cpSync(join(dir, 'client.pem'), join(dir, 'cloudflare-client-ca.pem'));
	const read = (/** @type {string} */ name) => readFileSync(join(dir, name), 'utf8');
	return {
		release: { 'origin.pem': read('origin.pem'), 'origin.key': read('origin.key') },
		server: {
			'origin-ca.pem': read('origin-ca.pem'),
			'cloudflare-client-ca.pem': read('cloudflare-client-ca.pem'),
		},
		client: { cert: read('client.pem'), key: read('client.key') },
	};
}

/**
 * Every drill, each followed by the checks. One result per check.
 * @param {Io} io
 * @param {import('./stand-in.mjs').StandIn[]} servers
 * @param {string} work
 * @param {import('./drills.mjs').Drill[]} drills
 * @returns {Promise<Array<{ ok: boolean, pending?: boolean, words: string }>>}
 */
export async function runDrills(io, servers, work, drills) {
	const plan = readPlan(work);
	const client = {
		cert: readFileSync(join(work, 'certs', 'client.pem'), 'utf8'),
		key: readFileSync(join(work, 'certs', 'client.key'), 'utf8'),
	};
	/** @type {(list: Array<{ server: string, port: number }>) => Array<{ server: string, port: number }>} */
	const placed = (list) => list.map((item) => ({ server: item.server, port: item.port }));
	/** @type {import('./drills.mjs').DrillContext} */
	const ctx = {
		docker: (args) => docker(io, args),
		servers,
		members: plan.members.map((/** @type {{ server: string, port: number }} */ member) => ({
			server: member.server,
			port: member.port,
		})),
		redis: {
			main: plan.redises[0]?.server ?? '',
			copies: plan.redises.length,
			redises: placed(plan.redises),
			sentinels: placed(plan.sentinels),
			password: apiValue(work, 'REDIS_PASSWORD'),
			sentinelPassword: apiValue(work, 'REDIS_SENTINEL_PASSWORD'),
		},
		database: { name: DB_NAME, user: apiValue(work, 'MONGODB_USERNAME'), password: appPassword(work) },
		random: io.random,
		sleep: io.sleep,
		log: io.log,
	};
	/** @type {Array<{ ok: boolean, pending?: boolean, words: string }>} */
	const results = [];
	const record = (/** @type {boolean} */ ok, /** @type {string} */ words) => {
		results.push({ ok, words });
		io.log(`  ${ok ? 'ok  ' : 'FAIL'} ${words}`);
	};
	for (const server of servers) {
		for (const flow of FLOWS.filter((item) => reaches(plan, server.name).has(item.part))) {
			record((await through(io, server, client, flow)) === 200, `${flow.words} through ${server.name}'s edge`);
		}
	}
	for (const drill of drills) {
		const pending = drill.pending?.(ctx);
		if (pending) {
			results.push({ ok: false, pending: true, words: `${drill.words}: ${pending}` });
			continue;
		}
		io.log(`Drill: ${drill.words}`);
		let acted;
		try {
			acted = await drill.act(ctx);
		} catch (error) {
			record(false, `${drill.words}: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		await io.sleep(HOLD_MS);
		if (WATCHED.includes(drill.id)) {
			let verdict = { well: 0, unwell: 0, blind: 0 };
			const seen = await waitFor(
				io,
				() => {
					verdict = verdictOn(watcherReports(io, servers, work, acted.target), acted.target);
					return verdictFits(verdict, 'away');
				},
				SEEN_AWAY_MS,
				5_000,
			);
			const others = seen ? '' : ` (${verdict.well} see it well, ${verdict.blind} do not look at it)`;
			record(seen, `${acted.words}: ${verdict.unwell} watchers see ${acted.target} unwell${others}`);
			/** @type {ReturnType<typeof watcherMatrices>} */
			let matrices = [];
			const only = await waitFor(
				io,
				() => {
					matrices = watcherMatrices(io, servers, acted.target);
					return matrices.every(({ matrix }) => takesOutOnly(matrix, acted.target));
				},
				SEEN_AWAY_MS,
				5_000,
			);
			const said = matrices.map(
				({ watcher, matrix }) =>
					`${watcher} says ${matrix?.servers.map((row) => `${row.server} ${row.verdict}`).join(', ') ?? 'nothing'}`,
			);
			record(
				only,
				`${acted.words}: the watchers would take ${acted.target} out, and no other server${only ? '' : ` (${said.join('; ')})`}`,
			);
		}
		for (const server of servers.filter((item) => item.name !== acted.target)) {
			for (const flow of FLOWS.filter((item) => item.held && reaches(plan, server.name).has(item.part))) {
				record(
					(await through(io, server, client, flow)) === 200,
					`${acted.words}: ${flow.words} through ${server.name}'s edge`,
				);
			}
		}
		try {
			await acted.recover();
		} catch (error) {
			record(false, `${acted.words}: ${error instanceof Error ? error.message : String(error)}`);
		}
		// A server started again (a whole-server drill) comes back without its host helper: systemd's job on a droplet.
		startHostHelpers(io, servers);
		for (const server of servers) {
			const back = await waitFor(io, async () => (await through(io, server, client)) === 200, BACK_MS, 5_000);
			record(back, `after ${acted.words}: ${server.name}'s edge answers again`);
		}
		if (WATCHED.includes(drill.id)) {
			const fits = await waitFor(
				io,
				() => verdictFits(verdictOn(watcherReports(io, servers, work, ''), acted.target), 'back'),
				BACK_MS,
				10_000,
			);
			record(fits, `after ${acted.words}: the watchers see ${acted.target} well again`);
		}
	}
	const door = DOOR.firstHostPort;
	const checked = io.run('node', ['scripts/assert-no-duplicates.mjs', '--after-drill'], {
		env: {
			MONGODB_URI: doorUri({ hostPort: door, password: appPassword(work), dbName: DB_NAME }),
			MONGODB_DB_NAME: DB_NAME,
		},
	});
	io.log(checked.stdout.trim());
	// Why it could not check (no database reached, a script error): its own words.
	if (checked.status !== 0) io.log(checked.stderr.trim());
	record(
		checked.status === 0,
		'nothing done twice, and every job finished within 10 minutes (assert-no-duplicates --after-drill)',
	);
	return results;
}

// Run as a command (the real path: a temporary folder on macOS sits behind a symbolic link).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2), realIo()).then(
		(code) => {
			process.exitCode = code;
		},
		(error) => {
			console.error(`FAILED: ${String(error).replace(/^Error: /, '')}`);
			process.exitCode = 1;
		},
	);
}
