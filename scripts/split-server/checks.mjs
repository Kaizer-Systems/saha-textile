/**
 * What the split-server run checks after each drill, beyond the pages through the edges (run.mjs): the database
 * reached from this machine through a door on each stand-in server, the watchers' verdicts in `serverWatches`, and the
 * after-drill database checks of scripts/assert-no-duplicates.mjs. Test support only.
 */
import { inServer } from './stand-in.mjs';

/** The door's port inside a server, and the Compose network the release's parts run on there. */
export const DOOR_PORT = 37017;
export const PRIVATE_NETWORK = 'saha-textile_private';
export const DOOR_NAME = 'saha-textile-split-door';
/** The door's image: the edge's and the link's own, already on every server. */
export const DOOR_IMAGE = 'nginx:1.30.7-alpine';

/**
 * The door's Nginx settings: this server's database member, one TCP hop, nothing else. Test support only: never part
 * of a release.
 * @param {number} memberPort  the member's port (27017 plus its place)
 */
export function doorConf(memberPort) {
	if (!Number.isInteger(memberPort) || memberPort < 1 || memberPort > 65_535)
		throw new Error('A member port is 1 to 65535.');
	return [
		'worker_processes 1;',
		'pid /tmp/door.pid;',
		'error_log /dev/stderr warn;',
		'events { worker_connections 256; }',
		'stream {',
		'\tresolver 127.0.0.11 valid=5s ipv6=off;',
		'\tserver {',
		`\t\tlisten ${DOOR_PORT};`,
		`\t\tset $member mongo:${memberPort};`,
		'\t\tproxy_pass $member;',
		'\t}',
		'}',
		'',
	].join('\n');
}

/**
 * The docker arguments (inside a server) that start its door, its settings read from standard input first.
 * @param {import('./stand-in.mjs').StandIn} server
 */
export function doorArgs(server) {
	return inServer(server, [
		'docker',
		'run',
		'--detach',
		'--name',
		DOOR_NAME,
		'--restart',
		'unless-stopped',
		'--network',
		PRIVATE_NETWORK,
		'--publish',
		`0.0.0.0:${DOOR_PORT}:${DOOR_PORT}`,
		'--volume',
		'/opt/saha-textile/door.conf:/etc/nginx/nginx.conf:ro',
		DOOR_IMAGE,
	]);
}

/** The docker arguments that write the door's settings inside a server from standard input. */
export function doorConfArgs(/** @type {import('./stand-in.mjs').StandIn} */ server) {
	return inServer(server, ['sh', '-c', 'cat > /opt/saha-textile/door.conf'], { input: true });
}

/**
 * The app login's address for one member's door on this machine: a direct connection, reads from whichever member
 * the door reaches (assert-no-duplicates only reads).
 * @param {{ hostPort: number, password: string, dbName: string }} door
 */
export function doorUri({ hostPort, password, dbName }) {
	return (
		`mongodb://saha_textile_app:${encodeURIComponent(password)}@127.0.0.1:${hostPort}/` +
		`?directConnection=true&authSource=${dbName}&readPreference=secondaryPreferred&serverSelectionTimeoutMS=10000`
	);
}

/**
 * The watchers' verdict on one server from their latest reports: how many watchers (other than the server itself)
 * see it well, how many see it unwell, and how many do not look at it at all.
 * @param {Array<{ kind: string, watcher?: string, views?: Array<{ server: string, ok: boolean }> }>} rows
 * @param {string} server
 */
export function verdictOn(rows, server) {
	let well = 0;
	let unwell = 0;
	let blind = 0;
	for (const row of rows) {
		if (row.kind !== 'report' || row.watcher === server) continue;
		const view = row.views?.find((item) => item.server === server);
		if (!view) blind += 1;
		else if (view.ok) well += 1;
		else unwell += 1;
	}
	return { well, unwell, blind };
}

/**
 * Whether the watchers' verdict makes sense: while a server is away, at least two others see it unwell (2 of N, the
 * number that takes it out); once it is back, none does.
 * @param {{ well: number, unwell: number }} verdict
 * @param {'away' | 'back'} state
 */
export function verdictFits(verdict, state) {
	return state === 'away' ? verdict.unwell >= 2 : verdict.unwell === 0 && verdict.well >= 1;
}

/**
 * Whether a watcher's own matrix (its scaler's state.json) would take this server out of the rotation, and no other
 * one. `kept` is the verdict on an unwell server that holds the last address of a name: when the servers that still
 * work look unwell too, the one that is away is kept in, and shoppers go on being sent to it.
 * @param {{ servers?: Array<{ server: string, verdict: string }> } | null | undefined} matrix
 * @param {string} server
 */
export function takesOutOnly(matrix, server) {
	const rows = matrix?.servers ?? [];
	const unwell = rows.filter((row) => row.verdict === 'unwell' || row.verdict === 'kept');
	return unwell.length === 1 && unwell[0].server === server && unwell[0].verdict === 'unwell';
}

/**
 * What one watcher decided, for a check that failed: each server with its verdict, and beside one that is not well what
 * the watchers heard from it ("api answered 503", "shop did not answer"), each answer once.
 * @param {string} watcher
 * @param {{ servers: Array<{ server: string, verdict: string, views?: Record<string, { ok: boolean, detail: string }> }> } | null} matrix
 */
export function watcherSays(watcher, matrix) {
	if (!matrix) return `${watcher} says nothing`;
	const rows = matrix.servers.map(({ server, verdict, views = {} }) => {
		const heard = new Set(Object.values(views).flatMap((view) => (view.ok ? [] : [view.detail])));
		return verdict === 'well' || heard.size === 0
			? `${server} ${verdict}`
			: `${server} ${verdict} (${[...heard].join(', ')})`;
	});
	return `${watcher} says ${rows.join(', ')}`;
}
