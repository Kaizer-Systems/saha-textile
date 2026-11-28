import { CreditNote, DebitNote, OrderReturn, RefundVoucher, type TaxInvoice } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { CreditNoteModel, DebitNoteModel, OrderReturnModel, RefundVoucherModel } from '../src/models/returns.model';
import { MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import {
	MongoCreditNoteRepository,
	MongoDebitNoteRepository,
	MongoOrderReturnRepository,
	MongoRefundVoucherRepository,
} from '../src/repositories/returns.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Brief 26 B13: a counter sale issues its tax invoice and posts its payments in one transaction, and the payments ask
 * for the order's invoices inside it. Listing an order's invoices and refund vouchers joins the transaction in
 * progress, so what was just issued is seen (before this, the payment was booked to Customer advances):
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/order-documents-in-transaction.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('an order’s documents read inside a transaction (integration, rs0)', () => {
	const P = runPrefix('order_docs');
	const id = (name: string) => `${P}${name}`;
	const tag = P.split('_').at(-2)?.toUpperCase() as string;
	const invoices = new MongoTaxInvoiceRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const tx = new MongoTransactionManager();
	const at = '2098-11-28T06:00:00.000Z';
	const party = { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' };
	const invoice = (name: string, orderId: string, n: number): TaxInvoice =>
		({
			id: id(name),
			number: `TI/${tag}/${n}`,
			date: '2098-11-28',
			gstRegistrationId: 'reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			locationId: 'loc_counter',
			orderId,
			orderNumber: `ST-${tag}-${n}`,
			shipmentId: null,
			seller: party,
			buyer: { ...party, name: 'Walk-in buyer', gstin: null },
			placeOfSupply: '19',
			interState: false,
			lines: [
				{
					lineId: 'a',
					sku: 'S',
					title: 'Saree',
					hsn: '5007',
					quantity: 1,
					unit: 'PCS',
					unitPriceINR: 1_050,
					ratePercent: 5,
					taxableINR: 1_000,
					cgstINR: 25,
					sgstINR: 25,
					igstINR: 0,
					totalINR: 1_050,
				},
			],
			shippingINR: 0,
			taxableINR: 1_000,
			cgstINR: 25,
			sgstINR: 25,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 1_050,
			ratesPendingCa: false,
			billOfSupply: false,
			status: 'issued',
			cancellation: null,
			voucherId: null,
			createdBy: null,
			createdAt: at,
		}) as unknown as TaxInvoice;
	const voucher = (name: string, orderId: string, n: number) =>
		RefundVoucher.parse({
			id: id(name),
			number: `RF/${tag}/${n}`,
			date: '2098-11-28',
			orderId,
			orderNumber: `ST-${tag}-${n}`,
			paymentId: id(`pay_${name}`),
			receiptNumber: `RC/${tag}/${n}`,
			receiptDate: '2098-11-28',
			payee: 'Walk-in buyer',
			amountINR: 1_050,
			currency: 'INR',
			amount: 1_050,
			how: 'gateway',
			reference: `RF${tag}${n}`,
			reason: 'order_cancelled',
			status: 'waiting_for_gateway',
			locationId: 'loc_counter',
			createdAt: at,
			updatedAt: at,
		});

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([TaxInvoiceModel.syncIndexes(), RefundVoucherModel.syncIndexes()]);
	});
	afterAll(async () => {
		await Promise.all([
			TaxInvoiceModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			RefundVoucherModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			OrderReturnModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			CreditNoteModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			DebitNoteModel.deleteMany({ _id: { $regex: `^${P}` } }).exec(),
		]);
		await disconnectMongo();
	});

	it('sees the invoice just issued for an order in the same transaction, which a read outside it does not', async () => {
		const order = id('ord_counter');
		const seen = await tx.withTransaction(async (context) => {
			await invoices.insert(invoice('ti_counter', order, 1), context);
			const inside = await invoices.listForOrder(order);
			const outside = await TaxInvoiceModel.find({ orderId: order }).lean().exec();
			return { inside: inside.map((i) => i.id), outside: outside.length };
		});
		expect(seen).toEqual({ inside: [id('ti_counter')], outside: 0 });
		expect((await invoices.listForOrder(order)).map((i) => i.id)).toEqual([id('ti_counter')]);
	});

	it('sees the refund voucher just made for an order in the same transaction, which a read outside it does not', async () => {
		const order = id('ord_refund');
		const seen = await tx.withTransaction(async (context) => {
			await vouchers.insert(voucher('rf_counter', order, 1), context);
			const inside = await vouchers.listForOrder(order);
			const outside = await RefundVoucherModel.find({ orderId: order }).lean().exec();
			return { inside: inside.map((v) => v.id), outside: outside.length };
		});
		expect(seen).toEqual({ inside: [id('rf_counter')], outside: 0 });
	});

	it('keeps nothing of a transaction that fails, though it was seen inside it', async () => {
		const order = id('ord_failed');
		let inside: string[] = [];
		await expect(
			tx.withTransaction(async (context) => {
				await invoices.insert(invoice('ti_failed', order, 2), context);
				await vouchers.insert(voucher('rf_failed', order, 2), context);
				inside = [
					...(await invoices.listForOrder(order)).map((i) => i.id),
					...(await vouchers.listForOrder(order)).map((v) => v.id),
				];
				throw new Error('payment refused');
			}),
		).rejects.toThrow('payment refused');
		expect(inside).toEqual([id('ti_failed'), id('rf_failed')]);
		expect(await invoices.listForOrder(order)).toEqual([]);
		expect(await vouchers.listForOrder(order)).toEqual([]);
	});

	it('lists an order’s invoices and refund vouchers outside any transaction as before, oldest first', async () => {
		const order = id('ord_plain');
		await invoices.insert({
			...invoice('ti_later', order, 4),
			createdAt: '2098-11-28T09:00:00.000Z',
		} as TaxInvoice);
		await invoices.insert({
			...invoice('ti_earlier', order, 3),
			createdAt: '2098-11-28T08:00:00.000Z',
		} as TaxInvoice);
		await vouchers.insert(voucher('rf_plain', order, 3));
		expect((await invoices.listForOrder(order)).map((i) => i.id)).toEqual([id('ti_earlier'), id('ti_later')]);
		expect((await vouchers.listForOrder(order)).map((v) => v.id)).toEqual([id('rf_plain')]);
		expect(await invoices.listForOrder(id('ord_none'))).toEqual([]);
		expect(await vouchers.listForOrder(id('ord_none'))).toEqual([]);
	});

	describe('an order’s returns, credit notes and debit notes (4a835eaf)', () => {
		const returns = new MongoOrderReturnRepository();
		const credits = new MongoCreditNoteRepository();
		const debits = new MongoDebitNoteRepository();
		const buyer = { name: 'Walk-in buyer', gstin: null, address: 'Kolkata', stateCode: '19' };
		const line = {
			lineId: 'a',
			sku: 'S',
			title: 'Saree',
			hsn: '5007',
			quantity: 1,
			unitPriceINR: 1_050,
			ratePercent: 5,
			taxableINR: 1_000,
			cgstINR: 25,
			sgstINR: 25,
			totalINR: 1_050,
		};
		const money = { taxableINR: 1_000, cgstINR: 25, sgstINR: 25, igstINR: 0, roundOffINR: 0, totalINR: 1_050 };
		const ofOrder = (orderId: string, n: number) => ({
			orderId,
			orderNumber: `ST-${tag}-${n}`,
			invoiceId: id('ti_x'),
			invoiceNumber: `TI/${tag}/9`,
		});
		const ret = (name: string, orderId: string, n: number) =>
			OrderReturn.parse({
				...ofOrder(orderId, n),
				id: id(name),
				number: `ST-${tag}-${n}/R1`,
				status: 'asked',
				lines: [{ lineId: 'a', sku: 'S', title: 'Saree', quantity: 1, unitPriceINR: 1_050 }],
				reason: 'damaged_on_arrival',
				how: 'pickup',
				refundTo: 'original_payment',
				createdAt: at,
				updatedAt: at,
			});
		const credit = (name: string, orderId: string, n: number) =>
			CreditNote.parse({
				...ofOrder(orderId, n),
				...money,
				id: id(name),
				status: 'draft',
				kind: 'goods_returned',
				date: '2098-11-28',
				invoiceDate: '2098-11-20',
				gstRegistrationId: 'reg_wb',
				gstin: '19DBYPS6736R1ZZ',
				locationId: 'loc_counter',
				returnId: id(`ret_${name}`),
				buyer,
				placeOfSupply: '19',
				interState: false,
				reason: 'Damaged on arrival',
				refundTo: 'original_payment',
				lines: [line],
				deadline: '2099-11-30',
				createdAt: at,
			});
		const debit = (name: string, orderId: string, n: number) =>
			DebitNote.parse({
				...ofOrder(orderId, n),
				...money,
				id: id(name),
				number: `DN/${tag}/${n}`,
				date: '2098-11-28',
				gstRegistrationId: 'reg_wb',
				gstin: '19DBYPS6736R1ZZ',
				locationId: 'loc_counter',
				creditNoteId: id('cn_x'),
				creditNoteNumber: `CN/${tag}/${n}`,
				buyer,
				placeOfSupply: '19',
				interState: false,
				reason: 'Made against the wrong invoice',
				lines: [line],
				createdAt: at,
			});

		it('sees each just made for an order in the same transaction, which a read outside it does not', async () => {
			const order = id('ord_return');
			const seen = await tx.withTransaction(async (context) => {
				await returns.insert(ret('ret_1', order, 11), context);
				await credits.insert(credit('cn_1', order, 11), context);
				await debits.insert(debit('dn_1', order, 11), context);
				return {
					returns: (await returns.listForOrder(order)).map((r) => r.id),
					credits: (await credits.listForOrder(order)).map((c) => c.id),
					debits: (await debits.listForOrder(order)).map((d) => d.id),
					outside: [
						(await OrderReturnModel.find({ orderId: order }).lean().exec()).length,
						(await CreditNoteModel.find({ orderId: order }).lean().exec()).length,
						(await DebitNoteModel.find({ orderId: order }).lean().exec()).length,
					],
				};
			});
			expect(seen).toEqual({
				returns: [id('ret_1')],
				credits: [id('cn_1')],
				debits: [id('dn_1')],
				outside: [0, 0, 0],
			});
		});

		it('keeps none of them from a transaction that fails, and lists them outside one as before', async () => {
			const failed = id('ord_return_failed');
			await expect(
				tx.withTransaction(async (context) => {
					await returns.insert(ret('ret_failed', failed, 12), context);
					await credits.insert(credit('cn_failed', failed, 12), context);
					await debits.insert(debit('dn_failed', failed, 12), context);
					throw new Error('stop');
				}),
			).rejects.toThrow('stop');
			expect([
				await returns.listForOrder(failed),
				await credits.listForOrder(failed),
				await debits.listForOrder(failed),
			]).toEqual([[], [], []]);
			const plain = id('ord_return_plain');
			await returns.insert(ret('ret_plain', plain, 13));
			await credits.insert(credit('cn_plain', plain, 13));
			await debits.insert(debit('dn_plain', plain, 13));
			expect((await returns.listForOrder(plain)).map((r) => r.id)).toEqual([id('ret_plain')]);
			expect((await credits.listForOrder(plain)).map((c) => c.id)).toEqual([id('cn_plain')]);
			expect((await debits.listForOrder(plain)).map((d) => d.id)).toEqual([id('dn_plain')]);
		});
	});
});
