import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CartModel, MongoCartRepository } from '@saha-textile/adapters-db-mongo';
import { Cart, type CartLine } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { CartService } from '../src/cart/cart.service';
import { CatalogPublicService } from '../src/catalog/catalog-public.service';
import { bootOn, canRun, service, shutDown } from './accuracy/boot';

/**
 * A bag changed from two tabs, by two taps or on two servers at the same moment, on the whole API and the replica set:
 * neither change loses a line of the other, an account opens one bag, and lines a placed order took out of the bag don't
 * come back with a change that was being priced meanwhile.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/bag-kept-whole-replica-set.test.ts
 */
const DATABASE = 'saha_textile_bag_kept_whole_test';

describe.skipIf(!canRun())('a bag two people change at once', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	/** What somebody else does to the bag while a change is being priced. */
	let meanwhile: (() => Promise<unknown>) | null = null;
	let shopper: { principal: AuthenticatedPrincipal };
	const carts = new MongoCartRepository();

	/** A saree that can always be bought, in two colours: what the catalogue says of it is another test's. */
	const variant = (id: string) => ({
		...{ id, sku: id, selections: {}, sellingINR: 900, mrpINR: null, quantity: 50, buyable: true },
		galleryIndex: null,
	});
	const page = {
		...{ slug: 'silk', title: 'Silk', madeToOrder: false, gallery: [], optionGroups: [], measurements: null },
		...{ selected: variant('red'), variants: [variant('red'), variant('blue')], bundle: null },
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	beforeEach(() => {
		meanwhile = null;
		const userId = `cus_${randomUUID()}`;
		shopper = {
			principal: { userId, sessionId: 'ses_1', audience: 'storefront', role: null, permissions: [] } as never,
		};
		vi.spyOn(CatalogPublicService.prototype, 'cartRead').mockImplementation(async () => {
			const first = meanwhile;
			meanwhile = null;
			await first?.();
			return { slug: 'silk', title: 'Silk', page: page as never };
		});
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	const bags = () => service(app, CartLinesService);
	const add = (productId: string, owner: object = shopper) =>
		bags().add({ productId, variationId: 'red', quantity: 1 }, owner);
	const lineOf = (productId: string, over: Partial<CartLine> = {}) => ({
		...{ id: `line_${productId}`, productId, variationId: 'red', quantity: 1, addons: [], bundle: null, free: [] },
		...over,
	});
	const userId = () => shopper.principal.userId;
	const filled = (...lines: CartLine[]) =>
		carts.save(Cart.parse({ id: `cart_${randomUUID()}`, userId: userId(), guestToken: null, lines }));
	const stored = async (where: object = { userId: userId() }) =>
		(await CartModel.find(where).lean()).map((bag) =>
			Object.fromEntries((bag.lines as CartLine[]).map((row) => [row.productId, row.quantity])),
		);
	const went = (results: readonly { ok: boolean }[]) => expect(results.filter((one) => !one.ok)).toEqual([]);

	it('keeps every piece that was added at the same moment', async () => {
		await filled(lineOf('prod_0'));
		went(await raceAtOnce(4, (index) => add(`prod_${index + 1}`)));
		expect(await stored()).toEqual([{ prod_0: 1, prod_1: 1, prod_2: 1, prod_3: 1, prod_4: 1 }]);
		went(await raceAtOnce(4, () => add('prod_0')));
		expect(await stored()).toEqual([{ prod_0: 5, prod_1: 1, prod_2: 1, prod_3: 1, prod_4: 1 }]);
	});

	it('opens one bag for an account’s first pieces, and a guest’s bag that joins at that moment joins it', async () => {
		went(await raceAtOnce(4, (index) => add(`prod_${index + 1}`)));
		expect(await stored()).toEqual([{ prod_1: 1, prod_2: 1, prod_3: 1, prod_4: 1 }]);

		shopper = { principal: { ...shopper.principal, userId: `cus_${randomUUID()}` } };
		const guest = await add('prod_guest', {});
		const join = () => service(app, CartService).mergeGuestCartForUser(userId(), guest.guestTokenRaw);
		went(await raceAtOnce<unknown>(2, (index) => (index ? join() : add('prod_first'))));
		expect(await stored()).toEqual([{ prod_first: 1, prod_guest: 1 }]);
	});

	it('keeps every piece of a guest’s bag as well', async () => {
		const { guestTokenRaw: guestToken } = await add('prod_0', {});
		went(await raceAtOnce(4, (index) => add(`prod_${index + 1}`, { guestToken })));
		const guestHash = service(app, CartService).hashGuestToken(guestToken as string);
		expect(await stored({ guestToken: guestHash })).toEqual([
			{ prod_0: 1, prod_1: 1, prod_2: 1, prod_3: 1, prod_4: 1 },
		]);
	});

	it('does not bring back what an order took out while another piece was added or changed', async () => {
		const bag = await filled(lineOf('prod_bought'), lineOf('prod_kept'));
		meanwhile = () => carts.save({ ...bag, lines: [lineOf('prod_kept')] });
		await add('prod_new');
		expect(await stored()).toEqual([{ prod_kept: 1, prod_new: 1 }]);

		await carts.save({ ...bag, lines: [lineOf('prod_bought'), lineOf('prod_kept')] });
		meanwhile = () => carts.save({ ...bag, lines: [lineOf('prod_kept')] });
		await bags().update('line_prod_kept', { quantity: 3 }, shopper);
		expect(await stored()).toEqual([{ prod_kept: 3 }]);
	});

	it('changes a line as it stands now: with its new colour, or not at all when it is gone', async () => {
		const bag = await filled(lineOf('prod_a'));
		meanwhile = () => bags().update('line_prod_a', { quantity: 1, variationId: 'blue' }, shopper);
		await bags().update('line_prod_a', { quantity: 4 }, shopper);
		expect((await carts.findByUserId(userId()))?.lines).toMatchObject([{ variationId: 'blue', quantity: 4 }]);

		meanwhile = () => bags().remove('line_prod_a', shopper);
		await expect(bags().update('line_prod_a', { quantity: 2 }, shopper)).rejects.toMatchObject({
			response: { issues: [{ code: 'cart_line_not_found' }] },
		});
		expect((await carts.findById(bag.id))?.lines).toEqual([]);
	});

	it('keeps a piece added while another is taken out', async () => {
		await filled(lineOf('prod_a'), lineOf('prod_b'));
		went(await raceAtOnce<unknown>(2, (index) => (index ? bags().remove('line_prod_a', shopper) : add('prod_c'))));
		expect(await stored()).toEqual([{ prod_b: 1, prod_c: 1 }]);
	});
});
