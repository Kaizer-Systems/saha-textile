import type { BankLine } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { BankLineModel } from '../src/models/bank.model';
import { MongoBankStatementRepository } from '../src/repositories/bank-statement.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * A statement line taken out (FY 2025-26 audit V-15), in MongoDB; only this file's own lines are touched:
 *   node scripts/secrets/test-login.mjs run saha_textile_bank_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/bank-line-removal.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('taking out a statement line (integration, rs0)', () => {
	const repo = new MongoBankStatementRepository();
	const ids = ['bl_v15_wrong', 'bl_v15_kept', 'bl_v15_matched'];
	const line = (id: string): BankLine =>
		({
			id,
			bankAccountId: 'bank_v15',
			date: '2026-03-31',
			description: 'NEFT from the wrong file',
			reference: id,
			outPaise: 0,
			inPaise: 500_000,
			balancePaise: null,
			key: `k_${id}`,
			importId: 'imp_v15',
			status: 'unmatched',
			match: null,
			rejectedKeys: [],
			createdAt: '2026-05-02T06:00:00.000Z',
		}) as BankLine;

	beforeAll(async () => {
		await connectMongo();
		await BankLineModel.deleteMany({ _id: { $in: ids } });
	});
	afterAll(async () => {
		await BankLineModel.deleteMany({ _id: { $in: ids } });
		await disconnectMongo();
	});

	it('takes out the one line, leaving the account’s others', async () => {
		await repo.insertLines(ids.map(line));
		expect(await repo.removeLine('bl_v15_wrong')).toBe(true);
		expect(await repo.line('bl_v15_wrong')).toBeNull();
		expect((await repo.line('bl_v15_kept'))?.id).toBe('bl_v15_kept');
		// Taking out a line already gone does nothing.
		expect(await repo.removeLine('bl_v15_wrong')).toBe(false);
		expect(await repo.line('bl_v15_kept')).not.toBeNull();
		// One matched to entries stays, whatever the caller read before.
		await repo.saveLine({ ...line('bl_v15_matched'), status: 'accepted' });
		expect(await repo.removeLine('bl_v15_matched')).toBe(false);
		expect((await repo.line('bl_v15_matched'))?.status).toBe('accepted');
	});
});
