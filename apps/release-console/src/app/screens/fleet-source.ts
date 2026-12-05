import { computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { DockerSnapshot, ServerLogs, ServerState } from '@saha-textile/release-console-contracts';

/**
 * Fleet on an environment that runs on a server (owner, 5 Dec: "built for when we are not on this mac
 * and on an actual server"): today its figures come through the server's read-only observer (each
 * container's state, health, restarts, CPU and memory) and DigitalOcean's monitoring (the machine's
 * CPU, memory and disk). These turn that reading into the shapes this Mac's pages draw. Lines over time,
 * cores, processes and connections come with the server agent (brief D1, C2).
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
export function serverCard(s: ServerState | null | undefined): { ram: number; disk: number; cpu: number; sub: string } {
	const m = s?.machine;
	const ram = Math.round(m?.memoryPercent ?? 0);
	const disk = Math.round(m?.diskPercent ?? 0);
	const cpu = Math.round(m?.cpuPercent ?? 0);
	return { ram, disk, cpu, sub: `RAM ${ram}% · disk ${disk}% · CPU ${cpu}%` };
}

/** What a page says where a figure comes only with the server agent. */
export const WITH_AGENT = 'comes with the server agent';

/**
 * The environment's server, read through its observer (every 15 seconds): `server` names the environment
 * when it runs on a server (null on this computer's), `read` is its state, `logs` reads one service's lines.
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
	/** The machine the environment runs on: this Mac, or its server (named by the environment). */
	const machine = computed(() => {
		const env = ctx.environments().find((e) => e.name === server());
		return env ? `${env.label} server` : 'this Mac';
	});
	const logs = (service: string): Promise<ServerLogs> => api.serverLogs(...ids(), server() as string, service);
	return { server, read, machine, logs };
}
