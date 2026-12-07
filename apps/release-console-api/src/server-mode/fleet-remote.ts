import { HttpException, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { ServerSettings } from './server-env.js';

const TIMEOUT_MS = 10_000;
/** A refusal's own words, as Nest writes them. */
const refusalSchema = z.object({ message: z.string() });

/** The only server-console addresses the Mac reads Fleet from: reading agents, never changing them. */
export const FLEET_REMOTE_PATHS: readonly string[] = [
	'/api/agents',
	'/api/agents/history',
	'/api/agents/history/containers',
	'/api/agents/requests',
];

/**
 * The Mac reads Fleet from the console on the server (Servers Anywhere brief, C1), on only when `CONSOLE_FLEET_URL`
 * (https), `CONSOLE_FLEET_ACCESS_ID` and `CONSOLE_FLEET_ACCESS_SECRET` are set. Each read goes through Cloudflare
 * Access with the service token's two headers. Anything the server console refuses comes back as 502 with its
 * words, so a refusal there (such as its lock) is never mistaken for this console's own.
 */
@Injectable()
export class FleetRemote {
	constructor(private readonly settings: ServerSettings) {}

	enabled(): boolean {
		return this.settings.fleet !== null;
	}

	/** One read of the server console's agents: its parsed JSON, for the caller to check with the shared shapes. */
	async get(path: string, query: Record<string, string>): Promise<unknown> {
		const fleet = this.settings.fleet;
		if (fleet === null) throw new HttpException('Fleet is read on this computer; no server console is set.', 409);
		if (!FLEET_REMOTE_PATHS.includes(path))
			throw new HttpException(`Fleet reads only ${FLEET_REMOTE_PATHS.join(', ')} from the server console.`, 400);
		const search = new URLSearchParams(query).toString();
		let res: Response;
		try {
			res = await fetch(`${fleet.url}${path}${search === '' ? '' : `?${search}`}`, {
				headers: {
					accept: 'application/json',
					'CF-Access-Client-Id': fleet.accessId,
					'CF-Access-Client-Secret': fleet.accessSecret,
				},
				// Access sends a refused service token to its sign-in page; that is a refusal, not an answer.
				redirect: 'manual',
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new HttpException('The server console is not answering.', 502);
		}
		const data: unknown = await res.json().catch(() => null);
		if (res.status >= 300 && res.status < 400)
			throw new HttpException('Cloudflare Access did not let this computer in: check the service token.', 502);
		if (!res.ok) {
			const words = refusalSchema.safeParse(data);
			throw new HttpException(
				`The server console answered ${res.status}${words.success ? `: ${words.data.message}` : '.'}`,
				502,
			);
		}
		if (data === null) throw new HttpException('The server console answered without JSON.', 502);
		return data;
	}
}
