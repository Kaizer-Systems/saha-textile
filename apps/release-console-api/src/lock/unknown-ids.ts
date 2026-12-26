import type { IncomingHttpHeaders } from 'node:http';

/** Unknown emails and login IDs an address may ask for within a minute. */
export const MAX_UNKNOWN = 10;
const WINDOW_MS = 60_000;

export interface AddressRequest {
	headers: IncomingHttpHeaders;
	ip: string;
}

/**
 * The address a request came from: Cloudflare's own header for everything that comes through the tunnel (no caller can
 * take it off or forge it there), else the connection's own, which is this computer's.
 */
export function addressOf(req: AddressRequest): string {
	const seen = req.headers['cf-connecting-ip'];
	return typeof seen === 'string' ? seen : req.ip;
}

/** Counts the unknown IDs each address asked for in the last minute, so the sign-in cannot be used to guess who is here. */
export class UnknownIds {
	private readonly asked = new Map<string, number[]>();

	private recent(address: string): number[] {
		const since = Date.now() - WINDOW_MS;
		for (const [key, times] of this.asked) if ((times.at(-1) as number) <= since) this.asked.delete(key);
		return (this.asked.get(address) ?? []).filter((at) => at > since);
	}

	full(address: string): boolean {
		return this.recent(address).length >= MAX_UNKNOWN;
	}

	add(address: string): void {
		this.asked.set(address, [...this.recent(address), Date.now()]);
	}
}
