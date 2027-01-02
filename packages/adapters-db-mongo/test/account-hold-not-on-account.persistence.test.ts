import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { chargeOnAccountOrdersFromInvoices } from '../src/migrations/account-hold-catch-up';
import { takeBackChargesOfOrdersNotOnAccount } from '../src/migrations/account-hold-not-on-account';
import { OrderModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { LedgerEntryModel } from '../src/models/orders-build.model';
import { SupplierModel } from '../src/models/purchasing.model';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0045 charges a business's account from the tax invoices of its orders ON ACCOUNT, and of no other
 * order; release step 0063 takes back a charge 0045 once put on an order that is not on account. Money truth table,
 * on a test database with one business and its invoiced orders:
 *
 *   order      placed with   invoice   rows step 0045 adds                              business owes afterwards
 *   credit     onAccount     1,000     hold let go −1,000, invoice +1,000 (due 31 Dec)  1,000 (was 1,000 held)
 *   paid       manual          500     none                                              nothing more
 *
 *   a charge found on the account          rows step 0063 adds                         the account afterwards
 *   +500 for the paid order's invoice      reversal −500, naming that charge             back to 1,000
 *   +1,000 for the order on account        none                                          unchanged
 *   +200 already turned round by a person  none                                          unchanged
 *   +70 whose invoice cannot be read       none (named for a person)                     unchanged
 *
 * Each step twice, and by two runners at once: the same rows, once. On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s16_it -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/account-hold-not-on-account.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())(
	'release steps 0045 and 0063: only orders on account are charged (integration, rs0)',
	() => {
		const scope = runPrefix('m45');
		const id = (name: string) => `${scope}${name}`;
		const at = '2026-12-01T06:00:00.000Z';
		const now = () => new Date('2026-12-24T06:00:00.000Z');
		const order = (name: string, placedWith: string) =>
			insertRaw(OrderModel, {
				_id: id(name),
				orderNumber: `${scope}${name}`,
				currency: 'INR',
				lines: [],
				subtotalINR: 0,
				subtotalPaid: 0,
				totalINR: 0,
				totalPaid: 0,
				status: 'placed',
				placedWith,
				buyer: { kind: 'business', businessId: id('biz') },
			});
		const invoice = (name: string, orderName: string, totalINR: number) =>
			insertRaw(TaxInvoiceModel, {
				_id: id(name),
				number: `TI/${scope}/${name}`,
				gstin: `${scope}gstin`,
				orderId: id(orderName),
				date: '2026-12-01',
				status: 'issued',
				totalINR,
				lines: [],
				createdAt: at,
			});
		/** The business's account rows, oldest id first: `[id without the scope, kind, amount, due day]`. */
		const rows = async () =>
			(
				await LedgerEntryModel.find({ businessId: id('biz') })
					.sort({ _id: 1 })
					.lean<{ _id: string; kind: string; amountINR: number; dueOn: string | null }[]>()
					.exec()
			).map((row) => [row._id.replace(scope, ''), row.kind, row.amountINR, row.dueOn]);
		const owed = async () => (await rows()).reduce((sum, row) => sum + Number(row[2]), 0);

		beforeAll(async () => {
			await connectMongo();
			await insertRaw(SupplierModel, { _id: id('biz'), roles: { customer: { creditDays: 30 } } });
			await order('credit', 'onAccount');
			await order('paid', 'manual');
			// The order on account holds its 1,000 against the credit limit from the day it was placed.
			await insertRaw(LedgerEntryModel, {
				_id: id('hold'),
				businessId: id('biz'),
				side: 'receivable',
				kind: 'orderOnAccount',
				amountINR: 1000,
				documentType: 'order',
				documentId: id('credit'),
				documentNumber: `${scope}credit`,
				dueOn: null,
				note: null,
				reversalOf: null,
				agreement: null,
				at,
				by: 'staff_1',
			});
			await invoice('inv_credit', 'credit', 1000);
			await invoice('inv_paid', 'paid', 500);
		});
		afterAll(async () => {
			await OrderModel.deleteMany({ _id: { $regex: `^${scope}` } });
			await TaxInvoiceModel.deleteMany({ _id: { $regex: `^${scope}` } });
			await SupplierModel.deleteMany({ _id: { $regex: `^${scope}` } });
			await LedgerEntryModel.deleteMany({ businessId: id('biz') });
			await disconnectMongo();
		});

		it('two runners at once, then a third run: the order on account is charged once, the paid order never', async () => {
			await Promise.all([chargeOnAccountOrdersFromInvoices(now), chargeOnAccountOrdersFromInvoices(now)]);
			await chargeOnAccountOrdersFromInvoices(now);
			expect(await rows()).toEqual([
				['led_hold_inv_credit', 'orderHoldRelease', -1000, null],
				['led_inv_inv_credit', 'invoice', 1000, '2026-12-31'],
				['hold', 'orderOnAccount', 1000, null],
			]);
			// What the business owes on account: the invoice of its order on account, and nothing for the order it paid.
			expect(await owed()).toBe(1000);
		});

		it('step 0063, two runners at once, then a third run: a charge for an order not on account is taken back once', async () => {
			/** A charge as step 0045 wrote it while it walked every order. */
			const charge = (invoiceName: string, amountINR: number) =>
				insertRaw(LedgerEntryModel, {
					_id: `led_inv_${id(invoiceName)}`,
					businessId: id('biz'),
					side: 'receivable',
					kind: 'invoice',
					amountINR,
					documentType: 'taxInvoice',
					documentId: id(invoiceName),
					documentNumber: `TI/${scope}/${invoiceName}`,
					dueOn: '2026-12-31',
					note: `Order ${scope}paid`,
					reversalOf: null,
					agreement: null,
					at: now().toISOString(),
					by: 'system',
				});
			await charge('inv_paid', 500);
			// A second paid order whose charge a person has already turned round, and a charge whose invoice is gone.
			await order('paid_2', 'keepOpen');
			await invoice('inv_paid_2', 'paid_2', 200);
			await charge('inv_paid_2', 200);
			await insertRaw(LedgerEntryModel, {
				_id: id('by_hand'),
				businessId: id('biz'),
				side: 'receivable',
				kind: 'reversal',
				amountINR: -200,
				documentType: 'journal',
				documentId: id('jv'),
				documentNumber: null,
				dueOn: null,
				note: 'Charged by mistake',
				reversalOf: `led_inv_${id('inv_paid_2')}`,
				agreement: null,
				at,
				by: 'staff_1',
			});
			await charge('inv_gone', 70);
			expect(await owed()).toBe(1570);

			const said = await Promise.all([
				takeBackChargesOfOrdersNotOnAccount(now),
				takeBackChargesOfOrdersNotOnAccount(now),
			]);
			// Between them the two runners took the one charge back once; both name the charge that cannot be read.
			expect(said.filter((line) => line.includes('took back 1 invoice charge (₹500.00 in all)'))).toHaveLength(1);
			expect(said.every((line) => line.startsWith('FOR THE ACCOUNTANT: '))).toBe(true);
			expect(said.every((line) => line.includes(`TI/${scope}/inv_gone`))).toBe(true);
			const third = await takeBackChargesOfOrdersNotOnAccount(now);
			expect(third).toContain('no business is charged an invoice of an order that is not on account');
			// A runner that looked a moment before the other wrote: the row is there when it writes, so it adds none.
			const exists = LedgerEntryModel.exists.bind(LedgerEntryModel);
			const looks = vi
				.spyOn(LedgerEntryModel, 'exists')
				.mockImplementation(((row: { reversalOf: string }) =>
					row.reversalOf === `led_inv_${id('inv_paid')}` ? { exec: async () => null } : exists(row)) as never);
			const late = await takeBackChargesOfOrdersNotOnAccount(now);
			looks.mockRestore();
			expect(late).toContain('no business is charged an invoice of an order that is not on account');

			const undo = await LedgerEntryModel.findById(`led_undo_inv_${id('inv_paid')}`)
				.lean<Record<string, unknown>>()
				.exec();
			expect(undo).toMatchObject({
				businessId: id('biz'),
				side: 'receivable',
				kind: 'reversal',
				amountINR: -500,
				documentType: 'taxInvoice',
				documentId: id('inv_paid'),
				documentNumber: `TI/${scope}/inv_paid`,
				dueOn: null,
				reversalOf: `led_inv_${id('inv_paid')}`,
				note: `Order ${scope}paid is not on account: this invoice's charge is taken back`,
				at: now().toISOString(),
				by: 'system',
			});
			// Only appended: the charge itself stands as written, the order on account keeps its rows, and no other
			// reversing row was made (the charge turned round by hand, the unreadable one).
			expect((await rows()).filter((row) => String(row[0]).startsWith('led_'))).toEqual([
				['led_hold_inv_credit', 'orderHoldRelease', -1000, null],
				['led_inv_inv_credit', 'invoice', 1000, '2026-12-31'],
				['led_inv_inv_gone', 'invoice', 70, '2026-12-31'],
				['led_inv_inv_paid', 'invoice', 500, '2026-12-31'],
				['led_inv_inv_paid_2', 'invoice', 200, '2026-12-31'],
				['led_undo_inv_inv_paid', 'reversal', -500, null],
			]);
			// 1,000 for the order on account, and the 70 left for a person.
			expect(await owed()).toBe(1070);
		});
	},
);
