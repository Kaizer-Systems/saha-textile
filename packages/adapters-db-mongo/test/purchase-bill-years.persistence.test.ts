import type { PurchaseEntry } from '@saha-textile/contracts';
import { LAW_YEARS } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keyPurchaseBillsByYear } from '../src/migrations/purchase-bill-years';
import {
	AccountsTemplateModel,
	CompanyProfileModel,
	LIVE_PURCHASE_ENTRY_STATUSES,
	PurchaseInvoiceModel,
	TemplateInstallModel,
} from '../src/models/index';
import { databaseIndexesStep } from '../src/release/database-steps';
import { MongoPurchaseEntryRepository } from '../src/repositories/purchasing.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * MC-03 (owner, 12 Dec 2026; CGST rule 46(b)) on the real replica set: a supplier's bill number is unique only within a
 * GST financial year, read from the law's years (RS-YEARS), never the books' own year. A database of its own, dropped at the end, so the
 * company profile this suite saves never reaches another suite.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/purchase-bill-years.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_bill_years`;

const BILL_KEY = 'supplierId_1_billNumberKey_1_billYearFrom_1';

describe.skipIf(!hasMongoEnv() || !ownDatabase)('purchase bills by financial year (integration, rs0)', () => {
	const entries = new MongoPurchaseEntryRepository();
	const entry = (id: string, billNumber: string, billDate: string, over: Record<string, unknown> = {}) =>
		({
			id,
			number: null,
			status: 'draft',
			paymentStatus: 'unpaid',
			supplierId: 'sup_sk',
			supplierName: 'Shantipur Karigar',
			billNumber,
			billDate,
			dueOn: billDate,
			lines: [],
			totals: { totalINR: 1000 },
			postRequestKey: null,
			version: 1,
			createdAt: '2026-12-12T00:00:00.000Z',
			postedAt: null,
			...over,
		}) as unknown as PurchaseEntry;
	const stored = async (id: string) =>
		(await PurchaseInvoiceModel.findById(id).lean<{ billYearFrom?: string | null }>().exec())?.billYearFrom;

	beforeAll(async () => {
		await connectMongo();
		await PurchaseInvoiceModel.syncIndexes();
	}, 120_000);

	beforeEach(async () => {
		await Promise.all([PurchaseInvoiceModel.deleteMany({}).exec(), CompanyProfileModel.deleteMany({}).exec()]);
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('takes bill 1 again in April, refuses it twice in one year, and sorts the supplier’s number by year', async () => {
		// No company profile saved yet: April to March, the GST year.
		await entries.save(entry('pe_march', 'SK/1', '2027-03-31', { status: 'posted' }), null);
		await entries.save(entry('pe_april', 'sk 1', '2027-04-01'), null);
		expect([await stored('pe_march'), await stored('pe_april')]).toEqual(['2026-04-01', '2027-04-01']);
		await expect(entries.save(entry('pe_twice', 'SK-1', '2027-06-30'), null)).rejects.toMatchObject({
			code: 11000,
		});
		const june = await entries.findByBill('sup_sk', 'SK1', null, '2027-06-30');
		expect(june.year).toEqual({ from: '2027-04-01', to: '2028-03-31', label: '2027-28' });
		expect([june.sameYear?.id, june.otherYear?.bill.id, june.otherYear?.year.label]).toEqual([
			'pe_april',
			'pe_march',
			'2026-27',
		]);
		const own = await entries.findByBill('sup_sk', 'SK1', 'pe_april', '2027-04-01');
		expect([own.sameYear, own.otherYear?.bill.id]).toEqual([null, 'pe_march']);
		// A voided bill frees its number in its year, and the lookup no longer counts it.
		await PurchaseInvoiceModel.updateOne({ _id: 'pe_april' }, { $set: { status: 'void' } }).exec();
		await entries.save(entry('pe_again', 'SK 1', '2027-06-30'), null);
		expect((await entries.findByBill('sup_sk', 'SK1', 'pe_again', '2027-06-30')).sameYear).toBeNull();
	});

	it('reads the GST year by law, never the books year, from the installed law years, and moves the key with the date', async () => {
		// A books year from July changes nothing: rule 46(b)'s year is GST's (RS-YEARS, April).
		await CompanyProfileModel.updateOne(
			{ _id: 'company' },
			{ $set: { financialYearStartMonth: 7 } },
			{ upsert: true },
		).exec();
		await entries.save(entry('pe_july', 'SK/7', '2026-08-01'), null);
		expect(await stored('pe_july')).toBe('2026-04-01');
		await entries.save(entry('pe_july', 'SK/7', '2026-03-31', { version: 1 }), 1);
		expect(await stored('pe_july')).toBe('2025-04-01');
		// A bill before any GST year falls back to the books year.
		await entries.save(entry('pe_july', 'SK/7', '2017-05-01', { version: 2 }), 2);
		expect(await stored('pe_july')).toBe('2016-07-01');
		// The version the company installed is what counts (here one whose GST year starts in January).
		const shipped = LAW_YEARS.entries.map((e) => (e.key === 'gst_financial_year_start' ? { ...e, month: 1 } : e));
		await AccountsTemplateModel.create({
			_id: 'tpl_rs_years',
			code: 'RS-YEARS',
			kind: 'taxRules',
			name: 'Law years and dates',
			description: '',
			appliesTo: { all: true, kinds: [] },
			versions: [
				{
					version: 1,
					validFrom: '2026-12-12',
					validTo: null,
					source: '',
					caReview: 'pending',
					notes: '',
					content: { kind: 'taxRules', list: 'lawValues', entries: shipped },
					publishedAt: '2026-12-12T00:00:00.000Z',
					publishedBy: null,
				},
			],
			draft: null,
			createdAt: '2026-12-12T00:00:00.000Z',
			updatedAt: '2026-12-12T00:00:00.000Z',
		});
		await TemplateInstallModel.create({
			_id: 'RS-YEARS',
			code: 'RS-YEARS',
			version: 1,
			installedAt: '2026-12-12T00:00:00.000Z',
			installedBy: null,
		});
		await entries.save(entry('pe_july', 'SK/7', '2026-08-01', { version: 3 }), 3);
		expect(await stored('pe_july')).toBe('2026-01-01');
		await AccountsTemplateModel.deleteMany({}).exec();
		await TemplateInstallModel.deleteMany({}).exec();
	});

	it('answers the duplicate lookup from the bill index', async () => {
		const plan = JSON.stringify(
			await PurchaseInvoiceModel.find({
				supplierId: 'sup_sk',
				billNumberKey: 'SK1',
				status: { $in: [...LIVE_PURCHASE_ENTRY_STATUSES] },
			})
				.explain('queryPlanner')
				.exec(),
		);
		expect(plan).toContain(BILL_KEY);
	});

	it('gives entries saved before their year, one year at a time, and touches nothing the second time', async () => {
		// Saved under the old key, so one supplier and number at most once, whatever the year.
		await PurchaseInvoiceModel.collection.insertMany([
			{ _id: 'pe_a', supplierId: 's1', billNumberKey: 'K1', billDate: '2025-02-10', status: 'posted' },
			{ _id: 'pe_b', supplierId: 's1', billNumberKey: 'K2', billDate: '2025-05-10', status: 'posted' },
			{ _id: 'pe_c', supplierId: 's2', billNumberKey: 'K9', billDate: '2027-03-31', status: 'draft' },
			{
				_id: 'pe_d',
				supplierId: 's2',
				billNumberKey: 'K8',
				billDate: '2026-12-01',
				billYearFrom: null,
				status: 'void',
			},
			{
				_id: 'pe_e',
				supplierId: 's3',
				billNumberKey: 'K7',
				billDate: '2026-12-01',
				billYearFrom: 'kept',
				status: 'draft',
			},
		] as never);
		expect(await keyPurchaseBillsByYear()).toBe('4 purchase entries keyed by the financial year of the bill date');
		const years = await PurchaseInvoiceModel.find({}, { billYearFrom: 1 }).sort({ _id: 1 }).lean().exec();
		expect(years.map((row) => row['billYearFrom'])).toEqual([
			'2024-04-01',
			'2025-04-01',
			'2026-04-01',
			'2026-04-01',
			'kept',
		]);
		expect(await keyPurchaseBillsByYear()).toBe(
			'every purchase entry already carries the financial year of its bill date',
		);
		await PurchaseInvoiceModel.collection.insertOne({
			_id: 'pe_f',
			supplierId: 's4',
			billNumberKey: 'K6',
			billDate: '2026-12-01',
			status: 'draft',
		} as never);
		expect(await keyPurchaseBillsByYear()).toBe('1 purchase entry keyed by the financial year of the bill date');
	});

	it('swaps the old supplier and bill number key for the one with the year at release', async () => {
		await PurchaseInvoiceModel.collection.dropIndex(BILL_KEY);
		await PurchaseInvoiceModel.collection.createIndex(
			{ supplierId: 1, billNumberKey: 1 },
			{ unique: true, partialFilterExpression: { status: { $in: [...LIVE_PURCHASE_ENTRY_STATUSES] } } },
		);
		const step = databaseIndexesStep(() => [PurchaseInvoiceModel as never]);
		expect((await step.needed()).needed).toBe(true);
		await step.run();
		const names = (await PurchaseInvoiceModel.collection.indexes()).map((index) => index.name);
		expect(names).toContain(BILL_KEY);
		expect(names).not.toContain('supplierId_1_billNumberKey_1');
		expect((await step.check()).ok).toBe(true);
	});
});
