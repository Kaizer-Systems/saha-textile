import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { LAYOUT_EXPORT_FORMAT, WEEKDAYS } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, vi } from 'vitest';

import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { savesOnce } from './accuracy/saves-once';

/**
 * The shop's pages, its stores and the ways to pay: each save adds one record, however often its form is sent and to
 * whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_pages_test -- pnpm --filter @saha-textile/api exec vitest run test/once-pages-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_pages_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('saves of the pages, stores and payment methods', { timeout: 90_000 }, () => {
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
	const letter = { id: 'news', type: 'newsletter', title: { en: 'Join us', bn: 'যোগ দিন' } };

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/page-builder/pages/:type/layouts',
				make: () => ({
					url: '/admin/page-builder/pages/home/layouts',
					body: { name: `Puja ${next()}`, start: 'blank', copyOf: null, template: null, bringPictures: true },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), name: 'Winter' } }),
				refused: (save) => ({ ...save, body: { ...body(save), start: 'copy', copyOf: 'lay_unknown' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/page-builder/pages/:type/import',
				make: () => ({
					url: '/admin/page-builder/pages/home/import',
					body: {
						format: LAYOUT_EXPORT_FORMAT,
						version: 1,
						pageType: 'home',
						name: `Winter weddings ${next()}`,
						sections: [letter],
						exportedAt: `${TODAY}T05:00:00.000Z`,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), sections: [] } }),
				refused: (save) => ({ ...save, body: { ...body(save), format: 'something else' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/page-builder/blocks',
				make: () => ({
					url: '/admin/page-builder/blocks',
					body: { name: `Join the list ${next()}`, section: letter },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), name: 'Join us' } }),
				refused: (save) => ({ ...save, body: { ...body(save), name: '' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/store-locations',
				make: () => ({
					url: '/admin/store-locations',
					body: {
						name: { en: `Saha Textile, Barasat ${next()}`, bn: 'সাহা টেক্সটাইল, বারাসাত' },
						address: { en: 'No. 29, KB Basu Rd', bn: 'নং 29, কে বি বসু রোড' },
						landmark: {},
						pinCode: '700124',
						mapUrl: 'https://maps.google.com/?cid=7310727910860297646',
						phone: null,
						hours: WEEKDAYS.map((day) => ({ day, open: false })),
						active: true,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), pinCode: '700125' } }),
				refused: (save) => ({ ...save, body: { ...body(save), photoAssetIds: ['med_unknown'] } }),
			},
			{
				route: 'POST /admin/payment-methods',
				make: () => ({
					url: '/admin/payment-methods',
					body: {
						parentId: null,
						kind: 'cash',
						name: { en: `Cash box ${next()}`, bn: 'নগদ বাক্স' },
						takenAt: { counter: true, recordPayment: true, businessReceipt: true },
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), on: false } }),
				refused: (save) => ({ ...save, body: { ...body(save), takenAt: null } }),
				numbered: true,
			},
		],
	);
});
