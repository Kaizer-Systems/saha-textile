import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';

import { z } from 'zod';

import type {
	CriticalCssAnswer,
	CriticalCssResultAnswer,
	CriticalCssResultRequest,
	CriticalCssRun,
	CriticalCssSampleRequest,
	CriticalCssSampleResult,
} from '@saha-textile/contracts';

/**
 * The shop's side of the shared critical CSS store (droplet brief round 3, F-SHARED-CSS): the API's internal routes,
 * called over the private network with the shop's own key. The key lives only in this server code's environment; no
 * file under `src/app` reads it, so it never reaches a page or the browser bundle (a test checks that).
 */

/** An unset or empty variable takes its default. */
const blankIsUnset = (value: unknown) => (value === '' ? undefined : value);

const SETTINGS = z.object({
	SHOP_SERVER_TOKEN: z.preprocess(blankIsUnset, z.string().min(1).optional()),
	/** The API on the private network, never its public address: the edge answers 404 for `/internal/`. */
	ST_API_INTERNAL_URL: z.preprocess(blankIsUnset, z.url({ protocol: /^https?$/ }).default('http://api:4000')),
});

export interface CriticalCssStoreSettings {
	token: string;
	/** Without a trailing slash. */
	baseUrl: string;
}

/** The store's settings, or null without a key (each copy keeps its own answers). A wrong address stops the start. */
export function criticalCssStoreSettings(
	env: Record<string, string | undefined> = process.env,
): CriticalCssStoreSettings | null {
	const parsed = SETTINGS.safeParse(env);
	if (!parsed.success) throw new Error(`Critical CSS store settings are wrong: ${z.prettifyError(parsed.error)}`);
	const token = parsed.data.SHOP_SERVER_TOKEN;
	return token ? { token, baseUrl: parsed.data.ST_API_INTERNAL_URL.replace(/\/+$/, '') } : null;
}

/** Raised when the format of what is stored changes, so old answers are never read again. */
export const STORE_FORMAT = 1;

/** An answer's id in the store: the SHA-256 of the store's format and the copy's cache key. */
export function answerId(key: string): string {
	return createHash('sha256').update(`${STORE_FORMAT}|${key}`).digest('hex');
}

/** This copy, as the holder of an answer's lease. */
export const COPY_HOLDER = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;

/** A sample body as the store keeps it: gzipped, then base64. */
export function packBody(body: string): string {
	return gzipSync(Buffer.from(body, 'utf8')).toString('base64');
}

/** The largest sample body unpacked; a page is about a megabyte. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export function unpackBody(packed: string): string {
	return gunzipSync(Buffer.from(packed, 'base64'), { maxOutputLength: MAX_BODY_BYTES }).toString('utf8');
}

/*
 * The answers' shapes, checked as they arrive. The shop imports only types from `@saha-textile/contracts` (the
 * browser cannot load its CommonJS build, and the same rule holds for all of `src`), so the schemas are written here;
 * `satisfies` makes the build fail if one ever drifts from the contract's type.
 */
const Shape = z.array(z.string());
const Run = z.object({
	token: z.string().min(1),
	from: z.number().int().min(1),
	samples: z.array(z.string().min(1)).min(1),
}) satisfies z.ZodType<CriticalCssRun>;
const Answer = z.object({
	css: z.string(),
	shape: Shape,
	samples: z.number().int().min(0),
	full: z.boolean(),
}) satisfies z.ZodType<CriticalCssAnswer>;
const SampleResult = z.object({ added: z.boolean(), run: Run.nullable() }) satisfies z.ZodType<CriticalCssSampleResult>;
const ResultAnswer = z.object({
	stored: z.boolean(),
	next: Run.nullable(),
}) satisfies z.ZodType<CriticalCssResultAnswer>;

/** How long a call may take: the answers are small, and a run's samples about a megabyte. */
const CALL_MS = 10_000;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** The store did not answer as it should (unreachable, a key it does not hold, or routes switched off). */
export class StoreUnavailable extends Error {}

/** The API's internal critical CSS routes. Every answer is checked against its contract's shape. */
export class CriticalCssStoreClient {
	constructor(
		private readonly settings: CriticalCssStoreSettings,
		private readonly fetcher: Fetcher = (url, init) => fetch(url, init),
	) {}

	/** The stored answer, or null when the store holds none. */
	async answer(id: string): Promise<CriticalCssAnswer | null> {
		const response = await this.call(id, '', 'GET');
		if (response.status === 404) return null;
		return Answer.parse(await this.read(response));
	}

	async sample(id: string, request: CriticalCssSampleRequest): Promise<CriticalCssSampleResult> {
		return SampleResult.parse(await this.read(await this.call(id, '/samples', 'POST', request)));
	}

	async result(id: string, request: CriticalCssResultRequest): Promise<CriticalCssResultAnswer> {
		return ResultAnswer.parse(await this.read(await this.call(id, '', 'PUT', request)));
	}

	private async call(id: string, tail: string, method: string, body?: unknown): Promise<Response> {
		const headers: Record<string, string> = { authorization: `Bearer ${this.settings.token}` };
		if (body !== undefined) headers['content-type'] = 'application/json';
		return this.fetcher(`${this.settings.baseUrl}/internal/critical-css/answers/${id}${tail}`, {
			method,
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(CALL_MS),
		});
	}

	private async read(response: Response): Promise<unknown> {
		if (!response.ok) throw new StoreUnavailable(`critical CSS store answered ${response.status}`);
		return response.json();
	}
}
