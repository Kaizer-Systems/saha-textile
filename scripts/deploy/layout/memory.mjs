/**
 * Memory fitted to each server (droplet brief SC2, load test L-01 and L-07): every container's ceiling from the server's
 * size in the layout, so the ceilings on a server add up to its memory and never more; MongoDB's cache, Redis's limit,
 * Meilisearch's indexing memory, the shop's heap and the worker's CPUs follow from them; and a layout whose parts and
 * copies do not fit is refused before it runs (R2-C: "a raised number that does not fit is refused").
 *
 * The figures are this table's, the one place they are written. A ceiling is the most a container may use, not memory
 * it holds; the swap file is the cushion for the system's own use.
 *
 *   MEMORY_SIZES  per server size: the memory kept for the system (the OS, Docker, the server agent, the tools
 *                 container) and each fitted part's memory per copy on a server of that size that runs the whole stack
 *   FIXED_MB      the parts whose ceiling never changes (written in their part files; a test keeps the two in step)
 *
 * On a server: the fixed parts first; then the data parts (MongoDB, Redis, search) take their figure for the size, or,
 * on a server that runs no app part, share all that is left in proportion; then the app parts (API, worker, shop) share
 * the rest in proportion to their figure times their copies, each copy at least its figure and at most twice it. A
 * change of copies changes only the app parts' ceilings (they are swapped anyway); the database's stays, so it is not
 * restarted.
 *
 * A part the scaler changes by itself (scaling mode `on`) is counted at its maximum (scaling.mjs peakCopies): its
 * ceilings are worked out for that many copies, so a copy the scaler or a person starts later has room, and a maximum
 * that does not fit is refused like a count that does not fit.
 */
import { PARTS, copiesOf, memoryOfSize, sentinelServers } from './parts.mjs';
import { SCALED_PARTS, peakCopies } from './scaling.mjs';

/**
 * @typedef {{ gb: number, systemMb: number, perCopy: Record<'mongo' | 'redis' | 'search' | 'api' | 'worker' | 'shop', number> }}
 *   MemorySize
 */

/**
 * Each server size's figures, smallest first. A server takes the largest row its memory reaches (the smallest below
 * 1 GB). The 4 GB and 8 GB rows follow the load test (8 GB: MongoDB with a 1.5 GB cache, shop 640 MB with a 512 MB
 * heap, worker 1 GB; 4 GB: MongoDB 1 GB with a 0.5 GB cache). The whole stack on 8 GB has room for 3 shop and 3 API
 * copies (owner, SC6: both 2 to 3 on 4 vCPU / 8 GB, so MongoDB keeps 2.25 GB and each API copy 512 MB), on 4 GB for 2
 * and 2.
 * @type {MemorySize[]}
 */
export const MEMORY_SIZES = [
	{ gb: 1, systemMb: 192, perCopy: { mongo: 384, redis: 128, search: 192, api: 256, worker: 384, shop: 256 } },
	{ gb: 2, systemMb: 256, perCopy: { mongo: 640, redis: 160, search: 256, api: 320, worker: 448, shop: 320 } },
	{ gb: 4, systemMb: 256, perCopy: { mongo: 1024, redis: 192, search: 320, api: 384, worker: 576, shop: 384 } },
	{ gb: 8, systemMb: 448, perCopy: { mongo: 2304, redis: 256, search: 512, api: 512, worker: 1024, shop: 640 } },
	{ gb: 16, systemMb: 768, perCopy: { mongo: 5632, redis: 512, search: 1024, api: 768, worker: 1536, shop: 896 } },
];

/**
 * Ceilings that never change, per copy, by Compose service: admin is static files, the edge, the link, the portal and
 * the console with their tunnels, and the portal's own program. `console` follows CONSOLE_MEMORY's default (parts/console.yaml).
 */
