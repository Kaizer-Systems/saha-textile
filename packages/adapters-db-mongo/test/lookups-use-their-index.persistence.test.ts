import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { reconcileIndexes } from '../src/migrations/reconcile-indexes';
import { CHECKOUT_ORDER_KEY, IS_TEXT, JournalVoucherModel } from '../src/models/index';
import { allModels } from '../src/release/database-steps';
import { MongoAdminUserRepository, MongoStaffIdReservationRepository } from '../src/repositories/admin-user.repository';
import { MongoAdminUserAuthRepository, MongoCustomerAuthRepository } from '../src/repositories/auth.repository';
import { MongoCustomerRepository } from '../src/repositories/customer.repository';
import { MongoMessageOutboxRepository } from '../src/repositories/governance.repository';
import { MongoGeneralLedgerRepository, MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import { MongoMarketingConsentRepository } from '../src/repositories/marketing-consent.repository';
import { MongoMediaAssetRepository } from '../src/repositories/media.repository';
import {
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentRequestRepository,
} from '../src/repositories/orders-build.repository';
import {
	MongoAdjustmentRequestRepository,
	MongoOpeningStockRepository,
	MongoSupplierRepository,
} from '../src/repositories/purchasing.repository';
import { MongoSettlementRepository } from '../src/repositories/settlement.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * A lookup by a key reads the row of that key, not the whole collection. MongoDB uses a partial index only for a query
 * it can tell lies within the index's filter (`IS_TEXT`), so each lookup is sent by its repository here and MongoDB is
 * asked how it would answer it, on the indexes the release step builds.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/lookups-use-their-index.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_lookups`;

type Filter = Record<string, unknown>;
const ALL = allModels();
const ROWS = 30;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('lookups by a key (integration, rs0)', () => {
	const collection = (name: string) => mongoose.connection.collection(name);
	/**
	 * How many rows MongoDB read to answer, none of which is the one asked for. A plan without a collection scan isn't
	 * enough: "not deleted" is answered from the index on the status, by reading every customer.
	 */
	const readFor = async (name: string, filter: Filter): Promise<number> => {
		const { executionStats } = await collection(name).find(filter).explain('executionStats');
		return executionStats.totalDocsExamined;
	};
	/** Rows with a text of their own in every field an index is keyed by, and a status a live row has. */
	const fill = async (model: (typeof ALL)[number]) => {
		const fields = [...new Set(model.schema.indexes().flatMap(([key]) => Object.keys(key)))].sort();
		const rows = Array.from({ length: ROWS }, (_, at) => {
			const row: Filter = {};
			for (const field of fields) {
				const path = field.split('.');
				const last = path.pop() as string;
				let place: Filter | null = row;
				for (const part of path) {
					const inside: unknown = place === null ? null : (place[part] ??= {});
					place = typeof inside === 'object' ? (inside as Filter | null) : null;
				}
				if (place) place[last] = `row-${at}`;
			}
			return { ...row, status: 'active' };
		});
		await model.collection.insertMany(rows as never);
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		// A database made before: its voucher key still filters by the type.
		await JournalVoucherModel.createCollection();
		await JournalVoucherModel.collection.createIndex(
			{ idempotencyKey: 1 },
			{ unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
		);
		await reconcileIndexes(ALL);
		await collection(CHECKOUT_ORDER_KEY.collection).createIndex(CHECKOUT_ORDER_KEY.key, {
			name: CHECKOUT_ORDER_KEY.name,
			unique: true,
			partialFilterExpression: CHECKOUT_ORDER_KEY.partialFilterExpression,
		});
		for (const model of ALL) await fill(model);
	}, 240_000);
	afterAll(async () => {
		mongoose.set('debug', false);
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('the release step builds the older index again, over the same rows', async () => {
		const [built] = (await JournalVoucherModel.collection.indexes()).filter(
			(index) => index.name === 'idempotencyKey_1',
		);
		expect(built).toMatchObject({ unique: true, partialFilterExpression: { idempotencyKey: IS_TEXT } });
		const rows = collection('kinds');
		await rows.insertMany(['k', '', null, 5, new Date(), { a: 'k' }, ['k']].map((value) => ({ value })));
		await rows.insertOne({ other: 'k' });
		const ids = async (filter: Filter) => (await rows.find(filter).toArray()).map((row) => String(row._id));
		expect(await ids({ value: IS_TEXT })).toEqual(await ids({ value: { $type: 'string' } }));
		expect(await ids({ value: IS_TEXT })).toHaveLength(3);
	});

	it('every index over the rows with a text serves a plain lookup by its key', async () => {
		const scans: string[] = [];
		let asked = 0;
		for (const model of ALL)
			for (const [key, options] of model.schema.indexes()) {
				const partial = (options.partialFilterExpression ?? {}) as Filter;
				if (!Object.values(partial).includes(IS_TEXT)) continue;
				asked += 1;
				const filter = { ...partial, ...Object.fromEntries(Object.keys(key).map((field) => [field, 'x'])) };
				const read = await readFor(model.collection.collectionName, filter);
				if (read > 0) scans.push(`${model.modelName} ${JSON.stringify(key)}: ${read}`);
			}
		expect(scans).toEqual([]);
		expect(asked).toBeGreaterThan(30);
	});

	it('the lookups the repositories send read no row but the one asked for', async () => {
		const sent: { name: string; filter: Filter }[] = [];
		mongoose.set('debug', (name: string, method: string, first: Filter | Filter[]) => {
			const filter = Array.isArray(first) ? (first[0]?.['$match'] as Filter) : first;
			sent.push({ name: `${name}.${method}`, filter });
		});
		const orders = new MongoAdminOrderRepository();
		const customers = new MongoCustomerRepository();
		const staff = new MongoAdminUserRepository();
		const consents = new MongoMarketingConsentRepository();
		const outbox = new MongoMessageOutboxRepository();
		const media = new MongoMediaAssetRepository();
		const ledger = new MongoGeneralLedgerRepository();
		const lookups: Record<string, () => Promise<unknown>> = {
			'order by number': () => orders.findByNumber('ST-1'),
			'order by request key': () => orders.findByIdempotencyKey('k'),
			'order by checkout': () => orders.findByCheckoutKey('k'),
			'payment by gateway reference': () =>
				new MongoOrderPaymentRepository().findByGatewayReference('ccavenue', 'r'),
			'payments of a receipt': () => new MongoOrderPaymentRepository().listByReceiptNumber('R-1'),
			'payment request': () => new MongoPaymentRequestRepository().findByGatewayRequestId('ccavenue', 'r'),
			'customer by email': () => customers.findByEmail('a@b.in'),
			'customer credential': () => customers.findCredentialByEmail('a@b.in'),
			'customer by mobile': () => customers.findByPhone('+919800000000'),
			'customer by mobile, as read and as typed': () => customers.findByPhone('+447700900123', '+4407700900123'),
			'customer signing in': () => new MongoCustomerAuthRepository().findAuthStateByIdentifier('a@b.in'),
			'customer signing in by mobile': () =>
				new MongoCustomerAuthRepository().findAuthStateByIdentifier('+919800000000'),
			'customer signing in by mobile, as read and as typed': () =>
				new MongoCustomerAuthRepository().findAuthStateByIdentifier('+447700900123', '+4407700900123'),
			'customer signing in elsewhere': () => new MongoCustomerAuthRepository().findAuthStateByEmail('a@b.in'),
			'staff by email': () => staff.findByEmail('a@b.in'),
			'staff by username': () => staff.findByUsername('asha'),
			'staff signing in': () => new MongoAdminUserAuthRepository().findAuthStateByIdentifier('asha'),
			'sign-in name taken': () => new MongoStaffIdReservationRepository().signInNameTaken('asha'),
			'consent of a customer': () => consents.findByCustomer('c'),
			'consent of a guest': () => consents.findByGuestEmail('a@b.in'),
			'message by key': () => outbox.findByIdempotencyKey('k'),
			'what became of messages': () => outbox.statusesOf(['k', 'l']),
			'delivery report': () =>
				outbox.recordDelivery({ providerMessageId: 'm', outcome: 'delivered', channel: 'sms' } as never),
			'voucher by key': () => ledger.findVoucherByKey('k'),
			'versions of a voucher': () => ledger.versionsOf('v'),
			'tax invoice of a parcel': () => new MongoTaxInvoiceRepository().findByShipment('s'),
			'tax invoices of several parcels': () => new MongoTaxInvoiceRepository().findByShipments(['s', 't']),
			'supplier by GSTIN': () => new MongoSupplierRepository().findByGstin('g'),
			'stock adjustment': () => new MongoAdjustmentRequestRepository().findByRequestKey('k'),
			'opening stock': () => new MongoOpeningStockRepository().findByRequestKey('k'),
			'photos of a file': () => media.findBySha256(['h']),
			'cuts of a photo': () => media.findCutsOf('p'),
			'cuts made before': () => media.findCutsMadeBefore(new Date()),
			'payouts holding': () => new MongoSettlementRepository().payoutsHolding(['h']),
		};
		const scans: string[] = [];
		for (const [what, send] of Object.entries(lookups)) {
			sent.length = 0;
			await send();
			const asked = [...sent];
			expect(asked.length, what).toBeGreaterThan(0);
			for (const { name, filter } of asked) {
				const read = await readFor(name.split('.')[0] as string, filter);
				if (read > 0) scans.push(`${what}: ${name} ${read}`);
			}
		}
		expect(scans).toEqual([]);
	});
});
