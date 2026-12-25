import type { ServerResponse } from 'node:http';

import { ROLES, type Role } from './logins.js';

/** A comment line on every open stream this often, so proxies keep it open. */
export const PING_MS = 25_000;

/**
 * The live updates (server-sent events): `answer`, `comment` and `here` (the roles with an open stream, sent when
 * someone connects or leaves). They reach the streams this copy holds, which is every stream, because the program runs
 * as one copy on purpose (see store.ts).
 */
export class EventHub {
	private readonly streams = new Map<ServerResponse, Role>();

	constructor(private readonly pingMs = PING_MS) {}

	/** The roles with an open stream, in the page's order. */
	here(): Role[] {
		const open = new Set(this.streams.values());
		return ROLES.filter((role) => open.has(role));
	}

	/**
	 * Holds `res` open as an event stream for `role`, and tells everyone who is here. `signedIn` is asked at every ping,
	 * so a stream ends within seconds of its sign-in ending or locking.
	 */
	open(res: ServerResponse, role: Role, signedIn: () => boolean): void {
		res.writeHead(200, {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-store',
			connection: 'keep-alive',
			'x-accel-buffering': 'no',
		});
		res.write('retry: 3000\n\n');
		this.streams.set(res, role);
		const ping = setInterval(() => (signedIn() ? res.write(': ping\n\n') : res.end()), this.pingMs);
		res.on('close', () => {
			clearInterval(ping);
			this.streams.delete(res);
			this.send('here', { here: this.here() });
		});
		this.send('here', { here: this.here() });
	}

	send(event: 'answer' | 'comment' | 'here', data: unknown): void {
		const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
		for (const res of this.streams.keys()) res.write(text);
	}

	/** Ends every stream (when the program stops). */
	closeAll(): void {
		for (const res of [...this.streams.keys()]) res.end();
	}
}
