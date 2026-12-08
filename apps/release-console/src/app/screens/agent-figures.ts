import type { AgentFrame, AgentProcess, ContainerView, RequestsView } from '@saha-textile/release-console-contracts';

/**
 * What a server's agent sends beyond the machine's and the containers' figures (owner, 7 Dec 2026, msg 53 decision 7),
 * in the shapes this Mac's pages already draw: a container's processes as this Mac's helper lists them, and the edge's
 * requests per service, for the Live map's lines from the edge.
 */

/** Seconds as `ps` writes a process's age (`[[dd-]hh:]mm:ss`); `—` when unknown. */
export function elapsedOf(seconds: number | null): string {
	if (seconds === null) return '—';
	const two = (n: number) => String(n).padStart(2, '0');
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	const clock = `${two(Math.floor((seconds % 3600) / 60))}:${two(seconds % 60)}`;
	if (days) return `${days}-${two(hours)}:${clock}`;
	return hours ? `${two(hours)}:${clock}` : clock;
}

/** One process as D2.4's table lists it: this Mac's helper's, or a server's agent's, whose CPU or memory may be unread. */
export type ListedProcess = Omit<ContainerView['processes'][number], 'cpu' | 'rssKb'> & {
	cpu: number | null;
	rssKb: number | null;
};

/**
 * A server container's processes (its agent's, busiest first) as this Mac's container view lists them. A figure the
 * agent has not read yet (every process's CPU on its first frame) stays unknown, never 0.
 */
export function processesOfAgent(list: AgentProcess[] | undefined): ListedProcess[] {
	return (list ?? []).map((p) => ({
		pid: p.pid,
		cpu: p.cpu,
		mem: 0,
		rssKb: p.rssKb,
		elapsed: elapsedOf(p.elapsedS),
		command: p.command,
		args: p.args,
	}));
}

/** One container behind the edge, and its requests' p95 (ms) and server-error share (percent) over the span read. */
export interface Served {
	container: string;
	p95: number | null;
	errors: number;
}

/**
 * The containers the edge sends to (by their Compose service: the shop, the admin, the API) with their requests'
 * figures from the edge's log: the Live map's edge → container lines on a server. Containers of a service the edge
 * served nothing for are left out.
 */
export function servedBy(frames: AgentFrame[], view: RequestsView | null | undefined): Served[] {
	const services = new Map((view?.services ?? []).map((s) => [s.service, s]));
	return frames.flatMap((f) =>
		f.containers.flatMap((c) => {
			const s = services.get(c.service);
			return s ? [{ container: c.name, p95: s.p95, errors: s.errorRate * 100 }] : [];
		}),
	);
}
