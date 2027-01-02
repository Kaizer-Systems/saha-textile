import {
	CustomerModel,
	DATA_MIGRATIONS,
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoCustomerRepository,
	MongoTransactionManager,
	OrderModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	seedCustomers,
} from '@saha-textile/adapters-db-mongo';
import {
	CheckoutPlace,
	PostalAddressInput,
	SavedAddressPatch,
	SavedAddressWrite,
	type Address,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AddressBookService } from '../src/addresses/address-book.service';
import { AdminCustomersController } from '../src/admin/admin-customers.controller';
import { StorefrontAddressesController } from '../src/storefront/storefront-addresses.controller';
import { nothingOfItStays } from './accuracy/line-with-step';
import { HOLDS, NOW, checkoutCopy, request, shopper, type World } from './checkout-copy';

/**
 * A saved address without a second line, a landmark or a second number pays at the checkout, whichever way it was
 * saved, on the real replica set: the real routes' controllers, address book, customer store and checkout. The country
 * data is handed in.
 *
 * - each route that saves an address: the shop's and staff's add (as the default address and not) and change;
 * - the store's own writes, given an address whose parts are `undefined`: add, change, replace, and a whole customer
 *   saved (sample data, sign-ups). None stores a null;
 * - a row already stored with nulls, as those writes left it: read without them, and it pays;
 * - release step 0074 names an address the checkout refuses, and not one that only had an empty part;
 * - an address typed at Pay and saved with the order: both or neither, once, whatever happens in between.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/saved-address-checkout-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_saved_address';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const CUSTOMER = 'cus_no_second_line';
const world: World = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 200, coupon: null };
/** What the form sends when only the needed boxes are filled. */
const typed = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
/** The same address as a row, its missing parts written out as `undefined`: what an object spread leaves behind. */
const row = (id: string, over: Partial<Address> = {}): Address => ({
	...typed,
	id,
	label: 'Home',
	line2: undefined,
	landmark: undefined,
	state: undefined,
	gstStateCode: undefined,
	phone: undefined,
	altMobile: undefined,
	country: 'IN',
	isDefault: false,
	...over,
});

