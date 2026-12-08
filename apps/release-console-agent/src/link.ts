import { agentConsoleMessageSchema } from '@saha-textile/release-console-contracts';

import { type Backlog, NoBacklog } from './backlog.js';
import { type Buffered, FrameBuffer } from './buffer.js';
import { type Clock, type Pace, nothing } from './pace.js';

import type { AgentEnvelope } from '@saha-textile/release-console-contracts';
import type WebSocket from 'ws';

/** The console's answer to one frame sent by POST: taken (2xx, with the pace it named), refused (4xx), or none. */
export type PostAnswer = { kind: 'taken'; everyMs: number | null } | { kind: 'refused' } | { kind: 'failed' };

/** The agent's two ways to the console, so tests can stand in for either. */
export interface LinkIo {
	/** Opens the console's WebSocket (`ws`'s own client, with the Access headers on the upgrade). */
	open(url: string, headers: Record<string, string>): WebSocket;
	/** Sends one frame by POST (the fallback while the WebSocket cannot be opened). */
	post(envelope: AgentEnvelope): Promise<PostAnswer>;
}

/** Nothing from the console for this long (its ping comes every 25 s) and the socket is taken for dead. */
export const DEAD_MS = 75_000;
/** A socket open this long starts the reconnect waits again from 1 s. */
export const STEADY_MS = 60_000;
/** Failed WebSocket attempts in a row before frames go by POST. */
export const FAILURES_BEFORE_POST = 3;
/** While frames go by POST, the WebSocket is tried again this often. */
export const POST_RETRY_MS = 5 * 60_000;
/** Backlog frames on the socket waiting for their answers at most; the next ones go as answers come. */
export const BACKLOG_IN_FLIGHT = 32;

/** The wait before reconnect attempt `n` (0 is the first): 1 s, 2 s, 4 s … at most 60 s, each ±30 % at random. */
export function backoff(n: number, random: number): number {
	const base = Math.min(60_000, 1_000 * 2 ** n);
	return Math.round(base * (1 + (random * 2 - 1) * 0.3));
}

