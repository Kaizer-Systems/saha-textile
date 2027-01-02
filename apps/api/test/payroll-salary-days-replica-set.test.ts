import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	BankLineLink,
	DayChangeWrite,
	EmployeeEdit,
	EmployeeWrite,
	JournalVoucherWrite,
	LocationUpdate,
	LocationWrite,
} from '@saha-textile/contracts';
import type { EmployeeRepository, PayrollRunRepository } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { ReconcileService } from '../src/banks/reconcile.service';
import { StatementsService } from '../src/banks/statements.service';
import { CompanyService } from '../src/company/company.service';
import { EMPLOYEE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../src/infra/tokens';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { LocationsService } from '../src/locations/locations.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { type Books, bootOn, canRun, key, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * The days a shop pays its salaries on, through the whole API on a replica set: on the last working day of a month that
 * ends on a closed one (January 2027, whose 31st is a Sunday), and on the 2nd or the 5th of the next month (February and
 * March). The salary cost, PF and TDS stay in the month worked, the money leaves on its own day, the bank's line finds
 * it, and the books balance after each step.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_salary_days_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/payroll-salary-days-replica-set.test.ts
 *
 * Worked by hand, a month:
 * - Asha, in the shop that shuts on Sundays, ₹20,000, all of it basic, in PF: PF 2,400, professional tax 130, net 17,470.
 * - Bina, in the shop open every day, ₹8,00,000: three months of the year make 24,00,000, less 75,000 is 23,25,000: tax
 *   20,000 + 40,000 + 60,000 + 80,000 + 25% of 3,25,000 (81,250) = 2,81,250, with 4% cess 2,92,500, so 97,500 a month;
 *   professional tax 200, net 7,02,300.
 * - Together: salaries 8,20,000, net 7,19,770, professional tax 330. The employer's PF 2,400, 500 for the
 *   administration charges and 100 for EDLI, 3,000; so 5,400 goes to the PF office.
 */
const DATABASE = 'saha_textile_salary_days_test';
const NET = 719_770;
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6];

describe.skipIf(!canRun())('the days salaries are booked and paid on', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let bank = '';
	const shops: string[] = [];
	const ids = { asha: '', bina: '' };
	const payroll = () => service(app, PayrollService);
	const attendance = () => service(app, AttendanceDaysService);
	const clock = (day: string, time = '12:30') => vi.setSystemTime(new Date(`${day}T${time}:00+05:30`));
	const run = async (month: string) => {
		const kept = await payroll().getRun(month, owner);
		if (!kept) throw new Error(`no run for ${month}`);
		return kept;
	};
	const step = async (month: string, over: object) =>
		payroll().step(
			month,
			{ bankLedgerId: null, paidOn: null, version: (await run(month)).version, ...over } as never,
			owner,
		);
	const publish = async (month: string) => {
		await step(month, { to: 'approved', publish: { keepFigures: [] } });
		return step(month, { to: 'posted' });
	};
	const pay = (month: string, paidOn: string) => step(month, { to: 'paid', bankLedgerId: bank, paidOn });
	const present = async (month: string, last: number) => {
		for (let n = 1; n <= last; n += 1)
			for (const shop of shops)
				await attendance().markEveryone(owner, shop, `${month}-${String(n).padStart(2, '0')}`, {
					status: 'present',
					reason: 'Full attendance',
				});
	};
	const sunday31 = (change: object) =>
		attendance().change(
			owner,
			ids.bina,
			'2027-01-31',
			DayChangeWrite.parse({ reason: 'Asked for it', version: null, ...change }),
		);
	const vouchers = () => getMongoose().connection.collection('journalVouchers').countDocuments();
	/** The books after so many months of salaries, `owed` of them not paid yet. */
	const after = (months: number, owed = 0) => ({
		Capital: rs(-5_000_000),
		'HDFC current account': rs(5_000_000 - (months - owed) * NET),
		'Salaries and wages': rs(months * 820_000),
		'Employer PF contribution': rs(months * 3_000),
		'PF payable': rs(-months * 5_400),
		'TDS payable': rs(-months * 97_500),
		'Professional tax payable': rs(-months * 330),
		...(owed ? { 'Salary payable': rs(-owed * NET) } : {}),
	});

	beforeAll(async () => {
		// What a bank account is sealed with; without it none is kept.
		process.env.PAYROLL_PII_KEY = Buffer.alloc(32, 7).toString('base64');
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		clock('2027-01-01');
		const made = await oneStore(app, '2027-01-01');
		books = made.books;
		bank = made.bankId;
		await service(app, CompanyService).saveFeatures(
			{ locations: true, stores: true, payroll: true, pf: true, tds: true },
			OWNER_ID,
			true,
			null,
		);
		const hours = (closed: number[]) =>
			ALL_WEEK.map((day) => ({ day, open: !closed.includes(day), from: '10:00', to: '19:00' }));
		const locations = service(app, LocationsService);
		const first = (await locations.list(owner)).find(({ id }) => id === made.storeId);
		await locations.update(
			made.storeId,
			LocationUpdate.parse({ ...first, hours: hours([0]), expectedUpdatedAt: first?.updatedAt }),
			OWNER_ID,
		);
		const second = await locations.create(
			LocationWrite.parse({
				name: 'Second store',
				shortCode: 'TWO',
				warehouse: true,
				store: true,
				address: '5 Gariahat Road',
				pin: '700019',
				city: 'Kolkata',
				stateCode: '19',
				gstRegistrationId: made.registrationId,
				hours: hours([]),
			}),
			OWNER_ID,
		);
		shops.push(made.storeId, second.id);
		const hire = async (over: object) =>
			(
				await payroll().createEmployee(
					EmployeeWrite.parse({ joinedOn: '2027-01-01', dateOfBirth: '1990-05-01', esiOn: false, ...over }),
				)
			).id;
		ids.asha = await hire({
			name: 'Asha Das',
			locationId: shops[0],
			uan: '100200300400',
			structure: { basic: 20_000 },
		});
		ids.bina = await hire({
			name: 'Bina Roy',
			locationId: shops[1],
			pan: 'ABCPR1234B',
			pfOn: false,
			structure: { basic: 800_000 },
		});
		const { ledgers } = await service(app, LedgerService).chart();
		const capital = ledgers.find(({ name }) => name === 'Capital')?.id ?? '';
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: '2027-01-01',
				narration: 'Money put in',
				lines: [
					{ ledgerId: bank, locationId: shops[0], debitPaise: rs(5_000_000) },
					{ ledgerId: capital, locationId: shops[0], creditPaise: rs(5_000_000) },
				],
			}),
			owner,
		);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('January waits on Saturday while the Sunday is a working day for one of them', async () => {
		clock('2027-01-30', '18:00');
		await present('2027-01', 30);
		// Bina's shop is open on Sunday the 31st: Bina takes that day as leave, so the month can be locked on Saturday.
		await sunday31({ status: 'leave', leaveKey: 'CL' });
		await attendance().lock(owner, '2027-01');
		await payroll().prepare('2027-01');
		const before = await vouchers();
		expect((await run('2027-01')).postHold).toEqual({
			code: 'payroll_month_not_over',
			params: { month: '2027-01' },
		});
		await expect(publish('2027-01')).rejects.toMatchObject({
			response: { issues: [{ code: 'payroll_month_not_over' }] },
		});
		expect([(await run('2027-01')).status, await vouchers()]).toEqual(['draft', before]);
	});

	it('is booked and paid that Saturday once the Sunday is a day off for both', async () => {
		await sunday31({ status: 'weekly_off', version: 0 });
		await payroll().prepare('2027-01');
		expect((await run('2027-01')).postHold).toBeNull();
		await publish('2027-01');
		expect(await books.trial('2027-01-29')).toEqual({
			Capital: rs(-5_000_000),
			'HDFC current account': rs(5_000_000),
		});
		expect(await books.trial('2027-01-30')).toEqual(after(1, 1));
		await pay('2027-01', '2027-01-30');
		expect(await books.trial('2027-01-30')).toEqual(after(1));
	});

	it('February is booked once by two at the same moment, on its own last day, and paid on 2 March; March’s on 31 March, paid on 5 April', async () => {
		clock('2027-03-02');
		await present('2027-02', 28);
		await attendance().lock(owner, '2027-02');
		await payroll().prepare('2027-02');
		await step('2027-02', { to: 'approved', publish: { keepFigures: [] } });
		const { version } = await run('2027-02');
		const post = { to: 'posted' as const, bankLedgerId: null, paidOn: null, version };
		const ended = await raceAtOnce(2, () => payroll().step('2027-02', post, owner));
		expect(ended.filter((one) => one.ok)).toHaveLength(1);
		await pay('2027-02', '2027-03-02');
		expect(await books.trial('2027-02-28')).toEqual(after(2, 1));
		expect(await books.trial('2027-03-01')).toEqual(after(2, 1));
		expect(await books.trial('2027-03-02')).toEqual(after(2));

		clock('2027-04-05');
		await present('2027-03', 31);
		await attendance().lock(owner, '2027-03');
		await payroll().prepare('2027-03');
		await publish('2027-03');
		await pay('2027-03', '2027-04-05');
		// The year ends owing March's salaries, which are a cost of that year.
		expect(await books.trial('2027-03-31')).toEqual(after(3, 1));
		expect((await books.trial('2027-04-05'))['Salary payable']).toBeUndefined();
	});

	it('keeps each month’s TDS and PF in that month, due in the next', async () => {
		const tds = (await service(app, TdsService).payable()).filter(({ code }) => code === '392');
		expect(tds.map(({ month, deductedINR, dueOn }) => [month, deductedINR, dueOn]).sort()).toEqual([
			['2027-01', 97_500, '2027-02-07'],
			['2027-02', 97_500, '2027-03-07'],
			['2027-03', 97_500, '2027-04-30'],
		]);
		const pf = (await service(app, PayrollReturnsService).returns()).filter(({ kind }) => kind === 'pf');
		expect(pf.map(({ period, amountPaise, due }) => [period, amountPaise, due]).sort()).toEqual([
			['2027-01', rs(5_400), '2027-02-15'],
			['2027-02', rs(5_400), '2027-03-15'],
			['2027-03', rs(5_400), '2027-04-15'],
		]);
	});

	it('prints on each payslip the month worked and the day paid, numbered in the year of that day', async () => {
		const returns = service(app, PayrollReturnsService);
		const slip = async (month: string) => {
			const kept = await run(month);
			const { netPaise } = await returns.payslip(month, ids.asha);
			const number = kept.rows.find(({ employeeId }) => employeeId === ids.asha)?.payslipNo ?? '';
			return [kept.paidOn, netPaise, /2[67]-?2[78]/.exec(number)?.[0]];
		};
		const [january, february, march] = [await slip('2027-01'), await slip('2027-02'), await slip('2027-03')];
		expect(january.slice(0, 2)).toEqual(['2027-01-30', rs(17_470)]);
		expect(february.slice(0, 2)).toEqual(['2027-03-02', rs(17_470)]);
		expect(march.slice(0, 2)).toEqual(['2027-04-05', rs(17_470)]);
		expect(january[2]).toBe(february[2]);
		expect(march[2]).not.toBe(february[2]);
	});

	it('finds each payment for its line of the bank statement, or takes it linked by hand', async () => {
		const [account] = (await service(app, BanksService).list(owner)).items;
		const id = account?.id ?? '';
		const line = (date: string, text: string) => ({
			date,
			description: text,
			reference: '',
			outPaise: rs(NET),
			inPaise: 0,
			balancePaise: null,
		});
		await service(app, StatementsService).save(
			id,
			{
				fileName: 'hdfc.csv',
				openingPaise: rs(5_000_000),
				closingPaise: rs(5_000_000 - 3 * NET),
				lines: [
					line('2027-01-30', 'BULK SALARIES JAN'),
					line('2027-03-02', 'BULK SALARIES FEB'),
					line('2027-04-05', 'BULK NEFT 0504'),
				],
			},
			owner,
		);
		const reconcile = service(app, ReconcileService);
		for (const [from, to, paid, tab] of [
			['2027-01-01', '2027-01-31', '2027-01', 'suggested'],
			['2027-03-01', '2027-03-31', '2027-02', 'suggested'],
			// A line that says nothing of salaries is left to a person, on whatever day it is.
			['2027-04-01', '2027-04-30', '2027-03', 'unmatched'],
		] as const) {
			const period = { from, to };
			const voucherIds = [(await run(paid)).payVoucherId ?? ''];
			const shown = (await reconcile.view(id, { ...period, tab })).items;
			expect(shown).toHaveLength(1);
			if (tab === 'suggested') await reconcile.accept(id, shown[0]?.id ?? '', period, owner);
			else await reconcile.link(id, shown[0]?.id ?? '', BankLineLink.parse({ voucherIds }), owner);
			const [done] = (await reconcile.view(id, { ...period, tab: 'accepted' })).items;
			expect(done?.match).toMatchObject({ voucherIds });
		}
	});

	it('keeps on a payslip what was paid: once by two at the same moment, not at all when it stops, and not what is saved after it', async () => {
		const edit = async (over: object) => {
			const asha = await app.get<EmployeeRepository>(EMPLOYEE_REPOSITORY, { strict: false }).get(ids.asha);
			return payroll().updateEmployee(ids.asha, EmployeeEdit.parse({ ...asha, ...over }), new Date(), owner);
		};
		const kept = async (month: string) =>
			(await run(month)).rows.find(({ employeeId }) => employeeId === ids.asha)?.onPayslip;
		await edit({ designation: 'Sales associate', bankAccount: '50100012345678', ifsc: 'HDFC0000123' });
		clock('2027-05-03');
		await present('2027-04', 30);
		await attendance().lock(owner, '2027-04');
		await payroll().prepare('2027-04');
		await publish('2027-04');
		const approved = await kept('2027-04');
		expect(approved).toMatchObject({
			designation: 'Sales associate',
			ratesPaise: { basic: rs(20_000) },
			workplace: 'One store',
			leftOn: null,
		});
		// Another post, another name of the shop and a leaving date after the approval: the month approved keeps its own.
		await edit({ designation: 'Store manager', leftOn: '2027-05-31' });
		const locations = service(app, LocationsService);
		const shop = (await locations.list(owner)).find(({ id }) => id === shops[0]);
		await locations.update(
			shop?.id ?? '',
			LocationUpdate.parse({
				...shop,
				name: 'One store, Kolkata',
				expectedUpdatedAt: shop?.updatedAt,
				// Payslips of the earlier months carry it.
				change: { kind: 'day', on: '2027-05-03' },
			}),
			OWNER_ID,
		);

		const write = { to: 'paid' as const, bankLedgerId: bank, paidOn: '2027-05-03' };
		const { version } = await run('2027-04');
		const before = [await run('2027-04'), await vouchers()];
		const runs = app.get<PayrollRunRepository>(PAYROLL_RUN_REPOSITORY, { strict: false });
		vi.spyOn(runs, 'save').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(payroll().step('2027-04', { ...write, version }, owner)).rejects.toThrow('the server stopped');
		expect([await run('2027-04'), await vouchers()]).toEqual(before);

		const ended = await raceAtOnce(2, () => payroll().step('2027-04', { ...write, version }, owner));
		expect(ended.filter((one) => one.ok)).toHaveLength(1);
		const paid = { ...approved, paidTo: { account: 'XXXXXXXXXX5678', ifsc: 'HDFC0000123' } };
		expect(await kept('2027-04')).toEqual(paid);

		await edit({ bankAccount: '30200099994821', ifsc: 'SBIN0000001' });
		expect(await kept('2027-04')).toEqual(paid);
		const slip = await service(app, PayrollReturnsService).payslip('2027-04', ids.asha);
		expect(slip).toMatchObject({ paidTo: { bank: 'HDFC Bank', last4: '5678' }, location: 'One store' });
	});
});
