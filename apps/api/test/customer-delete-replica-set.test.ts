import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AuditLogModel,
	buildMongoConfig,
	connectMongo,
	CustomerModel,
	CustomerWalletModel,
	disconnectMongo,
	getMongoose,
	MongoAdminOrderRepository,
	MongoAuditLogRepository,
	MongoAuthIdentityRepository,
	MongoAuthSessionRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingContactChangeRepository,
	MongoTransactionManager,
	MongoWalletRepository,
	OrderModel,
	WalletEntryModel,
} from '@saha-textile/adapters-db-mongo';
import { Order } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { WalletService } from '../src/wallet/wallet.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_customer_delete';

/**
 * A customer we owe money, or whose orders are not finished, is not deleted (audit A-36), on the real replica set: the
 * customer, the wallet, the orders, the transaction and the audit trail are the Mongo repositories. Each "copy" is its
 * own service over the one test database.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/customer-delete-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2027-01-02T05:00:00.000Z');
const actor = { actorUserId: 'adm_support', requestId: null };

describe.skipIf(!hasMongoEnv())('deleting a customer who still has money or orders with us (rs0)', () => {
	const orders = new MongoAdminOrderRepository();
	const wallets = new MongoWalletRepository();
	const wallet = new WalletService(wallets);
	const tx = new MongoTransactionManager();
	const models = [
		CustomerModel,
		CustomerWalletModel,
		WalletEntryModel,
		OrderModel,
		AuditLogModel,
	] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** One API copy; `stop`: the audit line can't be written. */
	const copy = ({ stop = false } = {}) =>
		new CustomerLifecycleService(
			new MongoTransactionManager(),
			new MongoCustomerRepository(),
			new MongoAuthIdentityRepository(),
			new MongoAuthSessionRepository(),
			new MongoPasswordResetTokenRepository(),
			new MongoEmailVerificationTokenRepository(),
			new MongoOtpChallengeRepository(),
			new MongoPendingContactChangeRepository(),
			stop ? ({ append: () => Promise.reject(new Error('stopped')) } as never) : new MongoAuditLogRepository(),
			new LibphonenumberPhoneCodes(),
			null,
			null,
			null,
			new MongoWalletRepository(),
			new MongoAdminOrderRepository(),
		);
	/** A refund of ₹500 into their wallet, in a step of its own. */
	const refund = () =>
		tx.withTransaction((context) =>
			wallet.move(
				{
					customerId: 'cus_1',
					kind: 'refund',
					amountINR: 500,
					order: { id: 'ord_0', number: 'ST-2612-000001' },
					document: { type: 'creditNote', id: 'cn_0', number: 'CN/26-27/000001' },
					by: null,
				},
				NOW,
				context,
			),
		);
	const status = async () => (await CustomerModel.findById('cus_1').lean<{ status: string }>())?.status;
	const said = (work: Promise<unknown>) =>
		work.then(
			() => 'done',
			(error: { getResponse?: () => unknown; message: string }) =>
				JSON.stringify(error.getResponse?.() ?? error.message),
		);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);
	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'leaver@example.test',
			emailVerified: true,
			displayName: 'Ananya Das',
			status: 'active',
			tokenVersion: 0,
		});
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('is refused while an order is on its way or the wallet holds money, and done once both are settled', async () => {
		const order = Order.parse({
			id: 'ord_1',
			orderNumber: 'ST-2701-000001',
			currency: 'INR',
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			channel: 'shop',
			status: 'shipped',
			buyer: { kind: 'person', name: 'Ananya Das', customerId: 'cus_1' },
			createdAt: NOW.toISOString(),
		});
		const saved = await orders.create(order, null);
		expect(await said(copy().softDelete('cus_1', actor))).toContain('ST-2701-000001');
		await orders.update({ ...saved, status: 'delivered' }, saved.revision);
		await refund();
		expect(await said(copy().softDelete('cus_1', actor))).toContain('customer_wallet_has_money');
		expect([await status(), await AuditLogModel.countDocuments()]).toEqual(['active', 0]);
		await CustomerWalletModel.updateOne({ _id: 'cus_1' }, { $set: { balancePaise: 0 } });
		expect(await said(copy().softDelete('cus_1', actor))).toBe('done');
		expect([await status(), await AuditLogModel.countDocuments()]).toEqual(['deleted', 1]);
	});

	it('a refund into the wallet at the same moment is never left with a deleted customer unseen', async () => {
		for (let round = 0; round < 6; round += 1) {
			await CustomerModel.updateOne({ _id: 'cus_1' }, { $set: { status: 'active' } });
			await Promise.all([CustomerWalletModel.deleteMany({}), WalletEntryModel.deleteMany({})]);
			const [deleted, paid] = await raceAtOnce(2, (at: number): Promise<unknown> =>
				at ? refund() : copy().softDelete('cus_1', actor),
			);
			// Each ran whole, one after the other: the refund is always there, and a delete after it was refused.
			expect(paid?.ok).toBe(true);
			expect(await wallets.balance('cus_1')).toBe(500);
			expect(await status()).toBe(deleted?.ok ? 'deleted' : 'active');
		}
	});

	it('pressed twice at once deletes once, and stopped before its audit line changes nothing', async () => {
		expect(await said(copy({ stop: true }).softDelete('cus_1', actor))).toContain('stopped');
		expect([await status(), await CustomerWalletModel.countDocuments()]).toEqual(['active', 0]);
		const pressed = await raceAtOnce(2, () => copy().softDelete('cus_1', actor));
		expect(pressed.filter((press) => press.ok)).toHaveLength(1);
		expect([await status(), await AuditLogModel.countDocuments()]).toEqual(['deleted', 1]);
	});
});
