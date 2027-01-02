import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { EmployeeWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { type Books, bootOn, canRun, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * The pension scheme's end on the whole API and a replica set: the ages come from the labour law rules the company has
 * installed, the day is kept with the run, and the PF return and the books follow it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_pension_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/payroll-pension-scheme-replica-set.test.ts
 *
 * Worked by hand, a month, all of the pay basic and in PF:
 * - Mita, 58 on 10 January 2027, ₹25,000: PF 3,000 from each side, professional tax 130, net 21,870. The pension share of
 *   the employer's 3,000: in January 8.33% of 25,000 × 9 ÷ 31 (₹7,258), 605; in February nothing.
 * - Binu, not in the pension scheme, ₹20,000: PF 2,400 from each side, professional tax 130, net 17,470.
 * - Together: salaries 45,000, net 39,340, professional tax 260. The employer's PF 5,400, 500 for the administration
 *   charges and 225 for EDLI, 6,125; so 11,525 goes to the PF office, the same in both months.
 */
const DATABASE = 'saha_textile_pension_test';

describe.skipIf(!canRun())('the pension scheme’s end in the payroll', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let store = '';
	const payroll = () => service(app, PayrollService);
	const clock = (day: string) => vi.setSystemTime(new Date(`${day}T12:30:00+05:30`));
	const step = async (month: string, over: object) => {
		const kept = await payroll().getRun(month, owner);
		const write = { bankLedgerId: null, paidOn: null, version: kept?.version, ...over };
		return payroll().step(month, write as never, owner);
	};
	/** A month from its attendance to the books. */
	const post = async (month: string, days: number) => {
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= days; n += 1)
			await attendance.markEveryone(owner, store, `${month}-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, month);
		await payroll().prepare(month);
		await step(month, { to: 'approved', publish: { keepFigures: [] } });
		await step(month, { to: 'posted' });
	};
	/** Each person's row as the database keeps it: the pension share in rupees, their last day in the scheme, its wages. */
	const kept = async (month: string) => {
		const run = await getMongoose().connection.collection('payrollRuns').findOne({ month });
		const rows = (run?.rows ?? []) as Record<string, unknown>[];
		return Object.fromEntries(
			rows.map((row) => [row.name, [Number(row.epsPaise) / 100, row.pensionTo, row.epsWagesPaise]]),
		);
	};
	const returned = async (month: string) =>
		(await service(app, PayrollReturnsService).file('pf', month)).text
			.trim()
			.split(/\r?\n/)
			.map((line) => line.split('#~#').slice(1))
			.sort();
	const after = (months: number) => ({
		'Salaries and wages': rs(months * 45_000),
		'Employer PF contribution': rs(months * 6_125),
		'PF payable': rs(-months * 11_525),
		'Professional tax payable': rs(-months * 260),
		'Salary payable': rs(-months * 39_340),
	});

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		clock('2027-01-01');
		const made = await oneStore(app, '2027-01-01');
		[books, store] = [made.books, made.storeId];
		await service(app, CompanyService).saveFeatures(
			{ locations: true, stores: true, payroll: true, pf: true },
			OWNER_ID,
			true,
			null,
		);
		const hire = (name: string, basic: number, over: object) =>
			payroll().createEmployee(
				EmployeeWrite.parse({
					name,
					locationId: store,
					joinedOn: '2027-01-01',
					esiOn: false,
					structure: { basic },
					...over,
				}),
			);
		await hire('Mita Pal', 25_000, { dateOfBirth: '1969-01-10', uan: '100200300400' });
		await hire('Binu Das', 20_000, { inPensionScheme: false, uan: '100200300500' });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('pays the share of the days before the birthday in January and none in February, on the same PF payable', async () => {
		clock('2027-02-01');
		await post('2027-01', 31);
		expect(await kept('2027-01')).toEqual({
			'Mita Pal': [605, '2027-01-09', 725_806],
			'Binu Das': [0, null, undefined],
		});
		expect(await returned('2027-01')).toEqual([
			['BINU DAS', '20000', '20000', '0', '20000', '2400', '0', '2400', '0', '0'],
			['MITA PAL', '25000', '25000', '7258', '25000', '3000', '605', '2395', '0', '0'],
		]);
		expect(await books.trial('2027-01-31')).toEqual(after(1));

		clock('2027-03-01');
		await post('2027-02', 28);
		expect(await kept('2027-02')).toEqual({ 'Mita Pal': [0, null, undefined], 'Binu Das': [0, null, undefined] });
		expect(await returned('2027-02')).toEqual([
			['BINU DAS', '20000', '20000', '0', '20000', '2400', '0', '2400', '0', '0'],
			['MITA PAL', '25000', '25000', '0', '25000', '3000', '0', '3000', '0', '0'],
		]);
		expect(await books.trial('2027-02-28')).toEqual(after(2));
	});
});
