import {
	CashTurnModel,
	GstReturnDraftModel,
	MongoCashRepository,
	MongoGstReturnDraftRepository,
	MongoTaxInvoiceRepository,
	MongoTransactionManager,
	TaxInvoiceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { GstReturnDraft } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { GSTIN, gstReturnBooks, paper } from './api-books-gst-returns';

/**
 * A leaf of the paper book entered in one copy of the app while the other approves the GSTR-1 of the leaf's own month,
 * on the real replica set: the leaf is in that return's figures, or it goes to the next return, never into neither or
 * both. The invoices, the drafts, the turns and the transactions are the real ones.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_paper_months_test -- pnpm --filter @saha-textile/api exec vitest run test/paper-months-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_paper_months_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const listed = (draft: GstReturnDraft) => draft.summary.find(({ table }) => table === '4A')?.records;

describe.skipIf(!hasMongoEnv())('a leaf entered while its month’s GSTR-1 is approved (integration, rs0)', () => {
	const stores = [TaxInvoiceModel, GstReturnDraftModel, CashTurnModel];
	const invoices = new MongoTaxInvoiceRepository();
	const copy = () =>
		gstReturnBooks('monthly', {
			invoices: [],
			stores: {
				drafts: new MongoGstReturnDraftRepository(),
				invoices: new MongoTaxInvoiceRepository(),
				cash: new MongoCashRepository(),
				transactions: new MongoTransactionManager(),
			},
		});

	beforeAll(async () => {
		await connectMongo();
		if (getMongoose().connection.name !== 'saha_textile_paper_months_test')
			throw new Error('not the test database');
		for (const model of stores) await model.syncIndexes();
	}, 180_000);
	beforeEach(async () => {
		for (const model of stores) await model.collection.deleteMany({});
		await invoices.insert(paper('TI/1', '2026-11-10', 1000));
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	it.each([1, 2, 3, 4, 5, 6])('puts it in one return and only one (round %i)', async () => {
		const [counter, office] = [copy(), copy()];
		const draft = await office.prepare('GSTR-1', '2026-11', undefined, '2026-12-08');
		expect(listed(draft)).toBe(1);

		const [entered, approved] = await raceAtOnce<unknown>(2, (index) =>
			index === 0
				? counter.enter(paper('HB/0041', '2026-11-28', 5000), '2026-12-10')
				: office.approved(draft, '2026-12-10'),
		);
		expect(entered?.ok).toBe(true);
		const [leaf] = (await invoices.listForGstin(GSTIN, '2026-11-28', '2026-11-28')).map((one) => one.reportedIn);
		const kept = await new MongoGstReturnDraftRepository().get(draft.id);
		if (approved?.ok) {
			expect([leaf, kept?.status]).toEqual(['2026-12', 'approved']);
		} else {
			expect(approved?.error).toMatchObject({ response: { message: 'gst_return_figures_changed' } });
			expect([leaf, kept?.status]).not.toContain('approved');
			expect(leaf).toBeUndefined();
			expect(listed(await office.prepare('GSTR-1', '2026-11', undefined, '2026-12-10'))).toBe(2);
		}
		const december = await office.prepare('GSTR-1', '2026-12');
		expect(listed(december)).toBe(approved?.ok ? 1 : 0);
	});

	it('approves a return once when both copies press at the same moment', async () => {
		const [one, two] = [copy(), copy()];
		const draft = await one.prepare('GSTR-1', '2026-11', undefined, '2026-12-08');
		const results = await raceAtOnce(2, (index) => (index === 0 ? one : two).approved(draft, '2026-12-10'));
		const stopped = results.filter((result) => !result.ok);
		for (const { error } of stopped)
			expect(['gst_draft_changed', 'gst_return_wrong_step']).toContain(
				(error as { response: { message: string } }).response.message,
			);
		expect(stopped.length).toBe(1);
		// Prepared, checked and approved, each saved once.
		expect(await new MongoGstReturnDraftRepository().get(draft.id)).toMatchObject({
			status: 'approved',
			version: 2,
		});
	});
});
