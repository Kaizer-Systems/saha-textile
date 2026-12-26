import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

import { type AgentsView, IDLE_HEADER, agentsViewSchema } from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { CONSOLE_API, ConsoleApi } from './console-api';
import { ConsoleLink, backoff, consoleSilent } from './console-link';
import { Presence } from './presence';
import { ConsoleSession } from './session';

/** Polling while an environment's stream is not connected (the owner's direction 3, 6 Dec: push, 2 s fallback). */
export const AGENTS_POLL_MS = 2_000;
/** The API writes a comment every 25 s; a stream silent for this long is treated as dead and opened again. */
export const STREAM_SILENCE_MS = 60_000;

export { backoff };

/** The console answered the stream's request, but not with a stream (locked, refused): no sign it went silent. */
export class StreamAnswered extends Error {}

/** One server-sent event: its name (`message` when it has none) and its data lines joined. */
export interface StreamEvent {
	event: string;
	data: string;
}

/**
 * Splits what has arrived of a server-sent event stream into its complete events and the rest still
 * arriving. Comment lines (`: beat`) keep the stream alive and carry nothing.
 */
export function readEvents(text: string): { events: StreamEvent[]; rest: string } {
	const blocks = text.replace(/\r\n?/g, '\n').split('\n\n');
	const rest = blocks.pop() as string;
	const events: StreamEvent[] = [];
	for (const block of blocks) {
		let event = 'message';
		const data: string[] = [];
		for (const line of block.split('\n')) {
			if (line.startsWith('event:')) event = line.slice(6).trim();
			else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
		}
		if (data.length) events.push({ event, data: data.join('\n') });
	}
	return { events, rest };
}

/** An environment's stream: how many pages want it, its open request, its timers, and failures in a row. */
interface Line {
	wanted: number;
	abort: AbortController | null;
	retry: ReturnType<typeof setTimeout> | null;
	watchdog: ReturnType<typeof setTimeout> | null;
	failures: number;
}

/**
 * The live stream of a server environment's agents (`GET /api/agents/stream`): one per environment while
 * some Fleet page needs it, counted, so the second page shares the first one's. Each `agents` event goes
 * straight into the query cache under `['agents', <environment>]`, where every Fleet page reads it. The
 * request carries the session like every call, so it is read with fetch and a stream reader (an
 * EventSource cannot send the header). It closes while the page is hidden and opens again (the first
 * event catches up) when it shows; a stream that fails or falls silent opens again after a growing wait.
 * While an environment's stream is not connected, its pages poll every 2 seconds instead.
 */
@Injectable({ providedIn: 'root' })
export class AgentStream {
	private readonly queries = inject(QueryClient);
	private readonly session = inject(ConsoleSession);
	private readonly document = inject(DOCUMENT);
	private readonly presence = inject(Presence);
	/** The console's live state (round-7 brief part D): every byte of the stream is the console answering. */
	private readonly link = inject(ConsoleLink);
	readonly #lines = new Map<string, Line>();
	/** The environments whose stream has delivered since it last opened. */
	readonly #live = signal<ReadonlySet<string>>(new Set());

	constructor() {
		this.document.addEventListener('visibilitychange', () => {
			for (const [environment, line] of this.#lines) {
				if (this.document.hidden) this.#close(environment, line);
				else if (!line.abort) {
					line.failures = 0;
					this.#connect(environment, line);
				}
			}
		});
	}

	/** Whether an environment's stream is open and delivering (none for this computer's environment). */
	connected(environment: string | null): boolean {
		return environment !== null && this.#live().has(environment);
	}

	/** Asks for an environment's stream; the answer lets it go again (the last one to go closes it). */
	open(environment: string): () => void {
		let line = this.#lines.get(environment);
		if (!line) {
			line = { wanted: 0, abort: null, retry: null, watchdog: null, failures: 0 };
			this.#lines.set(environment, line);
		}
		line.wanted += 1;
		if (line.wanted === 1 && !this.document.hidden) this.#connect(environment, line);
		let given = false;
		const held = line;
		return () => {
			if (given) return;
			given = true;
			held.wanted -= 1;
			if (held.wanted > 0) return;
			this.#close(environment, held);
			this.#lines.delete(environment);
		};
	}