export const FIXED_MB = {
	admin: 64,
	edge: 128,
	link: 64,
	portal: 64,
	'portal-service': 96,
	'portal-tunnel': 80,
	console: 512,
	'console-tunnel': 80,
	// The server's scaler (parts/scaler.yaml), wherever it runs: a server with a part that scales, and every server of
	// several for its watcher (R3-E d). Its room comes out of a data part's figure (serverMemory). 96 MB: with its
	// watchers and /ops it peaks near 75 MB as it starts and holds 43 to 45 MB (lead, 19 Dec).
	scaler: 96,
	// One of Redis's three Sentinels (when Redis has standbys).
	'redis-sentinel': 16,
};

/** The fitted parts, data first. */
export const DATA_FITTED = ['mongo', 'redis', 'search'];
export const APP_FITTED = ['api', 'worker', 'shop'];
const FITTED = [...DATA_FITTED, ...APP_FITTED];

/** An app part's copy grows to at most this many times its figure on a server with room to spare. */
export const APP_GROWTH = 2;
/** MongoDB's cache: this share of its ceiling, in steps of a quarter GB (its own smallest is 0.25 GB). */
export const MONGO_CACHE_SHARE = 2 / 3;
/** Redis's own limit (maxmemory): this share of its ceiling, the rest for its own working memory. */
export const REDIS_LIMIT_SHARE = 0.75;
/** Meilisearch's indexing memory: this share of its ceiling (by default it would take two thirds of the machine's). */
export const SEARCH_INDEXING_SHARE = 0.5;
/**
 * The shop's heap (--max-old-space-size): this share of its ceiling. About 230 MB of a copy lives outside the main heap
 * (its CSS worker, code, buffers; measured by the shop's build, B5), so at a larger share the container's limit is hit
 * first and the copy is killed silently (exit 137) instead of ending with Node's own logged out-of-memory error. The
 * main heap peaks around 200-250 MB in a crowd.
 */
export const SHOP_HEAP_SHARE = 0.6;
/** The worker's CPUs: half the server's when it shares the server with the shop or the API, all of them otherwise. */
export const WORKER_CPU_SHARE_SHARED = 0.5;

const MB = 1024 * 1024;
/** Rounded down to a multiple of 32 MB. @param {number} mb */
const down32 = (mb) => Math.floor(mb / 32) * 32;

/**
 * vCPUs from a DigitalOcean size slug (`s-4vcpu-8gb`), or null when the slug names none.
 * @param {string} size
 */
export function cpusOfSize(size) {
	const match = /(?:^|-)(\d+)vcpu(?:-|$)/.exec(size);
	return match ? Number(match[1]) : null;
}

/** The table's row for a server with this much memory. @param {number} memoryMb */
export function sizeRow(memoryMb) {
	return [...MEMORY_SIZES].reverse().find((row) => row.gb * 1024 <= memoryMb) ?? MEMORY_SIZES[0];
}

/**
 * @typedef {{ service: string, part: string, copies: number, mb: number }} Ceiling
 * @typedef {{ server: string, size: string, fits: boolean, memoryMb: number | null, systemMb: number, usableMb: number,
 *   neededMb: number, ceilings: Ceiling[], settings: Record<string, string>, problem: string | null }} ServerMemory
 */

/** "1.5 GB" or "736 MB". @param {number} mb */
export function amount(mb) {
	return mb >= 1024 ? `${Number((mb / 1024).toFixed(2))} GB` : `${mb} MB`;
}

/**
 * One server's memory: each service's ceiling, the release.env settings Compose reads them from, and whether its
 * parts fit with their copies.
 * @param {{ name: string, size: string, parts: string[] }} server
 * @param {{ copies: Record<string, number>, edge: boolean, link: boolean, scaler?: boolean, sentinel?: boolean }} context
 *   scaler: the server runs the scaler (a part that scales, or a server of several); its 96 MB never come out of the
 *   system's reserve. Beside the apps they come out of search's figure, so MongoDB keeps its load-tested figure and
 *   cache and no app copy goes below its own (lead, 19 Dec); with no search there, out of what is left for the apps. On
 *   a server of data parts only, out of the first data part's figure (MongoDB's, else Redis's, else search's)
 *   sentinel: the server runs one of Redis's Sentinels
 * @returns {ServerMemory}
 */
