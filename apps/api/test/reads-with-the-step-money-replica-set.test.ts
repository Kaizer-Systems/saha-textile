import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoSelfInvoiceRepository, SelfInvoiceModel } from '@saha-textile/adapters-db-mongo';
import { SelfInvoiceWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, owner, refusal, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * What a money step judges by is read in the step's own transaction, on the whole API and the replica set: another
 * person's save that lands between the reading and the step's own writes is either seen or makes the step run again.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_reads_money_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/reads-with-the-step-money-replica-set.test.ts
 */
const DATABASE = 'saha_textile_reads_money_test';
const START = '2026-04-01';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('a money step reads what it judges by with itself', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('issues one self-invoice for a supplier and month, of two people issuing at the same moment', async () => {
		const invoices = at(SelfInvoicesService);
		const supplierId = await shop.business({ kind: 'unregistered', gstin: null }, null);
		const draft = () =>
			invoices.create(
				SelfInvoiceWrite.parse({
					supplierId,
					ruleKey: 'shop_rent',
					forMonth: '2026-11',
					receivedOn: '2026-11-05',
					taxableINR: 2_000,
					locationId: shop.storeId,
				}),
				owner,
			);
		const [mine, theirs] = [await draft(), await draft()];
		const issue = ({ id, version }: { id: string; version: number }) => invoices.issue(id, version, owner);
		const read = meanwhile(MongoSelfInvoiceRepository.prototype, 'forSupplier', 'after', () => issue(theirs));

		expect(await refusal(issue(mine))).toBe('self_invoice_same_month');
		// Mine read, theirs read, and mine again: the number they took had moved on.
		expect(read.calls()).toBe(3);
		expect(await SelfInvoiceModel.countDocuments({ supplierId, status: 'issued' })).toBe(1);
	});
});
