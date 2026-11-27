import { IssuedDocument } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { IssuedDocumentModel } from '../src/models/bank.model';
import { MongoIssuedDocumentRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Documents kept as issued (brief 26 N12): a revision letter saved with the format it was given on reads back, and a
 * person's documents list newest first, nobody else's among them:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/issued-documents.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('documents kept as issued (integration, rs0)', () => {
	/** People no other suite uses, so only this file's rows are cleared. */
	const PEOPLE = ['emp_issued_priya', 'emp_issued_amit'];
	const wipe = () => IssuedDocumentModel.deleteMany({ employeeId: { $in: PEOPLE } });
	const letter = (id: string, employeeId: string, ref: string, issuedAt: string) =>
		IssuedDocument.parse({
			id,
			employeeId,
			kind: 'revisionLetter',
			ref,
			issuedAt,
			issuedBy: 'adm_acc',
			formatName: 'Letterhead',
			paper: 'a5',
			blocks: [{ id: 'title', type: 'title', fields: ['month'] }],
			data: { doc: 'revisionLetter', values: { employeeName: 'Priya Das', effectiveFrom: ref } },
		});

	beforeAll(async () => {
		await connectMongo();
		await IssuedDocumentModel.createIndexes();
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('keeps a letter as it was given, and lists a person’s letters newest first', async () => {
		const repo = new MongoIssuedDocumentRepository();
		const april = letter('idoc_it_april', 'emp_issued_priya', '2026-04-01', '2026-03-25T06:00:00.000Z');
		const december = letter('idoc_it_december', 'emp_issued_priya', '2026-12-01', '2026-11-26T06:00:00.000Z');
		expect(await repo.save(april)).toEqual(april);
		await repo.save(december);
		await repo.save(letter('idoc_it_amit', 'emp_issued_amit', '2026-12-01', '2026-11-27T06:00:00.000Z'));
		const priyas = await repo.listFor('emp_issued_priya');
		expect(priyas.map((d) => d.id)).toEqual(['idoc_it_december', 'idoc_it_april']);
		expect(priyas[0]).toEqual(december);
		expect(await repo.listFor('emp_issued_nobody')).toEqual([]);
	});
});
