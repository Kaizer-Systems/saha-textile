/**
 * The split-server run's stand-in servers (droplet brief R3-F a): each server of docker/split-server/layout.yaml is a
 * Docker host of its own inside a privileged container (docker/split-server/server.Dockerfile), on one stand-in
 * private network, at a fixed address that is its PRIVATE_IP. The layout's compose files publish the link's ports and
 * the edge's health listener on that address unchanged, so a server is stopped, frozen or cut off the network as a
 * whole, the way a droplet would be. A registry on the same network stands in for GHCR. Test support only: nothing
 * shipped imports it.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every name the run gives Docker starts with this, so `clean` finds what a run left behind. */
export const PREFIX = 'saha-textile-split';
/** The stand-in private network: its name, range, and the first server's host number. */
export const LAN = { name: `${PREFIX}-lan`, subnet: '10.77.0.0/24', first: 11 };
/**
 * The servers' public side: their edges are published from it, and their own Docker reaches image registries through
 * it. A fixed range, so it never overlaps the range a server's own Compose network takes (172.30.0.0/24).
 */
export const PUBLIC = { name: `${PREFIX}-public`, subnet: '10.78.0.0/24' };
/** The registry standing in for GHCR: its name on the network, and its port on this machine for the pushes. */
export const REGISTRY = { container: `${PREFIX}-registry`, alias: 'registry.split.test', port: 5000, hostPort: 5056 };
/**
 * A pull-through copy of Docker Hub on the stand-in network, which every server's Docker asks first: each public image
 * (MongoDB, Redis, Nginx, Meilisearch) comes from Docker Hub once, not once per server.
 */
export const MIRROR = { container: `${PREFIX}-mirror`, alias: 'mirror.split.test', port: 5000 };
/** The stand-in server image, built from docker/split-server/server.Dockerfile. */
export const SERVER_IMAGE = `${PREFIX}-server:run`;
/** The edge's port inside each server, and the first of the ports this machine reaches the edges on. */
export const EDGE = { port: 9443, firstHostPort: 9451 };
/**
 * Each stand-in server's memory, the size docker/split-server/layout.yaml gives every server (s-2vcpu-4gb), with no
 * swap beyond it: the layout fits its parts' ceilings inside that, and a server that outgrows it is killed inside its
 * own limit instead of pressing on everything else this machine runs (a test keeps it in step with the layout).
 */
export const SERVER_MEMORY = '4g';
/**
 * Each stand-in server's CPUs, the layout's size again (s-2vcpu-4gb): its Docker and every part see two, as on the
 * droplet, so what sizes itself by the CPUs it sees (Meilisearch's indexing threads, the shop's and Nginx's workers)
 * does as it would there. Servers take neighbouring pairs of this machine's CPUs, round again when they run out.
 */
export const SERVER_CPUS = 2;
/** Where a server keeps its releases, as a droplet does. */
export const SERVER_ROOT = '/opt/saha-textile';

/**
 * @typedef {{ name: string, index: number, container: string, address: string, edgePort: number, volume: string }} StandIn
 */

/**
 * The stand-in servers for the layout's server names, in the layout's order.
 * @param {string[]} names
 * @returns {StandIn[]}
 */
export function standIns(names) {
	if (names.length === 0) throw new Error('The layout names no server.');
	if (names.length > 200) throw new Error('The stand-in network holds at most 200 servers.');
	const base = LAN.subnet.split('/')[0].split('.').slice(0, 3).join('.');
	return names.map((name, index) => {
		if (!/^[a-z](-?[a-z0-9])*$/.test(name)) throw new Error(`${name} is not a server name a layout takes.`);
		return {
			name,
			index,
			container: `${PREFIX}-${name.replace(/^split-/, '')}`,
			address: `${base}.${LAN.first + index}`,
			edgePort: EDGE.firstHostPort + index,
			volume: `${PREFIX}-${name.replace(/^split-/, '')}-docker`,
		};
	});
}

/** The docker arguments that make the stand-in private network (internal: nothing leaves it). */
export function lanArgs() {
	return ['network', 'create', '--internal', '--subnet', LAN.subnet, LAN.name];
}

/** The docker arguments that make the servers' public network. */
export function publicArgs() {
	return ['network', 'create', '--subnet', PUBLIC.subnet, PUBLIC.name];
}

/** The docker arguments that start the registry, published on this machine's loopback for the pushes. */
export function registryArgs() {
	return [
		'run',
		'--detach',
		'--name',
		REGISTRY.container,
		'--publish',
		`127.0.0.1:${REGISTRY.hostPort}:${REGISTRY.port}`,
		'registry:3',
	];
}

/** The docker arguments that put the registry on the stand-in network under its name. */
export function registryLanArgs() {
	return ['network', 'connect', '--alias', REGISTRY.alias, LAN.name, REGISTRY.container];
}

/** The docker arguments that start the Docker Hub mirror (on the default network, so it reaches Docker Hub). */
export function mirrorArgs() {
	return [
		'run',
		'--detach',
		'--name',
		MIRROR.container,
		'--env',
		'REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io',
		'registry:3',
	];
}

/** The docker arguments that put the mirror on the stand-in network under its name. */
export function mirrorLanArgs() {
	return ['network', 'connect', '--alias', MIRROR.alias, LAN.name, MIRROR.container];
}

/**
 * The CPUs a server is pinned to on a machine with `hostCpus` of them: its own pair, `""` when the machine has too few
 * to pin (every server then shares them all).
 * @param {StandIn} server
 * @param {number} hostCpus
 */
export function serverCpuset(server, hostCpus) {
	if (!Number.isInteger(hostCpus) || hostCpus < SERVER_CPUS) return '';
	return Array.from({ length: SERVER_CPUS }, (_, n) => (server.index * SERVER_CPUS + n) % hostCpus).join(',');
}