function jsonOf(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/**
 * The agent's line to the console (AGENT-PROTOCOL.md): one WebSocket kept open, every frame on it answered
 * with an acknowledgement (and the pace) or a refusal, a new pace pushed at any time. Frames wait in the
 * buffer until taken, and travel in order whenever the socket (re)opens. When the socket cannot be opened
 * (3 failed attempts in a row, or an upgrade answered 4xx) frames go by POST, and the socket is tried
 * again every 5 minutes. Nothing that arrives is ever a command: only an answer or a pace.
 *
 * The durable backlog (backlog.ts) goes first: every kept frame the console has not taken and that is older than the
 * oldest frame in memory travels, oldest first, a few at a time, before the frames in memory. So frames always reach
 * the console in the order they were read, which it needs (each must be newer than the last it took).
 */
export class ConsoleLink {
	private readonly buffer = new FrameBuffer();
	/** The socket being opened or open; null between attempts. */
	private socket: WebSocket | null = null;
	/** The socket once it is open. */
	private live: WebSocket | null = null;
	/** The last frame sent on the open socket, and the frames sent there still waiting for their answer. */
	private sentUpTo = -1;
	private waiting: { seq: number; at: number }[] = [];
	/** The newest backlog frame sent on the open socket, and whether none is left to send before the memory's. */
	private backlogSentAt = Number.NEGATIVE_INFINITY;
	private backlogDone = false;
	/** Attempts in a row that never opened, and the reconnect step (1 s, 2 s, 4 s …). */
	private failures = 0;
	private step = 0;
	private byPost = false;
	private posting = false;
	private ended = false;
	private cancelDead = nothing;
	private cancelSteady = nothing;
	private cancelRetry = nothing;

	constructor(
		private readonly url: string,
		private readonly headers: Record<string, string>,
		private readonly io: LinkIo,
		private readonly clock: Clock,
		private readonly pace: Pace,
		private readonly backlog: Backlog = new NoBacklog(),
	) {}

	/** The frames not taken yet, oldest first. */
	get pending(): readonly Buffered[] {
		return this.buffer.items;
	}

	/** How frames travel now: on the open socket, by POST, or not at all until the socket opens. */
	get mode(): 'socket' | 'post' | 'waiting' {
		if (this.live) return 'socket';
		return this.byPost ? 'post' : 'waiting';
	}

	/** Opens the socket for the first time. */
	start(): void {
		this.connect();
	}

	/** Closes the socket and arms nothing more. */
	stop(): void {
		this.ended = true;
		this.backlog.flush();
		this.cancelRetry();
		this.cancelDead();
		this.cancelSteady();
		this.socket?.terminate();
	}

	/** A new frame: kept until taken, sent at once when there is a way. */
	push(item: Buffered): void {
		this.buffer.add(item, this.clock.now());
		this.deliver();
	}

	private connect(): void {
		let opened = false;
		let status = 0;
		const ws = this.io.open(this.url, this.headers);
		this.socket = ws;
		ws.on('unexpected-response', (_req, res) => {
			// An answer always carries its status.
			status = res.statusCode as number;
			ws.terminate();
		});
		ws.on('open', () => {
			opened = true;
			this.opened(ws);
		});
		ws.on('message', (data) => {
			this.alive(ws);
			this.answer(String(data));
		});
		ws.on('ping', () => this.alive(ws));
		ws.on('pong', () => this.alive(ws));
		// The close that always follows an error decides what happens next.
		ws.on('error', nothing);
		ws.on('close', () => this.closed(opened, status));
	}

	private opened(ws: WebSocket): void {
		this.live = ws;
		this.failures = 0;
		this.byPost = false;
		this.sentUpTo = -1;
		this.waiting = [];
		this.backlogSentAt = Number.NEGATIVE_INFINITY;
		this.backlogDone = false;
		this.alive(ws);
		this.cancelSteady = this.clock.after(STEADY_MS, () => (this.step = 0));
		this.deliver();
	}

	/** Anything from the console (a message, its ping, a pong): the socket lives; 75 s of silence ends it. */
	private alive(ws: WebSocket): void {
		this.cancelDead();
		this.cancelDead = this.clock.after(DEAD_MS, () => ws.terminate());
	}

	private closed(opened: boolean, status: number): void {
		this.socket = null;
		this.live = null;
		this.cancelDead();
		this.cancelSteady();
		// A lost socket leaves the pace unknown, so the agent slows down until the console answers again.
		if (opened) this.pace.slow();
		else if (++this.failures >= FAILURES_BEFORE_POST || (status >= 400 && status < 500)) this.byPost = true;
		if (this.ended) return;
		const wait = this.byPost ? POST_RETRY_MS : backoff(this.step++, this.clock.random());
		this.cancelRetry = this.clock.after(wait, () => this.connect());
		this.deliver();
	}

	/** Sends what is waiting: on the open socket every frame it has not carried yet, else by POST if that is the way. */
	private deliver(): void {
		this.buffer.prune(this.clock.now());
		// A POST round under way delivers again when it ends, so no frame travels both ways.
		if (this.posting) return;
		const live = this.live;
		if (live) {
			if (!this.backlogDone && !this.sendBacklog(live)) return;
			for (const item of this.buffer.items) {
				if (item.seq <= this.sentUpTo) continue;
				this.send(live, item);
				this.sentUpTo = item.seq;
			}
		} else if (this.byPost) void this.postAll();
	}

	/**
	 * Sends the next backlog frames, older than the oldest in memory, while fewer than 32 wait for their answers.
	 * Answers whether the backlog is all sent (the frames in memory may follow).
	 */
	private sendBacklog(live: WebSocket): boolean {
		const before = this.buffer.first()?.at ?? Number.POSITIVE_INFINITY;
		while (this.waiting.length < BACKLOG_IN_FLIGHT) {
			const after = Math.max(this.backlog.taken, this.backlogSentAt);
			const next = this.backlog.between(after, before, BACKLOG_IN_FLIGHT - this.waiting.length);
			if (next.length === 0) {
				this.backlogDone = true;
				return true;
			}
			for (const item of next) {
				this.send(live, item);
				this.backlogSentAt = item.at;
			}
		}
		return false;
	}

	private send(live: WebSocket, item: Buffered): void {
		live.send(JSON.stringify(item.envelope));
		this.waiting.push({ seq: item.seq, at: item.at });
	}

	/** The oldest frame not taken yet: from the backlog when it holds one older than the memory's oldest. */
	private oldest(): Buffered | undefined {
		const first = this.buffer.first();
		return this.backlog.between(this.backlog.taken, first?.at ?? Number.POSITIVE_INFINITY, 1)[0] ?? first;
	}

	/** Every kept frame by POST (the backlog's first), oldest first, until one gets no answer (it stays, for the next round). */
	private async postAll(): Promise<void> {
		this.posting = true;
		for (let item = this.oldest(); item && this.byPost; item = this.oldest()) {
			const answer = await this.io.post(item.envelope).catch((): PostAnswer => ({ kind: 'failed' }));
			if (answer.kind === 'failed') {
				this.pace.slow();
				break;
			}
			// Taken or refused, it never travels again.
			this.buffer.remove(item.seq);
			this.backlog.take(item.at);
			if (answer.kind === 'taken' && answer.everyMs !== null) this.pace.set(answer.everyMs);
		}
		this.posting = false;
		// The socket opened meanwhile: the rest go on it.
		if (this.live) this.deliver();
	}

	/** One message from the console: an acknowledgement, a refusal or a new pace; anything else is ignored. */
	private answer(text: string): void {
		const parsed = agentConsoleMessageSchema.safeParse(jsonOf(text));
		if (!parsed.success) return;
		const message = parsed.data;
		if ('ack' in message) {
			this.buffer.removeUpTo(message.ack);
			this.answered(message.ack);
			this.pace.set(message.everyMs);
		} else if ('refused' in message) {
			// Without a number the console could not read the frame: answers come in order, so it is the
			// oldest one still waiting for its answer.
			const seq = message.refused ?? this.waiting[0]?.seq;
			if (seq === undefined) return;
			this.buffer.remove(seq);
			this.answered(seq);
		} else this.pace.set(message.everyMs);
	}

	/**
	 * Frame `seq` was answered, and (answers coming in order) every frame sent before it. Taken or refused, it never
	 * travels again, so the backlog moves past it; while backlog frames are still to go, the next ones follow.
	 */
	private answered(seq: number): void {
		const done = this.waiting.filter((w) => w.seq <= seq).at(-1);
		this.waiting = this.waiting.filter((w) => w.seq > seq);
		if (done) this.backlog.take(done.at);
		if (!this.backlogDone) this.deliver();
	}
}
