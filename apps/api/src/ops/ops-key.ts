import { createHash, timingSafeEqual } from 'node:crypto';

import { OpsWatchServer } from '@saha-textile/contracts';

import type { AppConfig } from '../config/app-config';

/**
 * Who calls a route of the operations address. `console`: the Release Console, from outside, through the edge.
 * `servers`: the servers themselves (the server scripts, the scaler and its watcher), on the private network only.
 */
export type OpsCallerKind = 'console' | 'servers';

/**
 * The header a server's own tools name their server in (the layout's name): the scaler and its watcher
 * (`apps/server-scaler/src/own-server.ts`) and the server scripts (`docker/production/bin/env-lock.sh`).
 */
export const OPS_SERVER_HEADER = 'x-ops-server';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** The operations address's two keys, each compared in constant time on equal-length digests. */
export class OpsKeys {
	private readonly keys: Record<OpsCallerKind, Buffer | null>;

	constructor(ops: AppConfig['ops']) {
		this.keys = {
			servers: ops.token ? digest(ops.token) : null,
			console: ops.consoleToken ? digest(ops.consoleToken) : null,
		};
	}

	/** Whether any key that is set opens a route for `caller`: the servers' key opens every route. */
	openable(caller: OpsCallerKind): boolean {
		return this.keys.servers !== null || (caller === 'console' && this.keys.console !== null);
	}

	/** Whose key an `Authorization` header carries, or null. Both are compared, so the time taken does not say which. */
	holder(authorization: unknown): OpsCallerKind | null {
		const given = digest(String(authorization ?? '').replace(/^Bearer /, ''));
		const [servers, console] = [this.keys.servers, this.keys.console].map(
			(key) => key !== null && timingSafeEqual(given, key),
		);
		if (servers) return 'servers';
		return console ? 'console' : null;
	}
}

/** The server a request names, in the shape of a layout's server name; anything else is no name. */
export function opsServerOf(headers: Record<string, unknown>): string | null {
	const named = OpsWatchServer.safeParse(headers[OPS_SERVER_HEADER]);
	return named.success ? named.data : null;
}