describe.skipIf(!hasMongoEnv())('a saved address without a second line pays (replica set)', () => {
	const customers = new MongoCustomerRepository();
	const geo = {
		country: async () => ({
			code: 'IN',
			name: 'India',
			callingCode: '91',
			subdivisionLabel: 'state',
			postalCodeLabel: 'pin',
			postalCodeRequired: true,
			postalCodePattern: '\\d{6}',
			mobileLengths: [10],
			hasSubdivisions: true,
			subdivisions: [{ code: 'WB', name: 'West Bengal', gstStateCode: '19' }],
		}),
		pin: async () => null,
		mobileLengths: async () => [10],
	};
	const book = new AddressBookService(
		geo as never,
		customers,
		{ refuseAddress: async () => undefined },
		new MongoTransactionManager(),
	);
	const shop = new StorefrontAddressesController(customers, book);
	const staff = new AdminCustomersController(
		{ get: async (id: string) => customers.findById(id) } as never,
		// Blocking and deleting an account: no address route calls it.
		{} as never,
		book,
	);
	const me = shopper(CUSTOMER);
	const clerk = { ...me, userId: 'adm_clerk', audience: 'admin' as const };
	const asked = { id: 'req_1' } as never;

	const saved = async () => (await customers.findById(CUSTOMER))?.addresses ?? [];
	/** The rows as MongoDB holds them, before any mapper. */
	const storedRows = async () =>
		(await CustomerModel.collection.findOne({ _id: CUSTOMER } as never))?.['addresses'] as Record<
			string,
			unknown
		>[];
	const nullsIn = (rows: Record<string, unknown>[]) =>
		rows.flatMap((one) =>
			Object.entries(one).flatMap(([part, value]) => (value === null && part !== 'altMobile' ? [part] : [])),
		);
	/** A checkout priced for one address, and its Pay: the quote takes the address, and Pay makes the order with it. */
	const checkoutTo = async (delivery: object, key: string) => {
		const checkout = checkoutCopy(() => world, { onStart: () => undefined, addressBook: book, customers });
		const asked = request({ delivery });
		const shown = await checkout.quote(asked, me, NOW);
		const pressed = CheckoutPlace.parse({
			...asked,
			expected: { total: shown.totals.total, walletTakes: 0 },
			seen: shown.seen,
			idempotencyKey: `shop-${key}-0123456789abcdef`,
		});
		return async () => (await checkout.place(pressed, me, 'en', NOW)).orderId;
	};
	const payWith = async (addressId: string) => {
		const pay = await checkoutTo({ kind: 'saved', savedAddressId: addressId }, addressId);
		return new MongoAdminOrderRepository().findById(await pay());
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([OrderModel.syncIndexes(), IssuedNumberModel.syncIndexes()]);
		// One order per checkout is a guarded key: its release step builds it, as a release does.
		await DATA_MIGRATIONS.find((step) => step.id.startsWith('0076-'))?.up();
		await getMongoose().connection.createCollection(HOLDS);
		await SequenceModel.createCollection();
	}, 180_000);

	beforeEach(async () => {
		await Promise.all([CustomerModel.deleteMany({}), OrderModel.deleteMany({})]);
		await CustomerModel.create([{ _id: CUSTOMER, email: 'a@address-it.test', status: 'active', addresses: [] }]);
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	const add = (isDefault: boolean) => SavedAddressWrite.parse({ ...typed, label: 'Home', isDefault });
	const change = SavedAddressPatch.parse({ line1: '14 Lake Road' });
	/** Each way an address is saved, by the name a person would give it. */
	const ways: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
		['added in the shop', () => shop.add(add(false), me)],
		['added in the shop as the default', () => shop.add(add(true), me)],
		['added by staff', () => staff.addAddress(CUSTOMER, add(false), clerk, asked)],
		[
			'changed in the shop',
			async () => {
				await customers.addAddress(CUSTOMER, row('adr_1'));
				await shop.update('adr_1', change, me);
			},
		],
		[
			'changed by staff',
			async () => {
				await customers.addAddress(CUSTOMER, row('adr_1'));
				await staff.updateAddress(CUSTOMER, 'adr_1', change, clerk, asked);
			},
		],
		['added by the store', () => customers.addAddress(CUSTOMER, row('adr_1'))],
		['added by the store as the default', () => customers.addAddress(CUSTOMER, row('adr_1', { isDefault: true }))],
		[
			'changed by the store',
			async () => {
				await customers.addAddress(CUSTOMER, row('adr_1'));
				await customers.updateAddress(CUSTOMER, 'adr_1', { line1: '14 Lake Road', line2: undefined });
			},
		],
		[
			'replaced by the store',
			async () => {
				await customers.addAddress(CUSTOMER, row('adr_1', { line2: 'Near the market' }));
				await customers.replaceAddress(CUSTOMER, row('adr_1'));
			},
		],
		[
			'saved with the whole customer',
			async () => {
				const customer = await customers.findById(CUSTOMER);
				if (customer) await customers.save({ ...customer, addresses: [row('adr_1')] });
			},
		],
	];

	it.each(ways)('%s: no part is stored as null, and it pays', { timeout: 60_000 }, async (_name, save) => {
		await save();

		expect(nullsIn(await storedRows())).toEqual([]);
		const [address] = await saved();
		const order = await payWith(address?.id as string);
		expect(order?.addresses?.delivery).toMatchObject({ fullName: 'Ananya Das', state: 'West Bengal' });
	});

	it('a row already stored with nulls is read without them, and it pays', { timeout: 60_000 }, async () => {
		// What the driver made of the `undefined` parts before they were left out.
		const {
			line2: _l,
			landmark: _m,
			state: _s,
			gstStateCode: _g,
			phone: _p,
			altMobile: _a,
			...held
		} = row('adr_old');
		await CustomerModel.collection.updateOne({ _id: CUSTOMER } as never, {
			$set: {
				addresses: [
					{
						...held,
						line2: null,
						landmark: null,
						state: null,
						gstStateCode: null,
						phone: null,
						altMobile: null,
					},
				],
			},
		});

		const [address] = await saved();
		expect(address).not.toHaveProperty('line2');
		// No second number is a value of its own, and stays one.
		expect(address?.altMobile).toBeNull();
		expect(PostalAddressInput.safeParse(address).success).toBe(true);
		expect((await payWith('adr_old'))?.addresses?.delivery.line1).toBe('12 Lake Road');
	});

	it('"Save to my addresses" is saved with the order Pay makes, once', { timeout: 60_000 }, async () => {
		const pay = await checkoutTo({ kind: 'new', address: typed, saveAs: 'Lake Road' }, 'lake-road');
		await nothingOfItStays([MongoCustomerRepository.prototype, 'addAddress'], pay);

		const two = await raceAtOnce(2, pay);

		expect(two.map((press) => press.ok)).toEqual([true, true]);
		expect(await OrderModel.countDocuments({})).toBe(1);
		expect(await saved()).toMatchObject([{ label: 'Lake Road', line1: '12 Lake Road', isDefault: false }]);
	});

	it('every sample customer’s address pays', { timeout: 60_000 }, async () => {
		for (const customer of seedCustomers)
			for (const address of customer.addresses) {
				expect(Object.values(address)).not.toContain(undefined);
				expect(PostalAddressInput.safeParse(address).success).toBe(true);
			}
	});

	it('step 0074 names only an address the checkout refuses', { timeout: 60_000 }, async () => {
		const step = DATA_MIGRATIONS.find((one) => one.id.startsWith('0074-'));
		const { countryCode: _code, ...noCountry } = row('adr_no_country');
		await CustomerModel.collection.insertMany([
			{ _id: 'cus_only_nulls', status: 'active', addresses: [{ ...typed, id: 'a', line2: null, state: null }] },
			{ _id: 'cus_no_country', status: 'active', addresses: [{ ...noCountry, countryCode: null }] },
		] as never[]);

		const said = await step?.up();

		expect(said).toContain('cus_no_country');
		expect(said).not.toContain('cus_only_nulls');
	});

	describe('an address typed at Pay with "Save to my addresses" ticked', () => {
		const ticked = request({ delivery: { kind: 'new', address: typed, saveAs: 'Home' } });
		type Stock = Parameters<typeof checkoutCopy>[1]['stock'];
		/** One copy of the shop's checkout over the one database; `stock` may do something of its own while it keeps the pieces. */
		const copy = (stock?: Stock) =>
			checkoutCopy(() => world, { onStart: () => undefined, addressBook: book, customers, stock });
		/** Pay from the price on screen, each press with a key of its own unless it is given one. */
		const pressPay = async (key: string, checkout = copy()) => {
			const shown = await checkout.quote(ticked, me, NOW);
			const body = CheckoutPlace.parse({
				...ticked,
				expected: { total: shown.totals.total, walletTakes: 0 },
				seen: shown.seen,
				idempotencyKey: `shop-${key}-0123456789abcdef`,
			});
			return (await checkout.place(body, me, 'en', NOW)).orderId;
		};
		const standing = async () => ({
			orders: await OrderModel.countDocuments({}),
			addresses: (await saved()).map(({ label }) => label),
		});
		const once = { orders: 1, addresses: ['Home'] };
		const answers = async (presses: (index: number) => Promise<string>) =>
			Promise.all(
				(await raceAtOnce(2, presses)).map((run) => (run.ok ? run.value : Promise.reject(run.error as Error))),
			);
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it.each([
			['from two tabs', (index: number) => `tab-${index}`],
			['as the same press', () => 'same'],
		])(
			'saves the order and the address once when Pay comes twice at the same moment, %s',
			async (_name, key) => {
				for (let round = 0; round < 5; round += 1) {
					await Promise.all([CustomerModel.updateMany({}, { addresses: [] }), OrderModel.deleteMany({})]);
					expect(new Set(await answers((index) => pressPay(`${round}-${key(index)}`))).size).toBe(1);
					expect(await standing()).toEqual(once);
				}
			},
			90_000,
		);

		it('saves neither when it stops between the two, and both when Pay is pressed again', async () => {
			const add = customers.addAddress.bind(customers);
			const stops: ReadonlyArray<typeof add> = [
				// After the order, before its address; and right after the address.
				() => Promise.reject(new Error('the server stopped')),
				async (...row) => {
					await add(...row);
					throw new Error('the server stopped');
				},
			];
			for (const stop of stops) {
				vi.spyOn(customers, 'addAddress').mockImplementationOnce(stop);
				await expect(pressPay('stopped')).rejects.toThrow('the server stopped');
				expect(await standing()).toEqual({ orders: 0, addresses: [] });
			}
			await pressPay('stopped');
			expect(await standing()).toEqual(once);
		}, 60_000);

		it('saves nothing more when Pay is pressed again after its answer got lost', async () => {
			const order = await pressPay('lost');
			expect(await pressPay('lost')).toBe(order);
			expect(await pressPay('later')).toBe(order);
			expect(await standing()).toEqual(once);
		}, 60_000);

		it('keeps the order as its address was accepted, and the book the same', async () => {
			const order = await new MongoAdminOrderRepository().findById(await pressPay('same-words'));
			const [address] = await saved();
			expect(address).toMatchObject({
				label: 'Home',
				state: 'West Bengal',
				gstStateCode: '19',
				isDefault: false,
			});
			const { savedAddressId, ...delivery } = { ...order?.addresses?.delivery };
			expect(savedAddressId).toBeNull();
			expect(address).toMatchObject(delivery);
			expect(nullsIn(await storedRows())).toEqual([]);
		}, 60_000);

		it('makes the order without the address when the customer is deleted at that moment', async () => {
			let gone = false;
			const checkout = copy({
				route: async (order) => ({ ...order, shipsFromLocationId: 'loc_main' }),
				reserve: async () => {
					// Elsewhere, while this order is being made.
					if (!gone) await CustomerModel.updateOne({ _id: CUSTOMER }, { status: 'deleted' });
					gone = true;
				},
				keepAgain: async (order) => order,
			} as Stock);
			await pressPay('gone', checkout);
			expect(await standing()).toEqual({ orders: 1, addresses: [] });
		}, 60_000);
	});
});