export function serverMemory(server, { copies, edge, link, scaler = false, sentinel = false }) {
	const copiesOf = (/** @type {string} */ part) => copies[part] ?? PARTS[part].copies.default;
	const memoryMb = memoryOfSize(server.size);
	/** @type {ServerMemory} */
	const out = {
		server: server.name,
		size: server.size,
		fits: false,
		memoryMb,
		systemMb: 0,
		usableMb: 0,
		neededMb: 0,
		ceilings: [],
		settings: {},
		problem: null,
	};
	if (memoryMb === null) {
		out.problem = `Server ${server.name}: its size ${server.size} names no memory (write one such as s-4vcpu-8gb), so its parts' memory cannot be fitted.`;
		return out;
	}
	const row = sizeRow(memoryMb);
	out.systemMb = row.systemMb;
	out.usableMb = memoryMb - row.systemMb;
	/** @type {Ceiling[]} */
	const fixed = [];
	const fix = (/** @type {string} */ service, /** @type {string} */ part, /** @type {number} */ count) =>
		fixed.push({ service, part, copies: count, mb: FIXED_MB[/** @type {keyof typeof FIXED_MB} */ (service)] });
	if (server.parts.includes('admin')) fix('admin', 'admin', copiesOf('admin'));
	for (const part of ['portal', 'console']) {
		if (server.parts.includes(part)) for (const service of PARTS[part].services) fix(service, part, 1);
	}
	if (edge) fix('edge', 'edge', 1);
	if (link) fix('link', 'link', 1);
	if (scaler) fix('scaler', 'scaler', 1);
	if (sentinel) fix('redis-sentinel', 'sentinel', 1);
	const total = (/** @type {Ceiling[]} */ list) => list.reduce((sum, item) => sum + item.mb * item.copies, 0);
	let left = out.usableMb - total(fixed);
	const data = DATA_FITTED.filter((part) => server.parts.includes(part));
	const apps = APP_FITTED.filter((part) => server.parts.includes(part));
	// The part whose figure makes room for the scaler: search beside the apps, else the first data part.
	const lender = !scaler ? null : apps.length > 0 ? (data.includes('search') ? 'search' : null) : data[0];
	const figure = (/** @type {string} */ part) =>
		row.perCopy[/** @type {keyof MemorySize['perCopy']} */ (part)] - (part === lender ? FIXED_MB.scaler : 0);
	const dataFigures = data.reduce((sum, part) => sum + figure(part), 0);
	const appFigures = apps.reduce((sum, part) => sum + figure(part) * copiesOf(part), 0);
	out.neededMb = total(fixed) + dataFigures + appFigures;
	// Alone on a server, the data parts share what is left; beside the apps, each keeps its figure.
	const dataScale = apps.length === 0 && data.length > 0 ? left / dataFigures : 1;
	if (dataScale < 1 || left < dataFigures + appFigures) {
		const parts = [
			...fixed.map((item) => `${item.service} ${item.copies > 1 ? `${item.copies} × ` : ''}${amount(item.mb)}`),
			...data.map((part) => `${part} ${amount(figure(part))}`),
			...apps.map((part) => `${part} ${copiesOf(part) > 1 ? `${copiesOf(part)} × ` : ''}${amount(figure(part))}`),
		];
		out.problem = `Server ${server.name} (${server.size}) cannot hold its parts with these copies: ${parts.join(', ')} need ${amount(out.neededMb)}, and it has ${amount(out.usableMb)} once ${amount(out.systemMb)} is kept for the system. Run fewer copies, move a part, or give it a bigger size.`;
		return out;
	}
	/** @type {Ceiling[]} */
	const fitted = [];
	for (const part of data) {
		const mb = down32(figure(part) * dataScale);
		fitted.push({ service: PARTS[part].services[0], part, copies: 1, mb });
		left -= mb;
	}
	const growth = apps.length > 0 ? Math.min(APP_GROWTH, left / appFigures) : 1;
	for (const part of apps) {
		fitted.push({
			service: PARTS[part].services[0],
			part,
			copies: copiesOf(part),
			mb: down32(figure(part) * growth),
		});
	}
	out.fits = true;
	out.ceilings = [...fitted, ...fixed];
	out.settings = settingsOf(fitted, server, { copies: copiesOf });
	return out;
}

