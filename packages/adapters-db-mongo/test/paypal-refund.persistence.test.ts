import type { PaypalRefund } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { PaypalRefundModel } from '../src/models/paypal-refund.model';
import { MongoPaypalRefundRepository } from '../src/repositories/paypal-refund.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * "Refunded in PayPal" records (wallet brief W11) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/paypal-refund.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('PayPal refund records persistence (integration, rs0)', () => {
	const repo = new MongoPaypalRefundRepository();
	const tx = new MongoTransactionManager();
	const record = (patch: Partial<PaypalRefund>): PaypalRefund => ({
		id: `ppr_${Math.random().toString(36).slice(2)}`,
		orderId: 'ord_1',
		orderNumber: 'ST-2611-482190',
		paymentId: 'pay_1',
		kind: 'refund',
		transactionId: '8AB12345CD678901E',
		date: '2026-11-29',
		currency: 'GBP',
		amount: 94.34,
		rupeesDebitedINR: 9_812.5,
		rate: 104.0121,
		feeINR: 0,
		feeGstINR: 0,
		gstInvoice: false,
		takenFrom: 'paypal_balance',
		bankLedgerId: null,
		reason: 'Settled by phone',
		against: { type: 'creditNote', id: 'cn_1', number: 'CN/26-27/000004' },
		owedINR: 9_400,
		differenceINR: 412.5,
		locationId: 'loc_1',
		voucherId: 'jv_1',
		createdAt: '2026-11-29T10:00:00.000Z',
		createdBy: null,
		...patch,
	});

	beforeAll(async () => {
		await connectMongo();
		await PaypalRefundModel.syncIndexes();
		await PaypalRefundModel.deleteMany({});
	});
	afterAll(async () => {
		await PaypalRefundModel.deleteMany({});
		await disconnectMongo();
	});

	it('keeps one record per transaction and per document, listed oldest first for the order', async () => {
		const first = await tx.withTransaction((context) => repo.insert(record({}), context));
		await expect(
			repo.insert(record({ against: { type: 'refundVoucher', id: 'rf_2', number: null } })),
		).rejects.toThrow('duplicate_paypal_refund');
		await expect(repo.insert(record({ transactionId: '9ZZ12345CD678901E' }))).rejects.toThrow(
			'duplicate_paypal_refund',
		);
		const second = await repo.insert(
			record({
				transactionId: '9ZZ12345CD678901E',
				kind: 'chargeback',
				against: { type: 'cancellation', id: 'ord_1', number: null },
				createdAt: '2026-11-29T11:00:00.000Z',
			}),
		);
		expect((await repo.listForOrder('ord_1')).map((r) => r.id)).toEqual([first.id, second.id]);
		expect(await repo.listForOrder('ord_2')).toEqual([]);
	});

	it('passes on any other write error unchanged', async () => {
		await expect(
			repo.insert(record({ id: undefined as never, transactionId: '7YY12345CD678901E' })),
		).rejects.toThrow();
	});
});
