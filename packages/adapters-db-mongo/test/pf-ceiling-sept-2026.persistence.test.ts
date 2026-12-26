import { PayrollRulesVersion, PayrollRun } from '@saha-textile/contracts';
import { PAYROLL_RULES_2026, PAYROLL_SCHEMES_2026, PF_CEILING_SEPT_2026 } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { bringPfCeilingToPayrollRules, pfCeilingPlan } from '../src/migrations/pf-ceiling-sept-2026';
import { PayrollRulesModel, PayrollRunModel } from '../src/models/bank.model';
import { AuditLogModel } from '../src/models/index';
import { DATA_MIGRATIONS } from '../src/release/data-migrations';
import { MongoPayrollRulesRepository, MongoPayrollRunRepository } from '../src/repositories/payroll.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Release step 0147: the company's own payroll rules get the PF wage ceiling in force from 17 September 2026, ₹25,000 and
 * ₹2,083 to the pension scheme in place of ₹15,000 and ₹1,250. In a database of its own.
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_pf_ceiling`;

const NOW = new Date('2026-12-26T10:00:00.000Z');
const NOTHING = 'no payroll rules of the company’s own need the new PF ceiling';
const RIGHT = { pfWageCapPaise: 25_000_00, epsCapPaise: 2_083_00 };
const version = (from: string, over: Partial<PayrollRulesVersion> = {}) =>
	PayrollRulesVersion.parse({
		...PAYROLL_RULES_2026,
		...PAYROLL_SCHEMES_2026,
		ptSlabs: [...PAYROLL_RULES_2026.ptSlabs],
		lwfMonths: [...PAYROLL_SCHEMES_2026.lwfMonths],
		note: 'Our own',
		createdBy: 'adm_ca',
		createdAt: '2026-04-02T06:00:00.000Z',
		...over,
		from,
		id: `prs_${from}`,
	});

describe('what the company’s own versions need', () => {
	const plan = (stored: PayrollRulesVersion[], used: string[] = []) => {
		const found = pfCeilingPlan(stored, new Set(used));
		const from = (versions: PayrollRulesVersion[]) => versions.map((one) => one.from);
		return { copy: found.copy?.from ?? null, change: from(found.change), look: from(found.look) };
	};

	it('is nothing without a version, or with every version right', () => {
		expect(plan([])).toEqual({ copy: null, change: [], look: [] });
		expect(plan([version('2026-04-01'), version('2026-09-17', RIGHT), version('2027-04-01', RIGHT)])).toEqual({
			copy: null,
			change: [],
			look: [],
		});
		// More than the law asks is the company's own choice.
		expect(plan([version('2026-04-01', { pfWageCapPaise: 30_000_00 })])).toMatchObject({ copy: null, look: [] });
	});

	it('is a copy of the version in force that day, whatever order they are read in', () => {
		expect(plan([version('2026-09-20', RIGHT), version('2026-06-01'), version('2026-04-01')])).toEqual({
			copy: '2026-06-01',
			change: [],
			look: [],
		});
	});

	it('puts a later version right, the one starting that day included, and only names one a payroll has used', () => {
		expect(plan([version('2026-04-01'), version('2026-09-17'), version('2026-10-01')], ['2026-10-01'])).toEqual({
			copy: null,
			change: ['2026-09-17'],
			look: ['2026-10-01'],
		});
	});

	it('names a lower ceiling somebody typed, and never changes it', () => {
		const typed = { pfWageCapPaise: 18_000_00 };
		expect(plan([version('2026-04-01', typed), version('2026-11-01', typed)])).toEqual({
			copy: null,
			change: [],
			look: ['2026-04-01', '2026-11-01'],
		});
		// The ceiling as before, but another figure for the pension scheme: a person's own too.
		expect(plan([version('2026-10-01', { epsCapPaise: 1_300_00 })])).toMatchObject({ look: ['2026-10-01'] });
	});
});

describe.skipIf(!hasMongoEnv() || !ownDatabase)('the PF ceiling in the company’s payroll rules (rs0)', () => {
	const rules = new MongoPayrollRulesRepository();
	const audit = () => AuditLogModel.find({}).sort({ action: 1, entityId: 1 }).lean().exec();
	const run = (month: string, status: PayrollRun['status'], rulesFrom: string) =>
		new MongoPayrollRunRepository().save(
			PayrollRun.parse({
				id: `pay_${month}`,
				month,
				status,
				rows: [],
				rulesFrom,
				createdAt: NOW.toISOString(),
				updatedAt: NOW.toISOString(),
				version: 0,
			}),
			null,
		);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		// A transaction writes to collections that are there.
		for (const model of [PayrollRulesModel, PayrollRunModel, AuditLogModel]) await model.createCollection();
	}, 120_000);
	beforeEach(async () => {
		for (const model of [PayrollRulesModel, PayrollRunModel]) await model.deleteMany({});
		await AuditLogModel.collection.deleteMany({});
	});
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('leaves a company on the built-in rules alone, and is the step of its number', async () => {
		const step = DATA_MIGRATIONS.find((one) => one.id === '0147-pf-ceiling-in-payroll-rules');
		expect(await step?.up()).toBe(NOTHING);
		expect([await rules.list(), await audit()]).toEqual([[], []]);
	});

	it('adds the version from 17 September as a copy with the ceiling alone changed, once, by two releases at once', async () => {
		const mine = version('2026-04-01', { bonusHeadcount: 1, pfRatePct: 10 });
		await rules.insert(mine);
		// September approved on the older rules: neither the run nor the version it names is touched.
		const approved = await run('2026-09', 'approved', '2026-04-01');
		const said = await Promise.all([
			bringPfCeilingToPayrollRules(() => NOW),
			bringPfCeilingToPayrollRules(() => NOW),
		]);
		expect(said.sort()).toEqual([NOTHING, 'payroll rules from 2026-09-17 added, a copy of those from 2026-04-01']);
		expect(await rules.list()).toEqual([
			mine,
			{
				...mine,
				...RIGHT,
				id: 'prs_2026-09-17',
				from: '2026-09-17',
				note: PF_CEILING_SEPT_2026.source,
				createdBy: null,
				createdAt: NOW.toISOString(),
			},
		]);
		expect(await new MongoPayrollRunRepository().get('2026-09')).toEqual(approved);
		const rows = await audit();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			action: 'payroll.rules.add',
			audience: 'system',
			actorUserId: null,
			entityType: 'payrollRules',
			entityId: 'prs_2026-09-17',
			retentionTier: 'financial_security',
			diffs: [
				{ field: 'pfWageCapPaise', before: 15_000_00, after: 25_000_00 },
				{ field: 'epsCapPaise', before: 1_250_00, after: 2_083_00 },
			],
			metadata: {
				from: '2026-09-17',
				copiedFrom: '2026-04-01',
				by: 'release',
				source: PF_CEILING_SEPT_2026.source,
			},
		});
	});

	it('puts later versions right, names the one an approved payroll has used, and says the same of it again', async () => {
		const [october, december] = [version('2026-10-01'), version('2026-12-01')];
		for (const one of [version('2026-04-01'), october, december]) await rules.insert(one);
		await run('2026-10', 'draft', '2026-10-01');
		await run('2026-12', 'posted', '2026-12-01');
		const look = 'left for a person to look at: the rules from 2026-12-01';
		expect(await bringPfCeilingToPayrollRules(() => NOW)).toBe(
			`payroll rules from 2026-09-17 added, a copy of those from 2026-04-01; the ceiling put right in the rules from 2026-10-01; ${look}`,
		);
		const kept = await rules.list();
		expect(kept.map((one) => [one.from, one.pfWageCapPaise, one.epsCapPaise])).toEqual([
			['2026-04-01', 15_000_00, 1_250_00],
			['2026-09-17', 25_000_00, 2_083_00],
			['2026-10-01', 25_000_00, 2_083_00],
			['2026-12-01', 15_000_00, 1_250_00],
		]);
		expect([kept[2], kept[3]]).toEqual([{ ...october, ...RIGHT }, december]);
		expect((await audit()).map((row) => [row.action, row.entityId, row.severity])).toEqual([
			['payroll.rules.add', 'prs_2026-09-17', 'info'],
			['payroll.rules.pf_ceiling', 'prs_2026-10-01', 'info'],
			['payroll.rules.pf_ceiling_to_check', 'prs_2026-12-01', 'warn'],
		]);
		expect(await bringPfCeilingToPayrollRules()).toBe(look);
		expect(await rules.list()).toEqual(kept);
	});
});
