/**
 * The parts a layout places on servers (Servers Anywhere brief A): one table, the only place their Compose
 * services, fixed ports, public host names, secrets and links are written down. Plain Node with no package, because
 * the deploy job runs it in a bare checkout. Kept in step with LAYOUT_PARTS and LAYOUT_PORTS in
 * packages/release-console-contracts/src/layout.ts (a test there compares the two).
 *
 * Ports are not secret. A port opens only on a server's private address, and only when another server needs it.
 */
import { createHash } from 'node:crypto';

/** The environments a layout is written for; `tools` holds only the portal and the console. */
export const ENVIRONMENTS = ['development', 'staging', 'production', 'tools'];

/** The shop's environments: the ones that run the shop parts. */
export const SHOP_ENVIRONMENTS = ['development', 'staging', 'production'];

/**
 * Each part: its kind, its Compose services (in their file's order), its fixed port (null: nothing connects to
 * it), the release.env name of its public host (served by the edge), the parts it connects to, how many copies it
 * may run (layout `copies`, droplet brief R2-C), and the secrets/ files a server running it receives (brief A4, least
 * privilege). `edge` is never written in a layout: every server that runs a part with a public host gets one.
 *
 * Copies: `counts` the numbers a layout may write, `default` today's count. `members` says each copy runs on a server
 * of its own (the database's members, Redis's main and standbys, the search copies): a layout places the part on as
 * many servers as it has copies (the plan checks `mongo-members`, `redis-copies` and `search-copies`). `fixed` says
 * why a part always runs once.
 * @typedef {{ counts: number[], default: number, members?: string, fixed?: string }} CopiesRule
 * @type {Record<string, { kind: 'edge' | 'web' | 'app' | 'data' | 'tool', services: string[], port: number | null,
 *   host: string | null, needs: string[], copies: CopiesRule, secrets: string[] }>}
 */
export const PARTS = {
	edge: {
		kind: 'edge',
		services: ['edge'],
		port: null,
		host: null,
		needs: [],
		copies: { counts: [1], default: 1, fixed: 'every server that serves a public host runs one edge' },
		secrets: [],
	},
	shop: {
		kind: 'web',
		services: ['storefront'],
		port: 4200,
		host: 'STOREFRONT_HOST',
		// The storefront's server renders pages with the API's answers.
		needs: ['api'],
		copies: { counts: [1, 2, 3, 4], default: 2 },
		secrets: [],
	},
	admin: {
		kind: 'web',
		services: ['admin'],
		port: 8080,
		host: 'ADMIN_HOST',
		needs: [],
		copies: { counts: [1, 2, 3, 4], default: 1 },
		secrets: [],
	},
	api: {
		kind: 'app',
		services: ['api'],
		port: 4000,
		host: 'API_HOST',
		needs: ['mongo', 'redis', 'search'],
		copies: { counts: [1, 2, 3, 4], default: 2 },
		secrets: ['api.env'],
	},
	worker: {
		kind: 'app',
		services: ['worker'],
		port: null,
		host: null,
		// SHOP_ORIGIN: just after a Page Builder switch the worker asks the shop for the page (FX-8).
		needs: ['mongo', 'redis', 'search', 'shop'],
		copies: { counts: [1, 2, 3, 4], default: 1 },
		secrets: ['api.env'],
	},
	mongo: {
		kind: 'data',
		services: ['mongo'],
		port: 27017,
		host: null,
		needs: [],
		copies: {
			counts: [1, 3, 5],
			default: 1,
			members: "the database's 3 or 5 members each run on a server of their own",
		},
		secrets: [
			'mongo-keyfile',
			'mongo-root-username',
			'mongo-root-password',
			'mongo-app-password',
			'mongo-monitor-password',
			'backup.env',
		],
	},
	redis: {
		kind: 'data',
		services: ['redis'],
		port: 6379,
		host: null,
		needs: [],
		// The main copy and up to three standbys, each on a server of its own; with standbys, three Sentinels on three
		// servers (the plan places them: the sentinel part below; owner pick R3-D a).
		copies: {
			counts: [1, 2, 3, 4],
			default: 1,
			members:
				'the main Redis and its standbys each run on a server of their own, with three Sentinels on three servers',
		},
		secrets: ['redis-password', 'backup.env'],
	},
	// Redis's Sentinels: three, on three servers, whenever Redis has standbys. Never written in a layout: the plan places
	// them (sentinelServers), on the servers that run Redis first, then the other data servers, then the rest.
	sentinel: {
		kind: 'data',
		services: ['redis-sentinel'],
		port: 26379,
		host: null,
		needs: [],
		copies: { counts: [1], default: 1, fixed: 'the plan places three Sentinels when Redis has standbys' },
		secrets: ['redis-sentinel-password', 'redis-password'],
	},
	search: {
		kind: 'data',
		services: ['meilisearch'],
		port: 7700,
		host: null,
		needs: [],
		copies: { counts: [1, 2, 3], default: 1, members: 'each search copy runs on a server of its own' },
		secrets: ['meilisearch.toml'],
	},
	portal: {
		kind: 'tool',
		services: ['portal', 'portal-answers', 'portal-tunnel'],
		port: 8081,
		host: null,
		needs: [],
		copies: { counts: [1], default: 1, fixed: 'the developer portal is a tool, not customer traffic' },
		secrets: ['portal-answers.env', 'portal-tunnel-token'],
	},
	console: {
		kind: 'tool',
		services: ['console', 'console-tunnel'],
		port: 4400,
		host: null,
		needs: [],
		copies: { counts: [1], default: 1, fixed: 'the Release Console keeps its own database, so it runs once' },
		secrets: ['console.env', 'console-tunnel-token'],
	},
};

