import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { upgradeDocumentFormatsForSignatures } from '../src/migrations/document-formats-signatures';
import { DocumentFormatModel } from '../src/models/index';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** Migration 0020 (payroll documents brief) against the real replica set, on this run's formats only. */
describe.runIf(hasMongoEnv())('saved formats gain the payroll documents brief’s ticks and blocks (rs0)', () => {
	const P = runPrefix('docsig');
	const b = (type: string, fields: string[]) => ({ id: type, type, fields });

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await DocumentFormatModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('upgrades an old letter and packing slip once, and leaves them alone the second time', async () => {
		await DocumentFormatModel.create([
			{
				_id: `${P}letter`,
				doc: 'revisionLetter',
				name: `${P}letter`,
				blocks: [
					b('brand', ['logo', 'shop']),
					b('facts', ['employeeName']),
					b('revision', ['head', 'after']),
					b('signature', ['computerMade', 'signatory']),
				],
			},
			{ _id: `${P}slip`, doc: 'packingSlip', name: `${P}slip`, blocks: [b('signature', ['packedBy'])] },
		]);
		expect(await upgradeDocumentFormatsForSignatures()).toMatch(/^document formats brought up to date: \d+$/);
		const letter = await DocumentFormatModel.findById(`${P}letter`).lean().exec();
		const blocks = letter?.blocks as Array<{ type: string; fields: string[] }>;
		expect(blocks.map((item) => item.type)).toEqual(['brand', 'facts', 'letter', 'revision', 'signature']);
		expect(blocks[0]?.fields).toEqual(['logo', 'shop', 'phone', 'email']);
		const slip = await DocumentFormatModel.findById(`${P}slip`).lean().exec();
		expect((slip?.blocks as Array<{ fields: string[] }>)[0]?.fields).toEqual(['packedBy', 'computerMade']);
		// Run again: nothing of this run's is left to change.
		await upgradeDocumentFormatsForSignatures();
		const again = await DocumentFormatModel.findById(`${P}letter`).lean().exec();
		expect((again?.blocks as unknown[]).length).toBe(5);
	});
});
