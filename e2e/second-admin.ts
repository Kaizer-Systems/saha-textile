import type { Browser, BrowserContext } from '@playwright/test';

import { AdminApi } from './business-setup';
import { withDatabase } from './database';
import { API_URL, expect } from './support';

/** A second Administrator, for a case that locks its session or has a PIN: the suite's own account is never touched. */
export interface SecondAdmin {
	email: string;
	/** The short sign-in name staff type (four letters, four digits). */
	staffId: string;
	password: string;
}

/**
 * Test data in this database only: the test administrator's account once more, under another email and with a staff ID.
 * It signs in with the same throwaway password, so no new one is written anywhere.
 */
export async function secondAdmin(): Promise<SecondAdmin> {
	const run = String(Date.now());
	const id = `adm_e2e_${run}`;
	const email = `e2e-second-${run}@example.test`;
	const staffId = `ezee${run.slice(-4)}`;
	await withDatabase(async (db) => {
		const first = await db.collection('adminUsers').findOne({ email: process.env['E2E_ADMIN_EMAIL'] });
		expect(first, 'the test administrator').not.toBeNull();
		const subject = String(first?._id);
		const copy = async (collection: string, filter: Record<string, unknown>, change: Record<string, unknown>) => {
			const row = await db.collection(collection).findOne(filter);
			expect(row, `the test administrator's ${collection}`).not.toBeNull();
			await db.collection(collection).insertOne({ ...row, ...change } as never);
		};
		await copy('passwordCredentials', { subjectId: subject }, { _id: `pcred_admin_user_${id}`, subjectId: id });
		await copy('adminUserRoleAssignments', { userId: subject }, { _id: `ura_${id}`, userId: id });
		await copy('adminUsers', { _id: subject }, { _id: id, email, staffId });
	});
	return { email, staffId, password: process.env['E2E_ADMIN_PASSWORD'] as string };
}

/** A browser of its own, new to the shop and the admin: nobody is signed in there. */
export const freshBrowser = (browser: Browser): Promise<BrowserContext> =>
	browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });

/** Signs the second administrator in from this browser, as the sign-in page's request does. */
export async function signInSecondAdmin(context: BrowserContext, admin: SecondAdmin): Promise<AdminApi> {
	const csrf = ((await (await context.request.get(`${API_URL}/auth/admin/csrf`)).json()) as { csrfToken: string })
		.csrfToken;
	const answer = await context.request.post(`${API_URL}/auth/admin/login`, {
		headers: { 'x-csrf-token': csrf },
		data: { identifier: admin.email, password: admin.password },
	});
	expect(answer.status(), 'the second administrator signs in').toBeLessThan(300);
	return new AdminApi(context.request);
}
