import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { DocumentSignatureModel } from '../src/models/bank.model';
import { MongoDocumentSignatureRepository } from '../src/repositories/document-signature.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** PD6 (payroll documents brief): saved signatures against the real replica set, on this run's rows only. */
describe.runIf(hasMongoEnv())('saved signatures (rs0)', () => {
	const P = runPrefix('dsig').replace(/[^a-zA-Z0-9-]/g, '-');
	const repo = new MongoDocumentSignatureRepository();
	const at = (day: number) => `2026-12-0${day}T06:00:00.000Z`;

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await DocumentSignatureModel.deleteMany({ _id: new RegExp(`^dsg_${P}`) }).exec();
		await disconnectMongo();
	});

	it('saves signatures, finds one, and lists the newest first', async () => {
		const older = {
			id: `dsg_${P}older`,
			name: 'Moulik Patra',
			title: 'Proprietor',
			savedAt: at(1),
			savedBy: 'adm_owner',
			savedByName: 'Moulik Patra',
		};
		const newer = { ...older, id: `dsg_${P}newer`, name: 'Arindam Sen', title: '', savedAt: at(2) };
		expect(await repo.create(older)).toEqual(older);
		await repo.create(newer);
		expect(await repo.findById(older.id)).toEqual(older);
		expect(await repo.findById(`dsg_${P}none`)).toBeNull();
		const mine = (await repo.list()).filter((row) => row.id.startsWith(`dsg_${P}`));
		expect(mine.map((row) => row.id)).toEqual([newer.id, older.id]);
	});
});
