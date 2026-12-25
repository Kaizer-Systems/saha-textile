import type { CommissionEntry, PayrollRowCommission, PayrollRun } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { CommissionPayrollService } from '../src/commission/commission-payroll.service';
import { CommissionMemory, entry, person, takeBack } from './selling-commission-memory';

/**
 * Sales commission in a payroll run (decisions S6 to S8): what a run plans, what its approval claims of the entries as
 * they are at that moment, and what its posting clears at each shop. An approval on anything that changed since the run
 * was prepared is refused whole.
 */

const context = {} as never;
const setup = (...rows: CommissionEntry[]) => {
	const memory = new CommissionMemory().add(...rows);
	return { memory, service: new CommissionPayrollService(memory) };
};
const commission = (over: Partial<PayrollRowCommission> = {}): PayrollRowCommission => ({
	earnedPaise: 0,
	duePaise: 0,
	takenBackPaise: 0,
	deductionPaise: 0,
	carriedPaise: 0,
	writtenOffPaise: 0,
	pfWagesPaise: 0,
	counts: {
		pfWages: false,
		esi: true,
		bonusWages: false,
		gratuityWages: false,
		halfPayAddBack: true,
		tds: true,
		pt: true,
		source: 'made up for the tests',
	},
	entries: [],
	takeBacks: [],
	onHold: [],
	finalSettlement: false,
	...over,
});
const run = (rows: Array<PayrollRowCommission | null>, employeeId = 'emp_sohini') =>
	({
		id: 'pay_1',
		month: '2026-12',
		rows: rows.map((one) => ({ employeeId, commission: one })),
	}) as unknown as PayrollRun;
const changed = { response: { message: 'payroll_commission_changed' } };

describe('what a run plans for each person', () => {
	it('plans only people with commission, and reads nothing for an empty run', async () => {
		const { service } = setup(entry());
		expect((await service.plans('2026-11', [])).size).toBe(0);
		const plans = await service.plans('2026-11', [person(), person({ id: 'emp_sourav' })]);
		expect([...plans.keys()]).toEqual(['emp_sohini']);
		expect(plans.get('emp_sohini')).toMatchObject({ duePaise: 10_000, finalSettlement: false });
		// The month someone leaves settles everything, what is still on hold too.
		const leaving = await service.plans('2026-10', [person({ leftOn: '2026-10-20' })]);
		expect(leaving.get('emp_sohini')).toMatchObject({ duePaise: 10_000, finalSettlement: true, onHold: [] });
	});
});

describe('the sales behind a payslip’s commission line (d3)', () => {
	it('names each sale day and wait once, oldest first, and why the rest was taken back', async () => {
		const { service } = setup(
			entry({ id: 'ce_late', saleDate: '2026-11-20', payDate: '2026-11-27' }),
			entry({ id: 'ce_long', saleDate: '2026-11-02', payDate: '2027-01-31' }),
			entry({ id: 'ce_short', saleDate: '2026-11-02', payDate: '2026-11-09' }),
			entry({ id: 'ce_same', saleDate: '2026-11-20', payDate: '2026-11-27' }),
			// Paid on the day it was sold: no wait to name.
			entry({ id: 'ce_now', saleDate: '2026-11-25', payDate: '2026-11-25' }),
			entry({ id: 'ce_other', saleDate: '2026-10-01' }),
			takeBack({ id: 'ce_b1' }),
			takeBack({
				id: 'ce_b2',
				takesBack: {
					entryId: 'ce_9',
					creditNoteId: null,
					creditNoteNumber: null,
					reason: 'salesmanChanged',
					paidMonth: '2026-10',
				},
			}),
			takeBack({ id: 'ce_b3' }),
		);
		await expect(
			service.salesBehind('emp_sohini', {
				entries: ['ce_late', 'ce_long', 'ce_short', 'ce_same', 'ce_now'].map((entryId) => ({
					entryId,
					paise: 10_000,
				})),
				takeBacks: [
					{ entryId: 'ce_b1', paise: 4_000, deducted: false },
					{ entryId: 'ce_b2', paise: 4_000, deducted: false },
					// Deducted from the salary: its own payslip line, not a netted one.
					{ entryId: 'ce_b3', paise: 4_000, deducted: true },
				],
				takenBackPaise: 8_000,
			}),
		).resolves.toEqual({
			saleDays: ['2026-11-02', '2026-11-20', '2026-11-25'],
			waitDays: [7, 90],
			takenBackPaise: 8_000,
			takenBackFor: { returns: 1, salesmanChanges: 1 },
		});
	});

	it('says nothing for a row that pays and nets nothing', async () => {
		const { service } = setup(entry());
		await expect(service.salesBehind('emp_sohini', commission())).resolves.toEqual({
			saleDays: [],
			waitDays: [],
			takenBackPaise: 0,
			takenBackFor: { returns: 0, salesmanChanges: 0 },
		});
		// Only a take-back in the month: read for its reason alone.
		const only = setup(takeBack());
		await expect(
			only.service.salesBehind('emp_sohini', {
				...commission({ takenBackPaise: 4_000 }),
				takeBacks: [{ entryId: 'ce_back', paise: 4_000, deducted: false }],
			}),
		).resolves.toMatchObject({ saleDays: [], takenBackFor: { returns: 1, salesmanChanges: 0 } });
	});
});

