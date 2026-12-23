import type { IncomingHttpHeaders, IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

import {
	HttpException,
	Injectable,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
	ServiceUnavailableException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { agentEnvelopeSchema } from '@saha-textile/release-console-contracts';
import { type WebSocket, WebSocketServer } from 'ws';

import { AgentRegistry } from './agent-registry.js';
import { AccessCheck } from '../server-mode/access-check.js';

/** The agents' live line (Servers Anywhere brief D1; .claude/multi-server-brief/AGENT-PROTOCOL.md). */
export const AGENT_STREAM_PATH = '/api/agent/stream';
/** How often the console pings each agent; one that has not answered the last ping is closed. */
const BEAT_MS = 25_000;
/** A frame is a few hundred kilobytes at most (the envelope's own limit), with room for its JSON. */
const MAX_MESSAGE = 600_000;
/** The close code for "try again later" (RFC 6455 registry): the console takes no frames now. */
export const TRY_LATER = 1013;

/** Whether a request may go on: Cloudflare Access's check when the console runs behind it; always on the Mac. */
export type AllowsRequest = (path: string, headers: IncomingHttpHeaders) => Promise<boolean>;
export const ALWAYS: AllowsRequest = async () => true;

/** The frame's number, when the refused text is a frame at all. */
export function seqOf(frame: string): number | null {
	try {
		const seq = (JSON.parse(frame) as { seq?: unknown }).seq;
		return typeof seq === 'number' && Number.isInteger(seq) && seq >= 0 ? seq : null;
	} catch {
		return null;
	}
}

/**
 * Agents keep one WebSocket open to the console: each signed frame is answered with its acknowledgement
 * and the pace, a refused frame with the reason, and a change of pace (someone opened Fleet) reaches
 * every agent at once. The socket carries only frames in and answers out: no command ever goes to an agent.
 */
@Injectable()
export class AgentSockets implements OnApplicationBootstrap, OnModuleDestroy {
	private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
	private readonly answered = new WeakMap<WebSocket, boolean>();
	private timer: NodeJS.Timeout | null = null;
	private detach: () => void = () => undefined;
	private readonly stopPace: () => void;
	private readonly stopHold: () => void;

	constructor(
		private readonly agents: AgentRegistry,
		private readonly adapter: HttpAdapterHost,
		private readonly access: AccessCheck,
	) {
		this.stopPace = agents.onPace((everyMs) => this.broadcast({ everyMs }));
		// Handed over to another console: every agent's socket closes, and they keep their frames until it answers.
		this.stopHold = agents.onHold(() => {
			for (const ws of this.wss.clients) ws.close(TRY_LATER, 'The console takes no frames now.');
		});
	}

	onApplicationBootstrap(): void {
		// Behind Cloudflare Access (on its own server) each upgrade is checked like any request; on the Mac, always on.
		this.attach(this.adapter.httpAdapter.getHttpServer() as Server, (path, headers) =>
			this.access.allows(path, headers),
		);
		this.timer = setInterval(() => this.beat(), BEAT_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.stopPace();
		this.stopHold();
		this.detach();
		for (const ws of this.wss.clients) ws.terminate();
		this.wss.close();
	}

	/** Takes the agents' upgrade requests on `server`, each checked with `allows` first; other paths are refused. */
	attach(server: Server, allows: AllowsRequest): void {
		const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) =>
			void this.upgrade(req, socket, head, allows);
		server.on('upgrade', upgrade);
		this.detach = () => server.off('upgrade', upgrade);
	}

	private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, allows: AllowsRequest): Promise<void> {
		// A request that reached the server always carries its address.
		const path = new URL(String(req.url), 'http://console').pathname;
		const refuse = (status: string) => {
			socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		};
		if (path !== AGENT_STREAM_PATH) return refuse('404 Not Found');
		if (!(await allows(path, req.headers))) return refuse('401 Unauthorized');
		// Not "refused": the agent keeps its frames and tries again (Move the console).
		if (this.agents.held() !== null) return refuse('503 Service Unavailable');
		this.wss.handleUpgrade(req, socket, head, (ws) => this.connected(ws));
	}

	private connected(ws: WebSocket): void {
		this.answered.set(ws, true);
		ws.on('pong', () => this.answered.set(ws, true));
		ws.on('message', (data) => this.message(ws, String(data)));
	}

	/**
	 * One message from an agent: its envelope checked and kept, then answered. While the console takes no frames the
	 * socket closes instead, with no answer, so the agent keeps the frame.
	 */
	message(ws: Pick<WebSocket, 'send' | 'close'>, text: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = null;
		}
		const envelope = agentEnvelopeSchema.safeParse(parsed);
		if (!envelope.success) return ws.send(JSON.stringify({ refused: null, reason: 'Not a frame.' }));
		try {
			const { seq, everyMs } = this.agents.accept(envelope.data);
			ws.send(JSON.stringify({ ack: seq, everyMs }));
		} catch (err) {
			if (err instanceof ServiceUnavailableException) return ws.close(TRY_LATER, err.message);
			const reason = err instanceof HttpException ? err.message : 'Refused.';
			ws.send(JSON.stringify({ refused: seqOf(envelope.data.frame), reason }));
		}
	}

	/** Pings every agent; one that did not answer the last ping is closed (it reconnects by itself). */
	beat(): void {
		for (const ws of this.wss.clients) {
			if (!this.answered.get(ws)) {
				ws.terminate();
				continue;
			}
			this.answered.set(ws, false);
			ws.ping();
		}
	}

	private broadcast(message: { everyMs: number }): void {
		const text = JSON.stringify(message);
		for (const ws of this.wss.clients) ws.send(text);
	}

	/** How many agents are connected now. */
	count(): number {
		return this.wss.clients.size;
	}
}
