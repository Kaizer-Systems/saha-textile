import {
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	MongoAccountsTemplateRepository,
	MongoTdsRepository,
	MongoTemplateInstallRepository,
} from '@saha-textile/adapters-db-mongo';
import { TdsDeduction, TemplateInstall, type AccountsTemplate, type TaxRuleSetContent } from '@saha-textile/contracts';
import { entriesInForce, ruleRef, runReleaseSteps, starterTemplates } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { templateInstallsReleaseStep } from '../src/accounts-templates/template-installs-release';

/**
 * 2 Jan 2027: version 5 of the TDS sections (RS-TDS) on books that stand at version 4, with a deduction recorded under
 * it. The release's own step takes it up, as any law version that changes no recorded document: nobody has to install it.
 * On a replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/tds-sections-release-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_tds_release_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(!hasMongoEnv())('a release on books at version 4 of the TDS sections', () => {
	const SET = 'RS-TDS';
	const AT = '2026-12-26T00:00:00.000Z';
	const shipped = starterTemplates(AT);
	const at4 = (template: AccountsTemplate): AccountsTemplate =>
		template.code === SET
			? { ...template, versions: template.versions.filter(({ version }) => version <= 4) }
			: template;
	const entries4 = (
		shipped.find(({ code }) => code === SET)?.versions.find(({ version }) => version === 4)
			?.content as TaxRuleSetContent
	).entries;
	const templates = new MongoAccountsTemplateRepository();
	const installs = new MongoTemplateInstallRepository();
	const tds = new MongoTdsRepository();
	const installed = async () => (await installs.list()).find(({ code }) => code === SET);
	const release = (id: string) => runReleaseSteps([templateInstallsReleaseStep(id)], () => undefined);

	const entry = entriesInForce(entries4, '2026-12-10', { kind: 'proprietorship', deductor: 'individual_huf' }).find(
		({ key }) => key === 'contractor_other_payment',
	);
	if (!entry) throw new Error('version 4 has the contractor’s section');
	const deduction = TdsDeduction.parse({
		id: 'tds_kept',
		date: '2026-12-10',
		supplierId: 'sup_1',
		partyName: 'Rina Dutta',
		partyPan: 'ABCDE1234F',
		key: entry.key,
		code: entry.code,
		name: entry.name,
		baseINR: 50_000,
		ratePercent: 2,
		amountINR: 1_000,
		noPan: false,
		source: { type: 'supplierPayment', id: 'pay_1', number: 'SP/26-27/000001' },
		rule: ruleRef(SET, 4, entries4, entry),
		createdAt: AT,
		createdBy: null,
	});

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.dropDatabase();
		for (const template of shipped) await templates.insert(at4(template));
		for (const { code, versions } of shipped.map(at4))
			await installs.save(
				TemplateInstall.parse({
					code,
					version: versions.at(-1)?.version,
					installedAt: AT,
					installedBy: null,
				}),
			);
		await tds.insertDeduction(deduction);
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	it('installs version 5 by itself, leaves the deduction as it was kept, and finds nothing to do again', async () => {
		expect((await installed())?.version).toBe(4);
		expect(await release('20270102-170000-first')).toEqual({ ran: ['accounts-templates'], skipped: [] });
		expect(await installed()).toMatchObject({
			version: 5,
			actor: { by: 'release', release: '20270102-170000-first' },
			waiting: null,
		});
		expect(await tds.deductions('2026-12-10', '2026-12-10')).toEqual([deduction]);
		// The new entries are in the library whole, marked as what is only deducted from the company.
		const content = (await templates.findByCode(SET))?.versions.at(-1)?.content as TaxRuleSetContent;
		expect(content.entries.slice(0, entries4.length)).toEqual(entries4);
		expect(
			content.entries.slice(entries4.length).map(({ code, tds: terms }) => [code, terms?.deductedFrom]),
		).toEqual([
			['194-O', 'us'],
			['194-O', 'us'],
			['393', 'us'],
		]);
		expect(await release('20270102-180000-again')).toEqual({ ran: [], skipped: ['accounts-templates'] });
	});
});
