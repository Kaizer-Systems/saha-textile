import { StaleRevisionError } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepWhatCreditNoteRefundsGaveBack } from '../src/migrations/credit-note-gave-back';
import { holdOrdersOfOpenDisputes } from '../src/migrations/dispute-holds';
import { fillInvoiceCreditDueDays } from '../src/migrations/invoice-credit-due-days';
import { bringOpenedOrdersToTheirOwnFigures } from '../src/migrations/open-orders-own-figures';
import { markParcelsThatCameBackOrWereLost } from '../src/migrations/parcel-end-states';
import { OrderModel } from '../src/models/index';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { LedgerEntryModel, PaymentModel, ShipmentModel } from '../src/models/orders-build.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { SupplierModel } from '../src/models/purchasing.model';
import { CreditNoteModel } from '../src/models/returns.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, meanwhile, ownDatabase, put, refuseNext, stored } from './own-database';
import {
	AT,
	chart,
	creditNoteRow,
	disputeRow,
	journal,
	ledgerRow,
	NOW,
	now,
	orderLineRow,
	orderRow,
	parcelRow,
	paymentRow,
	taxInvoiceRow,
} from './row-fixtures';

/**
 * Release steps on orders and their credit notes, each on a database of its own: the parts the suites beside this one
 * do not reach (orders saved by someone in the same moment, long lists, rows from before a field existed).
 */
const many = <T>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, n) => make(n));
const two = (n: number) => String(n).padStart(2, '0');
/** Someone else saves the order: its revision moves on by one. */
const savedByAnother = (id: string) => async () =>
	OrderModel.collection.updateOne({ _id: id } as never, { $inc: { revision: 1 } } as never);