/**
 * The docker arguments that start one stand-in server: its own Docker, its data on a named volume (a server stopped
 * and started keeps its containers, as a reboot does), its edge on this machine's loopback, the registry trusted.
 * @param {StandIn} server
 * @param {number} [hostCpus]  this machine's CPUs (Docker's own count), for the server's pair
 */
export function serverArgs(server, hostCpus = 0) {
	const cpuset = serverCpuset(server, hostCpus);
	return [
		'run',
		'--detach',
		'--privileged',
		// Its own Docker can give up on a busy machine at its start ("timeout waiting for containerd"): started again,
		// as a droplet's would be. A server a drill stops by hand stays stopped.
		'--restart',
		'on-failure:5',
		// Its /run empties at every start, as a droplet's does at boot: a pid file kept from before a stop would make its
		// Docker wait for a containerd that is not there ("containerd is still running" … "timeout").
		'--tmpfs',
		'/run',
		'--memory',
		SERVER_MEMORY,
		'--memory-swap',
		SERVER_MEMORY,
		...(cpuset ? ['--cpuset-cpus', cpuset] : []),
		'--name',
		server.container,
		'--hostname',
		server.name,
		'--network',
		PUBLIC.name,
		'--publish',
		`127.0.0.1:${server.edgePort}:${EDGE.port}`,
		'--volume',
		`${server.volume}:/var/lib/docker`,
		SERVER_IMAGE,
		`--insecure-registry=${REGISTRY.alias}:${REGISTRY.port}`,
		`--registry-mirror=http://${MIRROR.alias}:${MIRROR.port}`,
	];
}

/** The docker arguments that put a server on the stand-in network at its own address (also after a cut). */
export function joinLanArgs(/** @type {StandIn} */ server) {
	return ['network', 'connect', '--ip', server.address, LAN.name, server.container];
}

/** The docker arguments that cut a server off the stand-in network. */
export function leaveLanArgs(/** @type {StandIn} */ server) {
	return ['network', 'disconnect', '--force', LAN.name, server.container];
}

/**
 * The docker arguments that run a command inside a server, as root, the way the deploy's SSH request does.
 * @param {StandIn} server
 * @param {string[]} command
 * @param {{ input?: boolean, detach?: boolean }} [options]
 */
export function inServer(server, command, { input = false, detach = false } = {}) {
	return ['exec', ...(input ? ['--interactive'] : []), ...(detach ? ['--detach'] : []), server.container, ...command];
}

/**
 * One wave of a layout release on a server: what receive-release.sh runs for `wave <id> <wave>` once it holds its
 * locks (bin/deploy-wave.sh), with the server's own root.
 * @param {StandIn} server
 * @param {string} id
 * @param {string} wave
 */
export function waveArgs(server, id, wave) {
	if (!/^(stage|data|steps|apps|edges|live)$/.test(wave)) throw new Error(`${wave} is not a wave the run sends.`);
	const release = `${SERVER_ROOT}/releases/${id}`;
	return inServer(server, [
		'env',
		`SAHA_TEXTILE_ROOT=${SERVER_ROOT}`,
		'bash',
		`${release}/bin/deploy-wave.sh`,
		wave,
		release,
	]);
}

/**
 * The waves of plan-layout's waves.txt in order, as [wave, server] pairs, then every server's live step.
 * @param {string} wavesText  waves.txt: `<wave> <server>` per line
 * @param {string[]} shipped  servers.txt's names
 * @returns {Array<[string, string]>}
 */
export function waveOrder(wavesText, shipped) {
	/** @type {Array<[string, string]>} */
	const out = [];
	for (const line of wavesText.split('\n')) {
		const [wave, server] = line.trim().split(/\s+/);
		if (!wave || wave === 'retire') continue;
		if (!server) throw new Error(`waves.txt has a wave with no server: ${wave}.`);
		out.push([wave, server]);
	}
	return [...out, ...shipped.map((server) => /** @type {[string, string]} */ (['live', server]))];
}

/**
 * The stand-in for Infisical's /servers/<name> and /internal-tls folders that plan-layout.mjs prepare reads: each
 * server's private address, the throwaway internal authority, and names-only facts (every folder found, every server
 * reachable). Written 0600, as gather writes them.
 * @param {string} dir  an empty folder
 * @param {StandIn[]} servers
 * @param {{ cert: string, key: string }} authority
 */
export function writePrivateFolder(dir, servers, authority) {
	mkdirSync(join(dir, 'status'), { recursive: true, mode: 0o700 });
	const values = {
		servers: Object.fromEntries(servers.map((server) => [server.name, { PRIVATE_IP: server.address }])),
		tls: { CA_CERT: authority.cert, CA_KEY: authority.key },
		agent: null,
	};
	writeFileSync(join(dir, 'servers.json'), `${JSON.stringify(values)}\n`, { mode: 0o600 });
	chmodSync(join(dir, 'servers.json'), 0o600);
	const facts = Object.fromEntries(servers.map((server) => [server.name, { folder: true, address: true }]));
	writeFileSync(join(dir, 'facts.json'), `${JSON.stringify({ servers: facts }, null, '\t')}\n`);
	for (const server of servers) writeFileSync(join(dir, 'status', `${server.name}.txt`), 'reachable\n');
}

/**
 * The server a database member's host name belongs to (`<server>.mongo.<environment>.internal:<port>`).
 * @param {string} host
 * @param {StandIn[]} servers
 */
export function serverOfMember(host, servers) {
	const name = host.split('.')[0];
	return servers.find((server) => server.name === name) ?? null;
}
