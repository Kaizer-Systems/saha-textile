import { computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { injectAgents } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type {
	AgentFrame,
	AgentSeen,
	Alert,
	AlertsView,
	DockerSnapshot,
	Series,
	ServerLogs,
	ServerState,
} from '@saha-textile/release-console-contracts';

/**
 * Fleet on an environment that runs on a server (owner, 5 Dec: "built for when we are not on this mac
 * and on an actual server"). Once the server's agent sends (brief D1), its frames give the machine
 * (cores, memory, disk, network), every container and who calls whom, and its history the lines. Before
 * that, the figures come through the server's read-only observer (each container's state, health,
 * restarts, CPU and memory) and DigitalOcean's monitoring (the machine's CPU, memory and disk). These
 * turn either reading into the shapes this Mac's pages draw.
 */

/** A server's containers in the shape of this Mac's Docker reading; nothing while it has not been read. */
export function dockerOfServer(s: ServerState | null | undefined): DockerSnapshot | null {
	if (!s) return null;
	const items = s.containers.items;
	return {
		at: s.readAt,
		reachable: s.containers.state === 'ok',
		version: null,
		cpus: null,
		memoryTotal: null,
		containers: items.map((c) => ({
			name: c.name,
			image: '',
			state: c.state,
			status: c.health ? `${c.state} (${c.health})` : c.state,
			ports: '',
			restarts: c.restarts,
			startedAt: null,
			health: c.health ?? 'none',
			oomKilled: false,
		})),
		stats: items.map((c) => ({
			name: c.name,
			cpuPercent: c.cpuPercent,
			memoryBytes: c.memBytes,
			memoryLimitBytes: c.memLimitBytes,
			netRxBytes: null,
			netTxBytes: null,
			blockReadBytes: null,
			blockWriteBytes: null,
			pids: 0,
		})),
	};
}

/** A server as Fleet's card draws it: its RAM, disk and CPU shares from DigitalOcean's monitoring. */
export function serverCard(s: ServerState | null | undefined): {
	ram: number;
	disk: number;
	cpu: number;
	sub: string;
	trouble: string | null;
} {
	const m = s?.machine;
	const ram = Math.round(m?.memoryPercent ?? 0);
	const disk = Math.round(m?.diskPercent ?? 0);
	const cpu = Math.round(m?.cpuPercent ?? 0);
	// A server that does not exist yet, or could not be read, says why instead of drawing zeros as healthy.
	const trouble = m && m.state !== 'ok' ? m.message || 'Its figures could not be read.' : null;
	return { ram, disk, cpu, sub: trouble ?? `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%`, trouble };
}

/** An agent's frame in the shape of this Mac's Docker reading. */
export function dockerOfAgent(f: AgentFrame): DockerSnapshot {
	return {
		at: f.at,
		reachable: true,
		version: null,
		cpus: f.host.cores.length || null,
		memoryTotal: f.host.memTotal,
		containers: f.containers.map((c) => ({
			name: c.name,
			image: c.image,
			state: c.state,
			status: c.health === 'none' ? c.state : `${c.state} (${c.health})`,
			ports: '',
			restarts: c.restarts,
			startedAt: c.startedAt,
			health: c.health,
			oomKilled: c.oomKilled,
		})),
		stats: f.containers.map((c) => ({
			name: c.name,
			cpuPercent: c.cpu,
			memoryBytes: c.mem,
			memoryLimitBytes: c.memLimit,
			netRxBytes: c.netRx,
			netTxBytes: c.netTx,
			blockReadBytes: c.blkRead,
			blockWriteBytes: c.blkWrite,
			pids: 0,
		})),
	};
}

const share = (part: number | null, whole: number | null) =>
	part !== null && whole ? Math.round((part / whole) * 100) : 0;

/** A server as Fleet's card draws it, from its agent's frame. */
export function agentCard(f: AgentFrame): {
	ram: number;
	disk: number;
	cpu: number;
	sub: string;
	trouble: string | null;
} {
	const ram = share(f.host.memUsed, f.host.memTotal);
	const disk = share(f.host.diskUsed, f.host.diskTotal);
	const cpu = Math.round(f.host.cpu ?? 0);
	return { ram, disk, cpu, sub: `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%`, trouble: null };
}

/** The rules a server's agent is judged by; every other rule is about this computer. */
const SERVER_RULES = new Set<string>([
	'container-restarting',
	'container-unhealthy',
	'container-memory',
	'server-disk',
	'agent-silent',
]);

/**
 * The alerts that belong to the environment on screen, with a container's alert named by the container
 * alone (as this Mac's are): on this computer's environment its own rules; on a server's, the alerts its
 * agents raised for that environment (`on` keeps one server's only).
 */
export function alertsHere(view: AlertsView | undefined, server: string | null, on: string | null = null): Alert[] {
	const all = [...(view?.firing ?? []), ...(view?.recent ?? [])];
	if (server === null) return all.filter((a) => !SERVER_RULES.has(a.rule));
	const at = on === null ? `${server}/` : `${server}/${on}`;
	return all
		.filter(
			(a) =>
				SERVER_RULES.has(a.rule) &&
				a.subject.startsWith(at) &&
				(on === null || a.subject.length === at.length || a.subject[at.length] === '/'),
		)
		.map((a) => ({ ...a, subject: a.subject.split('/').at(-1) as string }));
}

/** What a page says where a figure comes only with the server agent. */
export const WITH_AGENT = 'comes with the server agent';
/** What a page says where even the agent sends nothing (processes, the request log): this Mac only. */
export const MAC_ONLY = 'read on this Mac only';

/** A server whose agent has sent: its name, its latest frame, and whether it has gone silent since. */
export interface AgentServer {
	name: string;
	frame: AgentFrame;
	silent: boolean;
}

/** Every server's containers together, in this Mac's Docker shape: Fleet Command's figures over all of them. */
export function dockersOf(servers: AgentServer[]): DockerSnapshot | null {
	if (!servers.length) return null;
	const all = servers.map((s) => dockerOfAgent(s.frame));
	return {
		at: all
			.map((d) => d.at)
			.sort()
			.at(-1) as string,
		reachable: true,
		version: null,
		cpus: null,
		memoryTotal: null,
		containers: all.flatMap((d) => d.containers),
		stats: all.flatMap((d) => d.stats),
	};
}

/**
 * The environment's servers. `server` names the environment when it runs on a server (null on this
 * computer's), `read` is its observer's reading (every 15 seconds), `seen` every agent linked there and
 * `servers` those that have sent, by name (an environment may run on several servers, D2.1). The agents
 * arrive live on the environment's stream (2-second polling while it is not connected). `agent` is the
 * server the address names (`named`; `mac` or none means the environment's first), `logs` reads one
 * service's lines.
 */
export function injectServerSource(named: () => string | null = () => null) {
	const api = inject(ConsoleApi);
	const ctx = inject(ConsoleContext);
	const state = inject(ConsoleState);
	const ids = () => [ctx.projectId() ?? '', ctx.repoId() ?? ''] as const;
	const server = computed(
		() => ctx.environments().find((e) => e.name === state.environment() && e.cloudId)?.name ?? null,
	);
	const read = injectQuery(() => ({
		queryKey: ['server-state', ...ids(), server()],
		queryFn: () => api.serverState(...ids(), server() as string),
		refetchInterval: 15_000,
		enabled: server() !== null,
	}));
	const agents = injectAgents(server);
	/** Every agent linked on the environment, by its server's name. */
	const seen = computed<AgentSeen[]>(() =>
		server() === null
			? []
			: (agents.data()?.agents ?? [])
					.filter((a) => a.environment === server())
					.sort((a, b) => a.server.localeCompare(b.server)),
	);
	/** Every server whose agent has sent a frame, by name. */
	const servers = computed<AgentServer[]>(() =>
		seen().flatMap((a) => (a.frame ? [{ name: a.server, frame: a.frame, silent: a.silent }] : [])),
	);
	const lookup = (name: string): AgentServer | null => servers().find((s) => s.name === name) ?? null;
	/** The server the address names, else the environment's first that has sent. */
	const agent = computed<AgentFrame | null>(() => {
		const want = named();
		return (want ? lookup(want)?.frame : undefined) ?? servers()[0]?.frame ?? null;
	});
	/** How often the agents send now (2 s while someone watches Fleet, else 30 s). */
	const everyMs = computed(() => agents.data()?.everyMs ?? null);
	/** The environment's agents have been read (until then, nothing is said about them). */
	const known = computed(() => server() !== null && agents.data() !== undefined);
	/** The server's containers: from its agent, else through its observer. */
	const docker = computed(() => {
		const f = agent();
		return f ? dockerOfAgent(f) : dockerOfServer(read.data());
	});
	const card = computed(() => {
		const f = agent();
		return f ? agentCard(f) : serverCard(read.data());
	});
	/** The machine the environment runs on: this Mac, its agent's server, or its server (named by the environment). */
	const machine = computed(() => {
		const f = agent();
		if (f) return f.server;
		const env = ctx.environments().find((e) => e.name === server());
		return env ? `${env.label} server` : 'this Mac';
	});
	const logs = (service: string): Promise<ServerLogs> => api.serverLogs(...ids(), server() as string, service);
	/** An agent's lines: its machine's (`server`) or one container's (`container:<name>`); the named server's by default. */
	const history = (
		names: string[],
		minutes: number,
		container: string | null = null,
		on: string = (agent() as AgentFrame).server,
	): Promise<Series[]> => api.agentHistory(server() as string, on, container, names, minutes);
	/** Every container's lines at once, thinned. */
	const containersHistory = (names: string[], minutes: number, points: number): Promise<Series[]> =>
		api.agentContainersHistory(server() as string, (agent() as AgentFrame).server, names, minutes, points);
	return {
		server,
		read,
		seen,
		servers,
		lookup,
		agent,
		everyMs,
		known,
		docker,
		card,
		machine,
		logs,
		history,
		containersHistory,
	};
}