/** Every part a layout file may name (the plan adds the edge and Redis's Sentinels). */
export const PLACEABLE = Object.keys(PARTS).filter((part) => part !== 'edge' && part !== 'sentinel');

/** The name the Sentinels know the main Redis by (REDIS_MASTER_NAME). */
export const REDIS_MASTER = 'saha-textile';

/** How many Sentinels watch Redis when it has standbys, and how many must agree it is down. */
export const SENTINELS = 3;
export const SENTINEL_QUORUM = 2;

/**
 * The servers Redis's three Sentinels run on (owner pick R3-D a): the servers that run Redis first, then the other
 * servers with a data part, then the rest, in the layout's order; none when Redis has no standby.
 * @param {{ name: string, parts: string[] }[]} servers
 */
export function sentinelServers(servers) {
	if (servers.filter((server) => server.parts.includes('redis')).length < 2) return [];
	const rank = (/** @type {{ parts: string[] }} */ server) =>
		server.parts.includes('redis') ? 0 : server.parts.some((part) => DATA_PARTS.includes(part)) ? 1 : 2;
	return [...servers]
		.sort((a, b) => rank(a) - rank(b))
		.slice(0, SENTINELS)
		.map((server) => server.name);
}

/** Parts whose data lives on their server: they move only through move-part.sh (brief A6). */
export const DATA_PARTS = ['mongo', 'redis', 'search'];

/** Without these the shop cannot run or its deploy cannot pass its own checks (brief A10, "Stops"). */
export const REQUIRED_SHOP_PARTS = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];

/** The parts a `tools` layout may hold. */
export const TOOL_PARTS = ['portal', 'console'];

/** The copies every layout holds even where its file does not write them (today's two-copy rule). */
export const DEFAULT_COPIES = { api: 2, shop: 2 };

/**
 * How many copies of a part a layout runs: what it writes, else the part's own default.
 * @param {Record<string, number>} copies  a layout's `copies`
 * @param {string} part
 */
export function copiesOf(copies, part) {
	return copies[part] ?? PARTS[part].copies.default;
}

