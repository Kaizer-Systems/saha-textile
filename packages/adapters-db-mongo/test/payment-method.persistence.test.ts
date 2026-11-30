import type { PaymentMethodNode } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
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
});
