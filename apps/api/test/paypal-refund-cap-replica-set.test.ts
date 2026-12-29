import {
	MongoOrderPaymentRepository,
	MongoPaypalRefundRepository,
	MongoRefundVoucherRepository,
	MongoTransactionManager,
	PaymentModel,
	PaypalRefundModel,
	RefundVoucherModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { OrderPayment, PaypalRefundWrite } from '@saha-textile/contracts';
import type { TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PaypalRefundsService } from '../src/returns/paypal-refunds.service';

/**
 * "Refunded in PayPal" for a cancelled order, while another refund reaches the same payment, on the real replica set.
 * Payments, refund vouchers and the PayPal records are the real repositories with their indexes and transactions; the
 * order, the books and the log are stand-ins.
 *
 * - A refund of part of the payment that settles after the payment was read: nothing is recorded, and the payment
 *   keeps that refund.
 * - A refund to be sent, worked out before the record: it finds nothing left on the payment.
 * - Undisturbed: the payment reads Refunded with its whole amount as gone back.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/paypal-refund-cap-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_paypal_cap_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-23T05:00:00.000Z');
const held = () =>
	OrderPayment.parse({
		id: 'pay_1',
		orderId: 'ord_1',
		method: 'gateway',
		state: 'received',
		amountINR: 9_400,
		currency: 'GBP',
		amount: 94.34,
		reference: '5TY12345',
		gateway: { id: 'paypal', attemptId: 'att_1', reference: '5TY12345', requestId: null },
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-20',
		receiptNumber: 'RC/26-27/000031',
		note: null,
		proofMediaId: null,
		recordedBy: null,
		recordedAt: '2026-12-20T05:00:00.000Z',
	});
const write = PaypalRefundWrite.parse({
	transactionId: '8AB12345CD678901E',
	date: '2026-12-22',
	amount: 94.34,
	rupeesDebitedINR: 9_400,
	takenFrom: 'paypal_balance',
	reason: 'Settled by phone',
	against: { type: 'cancellation', id: 'ord_1' },
});

describe.skipIf(!hasMongoEnv())(
	'a refund recorded from PayPal and the payment’s refund cap, on the replica set',
	() => {
		const payments = new MongoOrderPaymentRepository();
		const records = new MongoPaypalRefundRepository();
		const real = new MongoTransactionManager();
		const models = [PaymentModel, PaypalRefundModel, RefundVoucherModel] as unknown as Array<{
			deleteMany(filter: object): Promise<unknown>;
			syncIndexes(): Promise<unknown>;
		}>;

		/** The service; `between` runs once, after everything was read and before the record's own transaction. */
		function service(between: () => Promise<unknown> = async () => undefined) {
			let first = true;
			const tx: TransactionManagerPort = {
				withTransaction: async (run) => {
					if (first) {
						first = false;
						await between();
					}
					return real.withTransaction(run);
				},
			};
			return new PaypalRefundsService(
				records,
				{
					findById: async () => ({
						id: 'ord_1',
						orderNumber: 'ST-2612-000064',
						status: 'cancelled',
						buyer: { name: 'Emma', customerId: 'cus_1' },
					}),
				} as never,
				payments,
				{ get: async () => null } as never,
				new MongoRefundVoucherRepository(),
				{ get: async () => ({ receivedByGateway: null }) } as never,
				{
					list: async () => [
						{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
					],
				} as never,
				tx,
				{ post: async () => ({ id: 'jv_7' }) } as never,
				{} as never,
				{ append: async () => undefined } as never,
				{} as never,
				{ gatewayClearing: async () => null },
			);
		}
		/** What a refund voucher writes on the payment: its part of the cap, then the money that has gone. */
		const refundOf = (paise: number) =>
			real.withTransaction(async (context) => {
				if (!(await payments.claimRefund('pay_1', paise, context))) return false;
				await payments.settleRefund('pay_1', paise, context);
				return true;
			});

		beforeAll(async () => {
			await connectMongo();
			await getMongoose().connection.db?.dropDatabase();
			await Promise.all(models.map((model) => model.syncIndexes()));
		}, 180_000);

		beforeEach(async () => {
			await Promise.all(models.map((model) => model.deleteMany({})));
			await payments.save(held());
		});

		afterAll(async () => {
			await getMongoose().connection.db?.dropDatabase();
			await disconnectMongo();
		}, 180_000);

		it('records nothing when a part of the payment was refunded after it was read, and keeps that refund', async () => {
			const answer = await service(() => refundOf(200_000))
				.record('ord_1', write, 'adm_1', NOW)
				.then(
					() => 'recorded',
					(error: Error) => error.message,
				);
			expect(answer).toBe('paypal_refund_not_open');
			expect(await records.listForOrder('ord_1')).toEqual([]);
			expect(await payments.findById('pay_1')).toMatchObject({
				state: 'received',
				refundedINR: 2_000,
				refundClaimedINR: 2_000,
			});
		});

		it('leaves nothing on the payment for a refund worked out before the record', async () => {
			await service().record('ord_1', write, 'adm_1', NOW);
			expect(await refundOf(940_000)).toBe(false);
			expect(await refundOf(1)).toBe(false);
			expect(await records.listForOrder('ord_1')).toHaveLength(1);
		});

		it('marks the payment refunded, with its whole amount gone back', async () => {
			const record = await service().record('ord_1', write, 'adm_1', NOW);
			expect(record).toMatchObject({ owedINR: 9_400, differenceINR: 0, paymentId: 'pay_1' });
			expect(await payments.findById('pay_1')).toMatchObject({
				state: 'refunded',
				refundedINR: 9_400,
				refundClaimedINR: 9_400,
			});
		});
	},
);