describe('an approval claims the entries as they were prepared', () => {
	it('marks what it pays as paid by the run, and adds what it recovers of a take-back', async () => {
		const { memory, service } = setup(
			entry(),
			takeBack({ recovered: [{ month: '2026-11', amountINR: 5, runId: 'pay_0' }] }),
		);
		await service.claim(
			run([
				commission({
					duePaise: 10_000,
					takenBackPaise: 3_000,
					entries: [{ entryId: 'ce_1', paise: 10_000 }],
					// ₹20 off the commission and ₹10 off the salary: one recovery of ₹30 on the entry.
					takeBacks: [
						{ entryId: 'ce_back', paise: 2_000, deducted: false },
						{ entryId: 'ce_back', paise: 1_000, deducted: true },
					],
				}),
				null,
			]),
			context,
		);
		expect(memory.entry('ce_1')).toMatchObject({ paidMonth: '2026-12', paidRunId: 'pay_1', version: 1 });
		// ₹40 less the ₹35 recovered so far: still open for the next month.
		expect(memory.entry('ce_back')).toMatchObject({
			status: 'open',
			writtenOffBy: null,
			recovered: [
				{ month: '2026-11', amountINR: 5, runId: 'pay_0' },
				{ month: '2026-12', amountINR: 30, runId: 'pay_1' },
			],
		});
	});

	it('claims nothing for a run with no commission on it', async () => {
		const { memory, service } = setup(entry());
		await service.claim(run([null]), context);
		expect(memory.entry('ce_1')).toMatchObject({ paidMonth: null, version: 0 });
	});

	it('settles every open take-back when someone leaves: recovered as far as it goes, the rest written off (S8)', async () => {
		const { memory, service } = setup(
			takeBack({ id: 'ce_part' }),
			takeBack({ id: 'ce_none', amountINR: -15 }),
			// Recovered whole by an earlier run: nothing is left to settle.
			takeBack({ id: 'ce_done', recovered: [{ month: '2026-11', amountINR: 40, runId: 'pay_0' }] }),
			takeBack({ id: 'ce_dropped', status: 'cancelled' }),
			takeBack({ id: 'ce_else', employeeId: 'emp_sourav' }),
		);
		await service.claim(
			run([
				commission({
					finalSettlement: true,
					deductionPaise: 1_500,
					writtenOffPaise: 4_000,
					takeBacks: [{ entryId: 'ce_part', paise: 1_500, deducted: true }],
				}),
			]),
			context,
		);
		expect(memory.entry('ce_part')).toMatchObject({
			status: 'writtenOff',
			recovered: [{ month: '2026-12', amountINR: 15, runId: 'pay_1' }],
			writtenOffBy: { month: '2026-12', runId: 'pay_1', amountINR: 25 },
		});
		expect(memory.entry('ce_none')).toMatchObject({
			status: 'writtenOff',
			recovered: [],
			writtenOffBy: { month: '2026-12', runId: 'pay_1', amountINR: 15 },
		});
		for (const id of ['ce_done', 'ce_dropped', 'ce_else']) expect(memory.entry(id).version).toBe(0);
	});

	it.each([
		['is gone', []],
		['is another person’s', [entry({ employeeId: 'emp_sourav' })]],
		['is a minus line', [takeBack({ id: 'ce_1' })]],
		['was cancelled by a return', [entry({ status: 'cancelled' })]],
		['was paid by another run', [entry({ paidMonth: '2026-11', paidRunId: 'pay_0' })]],
		['was cut by a return', [entry({ amountINR: 60 })]],
	])('refuses an entry that %s since the run was prepared', async (_why, rows) => {
		const { service } = setup(...rows);
		await expect(
			service.claim(
				run([commission({ duePaise: 10_000, entries: [{ entryId: 'ce_1', paise: 10_000 }] })]),
				context,
			),
		).rejects.toMatchObject(changed);
	});

	it('refuses a run whose sum is not its entries’, and an entry saved by someone else at that moment', async () => {
		const wrongSum = commission({ duePaise: 9_000, entries: [{ entryId: 'ce_1', paise: 10_000 }] });
		await expect(setup(entry()).service.claim(run([wrongSum]), context)).rejects.toMatchObject(changed);
		const raced = setup(entry());
		raced.memory.beaten = () => undefined;
		await expect(
			raced.service.claim(
				run([commission({ duePaise: 10_000, entries: [{ entryId: 'ce_1', paise: 10_000 }] })]),
				context,
			),
		).rejects.toMatchObject(changed);
		expect(raced.memory.entry('ce_1').paidMonth).toBeNull();
	});

	it.each([
		['is gone', []],
		['is another person’s', [takeBack({ employeeId: 'emp_sourav' })]],
		['is an earning', [entry({ id: 'ce_back' })]],
		['was dropped with its credit note', [takeBack({ status: 'cancelled' })]],
		['has less left to recover', [takeBack({ recovered: [{ month: '2026-11', amountINR: 20, runId: 'pay_0' }] })]],
	])('refuses a take-back that %s since the run was prepared', async (_why, rows) => {
		const { service } = setup(...rows);
		await expect(
			service.claim(
				run([commission({ takeBacks: [{ entryId: 'ce_back', paise: 3_000, deducted: true }] })]),
				context,
			),
		).rejects.toMatchObject(changed);
	});

	it('refuses a full and final settlement that recovers a take-back no longer open, or writes off another sum', async () => {
		const settle = (over: Partial<PayrollRowCommission>) => run([commission({ finalSettlement: true, ...over })]);
		await expect(
			setup().service.claim(
				settle({ takeBacks: [{ entryId: 'ce_back', paise: 4_000, deducted: true }] }),
				context,
			),
		).rejects.toMatchObject(changed);
		await expect(
			setup(takeBack()).service.claim(settle({ writtenOffPaise: 1_000 }), context),
		).rejects.toMatchObject(changed);
	});
});