	/** Ends the open request and its timers; the environment polls until it opens again. */
	#close(environment: string, line: Line): void {
		line.abort?.abort();
		line.abort = null;
		this.#clear(line);
		this.#mark(environment, false);
	}

	#clear(line: Line): void {
		if (line.retry) clearTimeout(line.retry);
		if (line.watchdog) clearTimeout(line.watchdog);
		line.retry = null;
		line.watchdog = null;
	}

	#mark(environment: string, on: boolean): void {
		if (this.#live().has(environment) === on) return;
		const next = new Set(this.#live());
		if (on) next.add(environment);
		else next.delete(environment);
		this.#live.set(next);
	}

	#connect(environment: string, line: Line): void {
		this.#clear(line);
		const abort = new AbortController();
		line.abort = abort;
		void this.#read(environment, line, abort).then(
			() => this.#ended(environment, line, abort, null),
			(err: unknown) => this.#ended(environment, line, abort, err),
		);
	}

	/**
	 * The stream ended or failed: unless it was closed on purpose, it opens again after a wait. A stream that was
	 * delivering and dropped (ended, failed, or fell silent) means the console stopped answering: the live screens say
	 * RECONNECTING at once. Tries that fail after that leave the state to the console's own question (console-link.ts),
	 * so a stream a proxy will not carry never makes a console that answers look gone.
	 */
	#ended(environment: string, line: Line, abort: AbortController, err: unknown): void {
		if (line.abort !== abort) return;
		if (!(err instanceof StreamAnswered) && this.#live().has(environment)) this.link.lost();
		line.abort = null;
		this.#clear(line);
		this.#mark(environment, false);
		const wait = backoff(line.failures);
		line.failures += 1;
		line.retry = setTimeout(() => this.#connect(environment, line), wait);
	}

	/** A stream that sends nothing (not even its 25-second comment) for a minute is dead: it is opened again. */
	#watch(line: Line, abort: AbortController): void {
		if (line.watchdog) clearTimeout(line.watchdog);
		line.watchdog = setTimeout(() => abort.abort(), STREAM_SILENCE_MS);
	}

	async #read(environment: string, line: Line, abort: AbortController): Promise<void> {
		const token = this.session.token();
		if (!token) throw new StreamAnswered('locked');
		const res = await fetch(`${CONSOLE_API}/api/agents/stream?environment=${encodeURIComponent(environment)}`, {
			headers: {
				'x-console-session': token,
				[IDLE_HEADER]: String(this.presence.idle()),
				accept: 'text/event-stream',
			},
			signal: abort.signal,
		});
		if (!res.ok || !res.body) {
			const why = `the stream answered ${res.status}`;
			throw consoleSilent(res) ? new Error(why) : new StreamAnswered(why);
		}
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		this.#watch(line, abort);
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			this.#watch(line, abort);
			this.link.seen();
			const { events, rest } = readEvents(buffer + decoder.decode(value, { stream: true }));
			buffer = rest;
			for (const e of events) if (e.event === 'agents') this.#take(environment, line, e.data);
		}
	}

	/** An `agents` event: checked against the contract, then written where the pages read it. */
	#take(environment: string, line: Line, data: string): void {
		let view: AgentsView;
		try {
			view = agentsViewSchema.parse(JSON.parse(data));
		} catch {
			return;
		}
		this.queries.setQueryData(['agents', environment], view);
		line.failures = 0;
		this.#mark(environment, true);
	}
}

/**
 * An environment's agents, live: its stream while the page is open (none for this computer's environment),
 * and the 2-second poll only while that stream is not connected.
 */
export function injectAgents(environment: () => string | null) {
	const api = inject(ConsoleApi);
	const stream = inject(AgentStream);
	effect((onCleanup) => {
		const env = environment();
		if (env !== null) onCleanup(stream.open(env));
	});
	return injectQuery(() => ({
		queryKey: ['agents', environment()],
		queryFn: () => api.agents(environment() as string),
		refetchInterval: stream.connected(environment()) ? false : AGENTS_POLL_MS,
		enabled: environment() !== null,
	}));
}
