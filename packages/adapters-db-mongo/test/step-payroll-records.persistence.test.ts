import type { PayrollRun } from '@saha-textile/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepBonusesPaidInOneEntry } from '../src/migrations/bonus-paid-in-one-entry';
import {
	listPenaltyMonthsOnNamedShifts,
	listSalaryPaymentsBookedAtOneLocation,
	listTaxAdjustmentsHeldAsOtherDeductions,
} from '../src/migrations/payroll-records-to-check';
import { moveStuckRecurringEntriesOn } from '../src/migrations/recurring-entries-stuck';
import {
	EmployeeModel,
	PayrollRulesModel,
	PayrollRunModel,
	PenaltyMonthModel,
	RecurringEntryModel,
} from '../src/models/bank.model';
import { LocationModel } from '../src/models/index';
import { JournalVoucherModel } from '../src/models/ledger.model';
import { MongoPayrollRulesRepository } from '../src/repositories/payroll.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, everything, ownDatabase, put, stored } from './own-database';
import { AT, chart, groupRow, journal, ledgerRow, locationRow, now } from './row-fixtures';

/**
 * Release steps 0067, 0068, 0070 (payroll records a person looks at; nothing is changed), 0113 (recurring entries that
 * stood still) and the parts of 0128 (a year's bonus in one entry) its own suite does not reach.
 */
type Row = PayrollRun['rows'][number];
const payRow = (employeeId: string, locationId: string, over: Partial<Row> = {}): Row => ({
	employeeId,
	name: employeeId,
	locationId,
	paidDays: 30,
	grossPaise: 2_000_000,
	pfWagesPaise: 0,
	pfEmployeePaise: 0,
	pfEmployerPaise: 0,
	epsPaise: 0,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 0,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 2_000_000,
	...over,
});
const run = (month: string, rows: Row[], over: Doc = {}) =>
	put(PayrollRunModel, {
		_id: `run_${month}`,
		month,
		status: 'paid',
		rows,
		rulesFrom: '2026-04-01',
		voucherId: `post_${month}`,
		payVoucherId: `pay_${month}`,
		createdAt: AT,
		updatedAt: AT,
		version: 0,
		...over,
	});
const employee = (id: string, over: Doc = {}) =>
	put(EmployeeModel, {
		_id: id,
		name: id,
		locationId: 'bar',
		joinedOn: '2020-04-01',
		ptState: '19',
		structure: { basic: 10_000 },
		createdAt: AT,
		updatedAt: AT,
		version: 0,
		...over,
	});

