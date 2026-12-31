import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, vi } from 'vitest';

import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { savesOnce } from './accuracy/saves-once';

/**
 * The accounts' saves that add something: each adds one record, however often its form is sent and to whichever copy of
 * the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_accounts_test -- pnpm --filter @saha-textile/api exec vitest run test/once-accounts-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_accounts_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('saves of the accounts', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let made = 0;
	const next = () => (made += 1);

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) });
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
	const line = { ledgerId: 'led_rent', locationId: 'loc_shop', debitPaise: 25_000_00, creditPaise: 0, narration: '' };

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/accounts/assets/recurring',
				make: () => ({
					url: '/admin/accounts/assets/recurring',
					body: {
						what: `Shop rent ${next()}`,
						party: 'Asha Roy',
						day: 5,
						startOn: '2026-12-01',
						lines: [line],
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), day: 7 } }),
				refused: (save) => ({ ...save, body: { ...body(save), endOn: '2026-11-25' } }),
				numbered: true,
			},
			{
				// A draft has no number until it is posted.
				route: 'POST /admin/accounts/vouchers/drafts',
				make: () => ({
					url: '/admin/accounts/vouchers/drafts',
					body: {
						kind: 'journal',
						date: TODAY,
						narration: `Rent of November ${next()}`,
						lines: [line],
						reverseOn: null,
						attachments: [],
						expectedUpdatedAt: null,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), narration: 'Rent of the shop' } }),
				refused: (save) => ({ ...save, body: { ...body(save), kind: 'unheard of' } }),
			},
		],
	);
});
