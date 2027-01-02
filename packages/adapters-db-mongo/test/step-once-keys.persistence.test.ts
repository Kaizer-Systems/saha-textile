import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepChallansAndImportsOnce } from '../src/migrations/accounts-once-keys';
import { keepOneOrderPerCheckout } from '../src/migrations/checkout-order-key';
import { keepOneLoginPerEmployee } from '../src/migrations/employee-login-key';
import { keepOneOpenDisputePerPayment } from '../src/migrations/open-dispute-key';
import { keepOrderChildNumbersOnce } from '../src/migrations/order-child-number-keys';
import { BooksImportModel, EmployeeModel } from '../src/models/bank.model';
import { TdsChallanModel } from '../src/models/cash.model';
import {
	CHECKOUT_ORDER_KEY,
	EMPLOYEE_LOGIN_KEY,
	INVOICED_LINE_KEY,
	OPEN_DISPUTE_KEY,
	ORDER_PARCEL_NUMBER_KEY,
	ORDER_REQUEST_NUMBER_KEY,
	TDS_CHALLAN_KEY,
} from '../src/models/guarded-indexes';
import { AuditLogModel, OrderModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { PaymentRequestModel, ShipmentModel } from '../src/models/orders-build.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { describeInvoicedTwice, invoicedLineKeyStep, linesInvoicedTwice } from '../src/release/invoiced-line-key';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, dropOwnDatabase, everything, ownDatabase, put, stored } from './own-database';

/**
 * Release steps 0054, 0056, 0069, 0076 and 0156, and the release's "One tax invoice per order line": each builds a unique key
 * by name, or, where rows already break it, names them for a person and lets the key wait. Each is run on a new
 * database, twice, on rows that break the key, beside a copy that saves a repeat while the key is built, and against a
 * server that refuses.
 */
type Rows = {
	indexes: () => Promise<Array<{ name?: string }>>;
	createIndex: (...args: never[]) => Promise<string>;
};
const names = async (model: { collection: Rows }) => (await model.collection.indexes()).map((index) => index.name);

/** Saves a row at the moment the key is being built, as the release before still serving may. */
function repeatWhileBuilding(model: { collection: Rows }, save: () => Promise<void>): void {
	const build = model.collection.createIndex.bind(model.collection);
	vi.spyOn(model.collection, 'createIndex').mockImplementationOnce(async (...args) => {
		await save();
		return build(...args);
	});
}
/** A server that refuses with an error of its own: the step must stop, not go on as if there were nothing. */
function refuses(model: { collection: Rows }, method: keyof Rows): void {
	vi.spyOn(model.collection, method).mockRejectedValueOnce(Object.assign(new Error('not authorized'), { code: 13 }));
}

describe.skipIf(!hasMongoEnv())('keys that keep a record once (integration, rs0)', () => {
	ownDatabase('once_keys');
	afterEach(async () => {
		vi.restoreAllMocks();
		await dropOwnDatabase();
	});

	describe('step 0056: TDS challans and books imports', () => {
		const challan = (id: string, over: Doc = {}) =>
			put(TdsChallanModel, {
				_id: id,
				month: '2026-11',
				code: '1027',
				cin: 'HDFC 0001/22',
				undone: null,
				...over,
			});
		const noImports = 'books imports: no opening balances stand twice';

		it('builds the key on a new database, and finds it there the second time', async () => {
			expect(await keepChallansAndImportsOnce()).toBe(`TDS challans: the key was built; ${noImports}`);
			expect(await names(TdsChallanModel)).toContain(TDS_CHALLAN_KEY.name);
			expect(await keepChallansAndImportsOnce()).toBe(`TDS challans: the key is in place; ${noImports}`);
		});

		it('fills the CIN key of each older challan from its own CIN, letters and digits in capitals', async () => {
			await challan('c1', { cin: 'hdfc 0001/22' });
			expect(await keepChallansAndImportsOnce()).toContain(
				'TDS challans: 1 challan took the CIN key; the key was built',
			);
			await challan('c2', { cin: 'sbi-77' });
			await challan('c3', { cin: undefined, undone: { at: 'x' } });
			// One that has its key keeps it.
			await challan('c4', { cin: 'other', cinKey: 'AS SAVED' });
			expect(await keepChallansAndImportsOnce()).toContain(
				'TDS challans: 2 challans took the CIN key; the key is in place',
			);
			expect((await allStored(TdsChallanModel)).map((row) => [row._id, row.cinKey])).toEqual([
				['c1', 'HDFC000122'],
				['c2', 'SBI77'],
				['c3', ''],
				['c4', 'AS SAVED'],
			]);
		});

		it('names a challan recorded twice, and lets the key wait', async () => {
			await challan('c1');
			await challan('c2', { cin: 'hdfc-000122' });
			// The same CIN in another month, and one undone, break nothing.
			await challan('c3', { month: '2026-10' });
			await challan('c4', { undone: { at: 'x' } });
			expect(await keepChallansAndImportsOnce()).toBe(
				'FOR A PERSON: TDS challans: 4 challans took the CIN key; 1 challan was recorded more than once for the same month and section, each paying TDS payable from the bank again, so the key waits. Undo the extra one of each on Accounts › TDS payable (2026-11 1027 HDFC000122: c1, c2); ' +
					noImports,
			);
			expect(await names(TdsChallanModel)).not.toContain(TDS_CHALLAN_KEY.name);
			// Once the extra one is undone the next run builds the key.
			await TdsChallanModel.collection.updateOne({ _id: 'c2' } as never, { $set: { undone: { at: 'x' } } });
			expect(await keepChallansAndImportsOnce()).toContain('TDS challans: the key was built');
		});

		it('names ten and counts the rest, for challans and for imports', async () => {
			for (let n = 10; n < 22; n += 1)
				for (const copy of ['a', 'b']) {
					await challan(`c${n}${copy}`, { cin: `CIN${n}` });
					await put(BooksImportModel, {
						_id: `i${n}${copy}`,
						startOn: `2026-04-${n}`,
						locationId: 'loc',
						debitPaise: 500,
						undoneAt: null,
					});
				}
			// Undone, or of another total: not a repeat.
			await put(
				BooksImportModel,
				{ _id: 'i1', startOn: '2026-04-01', locationId: 'loc', debitPaise: 500, undoneAt: null },
				{ _id: 'i2', startOn: '2026-04-01', locationId: 'loc', debitPaise: 501, undoneAt: null },
				{ _id: 'i3', startOn: '2026-04-01', locationId: 'loc', debitPaise: 500, undoneAt: '2026-05-01' },
			);
			const before = await allStored(BooksImportModel);
			const said = await keepChallansAndImportsOnce();
			expect(said).toContain('12 challans were recorded more than once');
			expect(said).toContain(
				'; and 2 more); FOR A PERSON: books imports: 12 sets of opening balances stand more',
			);
			const imports = said.slice(said.indexOf('books imports'));
			expect(imports).toContain('nothing was changed (2026-04-10 at loc: i10a, i10b; 2026-04-11 at loc:');
			expect(imports).toMatch(/2026-04-19 at loc: i19a, i19b; and 2 more\)$/);
			expect(imports).not.toContain('2026-04-20');
			expect(await allStored(BooksImportModel)).toEqual(before);
		});

		it('names one set of opening balances in the singular', async () => {
			for (const id of ['i1', 'i2'])
				await put(BooksImportModel, {
					_id: id,
					startOn: '2026-04-01',
					locationId: 'loc',
					debitPaise: 500,
					undoneAt: null,
				});
			expect(await keepChallansAndImportsOnce()).toContain(
				'1 set of opening balances stands more than once (same start day, location and total)',
			);
		});

		it('waits when a challan is recorded twice while the key is built, and stops when the server refuses', async () => {
			await challan('c1');
			repeatWhileBuilding(TdsChallanModel, () => challan('c2', { cinKey: 'HDFC000122' }));
			expect(await keepChallansAndImportsOnce()).toContain(
				'FOR A PERSON: TDS challans: 1 challan took the CIN key; a challan was recorded twice while the key was being built, so the key waits; run the step again',
			);
			await TdsChallanModel.collection.deleteOne({ _id: 'c2' } as never);
			refuses(TdsChallanModel, 'createIndex');
			await expect(keepChallansAndImportsOnce()).rejects.toThrow('not authorized');
			refuses(TdsChallanModel, 'indexes');
			await expect(keepChallansAndImportsOnce()).rejects.toThrow('not authorized');
		});
	});

	describe('step 0076: one shop order per checkout', () => {
		const order = (id: string, checkoutKey: string | null, status = 'placed') =>
			put(OrderModel, { _id: id, orderNumber: `ST-${id}`, status, checkoutKey });

		it('builds the key on a new database, and leaves it alone the second time', async () => {
			expect(await keepOneOrderPerCheckout()).toBe('one order per checkout: the key was built');
			expect(await keepOneOrderPerCheckout()).toBe('one order per checkout: the key is in place');
			const built = (await OrderModel.collection.indexes()).find((i) => i.name === CHECKOUT_ORDER_KEY.name);
			expect(built).toMatchObject({
				unique: true,
				key: { checkoutKey: 1 },
				partialFilterExpression: CHECKOUT_ORDER_KEY.partialFilterExpression,
			});
		});

		it('takes the place of the older key, and of itself built under other statuses', async () => {
			await order('a', 'k1');
			await OrderModel.collection.createIndex({ checkoutKey: 1 }, { name: 'checkoutKey_1' });
			expect(await keepOneOrderPerCheckout()).toBe('one order per checkout: the key was built');
			expect(await names(OrderModel)).toEqual(['_id_', CHECKOUT_ORDER_KEY.name]);
			await OrderModel.collection.dropIndex(CHECKOUT_ORDER_KEY.name);
			await OrderModel.collection.createIndex(CHECKOUT_ORDER_KEY.key, {
				name: CHECKOUT_ORDER_KEY.name,
				unique: true,
				partialFilterExpression: { checkoutKey: { $type: 'string' }, status: 'placed' },
			});
			expect(await keepOneOrderPerCheckout()).toBe('one order per checkout: the key was built');
			expect(await keepOneOrderPerCheckout()).toBe('one order per checkout: the key is in place');
		});

		it('names the orders of a checkout that holds two, and lets the key wait', async () => {
			await order('a', 'k1');
			await order('b', 'k1', 'delivered');
			await order('c', 'k1', 'cancelled');
			await order('d', null);
			await order('e', null);
			const before = await everything();
			expect(await keepOneOrderPerCheckout()).toBe(
				'FOR A PERSON: one order per checkout: 1 checkout holds more than one order that is not cancelled, so the key waits. On each order page cancel the order that should not stand (ST-a (placed) and ST-b (delivered)). Nothing was changed',
			);
			expect(await everything()).toEqual(before);
			expect(await names(OrderModel)).toEqual(['_id_']);
		});

		it('names ten checkouts and counts the rest', async () => {
			for (let n = 10; n < 21; n += 1) for (const copy of ['a', 'b']) await order(`${n}${copy}`, `k${n}`);
			const said = await keepOneOrderPerCheckout();
			expect(said).toContain('11 checkouts hold more than one order');
			expect(said).toContain('ST-19a (placed) and ST-19b (placed); and 1 more). Nothing was changed');
		});

		it('waits when a second order is made while the key is built, and stops when the server refuses', async () => {
			await order('a', 'k1');
			repeatWhileBuilding(OrderModel, () => order('b', 'k1'));
			expect(await keepOneOrderPerCheckout()).toBe(
				'FOR A PERSON: one order per checkout: a second order was made for a checkout while the key was being built, so the key waits; run the step again',
			);
			await OrderModel.collection.deleteOne({ _id: 'b' } as never);
			refuses(OrderModel, 'createIndex');
			await expect(keepOneOrderPerCheckout()).rejects.toThrow('not authorized');
			refuses(OrderModel, 'indexes');
			await expect(keepOneOrderPerCheckout()).rejects.toThrow('not authorized');
		});
	});

	describe('step 0069: one login per employee', () => {
		const employee = (id: string, name: string, userId: string | null) =>
			put(EmployeeModel, { _id: id, name, userId });

		it('builds the key on a new database, and leaves it alone the second time', async () => {
			expect(await keepOneLoginPerEmployee()).toBe('employee logins: the key was built');
			expect(await names(EmployeeModel)).toContain(EMPLOYEE_LOGIN_KEY.name);
			expect(await keepOneLoginPerEmployee()).toBe('employee logins: the key is in place');
		});

		it('names the people of a login linked twice, ten logins at most, and changes nothing', async () => {
			await employee('e1', 'Asha', 'u1');
			await employee('e2', 'Binu', 'u1');
			await employee('e3', 'Chitra', null);
			await employee('e4', 'Dev', null);
			const before = await everything();
			expect(await keepOneLoginPerEmployee()).toBe(
				'FOR A PERSON: employee logins: 1 login is linked to more than one employee, so the key waits. On Payroll › Employees take the login off all but the right person (u1: Asha, Binu). Nothing was changed',
			);
			expect(await everything()).toEqual(before);
			for (let n = 20; n < 31; n += 1)
				for (const copy of ['a', 'b']) await employee(`${n}${copy}`, `P${n}${copy}`, `u${n}`);
			const said = await keepOneLoginPerEmployee();
			expect(said).toContain('12 logins are linked to more than one employee');
			expect(said).toContain('u28: P28a, P28b; and 2 more). Nothing was changed');
		});

		it('waits when a login is linked again while the key is built, and stops when the server refuses', async () => {
			await employee('e1', 'Asha', 'u1');
			repeatWhileBuilding(EmployeeModel, () => employee('e2', 'Binu', 'u1'));
			expect(await keepOneLoginPerEmployee()).toBe(
				'FOR A PERSON: employee logins: a login was linked to a second employee while the key was being built, so the key waits; run the step again',
			);
			await EmployeeModel.collection.deleteOne({ _id: 'e2' } as never);
			refuses(EmployeeModel, 'createIndex');
			await expect(keepOneLoginPerEmployee()).rejects.toThrow('not authorized');
			refuses(EmployeeModel, 'indexes');
			await expect(keepOneLoginPerEmployee()).rejects.toThrow('not authorized');
		});
	});

	describe('step 0156: one dispute to decide per payment (audit A-44)', () => {
		const dispute = (id: string, paymentId: string, status: string) =>
			put(PaymentDisputeModel, {
				_id: id,
				orderId: `ord_${paymentId}`,
				orderNumber: `ST-${paymentId}`,
				gateway: 'paypal',
				caseId: `PP-${id}`,
				paymentId,
				status,
				createdAt: `2026-12-01T00:00:00.${id.padStart(3, '0').slice(-3)}Z`,
			});

		it('builds the key beside cases already decided, and leaves it alone the second time', async () => {
			expect(await keepOneOpenDisputePerPayment()).toBe('payment disputes: the key was built');
			await PaymentDisputeModel.collection.dropIndex(OPEN_DISPUTE_KEY.name);
			await dispute('1', 'p1', 'lost');
			await dispute('2', 'p1', 'won');
			await dispute('3', 'p1', 'open');
			expect(await keepOneOpenDisputePerPayment()).toBe('payment disputes: the key was built');
			expect(await names(PaymentDisputeModel)).toContain(OPEN_DISPUTE_KEY.name);
			expect(await keepOneOpenDisputePerPayment()).toBe('payment disputes: the key is in place');
		});

		it('names the cases of a payment with two to decide, ten payments at most, and changes nothing', async () => {
			await dispute('1', 'p1', 'draft');
			await dispute('2', 'p1', 'open');
			const before = await everything();
			expect(await keepOneOpenDisputePerPayment()).toBe(
				'FOR A PERSON: payment disputes: 1 payment has more than one case still to be decided, so the key waits. On the order, confirm or close each case until only one is left (ST-p1: PP-1 draft, PP-2 open), then run this step again. Nothing was changed',
			);
			expect(await everything()).toEqual(before);
			for (let n = 20; n < 31; n += 1)
				for (const copy of ['0', '1']) await dispute(`${n}${copy}`, `p${n}`, 'draft');
			const said = await keepOneOpenDisputePerPayment();
			expect(said).toContain('12 payments have more than one case still to be decided');
			expect(said).toContain(
				'ST-p28: PP-280 draft, PP-281 draft; and 2 more), then run this step again. Nothing was changed',
			);
		});

		it('waits when a second case is drafted while the key is built, and stops when the server refuses', async () => {
			await dispute('1', 'p1', 'open');
			repeatWhileBuilding(PaymentDisputeModel, () => dispute('2', 'p1', 'draft'));
			expect(await keepOneOpenDisputePerPayment()).toBe(
				'FOR A PERSON: payment disputes: a payment got a second open case while the key was being built, so the key waits; run the step again',
			);
			await PaymentDisputeModel.collection.deleteOne({ _id: '2' } as never);
			refuses(PaymentDisputeModel, 'createIndex');
			await expect(keepOneOpenDisputePerPayment()).rejects.toThrow('not authorized');
			refuses(PaymentDisputeModel, 'indexes');
			await expect(keepOneOpenDisputePerPayment()).rejects.toThrow('not authorized');
		});
	});

	describe('step 0054: numbers of an order’s parcels and payment requests', () => {
		const parcel = (id: string, orderId: string, number: string | null) =>
			put(ShipmentModel, { _id: id, orderId, number });
		const request = (id: string, orderId: string, number: string) =>
			put(PaymentRequestModel, { _id: id, orderId, number });

		it('builds both keys on a new database, and leaves them alone the second time', async () => {
			expect(await keepOrderChildNumbersOnce()).toBe(
				'parcel numbers: the key was built; payment request numbers: the key was built',
			);
			expect(await names(ShipmentModel)).toContain(ORDER_PARCEL_NUMBER_KEY.name);
			expect(await names(PaymentRequestModel)).toContain(ORDER_REQUEST_NUMBER_KEY.name);
			expect(await keepOrderChildNumbersOnce()).toBe(
				'parcel numbers: the key is in place; payment request numbers: the key is in place',
			);
		});

		it('names the numbers saved twice; the other key is built all the same', async () => {
			await parcel('s1', 'o1', 'ST-1/P1');
			await parcel('s2', 'o1', 'ST-1/P1');
			await parcel('s3', 'o2', 'ST-1/P1');
			await parcel('s4', 'o2', null);
			await parcel('s5', 'o2', null);
			await request('q1', 'o1', 'ST-1/Q1');
			const before = await everything();
			expect(await keepOrderChildNumbersOnce()).toBe(
				'FOR A PERSON: parcel numbers: 1 number is on more than one record, so the key waits (ST-1/P1: s1, s2); payment request numbers: the key was built',
			);
			expect(await everything()).toEqual(before);
		});

		it('names ten and counts the rest', async () => {
			for (let n = 10; n < 21; n += 1)
				for (const copy of ['a', 'b']) await request(`q${n}${copy}`, 'o1', `ST-1/Q${n}`);
			const said = await keepOrderChildNumbersOnce();
			expect(said).toContain(
				'FOR A PERSON: payment request numbers: 11 numbers are on more than one record, so the key waits (ST-1/Q10: q10a, q10b',
			);
			expect(said).toMatch(/ST-1\/Q19: q19a, q19b; and 1 more\)$/);
		});

		it('waits when a number is saved again while its key is built, and stops when the server refuses', async () => {
			await parcel('s1', 'o1', 'ST-1/P1');
			repeatWhileBuilding(ShipmentModel, () => parcel('s2', 'o1', 'ST-1/P1'));
			expect(await keepOrderChildNumbersOnce()).toContain(
				'FOR A PERSON: parcel numbers: a number was saved twice while the key was being built, so the key waits; run the step again',
			);
			await ShipmentModel.collection.deleteOne({ _id: 's2' } as never);
			refuses(ShipmentModel, 'createIndex');
			await expect(keepOrderChildNumbersOnce()).rejects.toThrow('not authorized');
			refuses(ShipmentModel, 'indexes');
			await expect(keepOrderChildNumbersOnce()).rejects.toThrow('not authorized');
		});
	});

	describe('One tax invoice per order line', () => {
		const clock = () => new Date('2026-12-24T06:00:00.000Z');
		const step = invoicedLineKeyStep(clock);
		const invoice = (id: string, orderId: string, lineIds: string[], over: Doc = {}) =>
			put(TaxInvoiceModel, {
				_id: id,
				number: `TI/${id}`,
				orderId,
				orderNumber: `ST-${orderId}`,
				date: '2026-12-01',
				status: 'issued',
				lines: lineIds.map((lineId) => ({ lineId, quantity: 1 })),
				createdAt: `2026-12-01T06:00:0${id.length}.000Z`,
				...over,
			});
		const built = { ok: true, detail: 'every order line is on at most one issued tax invoice (key in place)' };

		it('builds the key on a new database and has nothing to do afterwards', async () => {
			expect(step).toMatchObject({
				key: 'invoiced-line-key',
				label: 'One tax invoice per order line',
				cadence: 'when-changed',
			});
			expect(await step.needed()).toEqual({ needed: true, reason: 'the key is not built yet' });
			expect(await step.check()).toEqual({ ok: true, detail: 'the key is not built yet' });
			expect(await invoicedLineKeyStep().run()).toBe(
				'built: no order line is on more than one issued tax invoice',
			);
			expect(await step.needed()).toEqual({ needed: false, reason: 'the key is in place' });
			expect(await step.check()).toEqual(built);
			// A second run finds the same key and builds nothing else.
			await step.run();
			expect(await names(TaxInvoiceModel)).toEqual(['_id_', INVOICED_LINE_KEY.name]);
		});

		it('builds the key again where it differs from its definition', async () => {
			await invoice('a', 'o1', ['l1']);
			await TaxInvoiceModel.collection.createIndex(INVOICED_LINE_KEY.key, { name: INVOICED_LINE_KEY.name });
			expect(await step.needed()).toEqual({ needed: true, reason: 'the key differs from its definition' });
			await step.run();
			expect(await step.check()).toEqual(built);
			await expect(invoice('b', 'o1', ['l1'])).rejects.toMatchObject({ code: 11000 });
		});

		it('names each line billed twice, with a warning in Governance › Audit, and leaves the invoices alone', async () => {
			await invoice('b', 'o1', ['l1', 'l2'], { date: '2026-12-05' });
			await invoice('a', 'o1', ['l1', 'l1'], { date: '2026-12-05' });
			await invoice('c', 'o1', ['l1'], { date: '2026-12-02' });
			await invoice('d', 'o1', ['l2'], { status: 'cancelled' });
			// The same line id on another order is another line.
			await invoice('e', 'o2', ['l1']);
			const twice = [
				{
					orderId: 'o1',
					orderNumber: 'ST-o1',
					lineId: 'l1',
					invoices: [
						{ id: 'c', number: 'TI/c', date: '2026-12-02' },
						{ id: 'a', number: 'TI/a', date: '2026-12-05' },
						{ id: 'b', number: 'TI/b', date: '2026-12-05' },
					],
				},
			];
			expect(await linesInvoicedTwice()).toEqual(twice);
			const before = await allStored(TaxInvoiceModel);
			const words =
				'1 order line is on more than one tax invoice, so the one-invoice-per-line key waits until the accountant has put it right with a credit note against the extra invoice (and cancelled that invoice where its month is not filed): ST-o1 line l1: TI/c, TI/a, TI/b';
			expect(await step.run()).toBe(words);
			expect(await step.check()).toEqual({ ok: true, detail: words });
			expect(await allStored(TaxInvoiceModel)).toEqual(before);
			expect(await names(TaxInvoiceModel)).toEqual(['_id_']);
			const [audit, ...more] = await allStored(AuditLogModel);
			expect(more).toEqual([]);
			expect(audit).toMatchObject({
				audience: 'system',
				action: 'taxInvoice.line_invoiced_twice',
				entityType: 'order',
				entityId: 'o1',
				severity: 'warn',
				retentionTier: 'books',
				metadata: { orderNumber: 'ST-o1', lineId: 'l1', invoices: twice[0]?.invoices },
			});
			expect(new Date(audit?.createdAt as string).toISOString()).toBe('2026-12-24T06:00:00.000Z');
		});

		it('names twenty lines, by the order’s id where it has no number, and counts the rest', () => {
			const lines = Array.from({ length: 21 }, (_, n) => ({
				orderId: `o${n}`,
				orderNumber: n ? `ST-${n}` : null,
				lineId: 'l1',
				invoices: [
					{ id: 'a', number: 'TI/1', date: '2026-12-01' },
					{ id: 'b', number: 'TI/2', date: '2026-12-01' },
				],
			}));
			const said = describeInvoicedTwice(lines);
			expect(said).toMatch(/^o0 line l1: TI\/1, TI\/2; ST-1 line l1: /);
			expect(said).toMatch(/ST-19 line l1: TI\/1, TI\/2; and 1 more in Governance › Audit$/);
		});

		it('waits when lines are billed again while the key is built, and stops when the server refuses', async () => {
			await invoice('a', 'o1', ['l1', 'l2']);
			repeatWhileBuilding(TaxInvoiceModel, () => invoice('b', 'o1', ['l1', 'l2']));
			expect(await step.run()).toMatch(
				/^2 order lines are on more than one tax invoice, so .* has put them right .*: ST-o1 line l1: TI\/a, TI\/b; ST-o1 line l2: TI\/a, TI\/b$/,
			);
			expect(await allStored(AuditLogModel)).toHaveLength(2);
			await TaxInvoiceModel.collection.deleteOne({ _id: 'b' } as never);
			refuses(TaxInvoiceModel, 'createIndex');
			await expect(step.run()).rejects.toThrow('not authorized');
			refuses(TaxInvoiceModel, 'indexes');
			await expect(step.needed()).rejects.toThrow('not authorized');
			expect((await stored(TaxInvoiceModel, 'a'))?.status).toBe('issued');
		});
	});
});
