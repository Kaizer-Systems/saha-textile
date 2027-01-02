import { AccountsTemplate, LawUpdateSettings, TemplateInstall } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { AccountsTemplateModel, LedgerSettingModel, TemplateInstallModel } from '../src/models/ledger.model';
import {
	MongoAccountsTemplateRepository,
	MongoLawUpdatesRepository,
	MongoTemplateInstallRepository,
} from '../src/repositories/ledger.repository';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Accounts templates and installs (accounts templates T2) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_templates_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/accounts-templates.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('accounts templates persistence (integration, rs0)', () => {
	const at = '2026-11-24T10:00:00.000Z';
	const models = [AccountsTemplateModel, TemplateInstallModel];
	const template = AccountsTemplate.parse({
		id: 'tpl_ch_prop',
		code: 'CH-PROP',
		kind: 'chart',
		name: "Proprietor's capital and drawings",
		appliesTo: { all: false, kinds: ['proprietorship'] },
		versions: [
			{
				version: 1,
				validFrom: '2026-04-01',
				publishedAt: at,
				content: {
					kind: 'chart',
					groups: [{ key: 'capital_account', name: 'Capital account', nature: 'liability' }],
					ledgers: [{ key: 'drawings', name: 'Drawings', groupKey: 'capital_account', roles: ['drawings'] }],
				},
			},
		],
		createdAt: at,
		updatedAt: at,
	});
	const wipe = () =>
		Promise.all([...models.map((m) => m.deleteMany({})), LedgerSettingModel.deleteMany({ _id: 'lawUpdates' })]);

	beforeAll(async () => {
		await connectMongo();
		await Promise.all(models.map((m) => m.syncIndexes()));
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('keeps templates by unique code and saves only over the copy read', async () => {
		const templates = new MongoAccountsTemplateRepository();
		await templates.insert(template);
		await templates.insert({
			...template,
			id: 'tpl_ch_common',
			code: 'CH-COMMON',
			appliesTo: { all: true, kinds: [] },
		});
		await expect(templates.insert({ ...template, id: 'tpl_other' })).rejects.toThrow('duplicate_template_code');
		await expect(templates.insert({ ...template, id: 'tpl_bad', code: undefined as never })).rejects.toThrow(
			/code/,
		);
		expect((await templates.list()).map((t) => t.code)).toEqual(['CH-COMMON', 'CH-PROP']);
		const later = '2026-11-24T11:00:00.000Z';
		await templates.save({ ...template, name: 'Capital and drawings', updatedAt: later }, at);
		await expect(templates.save({ ...template, name: 'Lost' }, at)).rejects.toThrow('template_changed');
		const read = await templates.findByCode('CH-PROP');
		expect(read).toMatchObject({ id: 'tpl_ch_prop', name: 'Capital and drawings', updatedAt: later });
		expect(read?.versions[0]?.content).toMatchObject({ kind: 'chart', ledgers: [{ roles: ['drawings'] }] });
		expect(await templates.findByCode('CH-LLP')).toBeNull();
	});

	it('reads a rule set a newer release wrote, without the terms this one does not know', async () => {
		const tds = { effect: 'deduct', form: '26Q', deductedFrom: 'us', aTermOfLater: { any: 'shape' } };
		const entry = {
			key: 'operator_sales',
			name: 'Sales',
			from: '2026-04-01',
			ratePercent: 1,
			source: 'Test',
			limitINR: 0,
			tds,
		};
		await AccountsTemplateModel.create({
			_id: 'tpl_rs_later',
			...template,
			id: undefined,
			code: 'RS-LATER',
			kind: 'taxRules',
			versions: [
				{ ...template.versions[0], content: { kind: 'taxRules', list: 'tds', entries: [entry], later: true } },
			],
		});
		const read = await new MongoAccountsTemplateRepository().findByCode('RS-LATER');
		const content = read?.versions[0]?.content;
		const terms = content?.kind === 'taxRules' ? content.entries[0]?.tds : null;
		expect(terms).toMatchObject({ effect: 'deduct', form: '26Q', deductedFrom: 'us', tanNeeded: true });
		expect(terms).not.toHaveProperty('aTermOfLater');
	});

	it('keeps one install per template code', async () => {
		const installs = new MongoTemplateInstallRepository();
		const install = TemplateInstall.parse({ code: 'CH-PROP', version: 1, installedAt: at });
		await installs.save(install);
		await installs.save({ ...install, code: 'CH-COMMON' });
		await installs.save({ ...install, version: 2, installedBy: 'usr_owner' });
		const plain = { reason: '', waiting: null, notNow: null };
		expect(await installs.list()).toEqual([
			{ code: 'CH-COMMON', version: 1, installedAt: at, installedBy: null, ...plain },
			{ code: 'CH-PROP', version: 2, installedAt: at, installedBy: 'usr_owner', ...plain },
		]);
	});

	it('keeps who installed a version, a waiting law update and a "Not now" (RI)', async () => {
		const installs = new MongoTemplateInstallRepository();
		const install = TemplateInstall.parse({
			code: 'RS-LIMITS',
			version: 3,
			installedAt: at,
			actor: { by: 'release', release: '20261212-090000-abcdef12', reason: 'new_rule_set' },
			waiting: {
				version: 4,
				documents: 2,
				keptLocked: 1,
				cause: 'documents',
				since: at,
				release: '20261212-090000-abcdef12',
			},
			notNow: { version: 4, at, by: 'usr_ca', reason: 'After the CA reads it' },
		});
		await installs.save(install);
		expect((await installs.list()).find((row) => row.code === 'RS-LIMITS')).toEqual(install);
	});

	it('reads the law updates setting as automatic until saved, and saves only over the copy read (RI)', async () => {
		const settings = new MongoLawUpdatesRepository();
		expect(await settings.get()).toEqual(LawUpdateSettings.parse({}));
		const first = LawUpdateSettings.parse({
			lawUpdates: 'always_ask',
			revision: 1,
			updatedAt: '2026-12-12T10:00:00.000Z',
			updatedBy: 'usr_ca',
		});
		await settings.save(first, null);
		await expect(settings.save(first, null)).rejects.toThrow('law_updates_changed');
		const second = {
			...first,
			lawUpdates: 'automatic' as const,
			revision: 2,
			updatedAt: '2026-12-12T11:00:00.000Z',
		};
		await settings.save(second, first.updatedAt);
		await expect(settings.save(first, first.updatedAt)).rejects.toThrow('law_updates_changed');
		expect(await settings.get()).toEqual(second);
		await expect(settings.save({ ...first, updatedAt: { bad: true } as never }, 'x' as never)).rejects.toThrow();
	});
});
