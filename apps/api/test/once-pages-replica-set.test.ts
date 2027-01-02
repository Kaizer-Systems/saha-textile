import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoStoreLocationRepository } from '@saha-textile/adapters-db-mongo';
import { LAYOUT_EXPORT_FORMAT, WEEKDAYS } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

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

	const store = (name: string) => ({
		url: '/admin/store-locations',
		body: {
			name: { en: name, bn: 'সাহা টেক্সটাইল, বারাসাত' },
			address: { en: 'No. 29, KB Basu Rd', bn: 'নং 29, কে বি বসু রোড' },
			landmark: {},
			pinCode: '700124',
			mapUrl: 'https://maps.google.com/?cid=7310727910860297646',
			phone: null,
			hours: WEEKDAYS.map((day) => ({ day, open: false })),
			active: true,
		},
	});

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
				make: () => store(`Saha Textile, Barasat ${next()}`),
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

	it('gives two stores added at the same moment each a place of its own, and a changed one keeps its new place', async () => {
		const stores = new MongoStoreLocationRepository();
		const answers = await raceAtOnce(2, (at) =>
			ask(copies[at as 0 | 1], person, { ...store(`Saha Textile, Howrah ${at}`), headers: formKey() }),
		);
		const ids = answers.map((run) => (run.ok ? (run.value.body as { id: string }).id : run.error));
		const places = (await stores.list()).map(({ displayOrder }) => displayOrder);
		expect(new Set(places).size).toBe(places.length);
		expect(
			(await stores.list())
				.slice(-2)
				.map(({ id }) => id)
				.toSorted(),
		).toEqual(ids.toSorted());
		// The list is put in another order while one of them is saved again: neither takes the other back.
		// Either of the two may have been added first.
		const [first, last] = (await stores.list()).slice(-2).map(({ id }) => id) as [string, string];
		const order = [last, first];
		const { updatedAt: expectedUpdatedAt } = (await stores.findById(first))!;
		const both = await raceAtOnce(2, (at) =>
			at
				? ask(copies[1], person, {
						url: '/admin/store-locations/order',
						body: { ids: order, expectedIds: [first, last] },
					})
				: ask(copies[0], person, {
						url: `/admin/store-locations/${first}`,
						body: { ...store('Saha Textile, Howrah Maidan').body, expectedUpdatedAt },
					}),
		);
		expect(both.map((run) => (run.ok ? run.value.refusal : run.error))).toEqual([null, null]);
		expect((await stores.list()).slice(0, 2).map(({ id }) => id)).toEqual(order);
		expect(await stores.findById(first)).toMatchObject({
			name: { en: 'Saha Textile, Howrah Maidan' },
			displayOrder: 1,
		});
	});
});
