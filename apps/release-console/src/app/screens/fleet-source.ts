import { computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type {
	AgentFrame,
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
 * agent raised for that environment.
 */
export function alertsHere(view: AlertsView | undefined, server: string | null): Alert[] {
	const all = [...(view?.firing ?? []), ...(view?.recent ?? [])];
	if (server === null) return all.filter((a) => !SERVER_RULES.has(a.rule));
	return all
		.filter((a) => SERVER_RULES.has(a.rule) && a.subject.startsWith(`${server}/`))
		.map((a) => ({ ...a, subject: a.subject.split('/').at(-1) as string }));
}

/** What a page says where a figure comes only with the server agent. */
export const WITH_AGENT = 'comes with the server agent';
/** What a page says where even the agent sends nothing (processes, the request log): this Mac only. */
export const MAC_ONLY = 'read on this Mac only';

/**
 * The environment's server: `server` names the environment when it runs on a server (null on this
 * computer's), `read` is its observer's reading (every 15 seconds), `agent` its agent's latest frame
 * (asked every 2 seconds, which keeps the agent sending that often), `logs` reads one service's lines.
 */
export function injectServerSource() {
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
	const agents = injectQuery(() => ({
		queryKey: ['agents', server()],
		queryFn: () => api.agents(server() as string),
		refetchInterval: 2_000,
		enabled: server() !== null,
	}));
	/** The environment's first server whose agent has sent a frame (one server an environment until layouts). */
	const agent = computed(() =>
		server() === null ? null : ((agents.data()?.agents ?? []).find((a) => a.frame)?.frame ?? null),
	);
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
	/** The agent's lines: its machine's (`server`) or one container's (`container:<name>`). */
	const history = (names: string[], minutes: number, container: string | null = null): Promise<Series[]> =>
		api.agentHistory(server() as string, (agent() as AgentFrame).server, container, names, minutes);
	/** Every container's lines at once, thinned. */
	const containersHistory = (names: string[], minutes: number, points: number): Promise<Series[]> =>
		api.agentContainersHistory(server() as string, (agent() as AgentFrame).server, names, minutes, points);
	return { server, read, agent, docker, card, machine, logs, history, containersHistory };
}
