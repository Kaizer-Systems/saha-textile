import type { Order } from '@saha-textile/contracts';
import { buildSalesRows, customerMapTally, type InsightRowContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	AnalyticsDailyAggregateModel,
	AuthIdentityModel,
	CustomerModel,
	OrderModel,
	PasswordCredentialModel,
} from '../src/models/index';
import { MongoInsightsRepository } from '../src/repositories/insights.repository';

import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * The customer map's facts against a real replica set: orders placed by where they were delivered,
 * each order's language and GSTIN, and how each customer signs in. Rows are dated May 2033 and every id
 * carries the prefix, so suites sharing the database never meet them.
 *   node scripts/secrets/test-login.mjs run saha_textile_custmap_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/insights-customer-map.persistence.test.ts
 */
const P = 'inscmap_';
const MAY = { from: '2033-05-01', to: '2033-05-31' };
const raw = (filter: object) => filter as never;

const address = (city: string, state: string, code: string | null, country: string) => ({
	name: 'Test Buyer',
	line1: '1 Test Road',
	city,
	state,
	subdivisionCode: code,
	postalCode: '700001',
	countryCode: country,
});
const KOLKATA = address('Kolkata', 'West Bengal', 'IN-WB', 'IN');

interface Placed {
	id: string;
	day: string;
	first: boolean;
	locale: string;
	channel?: 'shop' | 'admin';
	buyer: Record<string, unknown>;
	userId?: string | null;
	billing?: ReturnType<typeof address>;
	delivery: ReturnType<typeof address>;
}

/** An order as the summaries see it: rows from core's `buildSalesRows`, the order record for its language and GSTIN. */
function order(placed: Placed): Order {
	return {
		id: `${P}${placed.id}`,
		orderNumber: `CMAP-${placed.id}`,
		userId: placed.userId ?? null,
		currency: 'INR',
		locale: placed.locale,
		channel: placed.channel ?? 'shop',
		coupons: [],
		lines: [
			{
				lineId: 'l1',
				productId: `${P}p1`,
				variationId: null,
				title: { en: 'Red Katan' },
				sku: 'K1',
				quantity: 1,
				unitPriceINR: 5000,
				unitPricePaid: 5000,
				lineTotalINR: 5000,
				lineTotalPaid: 5000,
				couponINR: 0,
				categoryIds: [`${P}katan`],
				mainCategoryId: `${P}katan`,
				role: 'product',
			},
		],
		buyer: { kind: 'person', customerId: null, businessId: null, name: 'Test Buyer', gstin: null, ...placed.buyer },
		addresses: {
			billing: placed.billing ?? placed.delivery,
			delivery: placed.delivery,
			billingSameAsDelivery: !placed.billing,
		},
	} as unknown as Order;
}

const ctx = (placed: Placed): InsightRowContext => ({
	placedAt: new Date(`${placed.day}T06:00:00Z`),
	firstOrder: placed.first,
	categoryPath: (id) => [id],
	kindLevel: 1,
	product: () => ({ soldBy: 'piece', categoryIds: [`${P}katan`], terms: {} }),
	variantTerms: () => ({}),
	attributeRoles: { fabric: null, colour: null, occasion: null },
	supplierOf: () => null,
	averageCost: () => null,
	payment: { method: 'gateway', feesINR: 0 },
	invoiced: () => null,
	taxSetup: { registrationAt: () => null, shipping: null },
	hsnOf: () => null,
	gstRates: [],
});

const PLACED: Placed[] = [
	// Two orders to Kolkata in বাংলা, one with a GSTIN; linked to Google.
	{ id: 'wb1', day: '2033-05-02', first: true, locale: 'bn', buyer: { customerId: `${P}c-wb` }, delivery: KOLKATA },
	{
		id: 'wb2',
		day: '2033-05-09',
		first: false,
		locale: 'bn',
		buyer: { customerId: `${P}c-wb`, kind: 'business', gstin: '19ABCDE1234F1Z5' },
		delivery: KOLKATA,
	},
	// Abroad: billed to an Indian address for GST, delivered to London.
	{
		id: 'gb1',
		day: '2033-05-04',
		first: true,
		locale: 'en',
		buyer: { customerId: `${P}c-gb`, kind: 'business', gstin: '19ABCDE1234F1Z5' },
		userId: `${P}c-gb`,
		billing: KOLKATA,
		delivery: address('London', 'England', null, 'GB'),
	},
	// Staff placed it for a business with no shop account.
	{
		id: 'mh1',
		day: '2033-05-05',
		first: true,
		locale: 'en',
		channel: 'admin',
		buyer: { kind: 'business', businessId: `${P}b1` },
		delivery: address('Mumbai', 'Maharashtra', 'IN-MH', 'IN'),
	},
	// A returning customer who signs in with a code by email.
	{
		id: 'hw1',
		day: '2033-05-06',
		first: false,
		locale: 'en',
		buyer: { customerId: `${P}c-mail` },
		delivery: address('Howrah', 'West Bengal', 'IN-WB', 'IN'),
	},
	// No customer at all, and a day outside May: neither is read.
	{ id: 'anon', day: '2033-05-07', first: true, locale: 'en', buyer: {}, delivery: KOLKATA },
	{
		id: 'june',
		day: '2033-06-02',
		first: true,
		locale: 'en',
		buyer: { customerId: `${P}c-june` },
		delivery: KOLKATA,
	},
];

