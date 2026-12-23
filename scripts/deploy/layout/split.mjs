/**
 * One server's release folder, cut from the environment's whole release folder (scripts/secrets release) for a
 * layout (Servers Anywhere brief A4, A5): its own compose file, only the secrets its parts use, its link's settings
 * and certificates, its server agent, the layout it ran with (so a rollback can put the layout back), and its
 * containers' memory ceilings in release.env, fitted to its size (memory.mjs; droplet brief SC2). With one server the
 * folder is the whole release with the layout recorded beside it and its memory fitted, and runs as today.
 *
 * Runs on the deploy runner. Values pass from file to file and never reach a message: every note names settings.
 */
import { createHmac } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildAgentPart } from '../../secrets/agent.mjs';
import { list } from './checks.mjs';
import { DEFAULT_PRIVATE_GATEWAY, DEFAULT_PRIVATE_SUBNET, lastAddress, renderCompose } from './compose.mjs';
import { isPublic } from './layout.mjs';
import { renderLinkConf } from './link.mjs';
import { PARTS, copiesOf, copiesOnServers, memberName } from './parts.mjs';
import { SCALED_PARTS, serverScaling } from './scaling.mjs';
import { LayoutError } from './yaml.mjs';

/** What a part's settings held before layouts: a value still equal to it is replaced by the layout's own. */
export const SINGLE_SERVER_VALUES = {
	MONGODB_HOST: 'mongo',
	REDIS_HOST: 'redis',
	MEILISEARCH_HOST: 'http://meilisearch:7700',
};

/** The release folder's files every server takes as they are. */
const SHARED = ['bin', 'nginx', 'required-secrets.txt', 'rotation.txt', 'allowed-blank.txt', 'public'];

/**
 * Reads `NAME=value` lines (no shell); the last one of a name wins, as deploy.sh reads them.
 * @param {string} text
 */
export function envLines(text) {
	/** @type {Map<string, string>} */
	const out = new Map();
	for (const line of text.split('\n')) {
		const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
		if (match) out.set(match[1], match[2]);
	}
	return out;
}

/**
 * Sets names in an env file's text, each to one line, keeping every other line as it was.
 * @param {string} text
 * @param {Map<string, string>} values
 */
export function setEnvLines(text, values) {
	const kept = text.split('\n').filter((line) => {
		const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1];
		return !name || !values.has(name);
	});
	while (kept.length > 0 && kept.at(-1) === '') kept.pop();
	return `${[...kept, ...[...values].map(([name, value]) => `${name}=${value}`)].join('\n')}\n`;
}

/**
 * The API's search key in a layout with more than one server: Meilisearch's own rule, HMAC-SHA256 of the key's id
 * under the master key, so the search server makes the same key and the API servers never see the master key.
 * @param {string} toml  secrets/meilisearch.toml
 * @param {string} uid
 */
export function searchKeyFor(toml, uid) {
	const master = /^\s*master_key\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
	if (!master) throw new LayoutError('secrets/meilisearch.toml has no master_key.');
	return createHmac('sha256', master).update(uid).digest('hex');
}

/**
 * The size a server's memory was fitted to, as release.env names it: the layout's size for the server, and that
 * size's memory. Nothing for a size that names no memory (the plan has already stopped on it).
 * @param {{ size: string, memoryMb: number | null }} memory
 * @returns {Array<[string, string]>}
 */
export function plannedSize(memory) {
	return memory.memoryMb === null
		? []
		: [
				['SERVER_SIZE', memory.size],
				['SERVER_MEMORY_MB', String(memory.memoryMb)],
			];
}

/**
 * @typedef {{ ca: string, cert: string, key: string }} LinkCertificate
 * @typedef {{ image: string | undefined, settings: Map<string, string> | null, keys: Record<string, Map<string, string> | null>,
 *   source: string }} AgentInput
 */

/**
 * Writes one server's release folder.
 * @param {object} options
 * @param {string} options.release   the whole release folder
 * @param {import('./plan.mjs').Plan} options.plan
 * @param {import('./plan.mjs').ServerPlan} options.server
 * @param {Record<string, number>} options.copies
 * @param {string} options.layoutText  the layout file as it was read (or written out for the default)
 * @param {string} options.out          an empty folder
 * @param {Record<string, string>} [options.addresses]  each server's PRIVATE_IP (several servers only)
 * @param {LinkCertificate} [options.certificate]  this server's link certificate (several servers only)
 * @param {AgentInput} [options.agent]  the agents' keys from /servers/<name> (several servers only)
 * @param {string} options.root        the repository, for the part files and the agent's Compose part
 * @returns {{ notes: string[] }}
 */
