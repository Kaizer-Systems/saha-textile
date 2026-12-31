import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * Launches, sales, shipping rule sets and their exceptions: each save adds one record, however often its form is sent
 * and to whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_offers_test -- pnpm --filter @saha-textile/api exec vitest run test/once-offers-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_offers_test';
const TODAY = '2026-11-20';
const { tant, kurta } = CATALOGUE;

describe.skipIf(!canRun())('saves of the events and shipping rules pages', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let made = 0;
	const next = () => (made += 1);

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) });
		await addCatalogue();
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
	const off = (value: number) => ({ kind: 'percent', value, skuPrices: {} });
	const onSale = (value: number, productId: string = tant.productId) => ({
		eventId: null,
		dryRun: false,
		lines: [{ productId, rule: off(value) }],
	});
	const events = () => getMongoose().connection.collection('shopEvents').countDocuments();

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/events',
				make: () => ({
					url: '/admin/events',
					body: { type: 'sale', name: `Puja sale ${next()}`, sale: { products: onSale(10).lines } },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), nowLiveDays: 5 } }),
				refused: (save) => ({ ...save, body: { ...body(save), name: '' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/events/sale-products',
				make: () => ({ url: '/admin/events/sale-products', body: onSale(5 + next()) }),
				changed: (save) => ({ ...save, body: onSale(50) }),
				refused: (save) => ({ ...save, body: { ...body(save), lines: [] } }),
				numbered: true,
			},
			{
				route: 'POST /admin/shipping/rule-sets',
				make: () => ({
					url: '/admin/shipping/rule-sets',
					body: { name: `Domestic ${next()}`, use: 'domestic' },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), use: 'both' } }),
				refused: (save) => ({ ...save, body: { ...body(save), copyFromId: 'rs_unknown' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/shipping/exceptions',
				make: () => ({
					url: '/admin/shipping/exceptions',
					body: {
						target: { kind: 'category', categoryId: 'cat_acc_sarees' },
						domestic: { kind: 'free' },
						international: { kind: 'siteWide' },
						note: `Festive weeks ${next()}`,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), domestic: { kind: 'cantShip' } } }),
				refused: (save) => ({
					...save,
					body: { ...body(save), target: { kind: 'category', categoryId: 'cat_unknown' } },
				}),
			},
		],
	);

	describe('a sale from the product list', () => {
		const sell = (sale: unknown, key = formKey(), copy: 0 | 1 = 0) =>
			ask(copies[copy], person, { url: '/admin/events/sale-products', body: sale, headers: key });

		it('keeps no key for a look at the prices, so the save after it makes the sale', async () => {
			const [key, before] = [formKey(), await events()];
			const look = await sell({ ...onSale(10), dryRun: true }, key);
			expect(look.body).toMatchObject({ dryRun: true, eventId: null, rows: [{ outcome: 'done' }] });
			const saved = await sell(onSale(10), key, 1);
			expect(saved.body).toMatchObject({ dryRun: false, eventStatus: 'draft' });
			expect(await events()).toBe(before + 1);
		});

		it('keeps no key when none of the products can join, so the corrected form makes the sale', async () => {
			const [key, before] = [formKey(), await events()];
			const none = await sell(onSale(10, 'prd_unknown'), key);
			expect(none.body).toMatchObject({ eventId: null, rows: [{ outcome: 'refused', reason: 'not_found' }] });
			expect((await sell(onSale(10), key, 1)).body).toMatchObject({ rows: [{ outcome: 'done' }] });
			expect(await events()).toBe(before + 1);
		});

		it('lets products join a sale that is there with one key after another, and holds each product once', async () => {
			const { eventId } = (await sell(onSale(10))).body as { eventId: string };
			const before = await events();
			const joins = { eventId, dryRun: false, lines: [{ productId: kurta.productId, rule: off(15) }] };
			const key = formKey();
			for (const copy of [0, 1] as const)
				expect((await sell(joins, key, copy)).body).toMatchObject({ eventId, rows: [{ outcome: 'done' }] });
			expect(await events()).toBe(before);
			const sale = (await ask(copies[0], person, { method: 'GET', url: `/admin/events/${eventId}` })).body as {
				sale: { products: Array<{ productId: string }> };
			};
			expect(sale.sale.products.map(({ productId }) => productId)).toEqual([tant.productId, kurta.productId]);
		});
	});
});