describe('what a run’s posting clears, by the shop each entry was earned at', () => {
	it('adds up paid, recovered and written off at each shop, from this run’s entries only', async () => {
		const { service } = setup(
			entry({ paidRunId: 'pay_1', paidMonth: '2026-12' }),
			entry({ id: 'ce_2', paidRunId: 'pay_1', paidMonth: '2026-12', amountINR: 45.71 }),
			entry({ id: 'ce_3', paidRunId: 'pay_0', paidMonth: '2026-11' }),
			entry({ id: 'ce_4', paidRunId: 'pay_1', paidMonth: '2026-12', locationId: 'loc_kol', amountINR: 10 }),
			takeBack({
				recovered: [
					{ month: '2026-11', amountINR: 5, runId: 'pay_0' },
					{ month: '2026-12', amountINR: 15.5, runId: 'pay_1' },
				],
				status: 'writtenOff',
				writtenOffBy: { month: '2026-12', runId: 'pay_1', amountINR: 19.5 },
			}),
			// Written off on the day it was made: the books never held it.
			takeBack({ id: 'ce_b2', status: 'writtenOff' }),
		);
		await expect(service.clearing(run([commission()]))).resolves.toEqual([
			{ locationId: 'loc_mad', paidPaise: 14_571, recoveredPaise: 1_550, writtenOffPaise: 1_950 },
			{ locationId: 'loc_kol', paidPaise: 1_000, recoveredPaise: 0, writtenOffPaise: 0 },
		]);
		await expect(service.clearing(run([null]))).resolves.toEqual([]);
	});
});