describe.skipIf(!hasMongoEnv())('orders and credit notes from before (integration, rs0)', () => {
	ownDatabase('step_orders');
	afterEach(() => vi.restoreAllMocks());

	describe('what a credit note’s refund gave back', () => {
		const none = 'no settled credit note refund needed its amount';
		const gaveBack = async (id: string) =>
			((await stored(CreditNoteModel, id))?.['refund'] as Doc | undefined)?.['gaveBack'];
		const debtors = () => chart([], [ledgerRow('deb', { roles: ['debtors_control'] }), ledgerRow('bank')]);
		const refundEntry = (id: string, paise: number, over: Doc = {}) =>
			journal(
				id,
				[
					['deb', paise, 0],
					['bank', 0, paise],
				],
				{ source: { type: 'creditNoteRefund', id, number: null }, ...over },
			);
		const business = { kind: 'business', name: 'Rang Textiles', businessId: 'biz' };

		it('changes nothing in an empty database', async () => {
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(none);
		});

		it('adds up the parts of a refund, reads an entry with no source, and says what it cannot prove', async () => {
			await debtors();
			// ₹600 back through the gateway and ₹400 by bank, of a note of ₹1,050.
			await refundEntry('v1', 60_000);
			await refundEntry('v2', 40_000);
			const part = (how: string, amountINR: number, voucherId: string) => ({
				how,
				amountINR,
				voucherId,
				paymentId: 'p1',
				reference: 'UTR1',
			});
			await put(
				CreditNoteModel,
				creditNoteRow('n1', 'o1', {
					refund: {
						status: 'paid',
						method: 'gateway',
						parts: [part('gateway', 600, 'v1'), part('bank_transfer', 400, 'v2')],
					},
				}),
			);
			// The whole ₹1,050 by UPI, on an entry saved without its source; the note never got a number.
			await refundEntry('v3', 105_000, { source: null });
			await put(
				CreditNoteModel,
				creditNoteRow('n2', 'o2', { number: null, refund: { status: 'paid', method: 'upi', voucherId: 'v3' } }),
			);
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(
				"2 credit note refunds now keep what it gave back; less than the note's total, so the order's money reads rightly now: CN/n1 of order ST-o1 gave back ₹1000.00 of its ₹1050.00",
			);
			expect(await gaveBack('n1')).toEqual([
				{ way: 'gateway', amountINR: 600 },
				{ way: 'bank_transfer', amountINR: 400 },
			]);
			expect(await gaveBack('n2')).toEqual([{ way: 'upi', amountINR: 1_050 }]);
			const before = await everything();
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(none);
			expect(await everything()).toEqual(before);
		});

		it('keeps a note on the business’s account only where its order was paid by the day of the note', async () => {
			// ₹1,050 invoiced and paid before the one note: the whole of it stayed on the account.
			const kept = { refund: { status: 'kept' } };
			await put(OrderModel, ...['o1', 'o2', 'o3', 'o4'].map((id) => orderRow(id, { buyer: business })));
			await put(CreditNoteModel, creditNoteRow('n1', 'o1', { ...kept, issuedAt: NOW }));
			await put(
				TaxInvoiceModel,
				taxInvoiceRow('i1', 'o1'),
				taxInvoiceRow('i1x', 'o1', { status: 'cancelled', totalINR: 99_999 }),
			);
			await put(
				PaymentModel,
				paymentRow('p1', 'o1', 1_000),
				paymentRow('p1b', 'o1', 50),
				paymentRow('p1x', 'o1', 7, { state: 'failed' }),
			);
			// Paid only after the note; a note with no day it was issued; two notes on one order.
			await put(CreditNoteModel, creditNoteRow('n2', 'o2', kept));
			await put(TaxInvoiceModel, taxInvoiceRow('i2', 'o2'));
			await put(PaymentModel, paymentRow('p2', 'o2', 1_050, { recordedAt: NOW }));
			await put(CreditNoteModel, creditNoteRow('n3', 'o3', { ...kept, issuedAt: null }));
			await put(TaxInvoiceModel, taxInvoiceRow('i3', 'o3'));
			await put(PaymentModel, paymentRow('p3', 'o3', 1_050));
			await put(CreditNoteModel, creditNoteRow('n4', 'o4', { ...kept, issuedAt: NOW }));
			await put(CreditNoteModel, creditNoteRow('n4b', 'o4', { invoiceId: 'i4', status: 'issued', refund: null }));
			await put(TaxInvoiceModel, taxInvoiceRow('i4', 'o4'));
			await put(PaymentModel, paymentRow('p4', 'o4', 1_050));
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(
				'1 credit note refund now keeps what it gave back; for a person to look at, nothing changed: the documents of these do not prove the amount, so each is still read by its total: ' +
					'CN/n2 of order ST-o2 (₹1050.00); CN/n3 of order ST-o3 (₹1050.00); CN/n4 of order ST-o4 (₹1050.00)',
			);
			expect(await gaveBack('n1')).toEqual([{ way: 'account', amountINR: 1_050 }]);
			for (const id of ['n2', 'n3', 'n4']) expect(await gaveBack(id)).toBeUndefined();
		});

		it('passes over a note removed, or saved by someone, as it runs', async () => {
			const kept = { refund: { status: 'kept' } };
			await put(CreditNoteModel, creditNoteRow('n1', 'gone1', kept));
			meanwhile(CreditNoteModel, 'findById', {
				before: () => CreditNoteModel.collection.deleteOne({ _id: 'n1' } as never),
			});
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(none);
			await put(CreditNoteModel, creditNoteRow('n2', 'gone2', { ...kept, version: 4 }));
			meanwhile(CreditNoteModel, 'updateOne', {
				before: () =>
					CreditNoteModel.collection.updateOne({ _id: 'n2' } as never, { $set: { version: 5 } } as never),
			});
			expect(await keepWhatCreditNoteRefundsGaveBack()).toBe(none);
			expect(await gaveBack('n2')).toBeUndefined();
			// An order that never had a payment gave nothing back.
			expect(await keepWhatCreditNoteRefundsGaveBack()).toMatch(/gave back ₹0\.00 of its ₹1050\.00$/);
			expect(await gaveBack('n2')).toEqual([]);
		});

		it('names fifty of a longer list', async () => {
			await put(
				CreditNoteModel,
				...many(51, (n) => creditNoteRow(`n${two(n)}`, `gone${n}`, { refund: { status: 'kept' } })),
			);
			const said = await keepWhatCreditNoteRefundsGaveBack();
			expect(said).toMatch(/^51 credit note refunds now keep what it gave back; /);
			expect(said).toContain('CN/n49 of order ST-gone49 gave back ₹0.00');
			expect(said).not.toContain('CN/n50');
			expect(said).toMatch(/; and 1 more$/);
		});
	});

	describe('orders of open payment disputes', () => {
		const none = 'no order needed the hold of an open payment dispute';

		it('holds one order, and names fifty of a longer list', async () => {
			expect(await holdOrdersOfOpenDisputes()).toBe(none);
			await put(OrderModel, orderRow('o1'));
			await put(PaymentDisputeModel, disputeRow('d1', 'o1'));
			expect(await holdOrdersOfOpenDisputes()).toBe(
				'1 order is held by an open payment dispute now: ST-o1 (CASE-d1)',
			);
			expect((await stored(OrderModel, 'o1'))?.['disputeHolds']).toEqual([
				{ disputeId: 'd1', caseId: 'CASE-d1', state: 'open', since: AT },
			]);
			expect(await holdOrdersOfOpenDisputes()).toBe(none);
			await put(OrderModel, ...many(51, (n) => orderRow(`m${two(n)}`)));
			await put(PaymentDisputeModel, ...many(51, (n) => disputeRow(`e${two(n)}`, `m${two(n)}`)));
			const said = await holdOrdersOfOpenDisputes();
			expect(said).toMatch(/^51 orders are held by an open payment dispute now: ST-m00 \(CASE-e00\); /);
			expect(said).toMatch(/ST-m49 \(CASE-e49\); and 1 more$/);
		});

		it('tries again on an order saved in the same moment, and stops when it is saved every time', async () => {
			await put(OrderModel, orderRow('o1'));
			await put(PaymentDisputeModel, disputeRow('d1', 'o1'));
			const reads = vi.spyOn(PaymentDisputeModel, 'findById');
			meanwhile(OrderModel, 'findById', { after: savedByAnother('o1'), everyTime: true });
			await expect(holdOrdersOfOpenDisputes()).rejects.toThrow(StaleRevisionError);
			// Five tries, each reading the dispute twice.
			expect(reads).toHaveBeenCalledTimes(10);
			expect((await stored(OrderModel, 'o1'))?.['disputeHolds']).toBeUndefined();
			vi.restoreAllMocks();
			meanwhile(OrderModel, 'findById', { after: savedByAnother('o1') });
			expect(await holdOrdersOfOpenDisputes()).toMatch(/^1 order is held/);
			expect((await stored(OrderModel, 'o1'))?.['disputeHolds']).toHaveLength(1);
		});
	});

	describe('the due day of invoices on credit', () => {
		it('takes the account’s own row, or the business’s days, and leaves buyers with no account', async () => {
			const none = 'every tax invoice on credit already has its due day';
			expect(await fillInvoiceCreditDueDays()).toBe(none);
			const onAccount = (id: string, buyer: Doc) => orderRow(id, { placedWith: 'onAccount', buyer });
			await put(
				SupplierModel,
				{ _id: 'biz', roles: { customer: { creditDays: 30 } } },
				{ _id: 'biz_new', roles: {} },
			);
			await put(
				OrderModel,
				onAccount('o1', { kind: 'business', businessId: 'biz' }),
				onAccount('o2', { kind: 'business', businessId: 'biz_new' }),
				onAccount('o3', { kind: 'guest', name: 'Asha' }),
				onAccount('o4', { kind: 'business' }),
				onAccount('o5', { kind: 'business', businessId: 'biz' }),
			);
			await put(TaxInvoiceModel, ...many(5, (n) => taxInvoiceRow(`i${n + 1}`, `o${n + 1}`)));
			await put(LedgerEntryModel, { _id: 'led_inv_i5', dueOn: '2026-12-11' });
			expect(await fillInvoiceCreditDueDays()).toBe(
				"3 tax invoices on credit given their due day (1 from the business account's own row, 2 from the business's credit days)",
			);
			const credit = Object.fromEntries(
				(await allStored(TaxInvoiceModel)).map((row) => [row['_id'], row['credit'] ?? null]),
			);
			expect(credit).toEqual({
				i1: { days: 30, dueOn: '2026-12-31' },
				i2: { days: 0, dueOn: '2026-12-01' },
				i3: null,
				i4: null,
				i5: { days: 10, dueOn: '2026-12-11' },
			});
			const before = await everything();
			expect(await fillInvoiceCreditDueDays()).toBe(none);
			expect(await everything()).toEqual(before);
		});
	});

	describe('orders kept open', () => {
		const right = 'every order that was kept open reads its own figures';
		const balance = {
			goodsINR: 1_500,
			couponINR: 0,
			shippingINR: 100,
			totalINR: 1_600,
			paidINR: 0,
			dueINR: 1_600,
			paidAheadINR: 0,
			refundedINR: 0,
			giftCardsINR: 0,
		};
		/** A piece of ₹500 was added after the order was placed for ₹1,000 and ₹100 of delivery. */
		const opened = (id: string, over: Doc = {}) =>
			orderRow(id, {
				openedAt: AT,
				balance,
				lines: [
					orderLineRow('a'),
					orderLineRow('b', { unitPriceINR: 500, unitPricePaid: 500, lineTotalINR: 500, lineTotalPaid: 500 }),
				],
				shipping: { value: 100, currency: 'INR' },
				totalINR: 1_100,
				totalPaid: 1_100,
				...over,
			});
		const figures = async (id: string) => {
			const row = await stored(OrderModel, id);
			return [
				row?.['subtotalINR'],
				row?.['subtotalPaid'],
				row?.['totalINR'],
				row?.['totalPaid'],
				row?.['revision'],
			];
		};

		it('gives one order its own figures, with a delivery charge saved before its rupees were kept', async () => {
			expect(await bringOpenedOrdersToTheirOwnFigures()).toBe(right);
			await put(OrderModel, opened('o1'));
			expect(await bringOpenedOrdersToTheirOwnFigures()).toBe(
				'1 order reads its own figures now: ST-o1 (₹1100 → ₹1600)',
			);
			expect(await figures('o1')).toEqual([1_500, 1_500, 1_600, 1_600, 2]);
			const before = await everything();
			expect(await bringOpenedOrdersToTheirOwnFigures()).toBe(right);
			expect(await everything()).toEqual(before);
		});

		it('reads a piece taken off with no amount noted as nothing off', async () => {
			const taken = {
				at: AT,
				by: null,
				byName: null,
				kind: 'lineRemoved',
				from: null,
				to: null,
				comment: null,
				messages: [],
				detail: { waiting: true },
			};
			await put(OrderModel, opened('o1', { history: [taken] }));
			expect(await bringOpenedOrdersToTheirOwnFigures()).toMatch(/^1 order reads/);
			expect(await figures('o1')).toEqual([1_500, 1_500, 1_600, 1_600, 2]);
		});

		it('names fifty of a longer list', async () => {
			await put(OrderModel, ...many(51, (n) => opened(`m${two(n)}`)));
			const said = await bringOpenedOrdersToTheirOwnFigures();
			expect(said).toMatch(/^51 orders read its own figures now: ST-m00 /);
			expect(said).toMatch(/ST-m49 \(₹1100 → ₹1600\); and 1 more$/);
		});

		it('leaves an order closed as it runs, and stops when one is saved every time', async () => {
			await put(OrderModel, opened('o1'));
			meanwhile(OrderModel, 'find', {
				after: () =>
					OrderModel.collection.updateOne({ _id: 'o1' } as never, { $set: { openedAt: null } } as never),
			});
			expect(await bringOpenedOrdersToTheirOwnFigures()).toBe(right);
			expect(await figures('o1')).toEqual([1_000, 1_000, 1_100, 1_100, 1]);
			await put(OrderModel, opened('o2'));
			meanwhile(OrderModel, 'findById', { after: savedByAnother('o2'), everyTime: true });
			await expect(bringOpenedOrdersToTheirOwnFigures()).rejects.toThrow(StaleRevisionError);
			expect((await figures('o2')).slice(0, 4)).toEqual([1_000, 1_000, 1_100, 1_100]);
		});
	});

	describe('step 0082: parcels that came back or were lost', () => {
		const cameBack = (id: string, orderId: string, shipmentId: string, over: Doc = {}) =>
			creditNoteRow(id, orderId, { kind: 'undelivered', shipmentId, date: '2026-12-20', ...over });
		const shipped = (id: string, over: Doc = {}) => orderRow(id, { status: 'shipped', ...over });
		const nothing =
			'no parcel on its way has a "came back" or "lost" credit note; no order needed its status worked out again';

		it('marks one parcel and moves its order, and passes over a note whose parcel is gone', async () => {
			expect(await markParcelsThatCameBackOrWereLost()).toBe(nothing);
			await put(OrderModel, shipped('o1'));
			await put(ShipmentModel, parcelRow('s1', 'o1', ['a']));
			await put(CreditNoteModel, cameBack('n1', 'o1', 's1'), cameBack('n2', 'o1', 's_gone'));
			expect(await markParcelsThatCameBackOrWereLost(now())).toBe(
				'1 parcel marked come back or lost from its credit notes; 1 order now read Delivered or Not delivered as their parcels make them',
			);
			expect(await stored(ShipmentModel, 's1')).toMatchObject({
				status: 'returned',
				endedOn: '2026-12-20',
				events: [
					{ at: NOW, status: 'returned', note: 'Marked from its credit note CN/n1 by release step 0082' },
				],
			});
			const moved = await stored(OrderModel, 'o1');
			expect(moved).toMatchObject({ status: 'not_delivered', closedAt: NOW, revision: 2 });
			expect(moved?.['history']).toMatchObject([
				{ kind: 'status', from: 'shipped', to: 'not_delivered', at: NOW },
			]);
			expect(await markParcelsThatCameBackOrWereLost(now())).toBe(nothing);
		});

		it('leaves an order someone saved in the same moment for the next run, and stops when the server refuses', async () => {
			await put(OrderModel, shipped('o1'));
			await put(ShipmentModel, parcelRow('s1', 'o1', ['a']));
			await put(CreditNoteModel, cameBack('n1', 'o1', 's1'));
			meanwhile(OrderModel, 'findById', { after: savedByAnother('o1') });
			expect(await markParcelsThatCameBackOrWereLost(now())).toBe(
				'1 parcel marked come back or lost from its credit notes; no order needed its status worked out again; 1 order was saved by someone meanwhile: run this step again',
			);
			expect((await stored(OrderModel, 'o1'))?.['status']).toBe('shipped');
			refuseNext(OrderModel, 'updateOne', 13);
			await expect(markParcelsThatCameBackOrWereLost(now())).rejects.toThrow('refused by the server');
			expect(await markParcelsThatCameBackOrWereLost(now())).toBe(
				'no parcel on its way has a "came back" or "lost" credit note; 1 order now read Delivered or Not delivered as their parcels make them',
			);
			expect((await stored(OrderModel, 'o1'))?.['status']).toBe('not_delivered');
		});

		it('names fifty delivered parcels with a "came back" note for a person, and changes none', async () => {
			await put(OrderModel, shipped('o1'));
			await put(
				ShipmentModel,
				...many(51, (n) =>
					parcelRow(`s${two(n)}`, 'o1', ['a'], { status: 'delivered', deliveredOn: '2026-12-12' }),
				),
			);
			await put(
				CreditNoteModel,
				...many(51, (n) =>
					cameBack(`n${two(n)}`, 'o1', `s${two(n)}`, n === 0 ? { number: null, status: 'draft' } : {}),
				),
			);
			const before = await everything();
			const said = await markParcelsThatCameBackOrWereLost(now());
			expect(said).toContain(
				'; for a person to look at, nothing changed: ST-o1/s00 (marked delivered, with a "came back" credit note in draft); ST-o1/s01 (marked delivered, with a "came back" credit note CN/n01); ',
			);
			expect(said).toMatch(/credit note CN\/n49\); and 1 more$/);
			expect(await everything()).toEqual(before);
		});
	});
});
