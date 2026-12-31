import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoEmployeeRepository, MongoPayrollRunRepository } from '@saha-textile/adapters-db-mongo';
import { EmployeeEdit, EmployeeWrite, SalaryRevisionInput } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollService } from '../src/payroll/payroll.service';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { bootOn, canRun, owner, refusal, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A pay typed over in the employee's form after a pay change, on the whole API and a replica set. It used to be taken
 * without a day, and the next payslip paid the difference for the months already paid.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_pay_typed_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/payroll-pay-typed-replica-set.test.ts
 */
const DATABASE = 'saha_textile_pay_typed_test';
const START = '2026-11-01';

describe.skipIf(!canRun())('a pay typed over after a pay change', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payroll = () => service(app, PayrollService);
	const staff = new MongoEmployeeRepository();
	const runs = new MongoPayrollRunRepository();
	const hire = (name: string) =>
		payroll().createEmployee(
			EmployeeWrite.parse({
				name,
				locationId: shop.storeId,
				joinedOn: START,
				dateOfBirth: '1990-05-01',
				structure: { basic: 12_000, special: 8_000 },
			}),
		);
	/** ₹20,000 to ₹22,000 from a day, by Revise pay. */
	const rise = (id: string, from: string) =>
		service(app, SalaryRevisionsService).accept(
			id,
			SalaryRevisionInput.parse({
				way: { kind: 'heads', structure: { basic: 13_200, special: 8_800 } },
				from,
				reason: 'Yearly rise',
			}),
			owner,
		);
	const type = async (id: string, basic: number) => {
		const { ctcYearINR, ...kept } = (await staff.get(id)) as NonNullable<Awaited<ReturnType<typeof staff.get>>>;
		const edit = EmployeeEdit.parse({ ...kept, ctcYearINR, structure: { ...kept.structure, basic } });
		return () => payroll().updateEmployee(id, edit, new Date(), owner);
	};
	const month = async (name: string, days: number) => {
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= days; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `${name}-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, name);
	};
	const approve = async (name: string) => {
		const { version } = (await payroll().getRun(name)) as { version: number };
		return () => payroll().step(name, { to: 'approved', bankLedgerId: null, paidOn: null, version }, owner);
	};
	const paid = async (name: string, id: string) =>
		(await runs.get(name))?.rows.find((row) => row.employeeId === id) as { grossPaise: number };

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, '2027-01-02');
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('is refused once the month is approved; approved and typed at the same moment, only one of the two stands', async () => {
		const people = [];
		for (const name of ['Arup', 'Bina', 'Chitra']) people.push((await hire(name)).id);
		const [arup = '', bina = ''] = people;
		await month('2026-11', 30);
		await payroll().prepare('2026-11');
		await (
			await approve('2026-11')
		)();
		for (const id of people) await rise(id, '2026-12-01');
		await month('2026-12', 31);
		await payroll().prepare('2026-12');

		// A new pay for Bina typed by one copy while the other approves December on the pay before it.
		const [typing, approving] = [await type(bina, 15_200), await approve('2026-12')];
		const ended = await raceAtOnce(2, (at) => (at ? typing() : approving()) as Promise<unknown>);
		expect(ended.filter((one) => one.ok)).toHaveLength(1);
		const run = await runs.get('2026-12');
		const said = (await staff.get(bina)) as NonNullable<Awaited<ReturnType<typeof staff.get>>>;
		// Approved on ₹22,000 with the pay as it was, or typed as ₹24,000 with December still a draft.
		expect([run?.status, said.structure.basic]).toEqual(
			run?.status === 'approved' ? ['approved', 13_200] : ['draft', 15_200],
		);
		if (run?.status === 'draft') {
			await payroll().prepare('2026-12');
			await (
				await approve('2026-12')
			)();
		}
		expect((await paid('2026-12', bina)).grossPaise).toBe((said.structure.basic + 8_800) * 100);

		// Arup's pay typed over now: refused, and January pays him ₹22,000 without a rupee for December.
		expect(await refusal((await type(arup, 15_200))())).toBe('employee_pay_by_revision');
		expect((await staff.get(arup))?.structure.basic).toBe(13_200);
		expect((await payroll().listEmployees(owner)).map((e) => e.payByRevision)).toEqual([true, true, true]);
	});
});
