import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import {
	scalerResultSchema,
	type ScalerRequest,
	type ScalerResult,
} from '@saha-textile/release-console-contracts/scaler';

import { type Io, readJson } from './io.js';

/** A request the host helper has not answered in this long has failed (the helper is down or stuck). */
export const REQUEST_STALE_MS = 10 * 60_000;

/** A request before it has its id and time (one per kind of word). */
export type RequestBody = ScalerRequest extends infer R
	? R extends ScalerRequest
		? Omit<R, 'id' | 'at'>
		: never
	: never;
type Sent = { request: ScalerRequest; sentAt: number };

/** A time-ordered id that is a safe file name: the time in base 36, then 8 random characters. */
export const requestId = (now: number, random: () => string = () => randomBytes(4).toString('hex')): string =>
	`${now.toString(36).padStart(9, '0')}${random()}`;

/**
 * The scaler's side of the host helper's desk: each request is one file in `requests/` (written in one move); the
 * helper runs it as a receive-release.sh word under the server's lock and writes its outcome to `host/results/`.
 */
export class RequestDesk {
	private readonly sent = new Map<string, Sent>();

	constructor(
		private readonly io: Io,
		private readonly dirs: { requests: string; results: string },
		private readonly now: () => number,
		private readonly newId: (now: number) => string = (now) => requestId(now),
	) {}

	async send(body: RequestBody): Promise<ScalerRequest> {
		const now = this.now();
		const request = { ...body, id: this.newId(now), at: new Date(now).toISOString() } as ScalerRequest;
		await this.io.write(join(this.dirs.requests, `${request.id}.json`), `${JSON.stringify(request)}\n`);
		this.sent.set(request.id, { request, sentAt: now });
		return request;
	}

	/** True while a request about this part (a scale) or this copy (a traffic change) waits for its outcome. */
	waiting(match: (request: ScalerRequest) => boolean): boolean {
		return [...this.sent.values()].some((sent) => match(sent.request));
	}

	/** The outcomes that came back since the last call (and a failure for every request left too long unanswered). */
	async collect(): Promise<Array<{ request: ScalerRequest; result: ScalerResult }>> {
		const done: Array<{ request: ScalerRequest; result: ScalerResult }> = [];
		const now = this.now();
		for (const [id, sent] of this.sent) {
			const answer = scalerResultSchema.safeParse(await readJson(this.io, join(this.dirs.results, `${id}.json`)));
			if (answer.success) done.push({ request: sent.request, result: answer.data });
			else if (now - sent.sentAt > REQUEST_STALE_MS)
				done.push({
					request: sent.request,
					result: {
						id,
						at: new Date(now).toISOString(),
						outcome: 'failed',
						detail: 'no answer from the host helper',
					},
				});
			else continue;
			this.sent.delete(id);
		}
		return done;
	}
}
