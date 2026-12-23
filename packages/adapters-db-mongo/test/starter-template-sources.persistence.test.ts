import { starterTemplates } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { fitStarterTemplateSources } from '../src/migrations/starter-template-sources';
import { AccountsTemplateModel } from '../src/models/index';
import { MongoAccountsTemplateRepository } from '../src/repositories/ledger.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Migration 0029 against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_gc_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/starter-template-sources.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('starter template sources fit the template (migration 0029, rs0)', () => {
	const at = '2026-12-19T00:00:00.000Z';
	const shipped = starterTemplates(at).find((t) => t.code === 'CH-COMMON');
	const wipe = () => AccountsTemplateModel.deleteMany({});

	beforeAll(async () => {
		await connectMongo();
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('gives an over-long starter version the shipped words, leaves the rest, and changes nothing a second time', async () => {
		if (!shipped) throw new Error('CH-COMMON ships');
		const { id, ...rest } = shipped;
		const versions = rest.versions.map((v) =>
			v.version === 13 ? { ...v, source: 'x'.repeat(511), notes: 'y'.repeat(1001) } : v,
		);
		await AccountsTemplateModel.create([{ _id: id, ...rest, versions }]);
		await AccountsTemplateModel.create([
			{
				_id: 'tpl_own',
				...rest,
				code: 'CH-OWN',
				versions: [{ ...rest.versions[0], source: 'z'.repeat(600) }],
			},
		]);
		const repository = new MongoAccountsTemplateRepository();
		await expect(repository.list()).rejects.toThrow();
		expect(await fitStarterTemplateSources()).toBe("fitted 1 starter template version to the template's limits");
		const doc = await AccountsTemplateModel.findById(id)
			.lean<{ versions: { version: number; source: string; notes: string }[] }>()
			.exec();
		const v13 = doc?.versions.find((v) => v.version === 13);
		const starter13 = shipped.versions.find((v) => v.version === 13);
		expect(v13).toMatchObject({ source: starter13?.source, notes: starter13?.notes });
		expect(await fitStarterTemplateSources()).toBe("fitted 0 starter template versions to the template's limits");
		// A template no starter ships keeps its own words for a person to fix.
		const own = await AccountsTemplateModel.findById('tpl_own').lean<{ versions: { source: string }[] }>().exec();
		expect(own?.versions[0]?.source).toHaveLength(600);
		await AccountsTemplateModel.deleteOne({ _id: 'tpl_own' });
		await AccountsTemplateModel.updateOne({ _id: id }, { $unset: { versions: '' } });
		expect(await fitStarterTemplateSources()).toBe("fitted 0 starter template versions to the template's limits");
	});
});