/** The order services appear in a server's compose file: today's compose.yaml order, then the layout's own. */
export const COMPOSE_ORDER = [
	'mongo',
	'redis',
	'sentinel',
	'search',
	'api',
	'worker',
	'shop',
	'admin',
	'portal',
	'console',
	'edge',
];

/** A link listens for other servers on the part's port plus this, inside its container (never clashes). */
export const INBOUND_OFFSET = 10_000;

/** The environment's data-volume mount, from the DigitalOcean volume's name (DigitalOcean mounts at /mnt/<name>). */
export function dataVolumePath(environment, server) {
	return `/mnt/saha_textile_${environment}_${server.replace(/-/g, '_')}_data`;
}

/** The fixed name of a part inside an environment: one name, wherever the part runs (brief A3). */
export function internalName(part, environment) {
	return `${part}.${environment}.internal`;
}

/** A data part's own name on one server, for its copies to find each other while it moves (mongo's member name). */
export function memberName(part, server, environment) {
	return `${server}.${part}.${environment}.internal`;
}

/**
 * The database's members (F-MONGO-SET): every server that runs mongo, in the layout's order, each with its port: the
 * part's port plus its place in that order (27017, 27018, ...), so a server that reaches several members through its
 * link listens for each on its own port. A member marked `neverLeads` votes but never becomes the primary (priority 0).
 * A member's port follows its place, so a layout keeps today's members in their order (the plan check `mongo-ports`).
 * @param {{ name: string, parts: string[], neverLeads?: boolean }[]} servers  a layout's servers, in its order
 * @param {string} environment
 * @returns {{ server: string, host: string, port: number, neverLeads: boolean }[]}
 */
export function mongoMembers(servers, environment) {
	return copiesOnServers('mongo', servers, environment);
}

/**
 * A part whose copies each run on a server of their own (`members`: the database, search), one per server that lists
 * it, in the layout's order, each with its own name and port (the part's port plus its place). `neverLeads` is the
 * database's only.
 * @param {string} part
 * @param {{ name: string, parts: string[], neverLeads?: boolean }[]} servers
 * @param {string} environment
 * @returns {{ server: string, host: string, port: number, neverLeads: boolean }[]}
 */
export function copiesOnServers(part, servers, environment) {
	return servers
		.filter((server) => server.parts.includes(part))
		.map((server, place) => ({
			server: server.name,
			host: memberName(part, server.name, environment),
			port: /** @type {number} */ (PARTS[part].port) + place,
			neverLeads: part === 'mongo' && server.neverLeads === true,
		}));
}

/** A server's own name inside the environment: its link certificate's client name. */
export function serverName(server, environment) {
	return `${server}.${environment}.internal`;
}

/**
 * The fixed id of the API's search key in a layout with more than one server. Meilisearch makes a key's value from
 * its id and the master key (HMAC-SHA256), so the deploy works the key out without asking the search server, and the
 * API servers never receive the master key (brief A4). Not secret: the value needs the master key.
 * @param {string} environment
 */
export function searchKeyUid(environment) {
	const hex = createHash('sha256').update(`saha-textile-api-search-key:${environment}`).digest('hex');
	const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Memory in MB from a DigitalOcean size slug (`s-2vcpu-4gb`, `s-1vcpu-512mb-10gb`, `g-2vcpu-8gb`); null when the
 * slug names no memory (`c-2`), so a check that needs it says it cannot tell.
 * @param {string} size
 */
export function memoryOfSize(size) {
	const match = /(?:^|-)(\d+)(gb|mb)(?:-|$)/.exec(size);
	if (!match) return null;
	return Number(match[1]) * (match[2] === 'gb' ? 1024 : 1);
}

/** The part a Compose service belongs to, or null. */
export function partOfService(service) {
	return Object.keys(PARTS).find((part) => PARTS[part].services.includes(service)) ?? null;
}
