import { describe, expect, it } from 'vitest';

import { chargeOnAccountOrdersFromInvoices } from '../src/migrations/account-hold-catch-up';
import { takeBackChargesOfOrdersNotOnAccount } from '../src/migrations/account-hold-not-on-account';
import { bringAccountsToTheirOrdersMoney } from '../src/migrations/account-money-catch-up';
import { OrderModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { LedgerEntryModel, PaymentModel } from '../src/models/orders-build.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { SupplierModel } from '../src/models/purchasing.model';
import { RefundVoucherModel } from '../src/models/returns.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, meanwhile, ownDatabase, put, stored } from './own-database';

/**
 * Release steps 0045, 0063 and 0117: what a business's account says of its orders. Every amount below is worked out by
 * hand from the rows put in.
 */
const at = '2026-12-01T06:00:00.000Z';
const now = () => new Date('2026-12-24T06:00:00.000Z');
const ran = '2026-12-24T06:00:00.000Z';

const line = (lineId: string, quantity = 1, over: Doc = {}): Doc => ({ lineId, quantity, role: 'product', ...over });
const order = (id: string, over: Doc = {}) =>
	put(OrderModel, {
		_id: id,
		orderNumber: `ST-${id}`,
		currency: 'INR',
		lines: [line('a')],
		subtotalINR: 1_000,
		subtotalPaid: 1_000,
		totalINR: 1_000,
		totalPaid: 1_000,
		status: 'placed',
		placedWith: 'onAccount',
		buyer: { kind: 'business', businessId: 'biz' },
		...over,
	});
const invoice = (id: string, orderId: string, totalINR: number, over: Doc = {}) =>
	put(TaxInvoiceModel, {
		_id: id,
		number: `TI/${id}`,
		gstin: 'gstin',
		orderId,
		date: '2026-12-01',
		status: 'issued',
		totalINR,
		lines: [line('a')],
		createdAt: at,
		...over,
	});
const row = (id: string, over: Doc) =>
	put(LedgerEntryModel, {
		_id: id,
		businessId: 'biz',
		side: 'receivable',
		documentNumber: null,
		dueOn: null,
		note: null,
		reversalOf: null,
		agreement: null,
		at,
		by: 'staff_1',
		...over,
	});
const hold = (orderId: string, amountINR: number, over: Doc = {}) =>
	row(`hold_${orderId}`, { kind: 'orderOnAccount', amountINR, documentType: 'order', documentId: orderId, ...over });
/** The rows the steps wrote: `[id, kind, amount, due day, note]`. */
const written = async () =>
	(await allStored(LedgerEntryModel, { by: 'system' })).map((r) => [r._id, r.kind, r.amountINR, r.dueOn, r.note]);
const owed = async () =>
	(await allStored(LedgerEntryModel)).reduce((sum, r) => sum + Math.round(Number(r.amountINR) * 100), 0) / 100;

describe.skipIf(!hasMongoEnv())('a business’s account and its orders (integration, rs0)', () => {
	ownDatabase('accounts');

	describe('step 0045: charged from the tax invoices', () => {
		const none = 'no on-account order waits for its invoice rows';

		it('changes nothing in an empty database', async () => {
			expect(await chargeOnAccountOrdersFromInvoices()).toBe(none);
			expect(await written()).toEqual([]);
		});

		it('charges each invoice, lets the hold go as far as each covers it, and the rest with the last', async () => {
			// 3,000.50 held. The first invoice (1,000.25) lets go of its own total; the second decides the last piece, so
			// what is left (2,000.25) goes with it though its total is 1,900.
			await put(SupplierModel, { _id: 'biz', roles: { customer: { creditDays: 30 } } });
			await order('o1', { lines: [line('a'), line('b')] });
			await hold('o1', 3_000.5);
			await invoice('i1', 'o1', 1_000.25);
			await invoice('i2', 'o1', 1_900, { date: '2026-12-10', lines: [line('b')], createdAt: ran });
			// Never charged: a cancelled invoice, a cancelled order, a person's order, an order not on account.
			await invoice('i3', 'o1', 50, { status: 'cancelled' });
			await order('o2', { status: 'cancelled' });
			await invoice('i4', 'o2', 70);
			await order('o3', { buyer: { kind: 'guest', name: 'Asha' } });
			await invoice('i5', 'o3', 80);
			await order('o4', { placedWith: 'manual' });
			await invoice('i6', 'o4', 90);
			await order('o5', { buyer: { kind: 'business' } });
			// On account, and not invoiced yet.
			await order('o6');
			await hold('o6', 10);

			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(
				'charged 1 on-account order from its tax invoices (4 account rows added)',
			);
			const rows = [
				['led_hold_i1', 'orderHoldRelease', -1_000.25, null, 'Tax invoice TI/i1'],
				['led_hold_i2', 'orderHoldRelease', -2_000.25, null, 'Tax invoice TI/i2'],
				['led_inv_i1', 'invoice', 1_000.25, '2026-12-31', 'Order ST-o1'],
				['led_inv_i2', 'invoice', 1_900, '2027-01-09', 'Order ST-o1'],
			];
			expect(await written()).toEqual(rows);
			// 2,900.25 invoiced on o1, and o6's hold of 10.
			expect(await owed()).toBe(2_910.25);
			const before = await everything();
			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(none);
			expect(await everything()).toEqual(before);
		});

		it('lets go of what is still held for pieces left out after the last invoice, and counts several orders', async () => {
			// o1's invoice was charged by the shop itself; its second piece was left out of the order afterwards.
			await order('o1', { lines: [line('a'), line('b', 2, { leftOut: [{ quantity: 2 }] })] });
			await hold('o1', 900);
			await row('led_hold_i1', {
				kind: 'orderHoldRelease',
				amountINR: -500,
				documentType: 'order',
				documentId: 'o1',
			});
			await row('led_inv_i1', { kind: 'invoice', amountINR: 500, documentType: 'taxInvoice', documentId: 'i1' });
			await invoice('i1', 'o1', 500);
			// o2 has a business nobody set credit days for, and nothing held.
			await order('o2');
			await invoice('i2', 'o2', 200);

			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(
				'charged 2 on-account orders from their tax invoices (2 account rows added)',
			);
			expect(await written()).toEqual([
				['led_hold_rest_o1', 'orderHoldRelease', -400, null, 'Pieces left out'],
				['led_inv_i2', 'invoice', 200, '2026-12-01', 'Order ST-o2'],
			]);
			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(none);
		});

		it('keeps the hold of pieces no invoice decided yet, and writes no row another copy wrote first', async () => {
			// ₹1,000 held for two pieces; one is invoiced for ₹400: ₹600 stays held for the other.
			await order('o1', { lines: [line('a'), line('b')] });
			await hold('o1', 1_000);
			await invoice('i1', 'o1', 400);
			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(
				'charged 1 on-account order from its tax invoices (2 account rows added)',
			);
			expect(await written()).toEqual([
				['led_hold_i1', 'orderHoldRelease', -400, null, 'Tax invoice TI/i1'],
				['led_inv_i1', 'invoice', 400, '2026-12-01', 'Order ST-o1'],
			]);
			// The other piece is left out: the release of the ₹600 comes from two copies, and the other one is first.
			await OrderModel.collection.updateOne(
				{ _id: 'o1' } as never,
				{ $set: { 'lines.1.leftOut': [{ quantity: 1 }] } } as never,
			);
			const rest = {
				kind: 'orderHoldRelease',
				amountINR: -600,
				documentType: 'order',
				documentId: 'o1',
				note: 'Pieces left out',
				by: 'system',
			};
			meanwhile(LedgerEntryModel, 'updateOne', { before: () => row('led_hold_rest_o1', rest) });
			expect(await chargeOnAccountOrdersFromInvoices(now)).toBe(none);
			expect(await owed()).toBe(400);
		});

		it('two runners at once write each row once', async () => {
			await order('o1');
			await hold('o1', 1_000);
			await invoice('i1', 'o1', 1_000);
			await Promise.all([1, 2, 3].map(() => chargeOnAccountOrdersFromInvoices(now)));
			expect(await written()).toEqual([
				['led_hold_i1', 'orderHoldRelease', -1_000, null, 'Tax invoice TI/i1'],
				['led_inv_i1', 'invoice', 1_000, '2026-12-01', 'Order ST-o1'],
			]);
			expect(await owed()).toBe(1_000);
		});
	});

	describe('step 0063: charges of orders that are not on account', () => {
		it('says so when there is none, and in an empty database', async () => {
			expect(await takeBackChargesOfOrdersNotOnAccount()).toBe(
				'no business is charged an invoice of an order that is not on account',
			);
		});

		it('takes each charge back, names holds let go of, and leaves what it cannot read', async () => {
			await order('o1', { placedWith: 'manual' });
			await invoice('i1', 'o1', 500.5);
			await row('led_inv_i1', {
				kind: 'invoice',
				amountINR: 500.5,
				documentType: 'taxInvoice',
				documentId: 'i1',
				documentNumber: 'TI/i1',
			});
			await order('o2', { placedWith: null });
			await invoice('i2', 'o2', 250);
			// Written with no document number: named by its own id.
			await row('led_inv_i2', { kind: 'invoice', amountINR: 250, documentType: 'taxInvoice', documentId: 'i2' });
			// Its invoice says no order.
			await invoice('i3', '', 5);
			await row('led_inv_i3', { kind: 'invoice', amountINR: 5, documentType: 'taxInvoice', documentId: 'i3' });
			await row('led_hold_i1', {
				kind: 'orderHoldRelease',
				amountINR: -500.5,
				documentType: 'order',
				documentId: 'o1',
			});
			// A hold of an order on account is as it should be.
			await order('o4');
			await row('led_hold_i4', {
				kind: 'orderHoldRelease',
				amountINR: -9,
				documentType: 'order',
				documentId: 'o4',
			});

			expect(await takeBackChargesOfOrdersNotOnAccount(now)).toBe(
				"FOR THE ACCOUNTANT: took back 2 invoice charges (₹750.50 in all) that release step 0045 put on a business's account for an order that is not on account: TI/i1 (order ST-o1); led_inv_i2 (order ST-o2). " +
					"these orders are not on account, yet a hold was let go of for them; nothing was changed, look at each business's account: ST-o1 (-500.5). " +
					'these charges name an invoice or an order that cannot be read; nothing was changed: led_inv_i3',
			);
			expect(await stored(LedgerEntryModel, 'led_undo_inv_i2')).toEqual({
				_id: 'led_undo_inv_i2',
				businessId: 'biz',
				side: 'receivable',
				kind: 'reversal',
				amountINR: -250,
				documentType: 'taxInvoice',
				documentId: 'i2',
				documentNumber: null,
				dueOn: null,
				note: "Order ST-o2 is not on account: this invoice's charge is taken back",
				reversalOf: 'led_inv_i2',
				agreement: null,
				at: ran,
				by: 'system',
			});
			// The two charges come to nothing; the unread one (5) and the two holds let go of stand.
			expect(await owed()).toBe(5 - 500.5 - 9);
			const before = await everything();
			await takeBackChargesOfOrdersNotOnAccount(now);
			expect(await everything()).toEqual(before);
		});

		it('takes one charge back, and says nothing for a person when all is read', async () => {
			await order('o1', { placedWith: 'manual' });
			await invoice('i1', 'o1', 10);
			await row('led_inv_i1', {
				kind: 'invoice',
				amountINR: 10,
				documentType: 'taxInvoice',
				documentId: 'i1',
				documentNumber: 'TI/i1',
			});
			expect(await takeBackChargesOfOrdersNotOnAccount(now)).toBe(
				"took back 1 invoice charge (₹10.00 in all) that release step 0045 put on a business's account for an order that is not on account: TI/i1 (order ST-o1)",
			);
			expect(await owed()).toBe(0);
		});
	});

	describe('step 0117: what the orders’ payments come to on the account', () => {
		const same = 'every business’s account already says what its orders’ payments come to';
		const payment = (id: string, orderId: string, amountINR: number, over: Doc = {}) =>
			put(PaymentModel, {
				_id: id,
				orderId,
				method: 'upi',
				state: 'received',
				amountINR,
				currency: 'INR',
				amount: amountINR,
				reference: null,
				receivedOn: '2026-12-02',
				receiptNumber: `RC/${id}`,
				recordedBy: null,
				recordedAt: '2026-12-02T06:00:00.000Z',
				...over,
			});

		it('changes nothing in an empty database, nor for buyers with no account', async () => {
			expect(await bringAccountsToTheirOrdersMoney()).toBe(same);
			await order('o1', { buyer: { kind: 'guest', name: 'Asha', businessId: 'left_over' } });
			await payment('p1', 'o1', 100);
			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(same);
			expect(await written()).toEqual([]);
		});

		it('adds only the difference between each paper and its rows, on accounts of orders on account', async () => {
			await order('o1');
			// 400 by our link, not on the account at all; 300 of which 100 is there; a payment that failed.
			await payment('p1', 'o1', 400);
			await payment('p2', 'o1', 300);
			await row('p2_row', { kind: 'receipt', amountINR: -100, documentType: 'payment', documentId: 'p2' });
			await payment('p3', 'o1', 60, { state: 'failed' });
			// A row of another paper with the same id is another paper's.
			await row('other', { kind: 'refund', amountINR: 7, documentType: 'order', documentId: 'p1' });
			// Refunded 150 with a charge of 10 kept back: 160 comes on again.
			await put(RefundVoucherModel, {
				_id: 'rv1',
				number: 'RV/1',
				date: '2026-12-05',
				orderId: 'o1',
				orderNumber: 'ST-o1',
				paymentId: 'p1',
				receiptNumber: null,
				receiptDate: null,
				payee: 'Biz',
				amountINR: 150,
				chargeINR: 10,
				currency: 'INR',
				amount: 150,
				how: 'bank_transfer',
				reference: '',
				reason: 'order_cancelled',
				status: 'refunded',
				locationId: 'loc',
				createdAt: at,
				updatedAt: at,
			});
			// A lost dispute took 45.25 of the advance.
			await put(PaymentDisputeModel, {
				_id: 'pd1',
				orderId: 'o1',
				orderNumber: 'ST-o1',
				paymentId: 'p1',
				gateway: 'ccavenue',
				caseId: 'CASE-1',
				kind: 'chargeback',
				source: 'staff',
				status: 'lost',
				openedOn: '2026-12-03',
				currency: 'INR',
				amount: 45.25,
				close: { outcome: 'lost', on: '2026-12-06', advanceINR: 45.25, voucherId: 'v', at },
				locationId: 'loc',
				createdAt: at,
				updatedAt: at,
			});

			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(
				// −400 − 200 + 160 + 45.25
				'brought the accounts of 1 order to their payments: order ST-o1: ₹-394.75 on the account',
			);
			expect(await written()).toEqual([
				['led_money_p1_0', 'receipt', -400, null, 'Order ST-o1'],
				['led_money_p2_1', 'receipt', -200, null, 'Order ST-o1'],
				['led_money_pd1_0', 'refund', 45.25, null, 'Order ST-o1'],
				['led_money_rv1_0', 'refund', 160, null, 'Order ST-o1'],
			]);
			expect((await stored(LedgerEntryModel, 'led_money_pd1_0'))?.documentNumber).toBe('CASE-1');
			const before = await everything();
			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(same);
			expect(await everything()).toEqual(before);
		});

		it('counts held money by whether the order it came from is on account', async () => {
			await order('first');
			await order('plain', { placedWith: 'manual', buyer: { kind: 'guest', name: 'Asha' } });
			await order('o1', { placedWith: 'manual' });
			const heldMoney = (id: string, from: string, amountINR: number) =>
				payment(id, 'o1', amountINR, {
					method: 'heldMoney',
					from: { orderId: from, orderNumber: `ST-${from}` },
				});
			await heldMoney('h1', 'first', 120);
			await heldMoney('h2', 'plain', 80);
			await heldMoney('h3', 'gone', 30);
			// o1 is not on account: money held on an order on account leaves that account, any other never touched it.
			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(
				'brought the accounts of 1 order to their payments: order ST-o1: ₹120.00 on the account',
			);
			expect(await written()).toEqual([['led_money_h1_0', 'refund', 120, null, 'Order ST-o1']]);
		});

		it('holds what was paid before the order went on account, never above what is still to be invoiced', async () => {
			// Order of 1,000 with 300 paid before it was closed to account with 700 held: 300 more is held.
			const early = { recordedAt: '2026-11-30T06:00:00.000Z', receivedOn: '2026-11-30' };
			await order('o1', { lines: [line('a'), line('b')] });
			await hold('o1', 700);
			await payment('p1', 'o1', 300, early);
			await payment('p1_after', 'o1', 50);
			await payment('p1_void', 'o1', 40, { ...early, state: 'void' });
			// Its own balance says 900 now, 500 of it invoiced and 250 still held: 150 more, not the 300 paid.
			await order('o2', { lines: [line('a'), line('b')], balance: { totalINR: 900 } });
			await hold('o2', 250);
			await payment('p2', 'o2', 300, early);
			await invoice('i2', 'o2', 500);
			// Invoiced whole: nothing is held for it.
			await order('o3');
			await hold('o3', 10);
			await payment('p3', 'o3', 300, early);
			await invoice('i3', 'o3', 1_000);
			// Held above what is to be invoiced already.
			await order('o4');
			await hold('o4', 1_200);
			await payment('p4', 'o4', 300, early);
			// Cancelled; never held; and nothing paid before.
			await order('o5', { status: 'cancelled' });
			await hold('o5', 700);
			await payment('p5', 'o5', 300, early);
			await order('o6');
			await payment('p6', 'o6', 300, early);
			await order('o7');
			await hold('o7', 700);

			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(
				'brought the accounts of 6 orders to their payments: ' +
					'order ST-o1: ₹-350.00 on the account, ₹300.00 more held of the credit limit; ' +
					'order ST-o2: ₹-300.00 on the account, ₹150.00 more held of the credit limit; ' +
					['o3', 'o4', 'o5', 'o6'].map((id) => `order ST-${id}: ₹-300.00 on the account`).join('; '),
			);
			expect((await written()).filter((r) => r[1] === 'orderOnAccount')).toEqual([
				['led_hold_paid_before_o1', 'orderOnAccount', 300, null, 'Paid before it went on account'],
				['led_hold_paid_before_o2', 'orderOnAccount', 150, null, 'Paid before it went on account'],
			]);
			const before = await everything();
			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(same);
			expect(await everything()).toEqual(before);
		});

		it('names a raised hold alone where the payments are on the account already', async () => {
			await order('o1');
			await hold('o1', 700);
			await payment('p1', 'o1', 300, { recordedAt: '2026-11-30T06:00:00.000Z' });
			await row('p1_row', { kind: 'receipt', amountINR: -300, documentType: 'payment', documentId: 'p1' });
			expect(await bringAccountsToTheirOrdersMoney(now)).toBe(
				'brought the accounts of 1 order to their payments: order ST-o1: ₹300.00 more held of the credit limit',
			);
		});

		it('names forty orders and counts the rest', async () => {
			for (let n = 10; n < 51; n += 1) {
				await order(`o${n}`);
				await payment(`p${n}`, `o${n}`, 1);
			}
			const said = await bringAccountsToTheirOrdersMoney(now);
			expect(said).toMatch(/^brought the accounts of 41 orders to their payments: order ST-o10: ₹-1\.00 on the/);
			expect(said).toMatch(/order ST-o49: ₹-1\.00 on the account; and 1 more$/);
			expect(await owed()).toBe(-41);
		});
	});
});
