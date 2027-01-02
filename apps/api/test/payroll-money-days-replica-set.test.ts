import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoAuditLogRepository,
	MongoEmployeeRepository,
	MongoPayrollRunRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AdvanceGive,
	BonusPay,
	EmployeeWrite,
	JournalVoucherWrite,
	OverpaymentSettle,
	PayrollRulesWrite,
	StatutoryFiling,
	StatutoryPaymentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { StatutoryPaymentsService } from '../src/payroll/statutory-payments';
import { bootOn, canRun, key, owner, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';
import { refusedDay } from './date-rules-memory';

/**
 * Payroll's money never leaves on a day to come, or before what it pays for: the whole API on a replica set, called as a
 * script would call it. After each refusal the books, the run, the return and the person stand as they did; after each
 * payment they moved by the amount worked by hand beside it, and balance.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_payroll_days_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/payroll-money-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_payroll_days_test';
const START = '2026-11-01';
const TODAY = '2026-12-01';

describe.skipIf(!canRun())('the days payroll’s money leaves on', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let asha = '';
	const payroll = () => service(app, PayrollService);
	const advances = () => service(app, PayrollAdvancesService);
	const statutory = () => service(app, StatutoryPaymentsService);
	const staff = new MongoEmployeeRepository();
	const person = async (id: string) => (await staff.list()).find((one) => one.id === id);
	const vouchers = () => getMongoose().connection.collection('journalVouchers').countDocuments();
	/** What HDFC holds, in rupees, once the trial balance came to nothing. */
	const hdfc = async () => {
		await shop.trial(TODAY);
		return ((await service(app, LedgerService).balances(TODAY, owner))[shop.bankId] ?? 0) / 100;
	};
	/** Each day is refused with the days that would work, and not one entry is posted. */
	const refuses = async (
		send: (day: string) => Promise<unknown>,
		how: { field: string; path: string; first: string; days: Record<string, string> },
	) => {
		const before = [await hdfc(), await vouchers()];
		for (const [sent, code] of Object.entries(how.days))
			expect(await refusedDay(send(sent))).toEqual({
				code,
				path: how.path,
				field: how.field,
				sent,
				first: how.first,
				last: TODAY,
			});
		expect([await hdfc(), await vouchers()]).toEqual(before);
	};
	const hire = async (name: string, over: Record<string, unknown> = {}) =>
		(
			await payroll().createEmployee(
				EmployeeWrite.parse({
					name,
					locationId: shop.storeId,
					joinedOn: START,
					pfOn: false,
					esiOn: false,
					structure: { basic: 10_000, special: 10_000 },
					...over,
				}),
			)
		).id;
	const step = async (to: 'approved' | 'posted' | 'paid', over: Record<string, unknown> = {}) => {
		const { version } = (await payroll().getRun('2026-11')) as { version: number };
		return payroll().step('2026-11', { to, bankLedgerId: null, paidOn: null, version, ...over }, owner);
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true, bonus: true });
		// The company pays the bonus from its first person on, not from the twentieth.
		const rules = service(app, PayrollRulesService);
		const [builtIn] = (await rules.list()).slice(-1);
		await rules.add(PayrollRulesWrite.parse({ ...builtIn, from: '2026-04-01', bonusHeadcount: 1 }), owner);
		asha = await hire('Asha Das');
		const { ledgers } = await service(app, LedgerService).chart();
		const capital = ledgers.find((row) => /capital/i.test(row.name))?.id ?? '';
		// ₹1,00,000 put in by the partners.
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: START,
				narration: 'Money put in',
				lines: [
					{ ledgerId: shop.bankId, locationId: shop.storeId, debitPaise: rs(100_000) },
					{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(100_000) },
				],
			}),
			owner,
		);
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= 30; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `2026-11-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, '2026-11');
		await payroll().prepare('2026-11');
		await step('approved');
		await step('posted');
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('November’s salary: from 1 November to today, once', async () => {
		const pay = (paidOn: string) => step('paid', { bankLedgerId: shop.bankId, paidOn });
		await refuses(pay, {
			field: 'payroll.paidOn',
			path: 'paidOn',
			first: START,
			days: {
				'2026-12-02': 'paid_in_future',
				// The year typed wrong.
				'2027-11-30': 'paid_in_future',
				'2026-10-31': 'date_before_event',
			},
		});
		expect((await payroll().getRun('2026-11'))?.status).toBe('posted');
		// ₹20,000 less West Bengal's professional tax of ₹130. Two copies of the API are asked at the same moment.
		const { version } = (await payroll().getRun('2026-11')) as { version: number };
		const write = { to: 'paid' as const, bankLedgerId: shop.bankId, paidOn: '2026-11-30', version };
		const ended = await raceAtOnce(2, () => payroll().step('2026-11', write, owner));
		expect(ended.filter((one) => one.ok)).toHaveLength(1);
		expect(await hdfc()).toBe(100_000 - 19_870);
		expect((await shop.trial(TODAY))['Salary payable']).toBeUndefined();
		expect(await payroll().getRun('2026-11')).toMatchObject({ status: 'paid', paidOn: '2026-11-30' });
	});

	it('the year’s bonus: from the day the books began to today, once', async () => {
		const held = await hdfc();
		const { restPaise } = await payroll().bonusYear('2026-27');
		// Asha's basic is ₹10,000, counted up to ₹7,000 a month: 8.33% of that is ₹583.10.
		expect(restPaise).toBe(58_310);
		const pay = (paidOn: string) =>
			payroll().payBonus(
				'2026-27',
				BonusPay.parse({ requestKey: key(), bankLedgerId: shop.bankId, paidOn, restPaise }),
				owner,
			);
		await refuses(pay, {
			field: 'payroll.bonusPaidOn',
			path: 'paidOn',
			first: START,
			days: { '2026-12-02': 'paid_in_future', '2027-10-10': 'paid_in_future', '2026-10-31': 'date_before_books' },
		});
		// Two copies pay it at the same moment, each from a form of its own.
		expect((await raceAtOnce(2, () => pay(TODAY))).filter((one) => one.ok)).toHaveLength(1);
		expect(await hdfc()).toBeCloseTo(held - 583.1, 2);
		expect((await shop.trial(TODAY))['Bonus payable']).toBeUndefined();
		expect(await payroll().bonusYear('2026-27')).toMatchObject({ paidPaise: 58_310, restPaise: 0 });
	});

	it('professional tax: filed from the month’s last day, paid from its first, neither on a day to come', async () => {
		const held = await hdfc();
		const file = (filedOn: string) =>
			service(app, PayrollReturnsService).markFiled(
				'pt',
				'2026-11',
				StatutoryFiling.parse({ filedOn, reference: 'GRIPS-1' }),
				owner,
			);
		await refuses(file, {
			field: 'payroll.statutoryFiledOn',
			path: 'filedOn',
			first: '2026-11-30',
			days: { '2026-12-02': 'date_after_today', '2026-11-29': 'date_before_event' },
		});
		const pay = (paidOn: string) =>
			statutory().pay(
				'pt',
				'2026-11',
				StatutoryPaymentWrite.parse({
					paidOn,
					reference: 'GRN-1',
					amountINR: 130,
					paidFromLedgerId: shop.bankId,
				}),
				owner,
			);
		await refuses(pay, {
			field: 'payroll.statutoryPaidOn',
			path: 'paidOn',
			first: START,
			days: { '2027-12-01': 'paid_in_future', '2026-10-31': 'statutory_paid_before_period' },
		});
		// Marked filed by two copies at the same moment: once, with one line of who, when and by which receipt.
		const filed = await raceAtOnce(2, () => file(TODAY));
		expect(filed.filter((one) => one.ok).map((one) => one.value)).toEqual([
			expect.objectContaining({ status: 'filed', filedOn: TODAY }),
		]);
		const { items } = await new MongoAuditLogRepository().list({
			action: 'payroll.statutory.filed',
			audience: 'admin',
			page: 1,
			pageSize: 10,
		});
		expect(items).toEqual([
			expect.objectContaining({
				actorUserId: owner.userId,
				entityType: 'statutoryReturn',
				entityId: 'pt:2026-11:19',
				metadata: { kind: 'pt', period: '2026-11', stateCode: '19', month: '2026-11' },
				diffs: [
					{ field: 'filedOn', before: null, after: TODAY },
					{ field: 'reference', before: null, after: 'GRIPS-1' },
				],
			}),
		]);
		// The challan sent by two copies at the same moment pays once, and sent again it owes nothing more.
		expect((await raceAtOnce(2, () => pay(TODAY))).filter((one) => one.ok)).toHaveLength(1);
		await expect(pay(TODAY)).rejects.toMatchObject({ response: { message: 'statutory_payment_over_due' } });
		expect(await hdfc()).toBe(held - 130);
		expect((await shop.trial(TODAY))['Professional tax payable']).toBeUndefined();
	});

	it('an advance: from the joining day to today, and paid back from the day it was given', async () => {
		const held = await hdfc();
		const bina = await hire('Bina Roy', { joinedOn: '2026-11-10' });
		const give = async (id: string, givenOn: string) => {
			const { version = 0 } = (await person(id)) ?? {};
			return advances().give(
				id,
				AdvanceGive.parse({
					amountINR: 3_000,
					perMonthINR: 500,
					givenOn,
					ledgerId: shop.bankId,
					note: '',
					version,
				}),
				owner,
			);
		};
		await refuses((day) => give(bina, day), {
			field: 'payroll.advanceGivenOn',
			path: 'givenOn',
			first: '2026-11-10',
			days: { '2026-12-02': 'paid_in_future', '2026-11-09': 'date_before_event' },
		});
		// Asha joined the day the books began.
		await refuses((day) => give(asha, day), {
			field: 'payroll.advanceGivenOn',
			path: 'givenOn',
			first: START,
			days: { '2027-11-28': 'paid_in_future' },
		});
		await give(bina, '2026-11-12');
		expect([await hdfc(), (await person(bina))?.advanceDueINR]).toEqual([held - 3_000, 3_000]);
		// Bina left on 30 November and pays the ₹3,000 back: ₹1,000 on the very day it was given, ₹2,000 today.
		await getMongoose()
			.connection.collection('employees')
			.updateOne({ _id: bina as never }, { $set: { leftOn: '2026-11-30' } });
		const settle = async (on: string, amountINR = 3_000) => {
			const { version = 0 } = (await person(bina)) ?? {};
			return advances().settleOverpayment(
				bina,
				OverpaymentSettle.parse({
					how: 'collected',
					amountINR,
					on,
					ledgerId: shop.bankId,
					reason: 'Paid back on leaving',
					version,
				}),
				owner,
			);
		};
		await refuses(settle, {
			field: 'payroll.advanceSettledOn',
			path: 'on',
			first: '2026-11-12',
			days: { '2026-12-02': 'paid_in_future', '2026-11-11': 'date_before_event' },
		});
		await settle('2026-11-12', 1_000);
		expect([await hdfc(), (await person(bina))?.advanceDueINR]).toEqual([held - 2_000, 2_000]);
		await settle(TODAY, 2_000);
		expect([await hdfc(), (await person(bina))?.advanceDueINR]).toEqual([held, 0]);
		expect((await shop.trial(TODAY))['staff_advance']).toBeUndefined();
	});

	it('writes each payment’s own day into its line of the edit log, and how many days later it was keyed', async () => {
		const lines = await getMongoose()
			.connection.collection('auditLogs')
			.find({ 'metadata.lateKind': 'money' })
			.toArray();
		// The clock stands still here, so the lines are set in the order of their days, not of their writing.
		expect(lines.map(({ action, metadata }) => [action, metadata['date'], metadata['keyedLate']]).sort()).toEqual(
			[
				// The advance and its first part paid back; the salary; the bonus, the tax and the rest paid back; keyed on 1 December.
				['2026-11-12', 19],
				['2026-11-12', 19],
				['2026-11-30', 1],
				[TODAY, 0],
				[TODAY, 0],
				[TODAY, 0],
			].map((said) => ['accounts.voucher.post', ...said]),
		);
	});

	it('a month that pays nobody anything: posted and marked paid once each, with no entry and no gap in the numbers', async () => {
		vi.setSystemTime(new Date('2027-01-02T06:30:00.000Z'));
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= 31; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `2026-12-${String(n).padStart(2, '0')}`, {
				status: 'absent',
				reason: 'Closed for repairs',
			});
		// Weekly offs count as paid days: the sheet is put right, and nobody is paid for one.
		const { rows, version } = await attendance.lock(owner, '2026-12');
		const unpaid = rows.map((row) => ({ ...row, paidDays: 0 }));
		await payroll().saveAttendance('2026-12', { rows: unpaid, lock: true, version }, owner);
		const draft = await payroll().prepare('2026-12');
		expect(draft.rows.length).toBeGreaterThan(0);
		expect(draft.rows.every((row) => row.netPaise === 0 && row.grossPaise === 0)).toBe(true);
		const before = [await hdfc(), await vouchers()];
		const run = async () => (await payroll().getRun('2026-12')) as NonNullable<typeof draft>;
		/** Two copies of the API are asked at the same moment, then one is asked again for the step already taken. */
		const once = async (to: 'posted' | 'paid', over: Record<string, unknown> = {}) => {
			const { version: on } = await run();
			const write = { to, bankLedgerId: null, paidOn: null, ...over, version: on };
			const ended = await raceAtOnce(2, () => payroll().step('2026-12', write, owner));
			expect(ended.filter((one) => one.ok)).toHaveLength(1);
			await expect(payroll().step('2026-12', { ...write, version: on + 1 }, owner)).rejects.toThrow();
		};
		await payroll().step(
			'2026-12',
			{ to: 'approved', bankLedgerId: null, paidOn: null, version: draft.version },
			owner,
		);
		await once('posted');
		expect(await run()).toMatchObject({ status: 'posted', voucherId: null });
		// The server stops after the payslips took their numbers and before the run is saved: no number is used up.
		const pay = { bankLedgerId: shop.bankId, paidOn: '2027-01-02' };
		const save = vi.spyOn(MongoPayrollRunRepository.prototype, 'save');
		save.mockRejectedValueOnce(new Error('the server stopped'));
		const { version: posted } = await run();
		await expect(payroll().step('2026-12', { to: 'paid', ...pay, version: posted }, owner)).rejects.toThrow();
		save.mockRestore();
		expect((await run()).rows.map((row) => row.payslipNo ?? null)).toEqual(draft.rows.map(() => null));
		await once('paid', pay);
		const paid = await run();
		expect(paid).toMatchObject({ status: 'paid', payVoucherId: null, paidOn: '2027-01-02' });
		expect([await hdfc(), await vouchers()]).toEqual(before);
		// The numbers follow November's one after the other.
		const november = ((await payroll().getRun('2026-11'))?.rows ?? []).map((row) => row.payslipNo ?? '');
		const serials = [...november, ...paid.rows.map((row) => row.payslipNo ?? '')].map((no) =>
			Number(/(\d+)$/.exec(no)?.[1]),
		);
		expect(serials).toEqual(serials.map((_, at) => (serials[0] as number) + at));
	});
});