describe.skipIf(!hasMongoEnv())('payroll records from before (integration, rs0)', () => {
	ownDatabase('payroll_steps');
	afterEach(() => vi.restoreAllMocks());
	const places = () =>
		put(LocationModel, locationRow('bar', { name: 'Barrackpore' }), locationRow('gar', { name: 'Garia' }));

	describe('step 0067: salary payments booked at one location', () => {
		const none = 'no paid payroll run of more than one location has its payment booked at one location';
		const paid = (month: string, ...at: string[]) =>
			journal(
				`pay_${month}`,
				at.map((locationId) => ['salary_payable', 100, 0, { locationId }] as const),
			);

		it('names each paid month whose other locations still show their salaries as payable', async () => {
			expect(await listSalaryPaymentsBookedAtOneLocation()).toBe(none);
			await places();
			const two = [
				payRow('asha', 'bar'),
				payRow('binu', 'gar', { netPaise: 1_250_050 }),
				payRow('chitra', 'gar', { netPaise: 100_000 }),
				payRow('dev', 'closed', { netPaise: 90_000 }),
			];
			await run('2026-11', two);
			await paid('2026-11', 'bar', 'bar');
			// Booked at each location already; not paid; paid with no entry; one location; nothing paid elsewhere.
			await run('2026-10', two);
			await paid('2026-10', 'bar', 'gar');
			await run('2026-09', two, { status: 'posted' });
			await paid('2026-09', 'bar');
			await run('2026-08', two, { payVoucherId: null });
			await run('2026-07', [payRow('asha', 'bar'), payRow('binu', 'gar', { netPaise: 0 })]);
			await paid('2026-07', 'bar');
			// Its entry has no lines, or lines with no location.
			await run('2026-06', two);
			await run('2026-05', two);
			await paid('2026-05', '');
			await run('2026-04', [payRow('asha', 'gar'), payRow('binu', 'bar', { netPaise: 5_000 })]);
			await paid('2026-04', 'gar');
			const before = await everything();
			expect(await listSalaryPaymentsBookedAtOneLocation()).toBe(
				'FOR THE ACCOUNTANT: Salary payable is right in total but not location by location for these paid months: ' +
					'2026-04 (booked at Garia; still showing as payable at: Barrackpore ₹50.00); ' +
					'2026-11 (booked at Barrackpore; still showing as payable at: Garia ₹13500.50, closed ₹900.00). ' +
					'A journal (Salary payable Dr at each location named, Cr at the location the payment was booked at) puts each right. Nothing was changed',
			);
			expect(await everything()).toEqual(before);
		});
	});

	describe('step 0068: penalty months of people on a named shift', () => {
		const month = (employeeId: string, name: string, over: Doc = {}) =>
			put(PenaltyMonthModel, {
				_id: `${employeeId}:${name}`,
				employeeId,
				month: name,
				locationId: 'bar',
				taken: { leaveByType: {}, withoutPay: 1 },
				...over,
			});

		it('names the locked months of each person on their location’s named shift, and nobody else’s', async () => {
			const nobody = 'nobody works a named shift of their location: every locked penalty month stands';
			expect(await listPenaltyMonthsOnNamedShifts()).toBe(nobody);
			await put(
				LocationModel,
				locationRow('bar', {
					shifts: [{ key: 'M', name: 'Morning', start: '09:00', end: '17:00', fullDayHours: 8 }],
				}),
				locationRow('gar', { shifts: [] }),
				locationRow('kol'),
			);
			await employee('Asha');
			await employee('Binu', { locationId: 'bar' });
			await employee('Chitra', { shift: { start: '10:00', end: '18:00', fullDayHours: 8 } });
			await employee('Dev', { locationId: 'gar' });
			await month('Chitra', '2026-10');
			await month('Dev', '2026-10');
			// Not locked yet.
			await month('Asha', '2026-12', { taken: null });
			expect(await listPenaltyMonthsOnNamedShifts()).toBe(
				'no penalty month is locked for anyone on a named shift of their location',
			);
			await month('Binu', '2026-11');
			await month('Asha', '2026-11');
			await month('Asha', '2026-10');
			const before = await everything();
			const said = await listPenaltyMonthsOnNamedShifts();
			expect(said).toMatch(/^FOR A PERSON: these locked months measured early outs and short hours/);
			expect(said).toMatch(
				/correct it there: Asha \(2026-10, 2026-11\); Binu \(2026-11\)\. Nothing was changed$/,
			);
			expect(await everything()).toEqual(before);
		});
	});

	describe('step 0070: tax adjustments held as other deductions', () => {
		const added = (paise: number, kind = 'tax_adjustment') =>
			({ edits: { added: [{ id: `${kind}_${paise}`, kind, name: 'Tax', paise }] } }) as unknown as Partial<Row>;
		const posted = (month: string, lines: Parameters<typeof journal>[1]) => journal(`post_${month}`, lines);

		it('names each posted month whose tax adjustment the books hold in Other salary deductions payable', async () => {
			const none = 'no posted payroll run holds a tax adjustment added to a payslip';
			expect(await listTaxAdjustmentsHeldAsOtherDeductions()).toBe(none);
			await run('2026-12', [payRow('asha', 'bar', added(50_000))], { status: 'draft' });
			await run('2026-11', [payRow('asha', 'bar', added(50_000))], { status: 'posted', voucherId: null });
			await run('2026-10', [payRow('asha', 'bar', added(50_000, 'after_tax')), payRow('binu', 'bar')]);
			expect(await listTaxAdjustmentsHeldAsOtherDeductions()).toBe(none);

			await chart([], [ledgerRow('other', { name: 'Other salary deductions payable' }), ledgerRow('tds')]);
			// ₹500 of tax and ₹200 of other deductions: the entry has ₹200 on the ledger, as it should.
			const both = { otherDeductionsPaise: 70_000, ...added(50_000) };
			await run('2026-09', [payRow('asha', 'bar', both), payRow('binu', 'bar')]);
			await posted('2026-09', [
				['salaries', 70_000, 0],
				['other', 0, 20_000],
				['tds', 0, 50_000],
			]);
			expect(await listTaxAdjustmentsHeldAsOtherDeductions()).toBe(
				'every posted payroll run with a tax adjustment has it on TDS payable',
			);
			// The same month's figures all held there, over two people and two lines of the entry.
			await run(
				'2026-08',
				[payRow('asha', 'bar', both), payRow('binu', 'gar', { ...added(1_050), otherDeductionsPaise: 1_050 })],
				{
					status: 'posted',
				},
			);
			await posted('2026-08', [
				['salaries', 71_050, 0],
				['other', 0, 70_000],
				['other', 0, 1_050],
				['other', 0, 0, { creditPaise: undefined }],
			]);
			const before = await everything();
			const said = await listTaxAdjustmentsHeldAsOtherDeductions();
			expect(said).toContain('now count it as tax deducted: 2026-08 ₹510.50. A journal');
			expect(said).toMatch(/^FOR THE ACCOUNTANT: .* Nothing was changed$/);
			expect(await everything()).toEqual(before);
		});
	});

	describe('step 0128: a year’s bonus paid in one entry', () => {
		/** ₹7,000 of bonus wages in a full month: 8.33% is ₹583.10, set aside each month. */
		const bonusRow = (id: string, over: Partial<Row> = {}) =>
			payRow(id, 'bar', { bonusWagesPaise: 700_000, bonusPaise: 58_310, ...over });
		const paidOut = (id: string, year: string, paise: number, over: Doc = {}, from = 'bank') =>
			journal(
				id,
				[
					['bonus_payable', paise, 0, { locationId: 'bar' }],
					[from, 0, paise, { locationId: 'bar' }],
				],
				{
					number: `JV/${year}`,
					date: '2026-05-02',
					idempotencyKey: `bonusPay:${year}`,
					...over,
				},
			);
		const bonusOf = async (id: string) => (await stored(EmployeeModel, id))?.bonusPaid;

		it('puts it on each person’s record, paid from the bank or in cash, and says where a second payment was made', async () => {
			await chart(
				[
					groupRow('cash', { roles: ['cash_in_hand'] }),
					groupRow('boxes', { parentId: 'cash' }),
					groupRow('banks', { parentId: 'gone' }),
					groupRow('top'),
				],
				[
					ledgerRow('box', { groupId: 'boxes' }),
					ledgerRow('bank', { groupId: 'banks' }),
					ledgerRow('nowhere', { groupId: 'top' }),
				],
			);
			const second = {
				paymentId: 'form_key_0001',
				year: '2026-27',
				paidOn: '2027-04-20',
				paise: 100,
				fromPayablePaise: 0,
			};
			await employee('asha', { bonusPaid: [second] });
			await employee('binu');
			await run(
				'2026-04',
				[bonusRow('asha'), bonusRow('binu', { bonusWagesPaise: undefined, bonusPaise: undefined })],
				{
					status: 'posted',
				},
			);
			await run('2026-05', [bonusRow('asha'), bonusRow('binu')]);
			// A run not posted yet, and one of another year, are not counted.
			await run('2026-06', [bonusRow('asha')], { status: 'draft' });
			await run('2025-04', [bonusRow('asha')]);
			// Asha two months, Binu one: 116,620 + 58,310.
			await journal(
				'b1',
				[
					['bonus_payable', 116_620, 0, { locationId: 'bar' }],
					['bonus_payable', 58_310, 0, { locationId: 'bar' }],
					['bank', 0, 116_620, { locationId: 'bar' }],
					['nowhere', 0, 58_310, { locationId: 'bar' }],
				],
				{ number: 'JV/26-27/1', date: '2026-06-30', idempotencyKey: 'bonusPay:2026-27' },
			);
			expect(await keepBonusesPaidInOneEntry()).toBe(
				"the bonus paid in one entry is on each person's record now: 2026-27 (JV/26-27/1 of 2026-06-30): 2 people, ₹1749.30. " +
					'FOR THE ACCOUNTANT: paid a second time since, check the bank and undo the payment that was not made on Payroll › Payroll runs: 2026-27 (JV/26-27/1 of 2026-06-30)',
			);
			const part = { paymentId: 'whole-year-2026-27', year: '2026-27', paidOn: '2026-06-30' };
			expect(await bonusOf('asha')).toEqual([second, { ...part, paise: 116_620, fromPayablePaise: 116_620 }]);
			expect(await bonusOf('binu')).toEqual([{ ...part, paise: 58_310, fromPayablePaise: 58_310 }]);
			const before = await everything();
			expect(await keepBonusesPaidInOneEntry()).toBe(
				'no bonus paid in one entry was left to put on the records of the people paid',
			);
			expect(await everything()).toEqual(before);
		});

		it('works each part out by the bonus rules of the time, months brought in included, paid from a cash box', async () => {
			await chart(
				[groupRow('cash', { roles: ['cash_in_hand'] }), groupRow('boxes', { parentId: 'cash' })],
				[ledgerRow('box', { groupId: 'boxes' })],
			);
			// Rules from April 2026 with 10%; the ones from the next year are not looked at.
			const rules = (from: string, ratePct: number) => ({
				id: `rules_${from}`,
				from,
				bonus: {
					ratePct,
					wageCeilingPaise: 700_000,
					eligibleUpToPaise: 2_100_000,
					minimumPaise: 10_000,
					provision: 'monthly',
				},
			});
			vi.spyOn(MongoPayrollRulesRepository.prototype, 'list').mockResolvedValue([
				rules('2026-04-01', 10),
				rules('2027-04-01', 20),
			] as never);
			// Brought in: April, with ₹7,000 of bonus wages and ₹600 set aside.
			await employee('asha', {
				openingPay: [
					{
						year: '2026-27',
						note: 'from the old payroll',
						months: [
							{
								month: '2026-04',
								heads: { basic: 7_000 },
								paidDays: 30,
								bonusWagesINR: 7_000,
								bonusProvidedINR: 600,
							},
						],
					},
				],
			});
			// ₹700 due: ₹600 from what was set aside and ₹100 more.
			await journal(
				'b1',
				[
					['bonus_payable', 60_000, 0, { locationId: 'bar' }],
					['bonus_expense', 10_000, 0, { locationId: 'bar' }],
					['box', 0, 70_000, { locationId: 'bar' }],
				],
				{ number: 'JV/1', ownDate: '2026-06-29', date: '2026-07-01', idempotencyKey: 'bonusPay:2026-27' },
			);
			expect(await keepBonusesPaidInOneEntry()).toContain('2026-27 (JV/1 of 2026-06-29): 1 person, ₹700.00');
			expect(await bonusOf('asha')).toEqual([
				{
					paymentId: 'whole-year-2026-27',
					year: '2026-27',
					paidOn: '2026-06-29',
					inCash: true,
					paise: 70_000,
					fromPayablePaise: 60_000,
				},
			]);
			expect(await PayrollRulesModel.countDocuments({})).toBe(0);
		});

		it('names an entry changed since, and writes nothing where it is undone as the step runs', async () => {
			await employee('asha');
			await run('2026-04', [bonusRow('asha')]);
			await run('2025-04', [bonusRow('asha')]);
			// Changed: the entry in force is another one, whose lines need not be the payroll's.
			await paidOut('b1', '2026-27', 58_310, { supersededById: 'b1_v2' });
			await paidOut('b1_v2', '2026-27', 60_000, {
				idempotencyKey: null,
				number: 'JV/2026-27',
				ownDate: '2026-05-01',
			});
			await paidOut('b2', '2025-26', 58_310);
			const withTransaction = MongoTransactionManager.prototype.withTransaction;
			vi.spyOn(MongoTransactionManager.prototype, 'withTransaction').mockImplementationOnce(async function (
				this: MongoTransactionManager,
				work,
			) {
				await JournalVoucherModel.collection.updateOne({ _id: 'b2' } as never, {
					$set: { reversedById: 'undo' },
				});
				return withTransaction.call(this, work) as never;
			});
			const said = await keepBonusesPaidInOneEntry();
			expect(said).toMatch(/^no bonus paid in one entry was left to put on the records of the people paid\. /);
			expect(said).toContain('was changed since: 2026-27 (JV/2026-27 of 2026-05-01). Nothing was changed there');
			expect(said).not.toContain('2025-26');
			expect(await bonusOf('asha')).toBeUndefined();
		});
	});

	describe('step 0113: recurring entries that stood still', () => {
		const entry = (id: string, over: Doc = {}) =>
			put(RecurringEntryModel, {
				_id: id,
				what: `Rent ${id}`,
				lines: [{ ledgerId: 'rent', locationId: 'loc' }],
				day: 5,
				startOn: '2026-09-05',
				nextOn: '2027-01-05',
				lastMadeOn: '2026-12-05',
				createdBy: null,
				createdAt: AT,
				updatedAt: AT,
				version: 3,
				...over,
			});

		it('moves each on past its last draft, names the days missed with the party, and nothing the second time', async () => {
			const right = 'every recurring entry is ahead of its last draft';
			expect(await moveStuckRecurringEntriesOn(now())).toBe(right);
			await entry('ahead');
			await entry('new', { lastMadeOn: null, nextOn: '2026-10-05' });
			// Last made on 5 October and still asking for it: 5 November and 5 December were missed.
			await entry('stuck', {
				party: 'Landlord',
				lastMadeOn: '2026-10-05',
				nextOn: '2026-10-05',
				missedOn: ['2026-09-05'],
			});
			await entry('done', { lastMadeOn: '2026-12-05', nextOn: '2026-12-05' });
			expect(await moveStuckRecurringEntriesOn(now())).toBe(
				'2 recurring entries moved on: Rent stuck · Landlord: next on 2027-01-05, no draft was made for 2026-11-05, 2026-12-05; ' +
					'Rent done: next on 2027-01-05. FOR A PERSON: the days missed are listed on Accounts › Rent and recurring entries, each to be made or let go',
			);
			expect(await stored(RecurringEntryModel, 'stuck')).toMatchObject({
				nextOn: '2027-01-05',
				missedOn: ['2026-09-05', '2026-11-05', '2026-12-05'],
				version: 4,
			});
			expect(await stored(RecurringEntryModel, 'new')).toMatchObject({ nextOn: '2026-10-05', version: 3 });
			const before = await everything();
			expect(await moveStuckRecurringEntriesOn(now())).toBe(right);
			expect(await everything()).toEqual(before);
		});

		it('says one entry in the singular', async () => {
			await entry('done', { lastMadeOn: '2026-12-05', nextOn: '2026-12-05' });
			expect(await moveStuckRecurringEntriesOn(now())).toMatch(
				/^1 recurring entry moved on: Rent done: next on 2027-01-05\. FOR A PERSON: /,
			);
		});
	});
});
