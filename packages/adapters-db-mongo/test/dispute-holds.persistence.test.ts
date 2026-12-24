import { PaymentDispute } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { holdOrdersOfOpenDisputes } from '../src/migrations/dispute-holds';
import { OrderModel } from '../src/models/order.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { MongoAdminOrderRepository } from '../src/repositories/orders-build.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0124 (audit A-46): an order whose dispute was waiting to be confirmed or open is held; two runs at once
 * write each hold once, a second run changes nothing, and a dispute that ended holds nothing. On a test database only.
 */
describe.skipIf(!hasMongoEnv())('orders held by the disputes open before the hold was kept (integration, rs0)', () => {
	const scope = runPrefix('s37_hold');
	const at = '2026-12-20T06:00:00.000Z';
	const orders = new MongoAdminOrderRepository();
	const holdsOf = async (id: string) => (await orders.findById(`${scope}${id}`))?.disputeHolds;
	const order = (id: string) =>
		insertRaw(OrderModel, {
			_id: `${scope}${id}`,
			orderNumber: `${scope}${id}`,
			currency: 'INR',
			lines: [],
			subtotalINR: 2_100,
			subtotalPaid: 2_100,
			totalINR: 2_100,
			totalPaid: 2_100,
			status: 'packed',
			paymentStatus: 'paid',
			revision: 4,
			createdAt: at,
		});
	const dispute = (id: string, orderId: string, status: PaymentDispute['status']) => {
		const { id: _id, ...rest } = PaymentDispute.parse({
			id: `${scope}${id}`,
			orderId: `${scope}${orderId}`,
			orderNumber: `${scope}${orderId}`,
			paymentId: `${scope}pay`,
			gateway: 'ccavenue',
			caseId: `${scope}${id}`,
			kind: 'chargeback',
			source: 'staff',
			status,
			openedOn: '2026-12-20',
			currency: 'INR',
			amount: 2_100,
			locationId: `${scope}loc`,
			createdAt: at,
			updatedAt: at,
		});
		return insertRaw(PaymentDisputeModel, { _id, ...rest });
	};

	beforeAll(async () => {
		await connectMongo();
		await Promise.all(['two', 'one', 'won'].map(order));
		await dispute('d1', 'two', 'draft');
		await dispute('d2', 'two', 'open');
		await dispute('d3', 'one', 'open');
		await dispute('d4', 'won', 'won');
		await dispute('d5', 'gone', 'open');
	});
	afterAll(async () => {
		const mine = { _id: { $regex: `^${scope}` } };
		await Promise.all([OrderModel.deleteMany(mine), PaymentDisputeModel.deleteMany(mine)]);
		await disconnectMongo();
	});

	it('holds each order once however many runners there are, and changes nothing the second time', async () => {
		const said = await Promise.all([holdOrdersOfOpenDisputes(), holdOrdersOfOpenDisputes()]);
		expect(said.join(' ')).toContain(`${scope}one (${scope}d3)`);
		expect((await holdsOf('two'))?.map((hold) => [hold.disputeId, hold.state, hold.since]).sort()).toEqual([
			[`${scope}d1`, 'open', at],
			[`${scope}d2`, 'open', at],
		]);
		expect(await holdsOf('one')).toHaveLength(1);
		expect(await holdsOf('won')).toBeUndefined();
		// One save for each hold: revision 4 moved by one for each dispute, whoever wrote it.
		expect((await orders.findById(`${scope}two`))?.revision).toBe(6);
		expect(await holdOrdersOfOpenDisputes()).toBe('no order needed the hold of an open payment dispute');
		expect((await orders.findById(`${scope}one`))?.revision).toBe(5);
	});
});
