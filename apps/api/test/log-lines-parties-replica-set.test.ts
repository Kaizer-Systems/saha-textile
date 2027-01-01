import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CustomerModel,
	MongoAdminOrderRepository,
	MongoBusinessRepository,
	MongoCustomerRepository,
	MongoSupplierRepository,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	type BusinessWrite,
	SavedAddressWrite,
	ShopDetailsWrite,
	SupplierWrite,
	UpdateOwnProfileRequest,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddressBookService } from '../src/addresses/address-book.service';
import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { GEO_DATA_PORT } from '../src/infra/tokens';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { StorefrontProfileController } from '../src/storefront/storefront-profile.controller';
import { bootOn, canRun, gstin, OWNER_ID, service, shutDown } from './accuracy/boot';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Who we buy from and sell to: what a save changed can be read in the edit log field by field, from what to what, and the
 * line is written in the save's own step (`oneWithItsLine`). And a tax type worked out from the shop's home State is
 * right when the State changes in the same moment.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_parties_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-parties-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_parties_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('a party and its line in the edit log', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await shop.switches({ business_set_off: true });
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	describe('a business', () => {
		it('says every field its form changed', async () => {
			const id = await shop.business();
			const saved = await shop.businesses.get(id);
			const { customer } = saved.roles;
			const write = {
				...saved,
				legalName: 'Nila Traders and Sons',
				registeredAddress: { ...saved.registeredAddress, line: '12 Sample Street' },
				contacts: [{ name: 'Nila', phone: '9830012345' }],
				sellsToUs: true,
				supplier: { paymentTermsDays: 20, usesItemCodes: false },
				customer: customer && { ...customer, creditLimitINR: 600_000 },
			} as never as BusinessWrite & { revision: number };
			const { done, line } = await oneWithItsLine('business.update', () =>
				shop.businesses.update(id, write, OWNER_ID, true, true),
			);
			expect(done.legalName).toBe('Nila Traders and Sons');
			expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: id });
			for (const change of [
				{ field: 'legalName', before: saved.legalName, after: 'Nila Traders and Sons' },
				{ field: 'registeredAddress.line', before: '10 Sample Street', after: '12 Sample Street' },
				{ field: 'supplier.paymentTermsDays', before: 15, after: 20 },
				{ field: 'roles.customer.creditLimitINR', before: 500_000, after: 600_000 },
			])
				expect(line.diffs).toContainEqual(change);
			expect(line.diffs.map(({ field }) => field)).toEqual(
				expect.arrayContaining([expect.stringMatching(/^contacts/)]),
			);
		});

		it('says its standing, its zone and whether set-off is agreed', async () => {
			const id = await shop.business();
			const standing = await oneWithItsLine('business.standing', () =>
				shop.businesses.setStanding(id, { standing: 'creditOnHold', reason: 'Two bills late' }, OWNER_ID),
			);
			expect(standing.line.diffs).toContainEqual({
				...{ field: 'roles.customer.standing', before: 'active', after: 'creditOnHold' },
			});
			const zone = await oneWithItsLine('business.zone', () =>
				shop.businesses.setZone(id, 'zone_retail', OWNER_ID),
			);
			expect(zone.line.metadata).toEqual({ from: 'zone_retail', to: 'zone_retail' });
			const { revision } = await shop.businesses.get(id);
			const setOff = await oneWithItsLine('business.setoff_setting', () =>
				shop.businesses.setSetOff(id, { mode: 'never', revision }, OWNER_ID),
			);
			expect(setOff.line.diffs).toContainEqual({ field: 'setOff.mode', before: 'agreement', after: 'never' });
		});
	});

	const supplierWrite = (over: object = {}) =>
		SupplierWrite.parse({
			...{ legalName: 'Tant Weavers', kind: 'regular', stateCode: '19', paymentTermsDays: 15 },
			...{ gstin: gstin('19', 'AABFT5001K'), pan: 'AABFT5001K' },
			address: { line: '4 Loom Lane', city: 'Phulia', pin: '741402' },
			...over,
		});

	it('a supplier says every field its form changed', async () => {
		const suppliers = service(app, SuppliersService);
		const made = await oneWithItsLine('purchase.supplier.create', () =>
			suppliers.create(supplierWrite(), OWNER_ID),
		);
		const { id } = made.done;
		const changed = supplierWrite({
			...{ shortName: 'Tant', contactName: 'Mitali', phone: '9830055555', email: 'loom@example.test' },
			address: { line: '5 Loom Lane', city: 'Phulia', pin: '741402' },
		});
		const { line } = await oneWithItsLine('purchase.supplier.update', () =>
			suppliers.update(id, changed, OWNER_ID),
		);
		for (const change of [
			{ field: 'shortName', before: '', after: 'Tant' },
			{ field: 'phone', before: null, after: '9830055555' },
			{ field: 'email', before: null, after: 'loom@example.test' },
			{ field: 'address.line', before: '4 Loom Lane', after: '5 Loom Lane' },
		])
			expect(line.diffs).toContainEqual(change);
		expect(line.metadata).toMatchObject({
			text: expect.stringContaining('address.line 4 Loom Lane → 5 Loom Lane'),
		});
	});

	/**
	 * A party is saved while the shop's own GSTIN moves to another State: held at its own save until the other had the time
	 * to be done. Whichever ends first, the tax type is the one of the new State.
	 */
	describe('the tax type of a party saved in the moment the home State changes', () => {
		const suppliers = () => service(app, SuppliersService);
		async function moveTo(state: '19' | '27') {
			const details = service(app, ShopDetailsService);
			const { updatedAt } = await details.view(true);
			await details.update(
				ShopDetailsWrite.parse({
					...{ legalName: 'Sample Textile', gstin: gstin(state, 'AABCS1234K'), address: '1 Sample Road' },
					...{ city: 'Kolkata', pin: '700001', expectedUpdatedAt: updatedAt },
				}),
				OWNER_ID,
				{ canEdit: true },
			);
		}
		async function meanwhile<T>(
			store: typeof MongoSupplierRepository.prototype | typeof MongoBusinessRepository.prototype,
			state: '19' | '27',
			save: () => Promise<T>,
		): Promise<T> {
			const real = store.save as (...args: unknown[]) => Promise<unknown>;
			const elsewhere = AsyncLocalStorage.snapshot();
			let moving: Promise<void> | null = null;
			const held = vi.spyOn(store as { save: typeof real }, 'save').mockImplementation(async function (
				this: unknown,
				...args
			) {
				if (!moving) {
					moving = elsewhere(() => moveTo(state));
					await Promise.race([moving, new Promise((resolve) => setTimeout(resolve, 1_500))]);
				}
				return real.apply(this, args);
			});
			try {
				const saved = await save();
				await moving;
				return saved;
			} finally {
				held.mockRestore();
			}
		}

		it('is the new one, for a supplier changed, a supplier added, and a business that sells to us', async () => {
			const { id } = await suppliers().create(supplierWrite({ gstin: null, kind: 'unregistered' }), OWNER_ID);
			const regular = supplierWrite({ gstin: gstin('19', 'AABFT5002K'), pan: 'AABFT5002K' });
			await suppliers().update(id, regular, OWNER_ID);
			expect((await suppliers().get(id)).taxType).toBe('intra_state');

			await meanwhile(MongoSupplierRepository.prototype, '27', () =>
				suppliers().update(id, { ...regular, paymentTermsDays: 30 }, OWNER_ID),
			);
			expect(await suppliers().get(id)).toMatchObject({ taxType: 'inter_state', paymentTermsDays: 30 });

			const added = await meanwhile(MongoSupplierRepository.prototype, '19', () =>
				suppliers().create(supplierWrite({ gstin: gstin('19', 'AABFT5003K'), pan: 'AABFT5003K' }), OWNER_ID),
			);
			expect((await suppliers().get(added.id)).taxType).toBe('intra_state');
			expect((await suppliers().get(id)).taxType).toBe('intra_state');

			const business = await meanwhile(MongoBusinessRepository.prototype, '27', () => shop.business({}, null));
			expect((await suppliers().get(business)).taxType).toBe('inter_state');
		});
	});

	describe('a customer', () => {
		const typed = {
			...{ fullName: 'Ananya Das', line1: '12 Lake Road', city: 'Kolkata', subdivisionCode: 'WB' },
			...{ postalCode: '700029', countryCode: 'IN', label: 'Home', isDefault: true },
			mobile: { countryCallingCode: '91', number: '9830012345' },
		};
		beforeAll(() => {
			const geo = app.get(GEO_DATA_PORT, { strict: false });
			vi.spyOn(geo, 'country').mockResolvedValue({
				...{ code: 'IN', name: 'India', callingCode: '91', subdivisionLabel: 'state', postalCodeLabel: 'pin' },
				...{
					postalCodeRequired: true,
					postalCodePattern: '\\d{6}',
					mobileLengths: [10],
					hasSubdivisions: true,
				},
				subdivisions: [{ code: 'WB', name: 'West Bengal', gstStateCode: '19' }],
			});
			vi.spyOn(geo, 'pin').mockResolvedValue(null);
			vi.spyOn(geo, 'mobileLengths').mockResolvedValue([10]);
		});

		async function customer() {
			const id = `cus_${randomUUID()}`;
			await CustomerModel.create({
				...{ _id: id, email: `${id}@example.test`, displayName: 'Ananya Das', status: 'active', addresses: [] },
			} as never);
			// An order of theirs, found by the name it was placed under.
			await OrderModel.collection.insertOne({
				_id: `ord_${id}`,
				orderNumber: `ST-${id}`,
				buyer: { customerId: id },
				searchExtras: [],
			} as never);
			return id;
		}
		const lines = () => AuditLogModel.countDocuments({ action: /^customer\./ });

		it('changed by staff: the name, the standing and each address, with what it was', async () => {
			const customers = service(app, AdminCustomersService);
			const book = service(app, AddressBookService);
			const id = await customer();
			const named = await oneWithItsLine('customer.update', () =>
				customers.update(id, { displayName: 'Ananya Dasgupta', status: 'locked' }, OWNER_ID),
			);
			expect(named.line).toMatchObject({ actorUserId: OWNER_ID, targetUserId: id, entityId: id });
			expect(named.line.diffs).toEqual([
				{ field: 'displayName', before: 'Ananya Das', after: 'Ananya Dasgupta' },
				{ field: 'status', before: 'active', after: 'locked' },
			]);

			const add = SavedAddressWrite.parse(typed);
			const added = await oneWithItsLine('customer.address.add', () => book.add(id, add, OWNER_ID));
			const addressId = added.done.addresses[0]?.id ?? '';
			expect(added.line.diffs.length).toBeGreaterThan(0);
			const changed = await oneWithItsLine('customer.address.update', () =>
				book.patch(id, addressId, { line1: '14 Lake Road' }, OWNER_ID),
			);
			expect(changed.line.diffs).toEqual([
				expect.objectContaining({ before: '12 Lake Road', after: '14 Lake Road' }),
			]);
			await oneWithItsLine('customer.address.delete', () => customers.deleteAddress(id, addressId, OWNER_ID));
			expect((await new MongoCustomerRepository().findById(id))?.addresses).toEqual([]);

			// The customer's own save leaves no line, as before.
			const before = await lines();
			const own = await book.add(id, add);
			await book.patch(id, own.addresses[0]?.id ?? '', { line1: '16 Lake Road' });
			expect(await lines()).toBe(before);
		});

		it('who changes their own name is found by it in their orders, or keeps the old one', async () => {
			const id = await customer();
			const me = { userId: id, sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
			const rename = () =>
				service(app, StorefrontProfileController).update(
					UpdateOwnProfileRequest.parse({ displayName: 'Ananya Sen' }),
					me,
				);
			await nothingOfItStays([MongoAdminOrderRepository.prototype, 'addBuyerSearchName'], rename);
			await rename();
			expect((await new MongoCustomerRepository().findById(id))?.displayName).toBe('Ananya Sen');
			const order = await OrderModel.collection.findOne({ 'buyer.customerId': id });
			expect(order?.['searchExtras']).toEqual(expect.arrayContaining(['Ananya Sen', 'Sen']));
		});
	});
});
