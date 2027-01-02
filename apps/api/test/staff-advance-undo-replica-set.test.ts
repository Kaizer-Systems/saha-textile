import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoEmployeeRepository } from '@saha-textile/adapters-db-mongo';
import {
	AdvanceGive,
	CashSettingsWrite,
	EmployeeWrite,
	JournalVoucherWrite,
	PeriodLockWrite,
	VoucherEdit,
	type PayrollAdvance,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A staff advance given by mistake and undone, on the whole API and a replica set: the entry, what the person owes, what
 * payroll takes back and the cash paid to them that day move together, and the books balance after every step. The money
 * is worked by hand beside each case; Asha earns ₹20,000 a month.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_advance_undo_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/staff-advance-undo-replica-set.test.ts
 */
const DATABASE = 'saha_textile_advance_undo_test';
const START = '2026-11-01';
const TODAY = '2026-11-05';

describe.skipIf(!canRun())('a staff advance undone', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let asha = '';
	let counter = '';
	let day = TODAY;
	const advances = () => service(app, PayrollAdvancesService);
	const ledger = () => service(app, LedgerService);
	const payroll = () => service(app, PayrollService);
	const staff = new MongoEmployeeRepository();
	const person = async (id = asha) => {
		const found = (await staff.list()).find((e) => e.id === id);
		if (!found) throw new Error('no such person');
		return found;
	};
	/**
	 * What the books say everyone owes, what HDFC and the counter hold, and that Asha's record and schedule say the same as
	 * the books. The trial balance coming to nothing is checked by `trial`.
	 */
	const stands = async () => {
		const trial = await shop.trial(day);
		const { ledgers } = await ledger().chart();
		const named = (id: string) => ledgers.find((row) => row.id === id)?.name ?? id;
		const owed = trial['staff_advance'] ?? 0;
		const people = await staff.list();
		expect(rs(people.reduce((sum, one) => sum + one.advanceDueINR, 0))).toBe(owed);
		expect((await advances().schedule(asha)).leftPaise).toBe(rs((await person()).advanceDueINR));
		const balances = await ledger().balances(day, owner);
		expect(named(shop.bankId)).toContain('HDFC');
		return { owedINR: owed / 100, hdfcINR: (balances[shop.bankId] ?? 0) / 100 };
	};
	const inCounter = async () => ((await ledger().balances(day, owner))[counter] ?? 0) / 100;
	const give = async (amountINR: number, perMonthINR: number, over: Record<string, unknown> = {}, id = asha) => {
		shop.minute();
		const before = new Set((await advances().schedule(id)).given.map((a) => a.id));
		const { version } = await person(id);
		const write = AdvanceGive.parse({
			amountINR,
			perMonthINR,
			givenOn: day,
			ledgerId: shop.bankId,
			note: 'For Asha',
			version,
			...over,
		});
		const after = await advances().give(id, write, owner);
		return after.given.find((a) => !before.has(a.id)) as PayrollAdvance;
	};
	const undo = (advanceId: string, on?: string, id = asha) =>
		advances().undo(id, advanceId, { reason: 'Entered by mistake', ...(on ? { on } : {}) }, owner);
	const terms = async () => {
		const one = await person();
		return [one.advanceDueINR, one.advancePerMonthINR];
	};
	const reversalsOf = async (voucherId: string) =>
		getMongoose().connection.collection('journalVouchers').countDocuments({ reversalOfId: voucherId });
	const hire = async (name: string) =>
		(
			await payroll().createEmployee(
				EmployeeWrite.parse({
					name,
					locationId: shop.storeId,
					joinedOn: START,
					dateOfBirth: '1990-05-01',
					ptState: '19',
					structure: { basic: 10_000, special: 10_000 },
				}),
			)
		).id;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
		asha = await hire('Asha Das');
		const cash = service(app, CashService);
		const view = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: shop.storeId,
						kind: 'day_sheet',
						floatPaise: 0,
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: view.settings.denominations,
				rules: view.settings.rules,
				expectedUpdatedAt: view.settings.updatedAt,
			}),
			OWNER_ID,
		);
		counter = (await cash.settingsView()).boxes[0]?.ledgerId ?? '';
		// The money the advances are given from: ₹1,00,000 in HDFC and ₹20,000 in the counter, put in by the partners.
		const capital = (await ledger().chart()).ledgers.find((row) => /capital/i.test(row.name))?.id ?? '';
		await ledger().postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: START,
				narration: 'Money put in',
				lines: [
					{ ledgerId: shop.bankId, locationId: shop.storeId, debitPaise: rs(100_000) },
					{ ledgerId: counter, locationId: shop.storeId, debitPaise: rs(20_000) },
					{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(120_000) },
				],
			}),
			owner,
		);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('takes the entry, the debt and the monthly recovery back together, keeping the paper with its reason', async () => {
		expect(await stands()).toEqual({ owedINR: 0, hdfcINR: 100_000 });
		// ₹12,000 from HDFC at ₹2,000 a month.
		const given = await give(12_000, 2_000);
		expect(await stands()).toEqual({ owedINR: 12_000, hdfcINR: 88_000 });
		expect(await terms()).toEqual([12_000, 2_000]);
		const after = await undo(given.id);
		expect(await stands()).toEqual({ owedINR: 0, hdfcINR: 100_000 });
		expect(await terms()).toEqual([0, 0]);
		expect([after.given, after.leftPaise, after.rows]).toEqual([[], 0, []]);
		expect(after.undone).toMatchObject([
			{ id: given.id, undone: { on: TODAY, reason: 'Entered by mistake', by: OWNER_ID } },
		]);
		expect((await advances().list()).map((one) => one.employeeId)).toEqual([]);
	});

	it('undoes one of two: the later one gives its monthly amount back, the earlier one leaves the later one’s', async () => {
		const first = await give(12_000, 2_000);
		const second = await give(5_000, 3_000);
		expect([await stands(), await terms()]).toEqual([{ owedINR: 17_000, hdfcINR: 83_000 }, [17_000, 3_000]]);
		await undo(second.id);
		expect([await stands(), await terms()]).toEqual([{ owedINR: 12_000, hdfcINR: 88_000 }, [12_000, 2_000]]);
		const again = await give(5_000, 3_000);
		await undo(first.id);
		expect([await stands(), await terms()]).toEqual([{ owedINR: 5_000, hdfcINR: 95_000 }, [5_000, 3_000]]);
		await undo(again.id);
		// The amount a month from before it was the first one's.
		expect([await stands(), await terms()]).toEqual([{ owedINR: 0, hdfcINR: 100_000 }, [0, 2_000]]);
	});

	it('is undone once by a second press and by four at the same moment, and all say so', async () => {
		const given = await give(6_000, 1_000);
		const ended = await raceAtOnce(4, () => undo(given.id));
		for (const result of ended) if (!result.ok) throw result.error;
		expect((await undo(given.id)).undone.map((one) => one.id)).toContain(given.id);
		expect(await reversalsOf(given.voucherId)).toBe(1);
		expect(await stands()).toEqual({ owedINR: 0, hdfcINR: 100_000 });
	});

	it('is changed nowhere else: its entry is not reversed or edited on the voucher page', async () => {
		const given = await give(6_000, 1_000);
		const voucher = await ledger().voucher(given.voucherId);
		const write = { date: TODAY, reason: 'Wrong person', idempotencyKey: key() };
		expect(await refusal(ledger().reverseEntry(given.voucherId, write, owner))).toBe('voucher_posted_by_document');
		const edit = VoucherEdit.parse({
			...write,
			kind: 'payment',
			narration: 'Less',
			expectedVersion: 1,
			lines: voucher.lines.map((line) => ({
				...line,
				debitPaise: line.debitPaise / 2,
				creditPaise: line.creditPaise / 2,
			})),
		});
		expect(await refusal(ledger().edit(given.voucherId, edit, owner))).toBe('voucher_posted_by_document');
		expect(await stands()).toEqual({ owedINR: 6_000, hdfcINR: 94_000 });
		await undo(given.id);
	});

	it('puts the record right for an entry reversed or edited on the voucher page while that was possible', async () => {
		const posted = getMongoose().connection.collection('journalVouchers');
		// Reversed there: the books say nothing is owed, the record ₹6,000, and payroll would take it.
		const reversed = await give(6_000, 1_000);
		await ledger().reverse(
			reversed.voucherId,
			{ date: TODAY, reason: 'Never given', idempotencyKey: key() },
			owner,
		);
		expect([(await shop.trial(day))['staff_advance'], (await terms())[0]]).toEqual([undefined, 6_000]);
		await undo(reversed.id);
		expect(await reversalsOf(reversed.voucherId)).toBe(1);
		expect(await stands()).toEqual({ owedINR: 0, hdfcINR: 100_000 });
		// Edited there from ₹6,000 to ₹4,000: the version in force is the one turned round.
		const edited = await give(6_000, 1_000);
		const source = (type: string) =>
			posted.updateMany({ 'source.id': edited.id }, { $set: { 'source.type': type } });
		const { lines } = await ledger().voucher(edited.voucherId);
		await source('bankTransfer');
		const next = await ledger().edit(
			edited.voucherId,
			VoucherEdit.parse({
				idempotencyKey: key(),
				kind: 'payment',
				date: TODAY,
				narration: 'Less',
				reason: 'It was less',
				expectedVersion: 1,
				lines: lines.map((line) => ({
					...line,
					debitPaise: line.debitPaise && rs(4_000),
					creditPaise: line.creditPaise && rs(4_000),
				})),
			}),
			owner,
		);
		await source('payrollAdvance');
		expect([(await shop.trial(day))['staff_advance'], (await terms())[0]]).toEqual([rs(4_000), 6_000]);
		await undo(edited.id);
		expect([await reversalsOf(next.id), await stands()]).toEqual([1, { owedINR: 0, hdfcINR: 100_000 }]);
	});

	it('puts cash back in the box, and the day’s limit on cash to one person no longer counts it', async () => {
		const wrong = await give(5_000, 1_000, { ledgerId: counter });
		expect([await inCounter(), (await stands()).owedINR]).toEqual([15_000, 5_000]);
		// ₹5,000 and ₹8,000 on one day are over ₹10,000 to one person.
		expect(await refusal(give(8_000, 1_000, { ledgerId: counter }))).toBe('cash_payment_over_limit');
		await undo(wrong.id);
		expect([await inCounter(), (await stands()).owedINR]).toEqual([20_000, 0]);
		const right = await give(8_000, 1_000, { ledgerId: counter });
		expect(right).toMatchObject({ inCash: true });
		expect(right.cashOverLimit ?? null).toBeNull();
		expect(await inCounter()).toBe(12_000);
		await undo(right.id);
	});

	it('is refused once an approved payroll is to take it, and once one has; what is left goes on being taken', async () => {
		const given = await give(12_000, 2_000);
		const bina = await hire('Bina Roy');
		const hers = await give(3_000, 500, {}, bina);
		day = '2026-12-01';
		shop.today(day);
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= 30; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `2026-11-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, '2026-11');
		const run = await payroll().prepare('2026-11');
		expect(run.rows.find((row) => row.employeeId === asha)?.advancePaise).toBe(rs(2_000));
		const step = (to: 'approved' | 'posted', version: number) =>
			payroll().step('2026-11', { to, bankLedgerId: null, paidOn: null, version }, owner);
		const approved = await step('approved', run.version);
		expect(await refusal(undo(given.id))).toBe('employee_advance_in_run');
		expect(await stands()).toEqual({ owedINR: 15_000, hdfcINR: 85_000 });
		await step('posted', approved.version);
		// Asha's ₹2,000 and Bina's ₹500 were taken from their pay.
		expect(await stands()).toEqual({ owedINR: 12_500, hdfcINR: 85_000 });
		expect(await refusal(undo(given.id))).toBe('advance_undo_taken_back');
		expect(await refusal(undo(hers.id, undefined, bina))).toBe('advance_undo_taken_back');
		expect(await terms()).toEqual([10_000, 2_000]);
	});

	it('is turned round on an open day only: never in a locked month, before it was given, or on a day to come', async () => {
		const chitra = await hire('Chitra Sen');
		const given = await give(4_000, 0, { givenOn: '2026-11-20' }, chitra);
		await ledger().lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-11'],
				parts: ['payroll'],
				state: 'locked',
				reason: 'November is done',
			}),
			owner,
		);
		expect(await refusal(undo(given.id, '2026-11-25', chitra))).toBe('voucher_problem:period_locked');
		expect(await refusal(undo(given.id, '2026-11-19', chitra))).toBe('voucher_problem:reverse_on_before_date');
		expect(await refusal(undo(given.id, '2026-12-02', chitra))).toBe('undo_in_future');
		expect((await stands()).owedINR).toBe(16_500);
		// On today's date, in December, the locked month is left as it is.
		await undo(given.id, undefined, chitra);
		expect(await stands()).toEqual({ owedINR: 12_500, hdfcINR: 85_000 });
		expect((await shop.trial('2026-11-30'))['staff_advance']).toBe(rs(16_500));
	});
});
