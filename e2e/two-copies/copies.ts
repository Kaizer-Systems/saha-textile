import { expect, request, test, type APIRequestContext } from '@playwright/test';

/**
 * The races between two API copies (NCOPY-DESIGN §3.4). `pnpm e2e:stack -- --two-copies` runs two copies of every app
 * part and names each API copy's own address in E2E_API_COPIES, so a race sends the same request to both copies at the
 * same moment instead of through the round-robin front, which picks one.
 */
export const COPIES = (process.env['E2E_API_COPIES'] ?? '').split(',').filter(Boolean);

/** Skips a race unless two copies run. */
export function needTwoCopies(): void {
	test.skip(COPIES.length < 2, 'needs two API copies: pnpm e2e:stack -- --two-copies');
}

/** A race whose fix has not landed yet, or whose stand-in the stack lacks: listed, with who or what it waits for. */
export const WAITS_FOR = {
	gmail: 'needs a stand-in Gmail in the e2e stack (the import count is the stand-in mailbox’s)',
	toWrite: (commits: string) => `B1: to write; the fix it checks landed in ${commits}`,
};

export type Json = Record<string, unknown>;

/** One copy's API, with the session every copy shares (sessions live in MongoDB). */
export class CopyApi {
	constructor(
		readonly base: string,
		private readonly context: APIRequestContext,
		private readonly csrfToken: () => Promise<string>,
	) {}

	/** A call; its status, headers and body. */
	async call(
		method: 'GET' | 'POST' | 'PUT' | 'DELETE',
		path: string,
		options: { data?: unknown; headers?: Record<string, string> } = {},
	): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
		const csrf: Record<string, string> = method === 'GET' ? {} : { 'x-csrf-token': await this.csrfToken() };
		const response = await this.context.fetch(`${this.base}${path}`, {
			method,
			headers: { ...csrf, ...options.headers },
			data: options.data,
		});
		const text = await response.text();
		let body: unknown = text;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			// not JSON
		}
		return { status: response.status(), headers: response.headers(), body };
	}

	/** A call that must succeed; its body. */
	async ok<T = Json>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, data?: unknown): Promise<T> {
		const answer = await this.call(method, path, { data });
		expect(
			answer.status,
			`${method} ${this.base}${path}: ${JSON.stringify(answer.body).slice(0, 400)}`,
		).toBeLessThan(300);
		return answer.body as T;
	}
}

/**
 * The test administrator signed in on the first copy; the same cookies open every copy (they are host cookies of
 * `localhost`, which every port shares). Dispose of it at the end.
 */
export async function adminOnEveryCopy(): Promise<{
	copies: CopyApi[];
	context: APIRequestContext;
	dispose: () => Promise<void>;
}> {
	const email = process.env['E2E_ADMIN_EMAIL'];
	const password = process.env['E2E_ADMIN_PASSWORD'];
	test.skip(!email || !password, 'needs the test administrator: pnpm e2e:stack creates it');
	const context = await request.newContext({ ignoreHTTPSErrors: true });
	let token = '';
	const csrfToken = async () => {
		if (!token) {
			const answer = await context.get(`${COPIES[0]}/auth/admin/csrf`);
			token = ((await answer.json()) as { csrfToken: string }).csrfToken;
		}
		return token;
	};
	const copies = COPIES.map((base) => new CopyApi(base, context, csrfToken));
	await copies[0]?.ok('POST', '/auth/admin/login', { identifier: email, password });
	// A new session gets a new CSRF token.
	token = '';
	return { copies, context, dispose: () => context.dispose() };
}

/**
 * What a gateway's own server sends one copy (CCAvenue's return or notice, PayPal's webhook): from a context with no
 * cookies, as a gateway has none (a live session cookie on a public route asks for the CSRF token). Its status.
 */
export async function asGateway(
	url: string,
	options: { form?: Record<string, string>; data?: string; headers?: Record<string, string> },
): Promise<number> {
	const context = await request.newContext({ ignoreHTTPSErrors: true });
	try {
		const answer = await context.post(url, { ...options, maxRedirects: 0 });
		return answer.status();
	} finally {
		await context.dispose();
	}
}

/** The race helper of the guard rails (scripts/test-support/race.mjs). */
export { expectOnce, expectOneWinner, raceAtOnce } from '../../scripts/test-support/race.mjs';