async function wipe(): Promise<void> {
	const prefixed = raw({ _id: { $regex: `^${P}` } });
	await Promise.all([
		OrderModel.collection.deleteMany(prefixed),
		CustomerModel.collection.deleteMany(prefixed),
		AuthIdentityModel.collection.deleteMany(raw({ subjectId: { $regex: `^${P}` } })),
		PasswordCredentialModel.collection.deleteMany(raw({ subjectId: { $regex: `^${P}` } })),
		AnalyticsDailyAggregateModel.collection.deleteMany(raw({ 'dims.orderId': { $regex: `^${P}` } })),
	]);
}

async function seed(): Promise<void> {
	for (const placed of PLACED) {
		const built = order(placed);
		// Never paid, so another suite's refresh writes no rows for these records.
		await insertRaw(OrderModel, {
			_id: built.id,
			orderNumber: built.orderNumber,
			status: 'awaiting_payment',
			locale: built.locale,
			channel: built.channel,
			buyer: built.buyer,
			addresses: built.addresses,
			createdAt: new Date(`${placed.day}T06:00:00Z`),
			updatedAt: new Date('2020-01-01T00:00:00Z'),
		});
		for (const row of buildSalesRows(built, ctx(placed)))
			await insertRaw(AnalyticsDailyAggregateModel, {
				_id: `${row.date}:sales:${row.key}`,
				grain: 'sales',
				date: row.date,
				key: row.key,
				dims: row.dims,
				metrics: row.metrics,
				updatedAt: new Date(),
				expiresAt: null,
			});
	}
	for (const [id, locale] of [
		['c-wb', 'en'],
		['c-gb', 'en'],
		['c-mail', 'bn'],
	] as const)
		await insertRaw(CustomerModel, {
			_id: `${P}${id}`,
			email: null,
			phone: null,
			status: 'active',
			preferredLocale: locale,
		});
	await insertRaw(AuthIdentityModel, {
		_id: `${P}id-google`,
		subjectType: 'customer',
		subjectId: `${P}c-wb`,
		provider: 'google',
		providerSubject: `${P}google-sub`,
		email: null,
		linkedAt: new Date('2033-01-01T00:00:00Z'),
	});
	// The same id on a staff record must not count for the customer.
	await insertRaw(AuthIdentityModel, {
		_id: `${P}id-staff`,
		subjectType: 'admin_user',
		subjectId: `${P}c-mail`,
		provider: 'google',
		providerSubject: `${P}staff-sub`,
		email: null,
		linkedAt: new Date('2033-01-01T00:00:00Z'),
	});
	await insertRaw(PasswordCredentialModel, {
		_id: `pcred_customer_${P}c-gb`,
		subjectType: 'customer',
		subjectId: `${P}c-gb`,
		passwordHash: 'not-a-real-hash',
	});
}

describe.skipIf(!hasMongoEnv())('the customer map’s facts (integration, rs0)', () => {
	const repo = new MongoInsightsRepository();
	const mine = async (filters: Record<string, unknown> = {}, limit = 1000) =>
		(await repo.customerMapFacts({ range: MAY, filters }, limit)).filter((facts) => facts.customerId.includes(P));

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		await seed();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('reads each customer’s orders, delivery places, languages, GSTINs and ways of signing in', async () => {
		const facts = await mine();
		expect(facts.map((item) => item.customerId)).toEqual([`business:${P}b1`, `${P}c-gb`, `${P}c-mail`, `${P}c-wb`]);
		const [business, abroad, mail, bengal] = facts;
		expect(bengal).toEqual({
			customerId: `${P}c-wb`,
			orders: [
				{
					orderId: `${P}wb1`,
					day: '2033-05-02',
					sales: 5000,
					country: 'IN',
					state: 'WB',
					city: 'Kolkata',
					returning: false,
					shop: true,
					locale: 'bn',
					gstin: false,
				},
				expect.objectContaining({ orderId: `${P}wb2`, returning: true, gstin: true }),
			],
			account: true,
			providers: ['google'],
			password: false,
			preferredLocale: 'en',
		});
		expect(abroad).toMatchObject({ account: true, providers: [], password: true });
		expect(abroad?.orders).toEqual([
			expect.objectContaining({ country: 'GB', state: 'ENGLAND', city: 'London', gstin: true, locale: 'en' }),
		]);
		expect(mail).toMatchObject({ account: true, providers: [], password: false, preferredLocale: 'bn' });
		expect(mail?.orders[0]?.returning).toBe(true);
		expect(business).toMatchObject({ account: false, providers: [], password: false, preferredLocale: null });
		expect(business?.orders[0]).toMatchObject({ shop: false, state: 'MH' });
	});

	it('places the buyer billed in India but delivered to London abroad, on the map', async () => {
		const tally = customerMapTally(await mine());
		expect(tally.states.map((place) => [place.key, place.customers])).toEqual([
			['WB', 2],
			['MH', 1],
		]);
		expect(tally.abroad).toMatchObject({ key: 'abroad', customers: 1, business: 1 });
		expect(tally.countries).toEqual([{ country: 'GB', customers: 1 }]);
		const bengal = tally.states[0];
		expect(bengal?.signIns).toEqual([
			{ method: 'google', customers: 1 },
			{ method: 'email_code', customers: 1 },
		]);
		expect(bengal?.languages).toEqual([
			{ code: 'bn', customers: 1 },
			{ code: 'en', customers: 1 },
		]);
	});

	it('follows the filter bar and stops at the limit', async () => {
		expect((await mine({ market: 'abroad' })).map((item) => item.customerId)).toEqual([`${P}c-gb`]);
		expect(await repo.customerMapFacts({ range: MAY, filters: { state: `${P}none` } }, 10)).toEqual([]);
		expect(await repo.customerMapFacts({ range: MAY, filters: {} }, 1)).toHaveLength(1);
	});
});
