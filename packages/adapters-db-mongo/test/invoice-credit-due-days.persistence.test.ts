import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { fillInvoiceCreditDueDays } from '../src/migrations/invoice-credit-due-days';
import { OrderModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { LedgerEntryModel } from '../src/models/orders-build.model';
import { SupplierModel } from '../src/models/purchasing.model';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0058 run twice, and by two runners at once (Order to Invoice brief, picture 18): each tax invoice of an
 * order on account that has no due day gets it once, from its own row in the business's account or from the
 * business's credit days; an invoice that has one, a cancelled invoice and an invoice of an order not on account are
 * left as they are. On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_it_s11 -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/invoice-credit-due-days.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('release step 0058: due days on invoices on credit (integration, rs0)', () => {
	const scope = runPrefix('m58');
	const id = (name: string) => `${scope}${name}`;
	const order = (name: string, placedWith: string, businessId: string | null) =>
		insertRaw(OrderModel, {
			_id: id(name),
			orderNumber: `${scope}${name}`,
			currency: 'INR',
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			placedWith,
			buyer: businessId ? { kind: 'business', businessId } : { kind: 'person', customerId: null },
		});
	const invoice = (name: string, orderName: string, over: Record<string, unknown> = {}) =>
		insertRaw(TaxInvoiceModel, {
			_id: id(name),
			number: `TI/${scope}/${name}`,
			gstin: `${scope}gstin`,
			orderId: id(orderName),
			date: '2026-12-01',
			status: 'issued',
			...over,
		});
	const creditOf = async (name: string) =>
		((await TaxInvoiceModel.findById(id(name)).lean().exec()) as { credit?: unknown } | null)?.credit ?? null;

	beforeAll(async () => {
		await connectMongo();
		await insertRaw(SupplierModel, { _id: id('biz'), roles: { customer: { creditDays: 45 } } });
		await order('credit', 'onAccount', id('biz'));
		await order('paid', 'manual', id('biz'));
		// Its account row says 31 December: 30 days from the invoice's day, whatever the business's days are today.
		await invoice('with_row', 'credit');
		await insertRaw(LedgerEntryModel, {
			_id: `led_inv_${id('with_row')}`,
			businessId: id('biz'),
			dueOn: '2026-12-31',
		});
		// No account row: the business's credit days of today.
		await invoice('no_row', 'credit', { date: '2026-12-10' });
		await invoice('has_it', 'credit', { credit: { days: 7, dueOn: '2026-12-08' } });
		await invoice('cancelled', 'credit', { status: 'cancelled' });
		await invoice('not_credit', 'paid');
	});
	afterAll(async () => {
		const mine = { _id: { $regex: `^${scope}` } };
		await OrderModel.deleteMany(mine);
		await TaxInvoiceModel.deleteMany(mine);
		await SupplierModel.deleteMany(mine);
		await LedgerEntryModel.deleteMany({ _id: { $regex: `^led_inv_${scope}` } });
		await disconnectMongo();
	});

	it('two runners at once, then a third run: each invoice gets its due day once, and nothing else changes', async () => {
		await Promise.all([fillInvoiceCreditDueDays(), fillInvoiceCreditDueDays()]);
		expect(await creditOf('with_row')).toEqual({ days: 30, dueOn: '2026-12-31' });
		expect(await creditOf('no_row')).toEqual({ days: 45, dueOn: '2027-01-24' });
		expect(await creditOf('has_it')).toEqual({ days: 7, dueOn: '2026-12-08' });
		expect(await creditOf('cancelled')).toBeNull();
		expect(await creditOf('not_credit')).toBeNull();
		// The business's days change afterwards: an invoice that has its due day keeps it.
		await SupplierModel.updateOne(
			{ _id: id('biz') },
			{ $set: { 'roles.customer.creditDays': 5 } },
			{ strict: false },
		);
		await fillInvoiceCreditDueDays();
		expect(await creditOf('no_row')).toEqual({ days: 45, dueOn: '2027-01-24' });
		expect(await creditOf('with_row')).toEqual({ days: 30, dueOn: '2026-12-31' });
	});
});
