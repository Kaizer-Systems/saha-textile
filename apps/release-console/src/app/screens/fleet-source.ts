import { computed, inject } from '@angular/core';

import {
	indiaClock,
	type AgentFrame,
	type AgentSeen,
	type Alert,
	type AlertsView,
	type DockerSnapshot,
	type Environment,
	type Series,
	type ServerLogs,
	type ServerState,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { gigabytes, ownLimit, upFor } from './fleet-pages';
import { injectAgents } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { FleetEvent } from './fleet-figures';

/**
 * The console's own tools server (round-7 brief Q11 A): its agent reports as environment `tools`
 * (scripts/release-console/tools-agent.mjs). It is no repository's environment, so Fleet adds it to the switch (after
 * Production) once that agent is linked, and reads it like any environment on a server.
 */
export const TOOLS_ENV: Environment = {
	name: 'tools',
	label: 'Tools',
	cloudId: 'tools',
	domains: [],
	secretsId: null,
	secretsPath: '',
	branch: '',
};
/** The pages that read an environment's agents and so offer Tools in the switch: Fleet and the Live map. */
export const TOOLS_PAGES: readonly string[] = ['fleet', 'livemap'];

/** The repository's environments, then Tools once its agent is linked. */
export function withTools(environments: Environment[], toolsLinked: boolean): Environment[] {
	return toolsLinked ? [...environments, TOOLS_ENV] : environments;
}

/** An environment by its name: the repository's, or Tools. */
export function environmentNamed(environments: Environment[], name: string | null): Environment | null {
	if (name === TOOLS_ENV.name) return TOOLS_ENV;
	return environments.find((e) => e.name === name) ?? null;
}

/** Whether the tools server's agent is linked (enrolled), read every minute (and live while Fleet shows Tools). */
export function injectToolsLinked() {
	const api = inject(ConsoleApi);
	const read = injectQuery(() => ({
		queryKey: ['agents', TOOLS_ENV.name],
		queryFn: () => api.agents(TOOLS_ENV.name),
		refetchInterval: 60_000,
	}));
	return computed(() => (read.data()?.agents ?? []).some((a) => a.environment === TOOLS_ENV.name));
}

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
		// Docker's version, from agents that send it (round-7 brief Q6 A).
		version: f.host.docker ?? null,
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

/**
 * What is wrong on a server, in P1's words ("worker near limit"), from its agent's frame: a container stopped or
 * restarting, then one failing its health check, then one near its own memory limit (85% or more); none when all is
 * well. A container is named by its Compose service.
 */
export function troubleOf(f: AgentFrame): string | null {
	const cs = f.containers;
	const down = cs.find((c) => c.state !== 'running' && !keptStopped(c));
	if (down) {
		const word = down.state === 'restarting' || down.state === 'paused' ? down.state : 'stopped';
		return `${down.service} ${word}`;
	}
	const sick = cs.find((c) => c.health === 'unhealthy');
	if (sick) return `${sick.service} unhealthy`;
	const full = cs.find((c) => {
		const own = ownLimit(c.memLimit, f.host.memTotal);
		return own !== null && (c.mem ?? 0) / own >= 0.85;
	});
	return full ? `${full.service} near limit` : null;
}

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
	// B-D2, Q11-A1: "RAM 60% · disk 22% · CPU 9% · up 3 d", how long the server has been up when its agent knows.
	const up = upWords(f);
	return {
		ram,
		disk,
		cpu,
		sub: `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%${up ? ` · ${up}` : ''}`,
		trouble: troubleOf(f),
	};
}

/** The release a server runs: its containers' newest release folder ("production-20261202-0912"), or none. */
export function releaseOf(f: AgentFrame): string | null {
	return (
		f.containers
			.map((c) => c.release)
			.filter((r): r is string => !!r)
			.sort()
			.at(-1) ?? null
	);
}

/**
 * A release's short name as D2.3's tag and D2.1's flag write it ("release 0912"): the hour and minute of a deploy's
 * release folder (`20261202-091200-4b1c9e2a`, receive-release.sh), else its last part.
 */
export function releaseTag(release: string): string {
	const at = releaseTime(release);
	return at ? indiaClock(at).replace(':', '') : (release.split('-').at(-1) as string);
}

/**
 * When a deploy made its release folder (`20261202-091200-4b1c9e2a`: deploy.yml writes the UTC time), as an ISO time;
 * none for any other name. A release goes live minutes after that, whatever restarts its containers later.
 */
