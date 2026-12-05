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
 * it), the release.env name of its public host (served by the edge), the parts it connects to, whether it runs in
 * copies (layout `copies`), and the secrets/ files a server running it receives (brief A4, least privilege).
 * `edge` is never written in a layout: every server that runs a part with a public host gets one.
 * @type {Record<string, { kind: 'edge' | 'web' | 'app' | 'data' | 'tool', services: string[], port: number | null,
 *   host: string | null, needs: string[], copies: boolean, secrets: string[] }>}
 */
export const PARTS = {
	edge: { kind: 'edge', services: ['edge'], port: null, host: null, needs: [], copies: false, secrets: [] },
	shop: {
		kind: 'web',
		services: ['storefront'],
		port: 4200,
		host: 'STOREFRONT_HOST',
		// The storefront's server renders pages with the API's answers.
		needs: ['api'],
		copies: true,
		secrets: [],
	},
	admin: { kind: 'web', services: ['admin'], port: 8080, host: 'ADMIN_HOST', needs: [], copies: false, secrets: [] },
	api: {
		kind: 'app',
		services: ['api'],
		port: 4000,
		host: 'API_HOST',
		needs: ['mongo', 'redis', 'search'],
		copies: true,
		secrets: ['api.env'],
	},
	worker: {
		kind: 'app',
		services: ['worker'],
		port: null,
		host: null,
		// SHOP_ORIGIN: just after a Page Builder switch the worker asks the shop for the page (FX-8).
		needs: ['mongo', 'redis', 'search', 'shop'],
		copies: false,
		secrets: ['api.env'],
	},
	mongo: {
		kind: 'data',
		services: ['mongo'],
		port: 27017,
		host: null,
		needs: [],
		copies: false,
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
		copies: false,
		secrets: ['redis-password', 'backup.env'],
	},
	search: {
		kind: 'data',
		services: ['meilisearch'],
		port: 7700,
		host: null,
		needs: [],
		copies: false,
		secrets: ['meilisearch.toml'],
	},
	portal: {
		kind: 'tool',
		services: ['portal', 'portal-tunnel'],
		port: 8081,
		host: null,
		needs: [],
		copies: false,
		secrets: ['portal-tunnel-token'],
	},
	console: {
		kind: 'tool',
		services: ['console', 'console-tunnel'],
		port: 4400,
		host: null,
		needs: [],
		copies: false,
		secrets: ['console.env', 'console-tunnel-token'],
	},
};

/** Every part a layout file may name (edge is added by the plan). */
export const PLACEABLE = Object.keys(PARTS).filter((part) => part !== 'edge');

/** Parts whose data lives on their server: they move only through move-part.sh (brief A6). */
export const DATA_PARTS = ['mongo', 'redis', 'search'];

/** Without these the shop cannot run or its deploy cannot pass its own checks (brief A10, "Stops"). */
export const REQUIRED_SHOP_PARTS = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];

/** The parts a `tools` layout may hold. */
export const TOOL_PARTS = ['portal', 'console'];

/** How many copies of the API and the shop run unless the layout says otherwise (today's rule). */
export const DEFAULT_COPIES = { api: 2, shop: 2 };

/** The order services appear in a server's compose file: today's compose.yaml order, then the layout's own. */
export const COMPOSE_ORDER = [
	'mongo',
	'redis',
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