export function writeServerRelease({
	release,
	plan,
	server,
	copies,
	layoutText,
	out,
	addresses = {},
	certificate,
	agent,
	root,
}) {
	if (existsSync(out) && readdirSync(out).length > 0) throw new LayoutError('The output folder must be empty.');
	/** @type {string[]} */
	const notes = [];
	mkdirSync(join(out, 'secrets'), { recursive: true, mode: 0o700 });
	mkdirSync(join(out, 'layout'), { recursive: true });
	for (const name of SHARED) {
		if (existsSync(join(release, name))) cpSync(join(release, name), join(out, name), { recursive: true });
	}
	const environment = plan.environment;
	const releaseEnv = readFileSync(join(release, 'release.env'), 'utf8');
	const releaseValues = envLines(releaseEnv);
	const scaled = SCALED_PARTS.filter((part) => server.parts.includes(part));
	// Several servers (including one that only forwards for this release) deploy in waves (deploy-wave.sh).
	const several = plan.servers.length > 1;
	// The server's scaler (parts/scaler.yaml) on a server that runs a part that scales, and on every server of several
	// for its watcher (R3-E d: every scaler watches the servers with a public address, a data server's too), once the
	// release names its image by digest; at the last address of the private network, which nothing else may hold
	// (scaler design §2).
	const scaler =
		(scaled.length > 0 || (several && !server.leaving)) &&
		/@sha256:[0-9a-f]{64}$/.test(releaseValues.get('SCALER_IMAGE') ?? '');
	/** @type {Map<string, string>} */
	const scalerSettings = new Map();
	if (scaler) {
		const address = lastAddress(releaseValues.get('PRIVATE_SUBNET') || DEFAULT_PRIVATE_SUBNET);
		if (address === (releaseValues.get('PRIVATE_GATEWAY') || DEFAULT_PRIVATE_GATEWAY)) {
			throw new LayoutError(
				`PRIVATE_GATEWAY is ${address}, the scaler's address (the last of PRIVATE_SUBNET): give the network another gateway.`,
			);
		}
		scalerSettings.set('PRIVATE_SCALER_ADDRESS', address);
	}
	writeFileSync(join(out, 'compose.yaml'), renderCompose(server, { copies, scaler, root }));
	writeFileSync(join(out, 'layout', 'layout.yaml'), layoutText);
	writeFileSync(join(out, 'layout', 'plan.json'), `${JSON.stringify(plan, null, '\t')}\n`);
	// Its part of the scaling (scaling.mjs): the whole block for the server's scaler, and the figures bin/scale.sh
	// reads with no JSON tool: the room a new copy needs and each scaled service's own count in the layout.
	writeFileSync(
		join(out, 'layout', 'scaling.json'),
		`${JSON.stringify({ ...serverScaling(plan.scaling, server.parts), standing: Object.fromEntries(scaled.map((part) => [part, copiesOf(copies, part)])) }, null, '\t')}\n`,
	);
	writeFileSync(
		join(out, 'layout', 'scaling.env'),
		[
			`SCALE_IDLE_CORES=${plan.scaling.guards.idleCores}`,
			`SCALE_SPARE_MB=${plan.scaling.guards.spareMb}`,
			...scaled.map((part) => `STANDING_${PARTS[part].services[0].toUpperCase()}=${copiesOf(copies, part)}`),
		]
			.map((line) => `${line}\n`)
			.join(''),
	);

	/** @type {Map<string, string>} */
	const settings = new Map();
	if (several) {
		settings.set('LAYOUT_SERVER', server.name);
		settings.set('LAYOUT_PARTS', server.parts.join(' '));
		settings.set('LAYOUT_SERVICES', server.services.join(' '));
		// The public parts this server's edge can answer for: its own, and those its link reaches.
		const reaches = [...server.parts, ...server.outbound.map((out) => out.part)].filter(isPublic);
		settings.set('LAYOUT_REACHES', reaches.join(' '));
		const address = addresses[server.name];
		if (server.inbound.length > 0 && !address) {
			throw new LayoutError(`${server.name} has no private address (PRIVATE_IP in /servers/${server.name}).`);
		}
		if (address) settings.set('PRIVATE_IP', address);
		if (server.dataVolume) settings.set('DATA_VOLUME_PATH', server.dataVolume);
		if (server.aliases.mongo) {
			// Its place in the database's members gives its port (27017 for the first, and for a copy joining in a move).
			const port =
				plan.members.find((member) => member.server === server.name)?.port ??
				/** @type {number} */ (PARTS.mongo.port);
			settings.set('MONGO_MEMBER_HOST', `${memberName('mongo', server.name, environment)}:${port}`);
			settings.set('MONGO_PORT', String(port));
			// A database of several members (F-MONGO-SET): all of them in order, for ensure_database's reconcile, and
			// those that never lead (priority 0).
			if (plan.members.length > 1) {
				const named = (/** @type {import('./plan.mjs').Member[]} */ list) =>
					list.map((member) => `${member.host}:${member.port}`).join(',');
				settings.set('MONGO_MEMBERS', named(plan.members));
				settings.set('MONGO_NEVER_LEADS', named(plan.members.filter((member) => member.neverLeads)));
			}
		}
		// Redis with standbys (owner pick R3-D a): each copy's port and the name it announces; a standby follows the
		// first copy, the main at the start (the Sentinels move the main later); each Sentinel's port and name, and the
		// main it starts watching.
		if (plan.redises.length > 1) {
			const [main] = plan.redises;
			const copy = plan.redises.find((one) => one.server === server.name);
			if (copy) {
				settings.set('REDIS_PORT', String(copy.port));
				settings.set(
					'REDIS_REPLICA',
					[
						...(copy === main ? [] : [`--replicaof ${main.host} ${main.port}`]),
						`--replica-announce-ip ${copy.host} --replica-announce-port ${copy.port}`,
					].join(' '),
				);
			}
			const sentinel = plan.sentinels.find((one) => one.server === server.name);
			if (sentinel) {
				settings.set('SENTINEL_PORT', String(sentinel.port));
				settings.set('SENTINEL_ANNOUNCE', sentinel.host);
				settings.set('REDIS_MAIN', `${main.host} ${main.port}`);
			}
		}
		if (plan.moving?.phase === 'join' && plan.moving.to === server.name) {
			settings.set('MOVE_JOINING', PARTS[plan.moving.part].services[0]);
		}
		if (plan.searchKeyUid && server.parts.includes('search')) settings.set('SEARCH_KEY_UID', plan.searchKeyUid);
		// The other servers' copies of the public parts it runs, its edge's backup (lib.sh sync_edge).
		if (server.backups.length > 0) settings.set('EDGE_BACKUPS', server.backups.join(' '));
		// Its own reboot slot (F-REBOOT, bin/reboot-check.sh): minutes after 04:00 IST, 20 apart in the plan's order, so no
		// two servers reboot together.
		settings.set('REBOOT_SLOT', String(plan.servers.indexOf(server) * 20));
		writeFileSync(
			join(out, 'layout', 'server.env'),
			[...settings].map(([name, value]) => `${name}=${value}\n`).join(''),
		);
	}
	// A search copy's port (its place among the search copies, F-MEILI) and the API search key's fixed id, which the
	// search server makes the key with (lib.sh ensure_layout_search_key), one server or several.
	const searchCopy = copiesOnServers('search', plan.servers, environment).find((copy) => copy.server === server.name);
	const searchSettings = new Map(
		searchCopy
			? [
					['SEARCH_PORT', String(searchCopy.port)],
					...(plan.searchKeyUid ? [['SEARCH_KEY_UID', plan.searchKeyUid]] : []),
				]
			: [],
	);
	const releaseSettings = new Map([
		...[...settings].filter(([name]) =>
			[
				'PRIVATE_IP',
				'DATA_VOLUME_PATH',
				'MONGO_PORT',
				'REDIS_PORT',
				'REDIS_REPLICA',
				'SENTINEL_PORT',
				'SENTINEL_ANNOUNCE',
				'REDIS_MAIN',
			].includes(name),
		),
		...searchSettings,
		// The ceilings Compose reads for this server's parts (the part files' ${MONGO_MEMORY:-…} and the rest).
		...Object.entries(/** @type {import('./memory.mjs').ServerMemory} */ (server.memory).settings),
		// The size those ceilings were fitted to. The deploy compares it with the machine itself before anything
		// starts (bin/lib.sh check_server_size): a server smaller than its layout plans for would start, then swap.
		...plannedSize(/** @type {import('./memory.mjs').ServerMemory} */ (server.memory)),
		...scalerSettings,
	]);
	writeFileSync(
		join(out, 'release.env'),
		releaseSettings.size ? setEnvLines(releaseEnv, releaseSettings) : releaseEnv,
	);

	// Secrets: only the files this server's parts use (brief A4).
	for (const name of server.secrets) {
		const from = join(release, 'secrets', name);
		if (existsSync(from)) cpSync(from, join(out, 'secrets', name));
	}
	// A Sentinel's own password, from the API's settings (/api REDIS_SENTINEL_PASSWORD, which the apps use to ask the
	// Sentinels): kept like redis-password, among the data services' files.
	if (server.sentinel) {
		const password = envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8')).get(
			'REDIS_SENTINEL_PASSWORD',
		);
		if (!password) {
			throw new LayoutError('Redis standbys need REDIS_SENTINEL_PASSWORD in /api: the Sentinels ask for it.');
		}
		writeFileSync(join(out, 'secrets', 'redis-sentinel-password'), `${password}\n`);
	}
	// The tools container reads backup.env wherever it runs; a server that backs nothing up gets an empty one.
	if (!existsSync(join(out, 'secrets', 'backup.env'))) writeFileSync(join(out, 'secrets', 'backup.env'), '');
	const apiFile = join(out, 'secrets', 'api.env');
	if (existsSync(apiFile) && (plan.multi || plan.searchKeyUid)) {
		const file = apiFile;
		const text = readFileSync(file, 'utf8');
		const current = envLines(text);
		/** @type {Map<string, string>} */
		const values = new Map();
		for (const [name, generated] of Object.entries(server.env)) {
			const now = current.get(name) ?? '';
			const before = SINGLE_SERVER_VALUES[/** @type {keyof typeof SINGLE_SERVER_VALUES} */ (name)];
			if (now === '' || now === before) values.set(name, generated);
			else
				notes.push(
					`${name} is set by hand in Infisical, so it stays as it is (the layout would use ${generated}).`,
				);
		}
		// The key the search server makes from its fixed id, the same on every search copy (F-MEILI).
		if (plan.searchKeyUid && existsSync(join(release, 'secrets', 'meilisearch.toml'))) {
			const toml = readFileSync(join(release, 'secrets', 'meilisearch.toml'), 'utf8');
			values.set('MEILISEARCH_API_KEY', searchKeyFor(toml, plan.searchKeyUid));
		}
		if (values.size > 0) writeFileSync(file, setEnvLines(text, values));
	}
	if (server.secrets.includes('data.env')) {
		const api = envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8'));
		const data = new Map([
			['MONGODB_DB_NAME', api.get('MONGODB_DB_NAME') ?? ''],
			['MONGODB_USERNAME', api.get('MONGODB_USERNAME') ?? ''],
		]);
		writeFileSync(join(out, 'secrets', 'data.env'), setEnvLines('', data));
	}
	// The shop's server-only key for the API's /internal routes, from the API's own settings (both come from Infisical
	// /api): an env file the shop's container reads, never its public settings.
	if (server.parts.includes('shop')) {
		const api = existsSync(join(release, 'secrets', 'api.env'))
			? envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8'))
			: new Map();
		writeFileSync(
			join(out, 'secrets', 'storefront.env'),
			setEnvLines('', new Map([['SHOP_SERVER_TOKEN', api.get('SHOP_SERVER_TOKEN') ?? '']])),
		);
	}
	// The environment's change lock (F-GLOBAL-LOCK): every server of a shop environment takes it through the API's
	// operations address before its own lock, with the API's operations key (bin/env-lock.sh). Empty: no lock to take.
	if (plan.environment !== 'tools') {
		const api = existsSync(join(release, 'secrets', 'api.env'))
			? envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8'))
			: new Map();
		writeFileSync(
			join(out, 'secrets', 'ops-lock.env'),
			setEnvLines('', new Map([['OPS_TOKEN', api.get('OPS_TOKEN') ?? '']])),
		);
	}
	for (const file of readdirSync(join(out, 'secrets'))) chmodSync(join(out, 'secrets', file), 0o600);
	// The server's scaler (scaler design §2), on a server that runs a part that scales or runs the scaler for its
	// watcher: its one setting, the API's operations key for /ops (queue counts, sale events, the watchers' reports),
	// from the API's own settings; it reaches the API as http://api:4000, through the link on a server with no API copy.
	// The deploy gives it to the scaler's user before the scaler starts (lib.sh own_secrets); the release folder stays
	// root's.
	if (scaled.length > 0 || scaler) {
		const api = existsSync(join(release, 'secrets', 'api.env'))
			? envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8'))
			: new Map();
		mkdirSync(join(out, 'env'), { recursive: true, mode: 0o700 });
		writeFileSync(
			join(out, 'env', 'scaler.env'),
			setEnvLines('', new Map([['OPS_TOKEN', api.get('OPS_TOKEN') ?? '']])),
			{
				mode: 0o600,
			},
		);
	}

	// The scaler's watchers take a server out of Cloudflare's rotation through this server's host helper and
	// receive-release.sh `rotation` (several servers only): the zone's DNS-only token, the zone and the public hosts,
	// read by root alone (0600 in the release's own 0700 folder; never given to the scaler's user).
	if (several && scaler) {
		const api = existsSync(join(release, 'secrets', 'api.env'))
			? envLines(readFileSync(join(release, 'secrets', 'api.env'), 'utf8'))
			: new Map();
		const tokenFile = join(release, 'secrets', 'cloudflare-dns-token');
		const token = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '';
		mkdirSync(join(out, 'env'), { recursive: true, mode: 0o700 });
		writeFileSync(
			join(out, 'env', 'rotation.env'),
			setEnvLines(
				'',
				new Map([
					['CLOUDFLARE_DNS_TOKEN', token],
					['CLOUDFLARE_ZONE_ID', api.get('CLOUDFLARE_ZONE_ID') ?? ''],
					...['STOREFRONT_HOST', 'API_HOST', 'ADMIN_HOST'].map(
						(name) => /** @type {[string, string]} */ ([name, releaseValues.get(name) ?? '']),
					),
				]),
			),
			{ mode: 0o600 },
		);
	}

	if (server.link) {
		if (!certificate) throw new LayoutError(`${server.name} needs its link certificate.`);
		mkdirSync(join(out, 'link', 'certs'), { recursive: true, mode: 0o700 });
		writeFileSync(join(out, 'link', 'nginx.conf'), renderLinkConf(server, { environment, addresses }));
		writeFileSync(join(out, 'link', 'certs', 'ca.pem'), certificate.ca);
		writeFileSync(join(out, 'link', 'certs', 'link.pem'), certificate.cert);
		writeFileSync(join(out, 'link', 'certs', 'link.key'), certificate.key, { mode: 0o600 });
	}

	// The server agent: as the release made it with one server; built for this server's own name with several.
	if (!several) {
		if (existsSync(join(release, 'agent'))) cpSync(join(release, 'agent'), join(out, 'agent'), { recursive: true });
	} else if (agent) {
		const part = buildAgentPart({
			tier: environment,
			server: server.name,
			keys: agent.keys[server.name] ?? null,
			settings: agent.settings,
			image: agent.image,
			compose: () => readFileSync(join(root, 'docker/release-console-agent/compose.yaml'), 'utf8'),
			source: agent.source,
		});
		notes.push(part.warning ?? part.line);
		for (const [name, text] of part.files) {
			mkdirSync(join(out, name, '..'), { recursive: true, mode: 0o700 });
			writeFileSync(join(out, name), text, { mode: name.endsWith('.env') ? 0o600 : 0o644 });
		}
		if (part.image) {
			const text = readFileSync(join(out, 'release.env'), 'utf8');
			writeFileSync(join(out, 'release.env'), setEnvLines(text, new Map([['AGENT_IMAGE', part.image]])));
		}
	}
	if (server.leaving) notes.push(`${server.name} forwards ${list(server.forwards)} for this release only.`);
	return { notes };
}
