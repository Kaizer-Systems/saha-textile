import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoEmployeeRepository,
	MongoPayrollRunRepository,
	MongoWageNoticeRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	EmployeeWrite,
	IncrementRowsInput,
	type IncrementRowResult,
	type WageNoticeWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { IncrementsService } from '../src/payroll/increments';
import { PayrollService } from '../src/payroll/payroll.service';
import { WageNoticesService } from '../src/payroll/wage-notices';
import { Books, bootOn, canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * The brief's example on the whole API and a replica set: a notice of 20 Feb 2027 raises the least pay from ₹10,000 to
 * ₹10,400 from 1 January. January is posted. Its run stays as it is, and February's pay is ₹10,800: ₹10,400 and the ₹400
 * of January.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_wage_notice_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/wage-notice-replica-set.test.ts
 */
const DATABASE = 'saha_textile_wage_notice_test';
const START = '2027-01-01';
const NOTICE: WageNoticeWrite = {
	stateCode: '19',
	dated: '2027-02-20',
	number: '12/MW/2W-1/2027',
	from: START,
	levels: { unskilled: rs(10_400) },
};

describe.skipIf(!canRun())('a minimum-wage notice that starts in a month already paid', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let books: Books;
	const payroll = () => service(app, PayrollService);
	const notices = () => service(app, WageNoticesService);
	const runs = new MongoPayrollRunRepository();
	const hire = async (name: string, over: Record<string, unknown> = {}) =>
		(
			await payroll().createEmployee(
				EmployeeWrite.parse({
					name,
					locationId: shop.storeId,
					joinedOn: START,
					pfOn: false,
					esiOn: false,
					skillLevel: 'unskilled',
					structure: { basic: 10_000 },
					...over,
				}),
			)
		).id;
	/** Everyone in every day of the month, then its run worked out, approved and posted. */
	const run = async (month: string, days: number) => {
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= days; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `${month}-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, month);
		let { version } = await payroll().prepare(month);
		for (const to of ['approved', 'posted'] as const)
			({ version } = await payroll().step(month, { to, bankLedgerId: null, paidOn: null, version }, owner));
	};
	/** What Salaries and wages holds on a day, with the whole trial balance at nothing. */
	const salaries = async (day: string) => {
		const trial = await books.trial(day);
		expect(Object.values(trial).reduce((sum, paise) => sum + paise, 0)).toBe(0);
		return trial['Salaries and wages'] ?? 0;
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		books = new Books(app);
		await shop.setUp(START, '2027-02-28');
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('leaves January as it was paid, and February pays ₹10,400 and January’s ₹400, once', async () => {
		const shanti = await hire('Shanti Mondal');
		const bina = await hire('Bina Roy', { leftOn: '2027-01-31' });
		await run('2027-01', 31);
		const january = await runs.get('2027-01');
		const posted = await salaries('2027-01-31');

		// Saved by two copies at the same moment: one notice, and nobody's pay has moved.
		const saves = await raceAtOnce(2, () => notices().save(NOTICE, owner));
		expect(saves.map((one) => one.ok)).toEqual([true, true]);
		expect(await new MongoWageNoticeRepository().list()).toHaveLength(1);
		const view = await notices().view('wn_19_2027-01-01');
		expect(view).toMatchObject({ paidIn: '2027-02', months: ['2027-01'], owedINR: 400, byHandINR: 400 });
		expect(view.people.map((one) => [one.employeeId, one.raise?.owedINR, one.byHand?.inr])).toEqual(
			expect.arrayContaining([
				[shanti, 400, undefined],
				[bina, undefined, 400],
			]),
		);
		const staff = new MongoEmployeeRepository();
		expect((await staff.get(shanti))?.structure.basic).toBe(10_000);

		// Increments filled in from it, accepted by two copies at the same moment: the raise is taken once.
		const cycle = IncrementRowsInput.parse({
			from: view.from,
			reason: 'Minimum-wage notice of 20 Feb 2027',
			rows: view.people.flatMap(({ employeeId, raise }) =>
				raise ? [{ employeeId, way: { kind: 'heads', structure: raise.structure }, from: raise.from }] : [],
			),
		});
		const accepts = await raceAtOnce(2, () => service(app, IncrementsService).accept(cycle, owner));
		const rows = accepts.flatMap((one) => (one as { value: IncrementRowResult[] }).value);
		expect(rows.filter((row) => row.ok)).toHaveLength(1);
		expect(rows).toHaveLength(2);
		expect((await notices().view(view.id)).people.map((one) => one.employeeId)).toEqual([bina]);

		await run('2027-02', 28);
		expect(await runs.get('2027-01')).toEqual(january);
		const february = await runs.get('2027-02');
		expect(february?.rows).toHaveLength(1);
		expect(february?.rows[0]).toMatchObject({
			employeeId: shanti,
			grossPaise: rs(10_800),
			arrearsPaise: rs(400),
			arrearsFor: [{ month: '2027-01', paise: rs(400) }],
		});
		// Dr Salaries and wages ₹10,800 on 28 February; January's posting stands as it did.
		expect(await salaries('2027-01-31')).toBe(posted);
		expect((await salaries('2027-02-28')) - posted).toBe(rs(10_800));
	});
});
