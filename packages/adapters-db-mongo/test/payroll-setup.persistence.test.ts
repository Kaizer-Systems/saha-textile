import { PayrollAdvance, PayrollRulesVersion, SalaryTemplate } from '@saha-textile/contracts';
import { PAYROLL_RULES_2026, PAYROLL_SCHEMES_2026 } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import {
	PayrollAdvanceModel,
	PayrollRulesModel,
	SalaryTemplateModel,
	StatutoryFilingModel,
	StatutoryPaymentModel,
} from '../src/models/bank.model';
import {
	MongoPayrollAdvanceRepository,
	MongoPayrollRulesRepository,
	MongoSalaryTemplateRepository,
	MongoStatutoryFilingRepository,
} from '../src/repositories/payroll.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Payroll's rule versions (accounts brief S1), structure templates (S4), returns marked filed (S7) and advances (S9):
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/payroll-setup.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('payroll setup stores (integration, rs0)', () => {
	const at = '2026-12-01T06:00:00.000Z';
	/** Ids and periods no other suite uses, so only this file's rows are cleared and listed. */
	const PERIODS = [
		'pf:2099-01',
		'pf:2099-02',
		'tds:2099-01',
		'pt:2098-12:19',
		'pt:2098-12:27',
		'lwf:2098-12',
		'esi:2098-11',
	];
	const wipe = () =>
		Promise.all([
			PayrollRulesModel.deleteMany({ _id: { $regex: /^prs_dbtest_/ } }),
			SalaryTemplateModel.deleteMany({ _id: { $regex: /^sst_dbtest_/ } }),
			StatutoryFilingModel.deleteMany({ _id: { $in: PERIODS } }),
			StatutoryPaymentModel.deleteMany({ _id: { $regex: /^(pf:2099-0[12]|pt:2098-12)(:|$)/ } }),
			PayrollAdvanceModel.deleteMany({ _id: { $regex: /^adv_dbtest_/ } }),
		]);

	beforeAll(async () => {
		await connectMongo();
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	describe('rule versions', () => {
		const repo = new MongoPayrollRulesRepository();
		const version = (from: string) =>
			PayrollRulesVersion.parse({
				...PAYROLL_RULES_2026,
				...PAYROLL_SCHEMES_2026,
				ptSlabs: [...PAYROLL_RULES_2026.ptSlabs],
				lwfMonths: [...PAYROLL_SCHEMES_2026.lwfMonths],
				from,
				id: `prs_dbtest_${from}`,
				createdAt: at,
			});

		it('keeps one version per starting day and lists them oldest first', async () => {
			await repo.insert(version('2099-10-01'));
			await repo.insert(version('2099-04-01'));
			const mine = (await repo.list()).filter((v) => v.id.startsWith('prs_dbtest_'));
			expect(mine.map((v) => v.from)).toEqual(['2099-04-01', '2099-10-01']);
			expect(mine[0]).toEqual(version('2099-04-01'));
			await expect(repo.insert(version('2099-04-01'))).rejects.toThrow('payroll_rules_from_taken');
		});

		it('passes on any other failure to save', async () => {
			const noId = repo.insert({ ...version('2099-12-01'), id: undefined as never });
			await expect(noId).rejects.toThrow();
			await expect(noId).rejects.not.toThrow('payroll_rules_from_taken');
		});
	});

	describe('structure templates', () => {
		const repo = new MongoSalaryTemplateRepository();
		const template = (id: string, name: string, version = 0) =>
			SalaryTemplate.parse({
				id: `sst_dbtest_${id}`,
				name,
				components: [
					{ head: 'basic', how: 'percent', value: 50 },
					{ head: 'special', how: 'rest' },
				],
				createdAt: at,
				updatedAt: at,
				version,
			});

		it('keeps templates, lists them by name, and saves over the version read', async () => {
			await repo.insert(template('b', 'Shop staff'));
			await repo.insert(template('a', 'Office staff'));
			const mine = (await repo.list()).filter((t) => t.id.startsWith('sst_dbtest_'));
			expect(mine.map((t) => t.name)).toEqual(['Office staff', 'Shop staff']);
			expect(await repo.get('sst_dbtest_b')).toEqual(template('b', 'Shop staff'));
			expect(await repo.get('sst_dbtest_gone')).toBeNull();
			expect((await repo.save(template('b', 'Counter staff'), 0)).version).toBe(1);
			expect(await repo.get('sst_dbtest_b')).toMatchObject({ name: 'Counter staff', version: 1 });
			await expect(repo.save(template('b', 'Too late'), 0)).rejects.toThrow('salary_template_changed');
		});
	});

	describe('returns marked filed', () => {
		const repo = new MongoStatutoryFilingRepository();
		const filing = (kind: 'pf' | 'tds', period: string) => ({
			kind,
			period,
			filedOn: '2099-03-14',
			reference: `TRRN-${period}`,
			filedBy: 'adm_ca',
			filedAt: at,
		});

		it('marks each return filed once, and lists them newest period first without their key', async () => {
			await repo.insert(filing('pf', '2099-01'));
			await repo.insert(filing('pf', '2099-02'));
			await repo.insert(filing('tds', '2099-01'));
			const mine = (await repo.list()).filter((f) => f.period.startsWith('2099-'));
			expect(mine.map((f) => [f.kind, f.period])).toEqual([
				['pf', '2099-02'],
				['pf', '2099-01'],
				['tds', '2099-01'],
			]);
			expect(mine[0]).toEqual(filing('pf', '2099-02'));
			expect(mine[0]).not.toHaveProperty('_id');
			await expect(repo.insert(filing('pf', '2099-01'))).rejects.toThrow('statutory_already_filed');
		});

		it('marks professional tax filed once per State, and a return with no State by its period alone (brief 25 ST2)', async () => {
			const state = (stateCode: string | null) => ({
				...filing('pf', '2098-12'),
				kind: 'pt' as const,
				stateCode,
			});
			await repo.insert(state('19'));
			await repo.insert(state('27'));
			await repo.insert({ ...state(null), kind: 'lwf' });
			const ids = await StatutoryFilingModel.find({ period: '2098-12' }, { _id: 1 })
				.sort({ _id: 1 })
				.lean()
				.exec();
			expect(ids.map((row) => row._id)).toEqual(['lwf:2098-12', 'pt:2098-12:19', 'pt:2098-12:27']);
			expect((await repo.list()).find((f) => f.stateCode === '27')).toEqual(state('27'));
			await expect(repo.insert(state('19'))).rejects.toThrow('statutory_already_filed');
			await expect(repo.insert({ ...state(null), kind: 'lwf' })).rejects.toThrow('statutory_already_filed');
		});
	});

	describe('returns paid (F-19)', () => {
		const repo = new MongoStatutoryFilingRepository();
		const tx = new MongoTransactionManager();
		const payment = (
			kind: 'pf' | 'pt' | 'esi',
			period: string,
			stateCode: string | null,
			reference = `TRRN-${period}`,
		) => ({
			kind,
			period,
			stateCode,
			paidOn: '2099-03-10',
			reference,
			amountPaise: 642_200,
			interestPaise: 8_250,
			damagesPaise: 0,
			paidFromLedgerId: 'led_hdfc',
			voucherId: `jv_${period}`,
			paidBy: 'adm_ca',
			paidAt: at,
		});

		it('keeps each challan of a return once, in a transaction or not, keyed by its return and reference, newest period first', async () => {
			expect(COLLECTION_NAMES.StatutoryPayment).toBe('statutoryPayments');
			await repo.insertPayment(payment('pf', '2099-01', null));
			await tx.withTransaction(async (context) => {
				await repo.insertPayment(payment('pt', '2098-12', '19'), context);
				await repo.insert(
					{
						kind: 'esi',
						period: '2098-11',
						filedOn: '2099-01-10',
						reference: 'ESIC',
						filedBy: null,
						filedAt: at,
					},
					context,
				);
			});
			// A second challan for January's PF (arrears): its own row.
			await repo.insertPayment(payment('pf', '2099-01', null, 'TRRN-ARREARS'));
			const mine = (await repo.payments()).filter((p) => p.period.startsWith('2099-') || p.period === '2098-12');
			expect(mine).toEqual(
				expect.arrayContaining([
					payment('pf', '2099-01', null),
					payment('pf', '2099-01', null, 'TRRN-ARREARS'),
					payment('pt', '2098-12', '19'),
				]),
			);
			expect(mine.map((p) => p.period)).toEqual(['2099-01', '2099-01', '2098-12']);
			expect(mine[0]).not.toHaveProperty('_id');
			const ids = await StatutoryPaymentModel.find({ _id: { $regex: /^(pf:2099-01|pt:2098-12)/ } }, { _id: 1 })
				.sort({ _id: 1 })
				.lean()
				.exec();
			expect(ids.map((row) => row._id)).toEqual([
				'pf:2099-01:TRRN-2099-01',
				'pf:2099-01:TRRN-ARREARS',
				'pt:2098-12:19:TRRN-2098-12',
			]);
			expect((await repo.list()).some((f) => f.period === '2098-11' && f.kind === 'esi')).toBe(true);
			await expect(repo.insertPayment(payment('pf', '2099-01', null))).rejects.toThrow('statutory_already_paid');
			await expect(repo.insertPayment(payment('pt', '2098-12', '19'))).rejects.toThrow('statutory_already_paid');
		});
	});

	describe('advances', () => {
		const repo = new MongoPayrollAdvanceRepository();
		const tx = new MongoTransactionManager();
		const advance = (id: string, employeeId: string, givenOn: string) =>
			PayrollAdvance.parse({
				id: `adv_dbtest_${id}`,
				employeeId,
				givenOn,
				amountPaise: 500_000,
				ledgerId: 'led_cash',
				voucherId: `jv_${id}`,
				note: '',
				createdBy: 'adm_clerk',
				createdAt: at,
			});

		it('keeps advances, in a transaction or not, and lists them by the day given, for one person or all', async () => {
			await repo.insert(advance('b', 'emp_dbtest_priya', '2099-11-03'));
			await tx.withTransaction((context) => repo.insert(advance('a', 'emp_dbtest_priya', '2099-09-03'), context));
			await repo.insert(advance('c', 'emp_dbtest_rahul', '2099-10-01'));
			expect((await repo.list('emp_dbtest_priya')).map((a) => a.id)).toEqual(['adv_dbtest_a', 'adv_dbtest_b']);
			const all = (await repo.list()).filter((a) => a.id.startsWith('adv_dbtest_'));
			expect(all.map((a) => a.givenOn)).toEqual(['2099-09-03', '2099-10-01', '2099-11-03']);
			expect(all[0]).toEqual(advance('a', 'emp_dbtest_priya', '2099-09-03'));
			expect(await repo.onVoucher('jv_a')).toEqual(all[0]);
			expect(await repo.onVoucher('jv_none_dbtest')).toBeNull();
		});

		it('marks one undone once: whoever comes second changes nothing', async () => {
			await repo.insert(advance('undo', 'emp_dbtest_undo', '2099-11-03'));
			const undone = { on: '2099-11-05', reason: 'Entered twice', at, by: 'adm_a', voucherId: 'jv_undo' };
			const answers = await Promise.all([
				repo.markUndone('adv_dbtest_undo', undone),
				repo.markUndone('adv_dbtest_undo', undone),
			]);
			expect(answers.sort()).toEqual([false, true]);
			const later = { ...undone, reason: 'Again' };
			expect(await tx.withTransaction((context) => repo.markUndone('adv_dbtest_undo', later, context))).toBe(
				false,
			);
			expect(await repo.markUndone('adv_dbtest_none', undone)).toBe(false);
			expect((await repo.list('emp_dbtest_undo'))[0]?.undone).toEqual(undone);
		});
	});
});
