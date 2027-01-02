import { EMPTY_SHOP_DETAILS } from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { nameShopDetailsPlaces } from '../src/migrations/shop-details-from-their-places';
import { CompanyProfileModel, GstRegistrationModel } from '../src/models/company.model';
import { LocationModel } from '../src/models/locations.model';
import { ShopDetailsModel } from '../src/models/purchasing.model';
import { MongoShopDetailsRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Settings › Shop details reads each detail where it is typed, on a real replica set: the names of the company, the home
 * registration, the principal place, with the days they hold from; and step 0158 that names the two by id. On a test
 * database only.
 */
describe.runIf(hasMongoEnv())('the shop’s details, each from its own place', () => {
	const shop = new MongoShopDetailsRepository();
	const DAY = '2026-04-01T05:00:00.000Z';
	const OLD = '2027-01-01';
	const models = [ShopDetailsModel, CompanyProfileModel, GstRegistrationModel, LocationModel];
	const put = (model: (typeof models)[number], ...docs: object[]) => model.collection.insertMany(docs as never[]);
	const clear = async () => {
		for (const model of models) await model.collection.deleteMany({});
	};
	const row = (id: string, from: string | null, fields: object) => ({
		...{ id, from, recordedAt: DAY, recordedBy: null, kind: from ? 'day' : 'first', reason: null },
		...fields,
	});
	const at = { city: 'Kolkata', stateCode: '19', gstRegistrationId: 'gst_wb' };
	const hazra = { name: 'Hatibagan', address: '2 Hatibagan Road', pin: '700004', ...at };
	const company = { _id: 'company', legalName: 'K.R. Marketing', tradeName: 'Saha Textile' };
	const wb = { _id: 'gst_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', createdAt: DAY };
	const hat = { _id: 'loc_hat', shortCode: 'HAT', active: true, createdAt: DAY, ...hazra };
	const typed = {
		...{ _id: 'shop', legalName: 'K.R. MARKETING', tradeName: 'Saha Textile', gstin: wb.gstin },
		...{ address: '2, Hatibagan road', city: 'Kolkata', pin: '700004', phone: '9830012345' },
		...{ email: '', updatedAt: DAY, updatedBy: 'adm_1' },
	};

	beforeAll(() => connectMongo());
	beforeEach(clear);
	afterAll(async () => {
		await clear();
		await disconnectMongo();
	});

	it('are none until one of them is typed anywhere', async () => {
		expect(await shop.get()).toBeNull();
		await put(LocationModel, hat);
		expect(await shop.get()).toBeNull();
		await put(GstRegistrationModel, wb);
		expect(await shop.get()).toEqual({
			...EMPTY_SHOP_DETAILS,
			...{ gstin: wb.gstin, address: hazra.address, city: 'Kolkata', pin: '700004' },
			...{ registrationId: 'gst_wb', locationId: 'loc_hat' },
		});
		await GstRegistrationModel.collection.deleteMany({});
		await put(CompanyProfileModel, company);
		expect(await shop.get()).toMatchObject({ legalName: 'K.R. Marketing', gstin: null });
	});

	it('are today’s: a name and an address written down for a day to come take over by themselves', async () => {
		const names = { legalName: 'K.R. Marketing', tradeName: 'Saha Textile', pan: null };
		await put(CompanyProfileModel, {
			...company,
			names: [row('n1', null, names), row('n2', '2099-04-01', { ...names, legalName: 'K.R. Textiles' })],
		});
		await put(GstRegistrationModel, wb);
		await put(LocationModel, {
			...hat,
			places: [row('p1', null, hazra), row('p2', OLD, { ...hazra, address: '9 College Street', pin: '700073' })],
		});
		expect(await shop.get()).toMatchObject({
			legalName: 'K.R. Marketing',
			address: '9 College Street',
			pin: '700073',
		});
		await CompanyProfileModel.updateOne({ _id: 'company' }, { $set: { 'names.1.from': OLD } }).exec();
		expect(await shop.get()).toMatchObject({ legalName: 'K.R. Textiles' });
	});

	it('a save writes the phone and the email alone, over the copy that was read, and keeps what is named', async () => {
		await shop.nameHome('gst_wb');
		const first = { phone: '9830012345', email: '', updatedAt: DAY, updatedBy: 'adm_1' };
		await shop.save(first, null);
		await put(
			GstRegistrationModel,
			{ ...wb, gstin: '19AAPFS4821K1ZL' },
			{ ...wb, _id: 'gst_2', createdAt: '2020' },
		);
		expect(await shop.get()).toMatchObject({ ...first, registrationId: 'gst_wb', gstin: '19AAPFS4821K1ZL' });
		await expect(shop.save({ ...first, phone: '' }, null)).rejects.toBeInstanceOf(StaleVersionError);
		// Read in the step that wrote: what it reads is what the step has saved so far.
		await new MongoTransactionManager().withTransaction(async (step) => {
			await shop.nameHome('gst_2', step);
			expect(await shop.get(step)).toMatchObject({ registrationId: 'gst_2', gstin: wb.gstin });
		});
		expect(await ShopDetailsModel.countDocuments({})).toBe(1);
	});

	describe('step 0158', () => {
		it('has nothing to name without shop details, or where neither place is there', async () => {
			expect(await nameShopDetailsPlaces()).toBe('no shop details are saved yet: nothing to name');
			await put(ShopDetailsModel, typed);
			expect(await nameShopDetailsPlaces()).toMatch(/^the home registration and the principal place are named/);
		});

		it('names the registration and the location that were typed there, and says what reads otherwise', async () => {
			await put(ShopDetailsModel, typed);
			await put(CompanyProfileModel, company);
			await put(GstRegistrationModel, { ...wb, _id: 'gst_old', gstin: '21X', createdAt: '2020' }, wb);
			await put(LocationModel, { ...hat, _id: 'loc_a', shortCode: 'ALP', pin: '700001', createdAt: '2020' }, hat);
			expect(await nameShopDetailsPlaces()).toBe(
				`named 2 of 2: the home registration ${wb.gstin}, the principal place Hatibagan; what was typed on Shop details says the same`,
			);
			const named = { registrationId: 'gst_wb', locationId: 'loc_hat' };
			expect(await ShopDetailsModel.findById('shop').lean()).toEqual({ ...typed, ...named });
			expect(await nameShopDetailsPlaces()).toMatch(/named already/);
		});

		it('names the one it finds, and every detail a person should look at', async () => {
			const { tradeName: _none, ...before } = typed;
			await put(ShopDetailsModel, { ...before, address: '14 Hazra Road' });
			await put(CompanyProfileModel, company);
			await put(LocationModel, { ...hat, gstRegistrationId: null });
			expect(await nameShopDetailsPlaces()).toBe(
				`named 1 of 2: the home registration ${wb.gstin}, the principal place Hatibagan; typed otherwise on Shop details before, for a person to look at: address “14 Hazra Road”, now “2 Hatibagan Road”`,
			);
			await clear();
			await put(ShopDetailsModel, { _id: 'shop' });
			await put(GstRegistrationModel, wb);
			expect(await nameShopDetailsPlaces()).toBe(
				`named 1 of 2: the home registration ${wb.gstin}, the principal place (none); what was typed on Shop details says the same`,
			);
			await clear();
			await put(ShopDetailsModel, { _id: 'shop' });
			await put(LocationModel, hat);
			expect(await nameShopDetailsPlaces()).toMatch(
				/the home registration \(none\), the principal place Hatibagan/,
			);
		});
	});
});
