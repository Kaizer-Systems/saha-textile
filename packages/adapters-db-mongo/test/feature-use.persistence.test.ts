import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { EmployeeModel, FixedAssetModel } from '../src/models/bank.model';
import { TdsDeductionModel } from '../src/models/cash.model';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { LocationModel } from '../src/models/locations.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { SupplierModel } from '../src/models/purchasing.model';
import { SelfInvoiceModel } from '../src/models/self-invoices.model';
import { MongoFeatureUse } from '../src/repositories/feature-use.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Settings › Features' "In use" counts (accounts brief J3). The test database is shared, so each count is checked as
 * what this run adds on top of what was there before it:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/feature-use.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('what uses each feature switch (integration, rs0)', () => {
	const P = runPrefix('feature_use');
	const id = (name: string) => `${P}${name}`;
	const today = '2098-11-30';
	const use = new MongoFeatureUse();
	const models = [
		LocationModel,
		SupplierModel,
		PaymentModel,
		SelfInvoiceModel,
		FixedAssetModel,
		EmployeeModel,
		TdsDeductionModel,
		TaxInvoiceModel,
	];
	let before: Awaited<ReturnType<MongoFeatureUse['counts']>>;

	beforeAll(async () => {
		await connectMongo();
		before = await use.counts(today);
		// Locations: two active (one a store), one switched off.
		await insertRaw(LocationModel, { _id: id('loc_1'), shortCode: id('L1'), active: true, store: false });
		await insertRaw(LocationModel, { _id: id('loc_2'), shortCode: id('L2'), active: true, store: true });
		await insertRaw(LocationModel, { _id: id('loc_3'), shortCode: id('L3'), active: false, store: true });
		// Businesses that buy from us; a supplier only, and one saved before roles.
		await insertRaw(SupplierModel, { _id: id('biz_1'), roles: { supplier: false, customer: { creditDays: 30 } } });
		await insertRaw(SupplierModel, { _id: id('biz_2'), roles: { supplier: true, customer: null } });
		await insertRaw(SupplierModel, { _id: id('biz_3') });
		// PayPal payments that came in (one later refunded), one that failed; COD still to come in, and one received.
		const pay = (name: string, row: Record<string, unknown>) => insertRaw(PaymentModel, { _id: id(name), ...row });
		await pay('pp_1', { gateway: { id: 'paypal' }, state: 'received' });
		await pay('pp_2', { gateway: { id: 'paypal' }, state: 'refunded' });
		await pay('pp_3', { gateway: { id: 'paypal' }, state: 'failed' });
		await pay('cod_1', { method: 'cashOnDelivery', state: 'pending' });
		await pay('cod_2', { method: 'cashOnDelivery', state: 'received' });
		// Self-invoices: issued, draft, cancelled.
		await insertRaw(SelfInvoiceModel, { _id: id('si_1'), status: 'issued' });
		await insertRaw(SelfInvoiceModel, { _id: id('si_2'), status: 'draft' });
		await insertRaw(SelfInvoiceModel, { _id: id('si_3'), status: 'cancelled' });
		// Assets in use and disposed of; staff still here, leaving later, and gone.
		await insertRaw(FixedAssetModel, { _id: id('fa_1'), tag: id('FA1'), status: 'active' });
		await insertRaw(FixedAssetModel, { _id: id('fa_2'), tag: id('FA2'), status: 'disposed' });
		await insertRaw(EmployeeModel, { _id: id('emp_1'), leftOn: null });
		await insertRaw(EmployeeModel, { _id: id('emp_2'), leftOn: '2098-12-31' });
		await insertRaw(EmployeeModel, { _id: id('emp_3'), leftOn: '2098-11-01' });
		// TDS deducted (one reversed) and tax invoices (one cancelled): the rows added after the picture (2 Dec).
		await insertRaw(TdsDeductionModel, {
			_id: id('tds_1'),
			source: { type: 'supplierPayment', id: id('pay_1') },
			reversed: false,
		});
		await insertRaw(TdsDeductionModel, { _id: id('tds_2'), source: { type: 'supplierPayment', id: id('pay_2') } });
		await insertRaw(TdsDeductionModel, {
			_id: id('tds_3'),
			source: { type: 'supplierPayment', id: id('pay_3') },
			reversed: true,
		});
		await insertRaw(TaxInvoiceModel, { _id: id('ti_1'), number: id('TI1'), status: 'issued' });
		await insertRaw(TaxInvoiceModel, { _id: id('ti_2'), number: id('TI2'), status: 'cancelled' });
	});
	afterAll(async () => {
		await Promise.all(
			models.map((m) => (m as typeof LocationModel).deleteMany({ _id: { $regex: `^${P}` } }).exec()),
		);
		await disconnectMongo();
	});

	it('counts what uses each switch, leaving out what is switched off, refunded to nothing or gone', async () => {
		const after = await use.counts(today);
		const added = (key: keyof typeof after) => (after[key] ?? 0) - (before[key] ?? 0);
		expect([
			added('stores'),
			added('business_accounts'),
			added('paypal'),
			added('cash_on_delivery'),
			added('reverse_charge'),
			added('fixed_assets'),
			added('payroll'),
			added('tds'),
			added('tax_invoices'),
		]).toEqual([1, 1, 2, 1, 1, 1, 2, 2, 1]);
		// Two more active locations means more than one, so the switch is in use.
		expect(after.locations).toBeGreaterThan(1);
	});
});
