import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoAuditLogRepository,
	MongoEmployeeRepository,
	MongoPayrollRunRepository,
} from '@saha-textile/adapters-db-mongo';
import { AdvanceGive, DateRulesWrite, EmployeeEdit, EmployeeWrite, PayrollRun } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DateRulesSettingsService } from '../src/date-rules/date-rules-settings.service';
import { PeopleDateRecords } from '../src/date-rules/records-people';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { bootOn, canRun, owner, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';
import { refusedDay } from './date-rules-memory';

/**
 * A person's own days (date rules, Part 9, Q19): the whole API on a replica set with the law's own ages, called as a
 * script would call it. A refused save leaves the person as they were.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_employee_days_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/employee-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_employee_days_test';
const START = '2026-11-01';
const TODAY = '2026-12-01';

describe.skipIf(!canRun())('the days of a person on the payroll', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payroll = () => service(app, PayrollService);
	const staff = new MongoEmployeeRepository();
	const stored = async (id: string) => (await staff.list()).find((one) => one.id === id);
	const write = (name: string, over: Record<string, unknown>) =>
		EmployeeWrite.parse({
			name,
			locationId: shop.storeId,
			joinedOn: TODAY,
			pfOn: false,
			esiOn: false,
			structure: { basic: 10_000, special: 10_000 },
			...over,
		});
	const hire = (name: string, over: Record<string, unknown> = {}) =>
		payroll().createEmployee(write(name, over), new Date(), owner);
	const change = async (id: string, over: Record<string, unknown>) => {
		const { name, version, joinedOn, dateOfBirth, leftOn } = (await stored(id)) as never as Record<string, unknown>;
		const edit = EmployeeEdit.parse({
			...write(name as string, { joinedOn, dateOfBirth, leftOn, ...over }),
			version,
		});
		return payroll().updateEmployee(id, edit, new Date(), owner);
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('hires nobody younger than the law’s 14, and an adolescent only until the company says 18', async () => {
		const before = (await staff.list()).length;
		// 13 on 1 December 2026; 14 on 10 February 2027.
		expect(await refusedDay(hire('Rina Das', { dateOfBirth: '2013-02-10' }))).toEqual({
			code: 'date_under_age',
			path: 'joinedOn',
			field: 'employee.joinedOn',
			sent: TODAY,
			first: '2027-02-10',
			last: '2027-12-01',
		});
		expect((await staff.list()).length).toBe(before);
		// 16 years old.
		const { id } = await hire('Rafiq Ali', { dateOfBirth: '2010-05-03' });

		const settings = service(app, DateRulesSettingsService);
		const { updatedAt: _at, updatedBy: _by, ...own } = (await settings.view()).settings;
		await settings.save(DateRulesWrite.parse({ ...own, youngestAge: 18, countRollDays: null }), owner.userId);
		expect(await service(app, PeopleDateRecords).dayRules()).toMatchObject({ today: TODAY, own: 18 });
		expect(await refusedDay(hire('Mita Roy', { dateOfBirth: '2010-05-03' }))).toMatchObject({
			code: 'date_under_age',
		});
		// Who is already employed is not touched: their record is still saved, and their birth date still guarded.
		expect(await refusedDay(change(id, { department: 'Counter' }))).toBe('taken');
		expect(await refusedDay(change(id, { dateOfBirth: '2010-05-04' }))).toMatchObject({
			path: 'dateOfBirth',
			last: '2008-12-01',
		});
		expect(await stored(id)).toMatchObject({ dateOfBirth: '2010-05-03', department: 'Counter' });
	});

	it('a joining can’t pass an advance already given, nor a leaving lie before the joining', async () => {
		const { id } = await hire('Asha Das', { joinedOn: START, dateOfBirth: '1990-05-03' });
		const { version } = (await stored(id)) as { version: number };
		await service(app, PayrollAdvancesService).give(
			id,
			AdvanceGive.parse({
				givenOn: '2026-11-25',
				amountINR: 2_000,
				perMonthINR: 500,
				ledgerId: shop.bankId,
				version,
			}),
			owner,
		);
		expect(await refusedDay(change(id, { joinedOn: '2026-11-26' }))).toMatchObject({
			code: 'date_after_event',
			last: '2026-11-25',
		});
		expect(await refusedDay(change(id, { leftOn: '2026-10-31' }))).toMatchObject({
			code: 'date_before_event',
			path: 'leftOn',
			first: START,
		});
		expect(await stored(id)).toMatchObject({ joinedOn: START, leftOn: null });
		expect(await refusedDay(change(id, { leftOn: '2027-01-31' }))).toBe('taken');
		expect((await stored(id))?.leftOn).toBe('2027-01-31');
	});

	it('writes who changed the pay in the form, with the save or not at all', async () => {
		const { id } = await hire('Mitali Roy', { joinedOn: START, dateOfBirth: '1991-05-03' });
		const lines = async () =>
			(
				await new MongoAuditLogRepository().list({
					action: 'payroll.employee.pay',
					entityId: id,
					audience: 'admin',
					page: 1,
					pageSize: 10,
				})
			).items;
		const kept = { joinedOn: START, dateOfBirth: '1991-05-03' };
		await change(id, { ...kept, department: 'Counter' });
		expect(await lines()).toEqual([]);
		const pay = { ...kept, structure: { basic: 12_000, special: 10_000 } };
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(change(id, pay)).rejects.toThrow('the server stopped');
		expect((await stored(id))?.structure).toMatchObject({ basic: 10_000 });
		await change(id, pay);
		expect(await lines()).toEqual([
			expect.objectContaining({
				actorUserId: owner.userId,
				entityType: 'employee',
				metadata: { name: 'Mitali Roy' },
				diffs: [{ field: 'structure.basic', before: 10_000, after: 12_000 }],
			}),
		]);
		expect((await stored(id))?.structure).toMatchObject({ basic: 12_000 });
		// Changed by the system itself, with nobody signed in: the line names nobody.
		const raised = EmployeeEdit.parse({
			...write('Mitali Roy', { ...kept, structure: { basic: 13_000, special: 10_000 } }),
			version: (await stored(id))?.version,
		});
		await payroll().updateEmployee(id, raised);
		expect(await lines()).toContainEqual(expect.objectContaining({ actorUserId: null, entityId: id }));
	});

	it('takes a declaration for last year until payroll keeps its March as approved', async () => {
		const runs = new MongoPayrollRunRepository();
		const at = '2026-04-01T05:00:00.000Z';
		const march = PayrollRun.parse({
			id: 'run_march_2026',
			month: '2026-03',
			status: 'draft',
			rows: [],
			rulesFrom: '2025-04-01',
			createdAt: at,
			updatedAt: at,
			version: 0,
		});
		const declared = (rentMonthlyINR: number) => ({
			joinedOn: '2026-03-02',
			taxDeclarations: [{ year: '2025-26', regime: 'old', rentMonthlyINR }],
		});
		// No payroll of March yet, then only a draft of it.
		const { id } = await hire('Kabir Sen', declared(9_000));
		const kept = await runs.save(march, null);
		expect(await refusedDay(hire('Nila Bose', declared(8_000)))).toBe('taken');
		await runs.save({ ...kept, status: 'approved' }, kept.version);
		expect(await refusedDay(hire('Tuli Dey', declared(7_000)))).toEqual({
			code: 'date_before_now',
			path: 'taxDeclarations.0.year',
			field: 'employee.taxYear',
			sent: '2025-26',
			first: '2026-27',
			last: '2027-28',
		});
		expect((await staff.list()).some(({ name }) => name === 'Tuli Dey')).toBe(false);
		// The one on file is still put right, for Form 16.
		expect(await refusedDay(change(id, declared(9_500)))).toBe('taken');
		expect((await stored(id))?.taxDeclarations).toMatchObject([{ year: '2025-26', rentMonthlyINR: 9_500 }]);
	});

	it('of two copies that change the joining and the leaving past each other, one is refused', async () => {
		const { id } = await hire('Sohini Pal', { joinedOn: START, dateOfBirth: '1992-05-03' });
		const { version } = (await stored(id)) as { version: number };
		const sent = [{ joinedOn: '2026-11-25' }, { leftOn: '2026-11-20' }];
		const ended = await raceAtOnce(2, (index: number) =>
			payroll().updateEmployee(
				id,
				EmployeeEdit.parse({
					...write('Sohini Pal', { joinedOn: START, dateOfBirth: '1992-05-03', ...sent[index] }),
					version,
				}),
				new Date(),
				owner,
			),
		);
		expect(ended.filter((one) => one.ok)).toHaveLength(1);
		const after = await stored(id);
		expect(after?.leftOn === null || (after?.leftOn as string) >= (after?.joinedOn as string)).toBe(true);
	});
});