export function releaseTime(release: string): string | null {
	const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{8}$/.exec(release);
	if (!m) return null;
	const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
	return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/**
 * A container stopped on purpose: every part runs with `restart: unless-stopped` (docker/production/parts/base.yaml),
 * so Docker starts again one that fails, and only one stopped on purpose stays exited (the old copy a data move keeps
 * for 7 days, the workers a Redis move pauses). One killed for its memory is not.
 */
export function keptStopped(c: { state: string; oomKilled?: boolean }): boolean {
	return c.state === 'exited' && !c.oomKilled;
}

/**
 * A server's releases and backups as D2.1's events: the release its containers run went live at its release folder's
 * own time ("release 20261202-091200-4b1c9e2a live", violet; a folder of another name when the first of its containers
 * started), its nightly backup done or failed, and parts that did not come back after it restarted (its agent's status
 * files). The same release on several servers is one event.
 */
export function agentEvents(frames: AgentFrame[]): FleetEvent[] {
	const releases = new Map<string, string>();
	const out: FleetEvent[] = [];
	for (const f of frames) {
		const release = releaseOf(f);
		const started = f.containers
			.filter((c) => c.release === release && c.startedAt)
			.map((c) => c.startedAt as string)
			.sort()[0];
		// Its folder's own time, else (another name) the first start of its containers.
		const at = release ? (releaseTime(release) ?? started) : undefined;
		// A time is only found for a release.
		if (at && (releases.get(release as string) ?? '\uffff') > at) releases.set(release as string, at);
		const b = f.backup;
		if (b?.lastAt) out.push({ at: b.lastAt, tone: 'g', text: 'backup done' });
		if (b?.failedAt)
			out.push({ at: b.failedAt, tone: 'r', text: `backup failed${b.reason ? ` · ${b.reason}` : ''}` });
		if (f.boot)
			out.push({
				at: f.boot.failedAt,
				tone: 'r',
				text: f.boot.reason ?? 'not every part came back after a restart',
			});
	}
	for (const [release, at] of releases) out.push({ at, tone: 'v', text: `release ${release} live` });
	return out;
}

/** How long a server has been up when its frame was read ("up 12 d", D2.3 and P3), or none when not read. */
export function upWords(f: AgentFrame): string | null {
	const s = f.host.uptimeS;
	if (s === null) return null;
	const at = Date.parse(f.at);
	return `up ${upFor(new Date(at - s * 1000).toISOString(), at)}`;
}

/** P3's disk line from a server's agent: "16 of 80 GB", and its Docker volumes' share when it sends their sizes. */
export function diskLineOf(f: AgentFrame): string | null {
	const { diskUsed, diskTotal } = f.host;
	if (diskUsed === null || !diskTotal) return null;
	const volumes = (f.volumes ?? []).reduce((a, v) => a + (v.bytes ?? 0), 0);
	return `${gigabytes(diskUsed)} of ${gigabytes(diskTotal)} GB${volumes ? ` · volumes ${gigabytes(volumes)} GB` : ''}`;
}

/**
 * Where an environment's agents stand: one sends (`live`), every linked one stopped sending (`silent`), linked but
 * none has sent yet (`waiting`), none is linked (`none`); null until the agents have been read.
 */
export type AgentsState = 'live' | 'silent' | 'waiting' | 'none' | null;
export function agentsState(seen: AgentSeen[], known: boolean): AgentsState {
	if (!known) return null;
	if (!seen.length) return 'none';
	if (seen.some((a) => a.lastAt !== null && !a.silent)) return 'live';
	return seen.some((a) => a.silent) ? 'silent' : 'waiting';
}

/** "silent since 10:02": when the newest of the agents last sent, in India's time. */
export function silentSince(seen: AgentSeen[]): string {
	const last = seen
		.map((a) => a.lastAt)
		.filter((t): t is string => t !== null)
		.sort()
		.at(-1);
	return last ? `silent since ${indiaClock(last)}` : 'silent';
}

/**
 * The title row's pill (P1, D2.1, D2.2): LIVE while the figures arrive, SILENT when the environment's linked agents
 * all stopped sending, and — when nothing answers (this computer's reads fail, or a server has neither a sending
 * agent nor an observer that answers).
 */
export function livePill(
	onServer: boolean,
	localFailed: boolean,
	state: AgentsState,
	observerOk: boolean,
): 'live' | 'silent' | 'off' {
	if (!onServer) return localFailed ? 'off' : 'live';
	if (state === 'live') return 'live';
	if (state === 'silent') return 'silent';
	return observerOk ? 'live' : 'off';
}

/** The rules a server's agent is judged by; every other rule is about this computer. */
const SERVER_RULES = new Set<string>([
	'container-restarting',
	'container-unhealthy',
	'container-memory',
	'server-disk',
	'agent-silent',
	'server-clock',
	'server-out',
	'server-kept',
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
	const server = computed(() => {
		const env = environmentNamed(ctx.environments(), state.environment());
		return env?.cloudId ? env.name : null;
	});
	const read = injectQuery(() => ({
		queryKey: ['server-state', ...ids(), server()],
		queryFn: () => api.serverState(...ids(), server() as string),
		refetchInterval: 15_000,
		// The tools server is no repository's environment: it has no observer, only its agent.
		enabled: server() !== null && server() !== TOOLS_ENV.name,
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
	/** Whether one of them sends, all went silent, none sent yet or none is linked. */
	const standing = computed(() => agentsState(seen(), known()));
	/** Every server whose agent sent is silent now: what Fleet draws of them is their last reading. */
	const stale = computed(() => servers().length > 0 && servers().every((s) => s.silent));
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
		const env = environmentNamed(ctx.environments(), server());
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
		standing,
		stale,
		docker,
		card,
		machine,
		logs,
		history,
		containersHistory,
	};
}
