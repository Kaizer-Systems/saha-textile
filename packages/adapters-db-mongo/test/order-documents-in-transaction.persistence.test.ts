import { RefundVoucher, type TaxInvoice } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { RefundVoucherModel } from '../src/models/returns.model';
import { MongoTaxInvoiceRepository } from '../src/repositories/ledger.repository';
import { MongoRefundVoucherRepository } from '../src/repositories/returns.repository';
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
});
