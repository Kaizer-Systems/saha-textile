import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AdminUserModel, getMongoose, SYSTEM_ROLE_IDS } from '@saha-textile/adapters-db-mongo';
import type { AdminUserLocations, BellLine, EveryPlace } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { refuseOlderCopy } from '../src/common/coded-refusal';
import { addStaff, canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { ask, copiesOn, GUEST, signIn, type SignedIn } from './accuracy/over-http';

/**
 * "Mark all as read" in the admin's bell, asked as a browser asks it: one line or all of them, on the account of whoever
 * is signed in and of nobody else, from two copies of the API at once. What a person read is kept on their account, and
 * is no change of it: somebody who has that person's page open can still save it.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_bell_read_test -- pnpm --filter @saha-textile/api exec vitest run test/bell-read-replica-set.test.ts
 */
const DATABASE = 'saha_textile_bell_read_test';
const RINA = 'adm_bell_rina';
const BELL = '/admin/bell/read';

describe.skipIf(!canRun())('what was read in the bell, over HTTP', { timeout: 90_000 }, () => {
	let copies: NestFastifyApplication[];
	let [owner, rina]: SignedIn[] = [];

	const on = (at: number) => copies[at] as NestFastifyApplication;
	const line = (name: string, count = 1): BellLine => ({ line: name, count });
	const reads = async (person = rina as SignedIn) => ask(on(0), person, { method: 'GET', url: BELL });
	const mark = (lines: readonly BellLine[], person = rina as SignedIn, at = 0) =>
		ask(on(at), person, { url: BELL, body: { lines } });
	/** The account as it is stored, without what was read in the bell. */
	const account = async () => {
		const { bellRead: _, ...rest } = (await AdminUserModel.findById(RINA).lean<Record<string, unknown>>()) ?? {};
		return rest as { updatedAt: Date };
	};

	beforeAll(async () => {
		copies = await copiesOn(DATABASE, 2);
		await addStaff(on(0), RINA, 'Rina Das', [], []);
		owner = await signIn(on(0), OWNER_ID);
		rina = await signIn(on(0), RINA);
	}, 300_000);
	beforeEach(async () => {
		await AdminUserModel.updateMany({}, { $unset: { bellRead: 1 } }, { timestamps: false });
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await copies[1]?.close();
		await shutDown(copies[0]);
	});

	it('marks one line, then all of them, and keeps them on that person’s account alone', async () => {
		expect(await reads()).toMatchObject({ status: 200, body: { lines: [] } });
		expect(await mark([line('worklist', 18)])).toMatchObject({
			status: 200,
			body: { lines: [line('worklist', 18)] },
		});
		const all = [line('worklist', 18), line('storage', 91), line('note-1')];
		expect(await mark(all)).toMatchObject({ status: 200, body: { lines: all } });
		expect(await reads()).toMatchObject({ status: 200, body: { lines: all } });
		expect(await reads(owner)).toMatchObject({ status: 200, body: { lines: [] } });
	});

	it('answers nobody who is not signed in, and marks nothing for them', async () => {
		expect((await reads(GUEST)).status).toBe(401);
		expect([401, 403]).toContain((await mark([line('worklist')], GUEST)).status);
		// A signed-in person's cookie without the token of their page is another site's request.
		expect((await mark([line('worklist')], { ...(rina as SignedIn), csrf: '' })).status).toBe(403);
		expect(await reads()).toMatchObject({ body: { lines: [] } });
	});

	it('refuses a mark without a line, or with one that is none', async () => {
		for (const lines of [[], [line('a line')], [line('worklist', -1)]])
			expect((await mark(lines)).status).toBe(400);
		expect(await reads()).toMatchObject({ body: { lines: [] } });
	});

	it('keeps both marks of two tabs, whichever copy of the API each one reaches', async () => {
		const lines = Array.from({ length: 10 }, (_, n) => line(`stock-late-po_${n}`));
		const answers = await Promise.all(lines.map((one, n) => mark([one], rina, n % 2)));
		expect(answers.map(({ status }) => status)).toEqual(lines.map(() => 200));
		const { lines: kept } = (await reads()).body as { lines: BellLine[] };
		expect(kept.map((one) => one.line).sort()).toEqual(lines.map((one) => one.line));
	});

	it('is no change of the account: a person’s page opened before it can still be saved', async () => {
		const page = async () =>
			Promise.all(
				[`/admin/users/${RINA}/authority`, `/admin/locations/users/${RINA}`].map((url) =>
					ask(on(0), owner as SignedIn, { method: 'GET', url }),
				),
			);
		const opened = { page: await page(), account: await account() };
		expect(opened.page.map(({ status }) => status)).toEqual([200, 200]);

		// Rina reads their own bell while the owner has Rina's page open.
		expect((await mark([line('worklist', 18), line('storage', 91)])).status).toBe(200);

		const now = { page: await page(), account: await account() };
		expect(now).toEqual(opened);
		// A save that names the copy its form was filled from is refused by this day alone, and it is the same.
		expect(() =>
			refuseOlderCopy(opened.account.updatedAt.toISOString(), now.account.updatedAt.toISOString()),
		).not.toThrow();
		const role = { url: `/admin/users/${RINA}/role`, body: { roleId: SYSTEM_ROLE_IDS.staff } };
		const { updatedAt: expectedUpdatedAt } = opened.page[1]?.body as AdminUserLocations;
		const places = (everyPlace: EveryPlace) => ({
			url: `/admin/locations/users/${RINA}`,
			body: { worksAt: [], everyPlace, expectedUpdatedAt },
		});
		const save = (sent: { url: string; body: unknown }) =>
			ask(on(0), owner as SignedIn, { method: 'PUT', ...sent });
		expect((await save(role)).status).toBe(200);
		expect((await save(places('look'))).status).toBe(200);
		expect((await page()).map(({ body }) => body)).toMatchObject([
			{ roles: [{ roleId: SYSTEM_ROLE_IDS.staff }] },
			{ everyPlace: 'look' },
		]);
		// Somebody else's save does make the opened page an older copy.
		expect(await save(places('none'))).toMatchObject({ status: 409, refusal: { code: 'stale_revision' } });
		// New rights end Rina's open session; signed in again, the bell still knows what they read.
		expect(await reads()).toMatchObject({ status: 401, body: { error: { reason: 'permissions_changed' } } });
		rina = await signIn(on(0), RINA);
		expect(await reads()).toMatchObject({ body: { lines: [line('worklist', 18), line('storage', 91)] } });
	});
});
