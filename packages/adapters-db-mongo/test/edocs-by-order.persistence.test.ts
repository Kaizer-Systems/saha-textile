import { EDocument } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { EDocumentModel } from '../src/models/edocs.model';
import { MongoEDocRepository } from '../src/repositories/edocs.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * E-way bill actions (EW1): an order's active e-way bill, whichever of its invoices it was made for:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/edocs-by-order.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('an order’s active e-doc (integration, rs0)', () => {
	const P = runPrefix('edoc_order');
	const repo = new MongoEDocRepository();
	const doc = (id: string, patch: Partial<EDocument>) =>
		EDocument.parse({
			id: `${P}${id}`,
			kind: 'eWayBill',
			gstin: '19DBYPS6736R1ZZ',
			documentType: 'taxInvoice',
			documentId: `${P}inv_${id}`,
			documentNumber: 'TI/26-27/000131',
			documentDate: '2098-11-30',
			orderId: `${P}ord_1`,
			path: 'manual',
			status: 'active',
			ewbNumber: '14102345678901',
			createdAt: '2098-11-30T11:01:00.000Z',
			createdBy: 'usr_owner',
			...patch,
		});

	beforeAll(async () => {
		await connectMongo();
		await repo.insert(doc('old', { status: 'cancelled', createdAt: '2098-11-29T11:01:00.000Z' }));
		await repo.insert(doc('now', {}));
		await repo.insert(doc('irn', { kind: 'eInvoice', ewbNumber: null, irn: 'a'.repeat(64) }));
	});
	afterAll(async () => {
		await EDocumentModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('finds the order’s active e-way bill, not a cancelled one or another kind, and none for another order', async () => {
		expect((await repo.findActiveByOrder('eWayBill', `${P}ord_1`))?.id).toBe(`${P}now`);
		expect((await repo.findActiveByOrder('eInvoice', `${P}ord_1`))?.id).toBe(`${P}irn`);
		expect(await repo.findActiveByOrder('eWayBill', `${P}ord_2`)).toBeNull();
	});

	it('lists active e-way bills ending in a window, soonest first (EW5)', async () => {
		await repo.insert(doc('late', { validUntil: '2098-12-04T18:29:59.000Z' }));
		await repo.insert(doc('soon', { validUntil: '2098-12-03T18:29:59.000Z' }));
		await repo.insert(doc('gone', { validUntil: '2098-12-03T18:29:59.000Z', status: 'cancelled' }));
		await repo.insert(doc('past', { validUntil: '2098-12-01T18:29:59.000Z' }));
		const ending = await repo.eWayBillsEnding('2098-12-02T00:00:00.000Z', '2098-12-05T00:00:00.000Z', 50);
		expect(ending.map((d) => d.id).filter((id) => id.startsWith(P))).toEqual([`${P}soon`, `${P}late`]);
		expect(await repo.eWayBillsEnding('2098-12-02T00:00:00.000Z', '2098-12-05T00:00:00.000Z', 1)).toHaveLength(1);
	});
});
