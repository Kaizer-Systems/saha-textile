import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { request, type APIRequestContext } from '@playwright/test';

import { ADMIN_STATE, API_URL } from './support';

/**
 * Keeps the administrator's saved session young while a run lasts (`globalSetup` in playwright.config.ts).
 *
 * `admin.setup.ts` signs in once and every admin case starts a browser of its own from what that saved. Its access token
 * lasts 15 minutes, and the cases after it are more than that on a slow computer. The first case past the 15 minutes
 * trades the refresh token for a new pair, which no other case has; the second hands in the same one, now used, and the
 * API takes that for a stolen token and ends the session, as it should. Every case after that opened the sign-in page.
 *
 * So once half the token's life is over, the administrator signs in again and the saved session is replaced by the new
 * one. Cases already running keep theirs, which has the other half to go.
 */
const ACCESS_COOKIE = '__Host-st_admin_access';
/** Tells the API that this browser has signed in before, as it does in a real one. */
const KNOWN_COOKIE = '__Host-st_admin_known';
const LOOK_EVERY_MS = 15_000;

type Saved = Awaited<ReturnType<APIRequestContext['storageState']>>;

/** Whether half of the saved access token's life is over, by the token's own times. */
function halfSpent(saved: Saved): boolean {
	const token = saved.cookies.find((cookie) => cookie.name === ACCESS_COOKIE)?.value;
	const claims = token?.split('.')[1];
	if (!claims) return true;
	const { iat, exp } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { iat: number; exp: number };
	return Date.now() / 1000 > (iat + exp) / 2;
}

/** Signs in again beside the saved session and puts the new one in its place, whole or not at all. */
async function renew(identifier: string, password: string): Promise<void> {
	if (!existsSync(ADMIN_STATE)) return;
	const saved = JSON.parse(readFileSync(ADMIN_STATE, 'utf8')) as Saved;
	if (!halfSpent(saved)) return;
	const context = await request.newContext({
		ignoreHTTPSErrors: true,
		storageState: { cookies: saved.cookies.filter((cookie) => cookie.name === KNOWN_COOKIE), origins: [] },
	});
	try {
		const { csrfToken } = (await (await context.get(`${API_URL}/auth/admin/csrf`)).json()) as { csrfToken: string };
		const answer = await context.post(`${API_URL}/auth/admin/login`, {
			headers: { 'x-csrf-token': csrfToken },
			data: { identifier, password },
		});
		if (!answer.ok()) throw new Error(`the API answered ${answer.status()}`);
		const { cookies } = await context.storageState();
		writeFileSync(`${ADMIN_STATE}.next`, JSON.stringify({ ...saved, cookies }));
		renameSync(`${ADMIN_STATE}.next`, ADMIN_STATE);
	} finally {
		await context.dispose();
	}
}

export default async function keepTheAdminSignedIn(): Promise<(() => void) | undefined> {
	const [identifier, password] = [process.env['E2E_ADMIN_EMAIL'], process.env['E2E_ADMIN_PASSWORD']];
	if (!identifier || !password) return undefined;
	const look = () =>
		renew(identifier, password).catch((error: unknown) =>
			process.stdout.write(`The administrator's saved session was not renewed: ${String(error)}\n`),
		);
	await look();
	const timer = setInterval(() => void look(), LOOK_EVERY_MS);
	return () => clearInterval(timer);
}
