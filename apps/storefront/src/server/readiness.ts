/**
 * Whether this copy of the shop should be sent shoppers (`/health/ready`): not before it has drawn its first page (the
 * first draw loads the page renderer, which takes a moment), and not from the moment it is told to stop. A full page
 * queue never makes a copy unready: busy is not unready, and a copy taken out for being busy would only push its
 * shoppers onto the others. Per copy by design.
 */
export type Readiness = 'starting' | 'ready' | 'stopping';

const state = { served: false, stopping: false };

export function readiness(): Readiness {
	if (state.stopping) return 'stopping';
	return state.served ? 'ready' : 'starting';
}

/** The copy has drawn a page: the renderer is loaded and answering. */
export function markServed(): void {
	state.served = true;
}

/** The part of a page's answer `markServedWhenDrawn` reads once it is sent. */
interface AnswerLike {
	readonly statusCode: number;
	getHeader(name: string): unknown;
	once(event: 'finish', listener: () => void): unknown;
}

/**
 * Marks the copy served once this page's answer is sent as a drawn page (HTML, below 500), as the page server's own
 * hook does (`plugins/readiness.ts`). A built server needs only that hook. In development Vite loads the middleware
 * apart from Nitro's plugins, each with its own copy of this file, so the hook's mark never reached the health check
 * and `/health/ready` said `starting` for good; the page queue middleware calls this for every page, so the
 * middleware's own copy sees the page too.
 */
export function markServedWhenDrawn(answer: AnswerLike): void {
	if (state.served) return;
	answer.once('finish', () => {
		if (answer.statusCode >= 500) return;
		if (String(answer.getHeader('content-type') ?? '').startsWith('text/html')) markServed();
	});
}

/** The copy has been told to stop: it is no longer ready, and new page requests are turned away. */
export function startStopping(): void {
	state.stopping = true;
}

export function isStopping(): boolean {
	return state.stopping;
}

/** For tests: a copy that has just started. */
export function resetReadiness(): void {
	state.served = false;
	state.stopping = false;
}

/** The signals a container stop sends (`docker stop`, Compose) and a terminal's Ctrl+C. */
export const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

interface ProcessLike {
	readonly pid: number;
	once(signal: string, listener: () => void): unknown;
	listenerCount(signal: string): number;
	kill(pid: number, signal: string): unknown;
}

/**
 * On a stop signal the copy stops being ready at once. Nitro's own shutdown, which listens for the same signals and
 * is set up after the plugins (so it runs second), then closes the server to new connections, lets the open requests
 * finish within `NITRO_SHUTDOWN_TIMEOUT` (30 s, inside the container's stop grace) and exits. Where nothing else
 * listens (Nitro's shutdown switched off), the signal is raised again so the copy stops at once, as it did before.
 */
export function watchForStop(target: ProcessLike = process): void {
	for (const signal of STOP_SIGNALS) {
		target.once(signal, () => {
			startStopping();
			if (target.listenerCount(signal) === 0) target.kill(target.pid, signal);
		});
	}
}