/**
 * The release.env settings the part files read (`${MONGO_MEMORY:-…}` and the rest), for the fitted parts on a server.
 * @param {Ceiling[]} fitted
 * @param {{ size: string, parts: string[] }} server
 * @param {{ copies: (part: string) => number }} context
 */
export function settingsOf(fitted, server, { copies }) {
	/** @type {Record<string, string>} */
	const out = {};
	for (const { part, mb } of fitted) {
		if (part === 'mongo') {
			out.MONGO_MEMORY = `${mb}m`;
			out.MONGO_CACHE_GB = String(Math.max(0.25, Math.floor(((mb * MONGO_CACHE_SHARE) / 1024) * 4) / 4));
		} else if (part === 'redis') {
			out.REDIS_MEMORY = `${mb}m`;
			out.REDIS_MAXMEMORY = `${Math.floor(mb * REDIS_LIMIT_SHARE)}mb`;
		} else if (part === 'search') {
			out.SEARCH_MEMORY = `${mb}m`;
			out.SEARCH_INDEXING_BYTES = String(Math.floor(mb * SEARCH_INDEXING_SHARE) * MB);
		} else if (part === 'api') {
			out.API_MEMORY = `${mb}m`;
		} else if (part === 'worker') {
			out.WORKER_MEMORY = `${mb}m`;
			const shared = server.parts.some((other) => other === 'shop' || other === 'api');
			const cpus = (cpusOfSize(server.size) ?? 1) * (shared ? WORKER_CPU_SHARE_SHARED : 1);
			out.WORKER_CPUS = String(Math.max(0.5, Math.floor((cpus / copies('worker')) * 2) / 2));
		} else {
			out.SHOP_MEMORY = `${mb}m`;
			out.SHOP_HEAP_MB = String(down32(mb * SHOP_HEAP_SHARE));
		}
	}
	return out;
}

/**
 * Every server of a layout, fitted. A layout of several servers runs a link on each; a server with a public part runs
 * an edge.
 * @param {import('./layout.mjs').Layout} layout
 * @returns {ServerMemory[]}
 */
export function layoutMemory(layout) {
	const link = layout.servers.length > 1;
	const copies = peakCopies(layout.copies, layout.scaling);
	const sentinels = sentinelServers(layout.servers);
	return layout.servers.map((server) => {
		const memory = serverMemory(server, {
			copies,
			edge: server.parts.some((part) => PARTS[part].host !== null),
			link,
			scaler: link || server.parts.some((part) => SCALED_PARTS.includes(part)),
			sentinel: sentinels.includes(server.name),
		});
		const peaks = server.parts.filter((part) => copiesOf(copies, part) !== copiesOf(layout.copies, part));
		if (memory.problem && memory.memoryMb !== null && peaks.length > 0) {
			memory.problem += ` Counted at its scaling maximum: ${peaks.map((part) => `${part} ${copies[part]}`).join(', ')} (scaling.parts).`;
		}
		return memory;
	});
}

/**
 * The servers' memory in words for the plan: "mongo 2.5 GB (cache 1.5 GB), api 2 × 736 MB, …: 7.47 of 7.56 GB".
 * @param {ServerMemory} memory
 */
export function describeMemory(memory) {
	const used = memory.ceilings.reduce((sum, item) => sum + item.mb * item.copies, 0);
	const words = memory.ceilings.map((item) => {
		const each = `${item.copies > 1 ? `${item.copies} × ` : ''}${amount(item.mb)}`;
		if (item.part === 'mongo') return `mongo ${each} (cache ${memory.settings.MONGO_CACHE_GB} GB)`;
		if (item.part === 'shop') return `shop ${each} (heap ${memory.settings.SHOP_HEAP_MB} MB)`;
		return `${FITTED.includes(item.part) ? item.part : item.service} ${each}`;
	});
	return `${words.join(', ')}: ${amount(used)} of ${amount(memory.usableMb)}`;
}
