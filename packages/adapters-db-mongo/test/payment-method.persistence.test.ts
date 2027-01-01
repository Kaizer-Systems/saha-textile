import type { PaymentMethodNode } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { LedgerEntryModel, PaymentModel } from '../src/models/orders-build.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import { PaymentMethodModel } from '../src/models/payment-method.model';
import { MongoPaymentMethodRepository } from '../src/repositories/payment-method.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Settings › Payment methods (brief 26 revision 9) in MongoDB:
 *   node scripts/secrets/test-login.mjs run saha_textile_payment_methods_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/payment-method.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('payment methods (integration, rs0)', () => {
	const repo = new MongoPaymentMethodRepository();
	const tx = new MongoTransactionManager();
	const at = '2026-11-30T06:00:00.000Z';
	const row = (id: string, over: Partial<PaymentMethodNode> = {}): PaymentMethodNode => ({
		id,
		parentId: null,
		kind: 'card',
		systemKey: null,
		name: { en: id, bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: null,
		provider: null,
		merchantId: null,
		terminalId: null,
		upiId: null,
		paysInto: [],
		charges: null,
		gateway: null,
		used: false,
		version: 0,
		createdAt: at,
		updatedAt: at,
		updatedBy: null,
		...over,
	});

	beforeAll(async () => {
		await connectMongo();
		await PaymentMethodModel.syncIndexes();
		await PaymentMethodModel.deleteMany({});
	});
	afterAll(async () => {
		await PaymentMethodModel.deleteMany({});
		await disconnectMongo();
	});

	it('keeps each set-up method once, saves over the version read, marks rows used and removes one', async () => {
		await repo.insert([]);
		await repo.insert([
			row('pm_card', { systemKey: 'card', order: 2, name: { en: 'Card', bn: 'কার্ড' } }),
			row('pm_cash', { kind: 'cash', systemKey: 'cash', order: 0 }),
			row('pm_pine', { parentId: 'pm_card', provider: 'Pine Labs' }),
		]);
		await expect(repo.insert([row('pm_card2', { systemKey: 'card' })])).rejects.toThrow();
		// Set order first, then id: Cash and Pine Labs share 0.
		expect((await repo.list()).map((r) => r.id)).toEqual(['pm_cash', 'pm_pine', 'pm_card']);
		const saved = await tx.withTransaction(async (context) => {
			const pine = (await repo.get('pm_pine', context)) as PaymentMethodNode;
			return repo.save({ ...pine, terminalId: null, merchantId: '4471 0092' }, 0, context);
		});
		expect(saved.version).toBe(1);
		await expect(repo.save({ ...saved, merchantId: 'stale' }, 0)).rejects.toThrow('payment_method_changed');
		await repo.markUsed([]);
		await repo.markUsed(['pm_pine', 'pm_card']);
		await repo.markUsed(['pm_pine']);
		expect((await repo.get('pm_pine'))?.used).toBe(true);
		expect((await repo.get('pm_card'))?.name).toEqual({ en: 'Card', bn: 'কার্ড' });
		await repo.remove('pm_cash');
		expect(await repo.get('pm_cash')).toBeNull();
	});

	it('holds a method for a step: of two at the same moment the second runs again on what the first saved', async () => {
		await repo.insert([row('pm_upi', { kind: 'upi', systemKey: 'upi' })]);
		let runs = 0;
		const inside = (id: string) =>
			tx.withTransaction(async (context) => {
				runs += 1;
				await repo.hold('pm_upi', context);
				const under = (await repo.list(context)).filter((r) => r.parentId === 'pm_upi').length;
				await repo.insert([row(id, { kind: 'upi', parentId: 'pm_upi', order: under })], context);
			});
		await Promise.all([inside('pm_qr1'), inside('pm_qr2')]);
		const made = (await repo.list()).filter((r) => r.parentId === 'pm_upi');
		expect(made.map((r) => r.order)).toEqual([0, 1]);
		expect(runs).toBeGreaterThanOrEqual(2);
		// Held, nothing of the row itself is different, and one that isn't there is no fault.
		expect(await repo.get('pm_upi')).toEqual(row('pm_upi', { kind: 'upi', systemKey: 'upi' }));
		await repo.hold('pm_gone');
		expect(await repo.get('pm_gone')).toBeNull();
	});

	it('says the last day some rows took money that stands, wherever it was recorded', async () => {
		const own = /^taken_/;
		const wipe = () =>
			Promise.all(
				[PaymentModel, LedgerEntryModel, PaymentDisputeModel].map((model) =>
					model.collection.deleteMany({ _id: own as never }),
				),
			);
		await wipe();
		const payment = (_id: string, receivedOn: string, over: object) => ({
			_id: `taken_${_id}`,
			state: 'received',
			receivedOn,
			methodId: 'row_card',
			gatewayKey: `taken:${_id}`,
			...over,
		});
		await PaymentModel.collection.insertMany([
			payment('1', '2026-11-03', { instrumentId: 'row_p1' }),
			payment('2', '2026-11-05', { instrumentId: 'row_p1', state: 'partRefunded' }),
			// Taken back, another machine's, and one marked with the method alone.
			payment('3', '2026-11-20', { instrumentId: 'row_p1', state: 'void' }),
			payment('4', '2026-11-21', { instrumentId: 'row_p2' }),
			payment('5', '2026-11-22', { instrumentId: null }),
		] as never[]);
		expect(await repo.lastTaken(['row_p1'])).toBe('2026-11-05');
		expect(await repo.lastTaken(['row_card'])).toBe('2026-11-22');
		expect(await repo.lastTaken(['row_p1', 'row_p2'])).toBe('2026-11-21');
		expect(await repo.lastTaken(['row_none'])).toBeNull();
		// A receipt on a business's account, of half past midnight in India; a later one whose cheque came back.
		const receipt = (n: string, at: string, over: object = {}) => ({
			_id: `taken_led_${n}`,
			kind: 'receipt',
			documentId: `taken_rcpt_${n}`,
			at,
			landsBy: { methodId: 'row_card', instrumentId: 'row_p1' },
			...over,
		});
		await LedgerEntryModel.collection.insertMany([
			receipt('1', '2026-11-08T19:00:00.000Z'),
			receipt('2', '2026-11-10T06:00:00.000Z'),
			receipt('3', '2026-11-11T06:00:00.000Z', { kind: 'receiptReversed', documentId: 'taken_rcpt_2' }),
		] as never[]);
		expect(await repo.lastTaken(['row_p1'])).toBe('2026-11-09');
		// Money paid back after a lost dispute: the row's own, not the other one's in the same dispute.
		await PaymentDisputeModel.collection.insertOne({
			_id: 'taken_pdp',
			recoveries: [
				{ on: '2026-11-12', methodId: 'row_card', instrumentId: 'row_p1' },
				{ on: '2026-11-14', methodId: 'row_card' },
			],
		} as never);
		expect(await repo.lastTaken(['row_p1'])).toBe('2026-11-12');
		await wipe();
	});
});
