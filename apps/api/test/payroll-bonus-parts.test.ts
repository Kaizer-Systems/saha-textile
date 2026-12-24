import type { BonusYear, Employee } from '@saha-textile/contracts';
import { INCOME_TAX_2026, TDS_DUE_DATES, financialYearMonths } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Form16Service } from '../src/payroll/form16';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { HEAD, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * A part of the year's bonus paid at Puja and the rest after March: each payment pays only what is left, a double
 * press pays once, an undone payment is left to pay again, and what was paid is salary of the month it was paid.
 */
const YEAR = financialYearMonths('2026-27');
const NOW = new Date('2027-04-20T06:00:00.000Z');
const RULES = rulesOf({ ...BUILT_IN_PAYROLL_RULES, bonusHeadcount: 1 });
/** ₹21,000 a month: covered by the bonus, its wages counted up to the ceiling. */
const ASHA = person('emp_asha', {
	pan: 'ABCDE1234F',
	structure: { basic: 10_500, da: 0, hra: 0, special: 10_500, conveyance: 0, other: 0 },
});

async function desk(months: readonly string[], more: readonly unknown[] = []) {
	const stores = memoryStores(
		[ASHA],
		YEAR.map((m) => sheetOf(m, [ASHA])),
	);
	const books = countedBooks([{ id: 'led_payable', groupId: 'g_prov', name: 'Bonus payable', roles: [] }]);
	const payroll = payrollDesk({ stores, books, rules: RULES, more: [...more] });
	const run = async (month: string) => {
		await payroll.prepare(month, NOW);
		await step(payroll, month, 'approved', { now: NOW });
		return step(payroll, month, 'posted', { now: NOW });
	};
	for (const month of months) await run(month);
	const pay = (view: BonusYear, requestKey: string, paidOn: string) =>
		payroll.payBonus(
			'2026-27',
			{ requestKey, bankLedgerId: 'led_bank', paidOn, restPaise: view.restPaise },
			HEAD,
			NOW,
		);
	return { stores, books, payroll, run, pay, view: () => payroll.bonusYear('2026-27') };
}

describe('a year’s bonus paid in parts', () => {
	it('pays the months posted so far, then only the rest, and leaves nothing on the payable', async () => {
		const { run, pay, view, books, payroll } = await desk(YEAR.slice(0, 7));
		const puja = await view();
		expect(puja).toMatchObject({ lastMonthOpen: '2027-03', paidPaise: 0, restPaise: puja.duePaise, toPay: true });
		const after = await pay(puja, 'puja-form-1', '2026-10-10');
		expect(after).toMatchObject({ paidPaise: puja.duePaise, restPaise: 0, toPay: false });
		// The same press again, and another with nothing left.
		expect(await pay(puja, 'puja-form-1', '2026-10-10')).toEqual(after);
		await expect(pay(after, 'puja-form-2', '2026-10-10')).rejects.toMatchObject({
			response: { message: 'bonus_paid' },
		});
		for (const month of YEAR.slice(7)) await run(month);
		const march = await view();
		expect(march).toMatchObject({ lastMonthOpen: null, paidPaise: puja.duePaise });
		expect(march.restPaise).toBe(march.duePaise - puja.duePaise);
		// A figure read before the last months were posted is not paid.
		await expect(pay(puja, 'march-form', '2027-04-10')).rejects.toMatchObject({
			response: { message: 'bonus_changed' },
		});
		const all = await pay(march, 'march-form', '2027-04-10');
		expect(all).toMatchObject({ paidPaise: march.duePaise, restPaise: 0, toPay: false });
		expect(all.payments.map((p) => [p.paidOn, p.paise])).toEqual([
			['2026-10-10', puja.duePaise],
			['2027-04-10', march.restPaise],
		]);
		expect(books.balance('led_payable')).toBe(0);
		expect(books.balance('led_bank')).toBe(-march.duePaise);
		// One undone, twice: turned round once, and left to pay again.
		const undo = () =>
			payroll.undoBonus('2026-27', { paymentId: 'march-form', reason: 'Paid from the wrong bank' }, HEAD, NOW);
		const undone = await undo();
		expect(undone).toMatchObject({ paidPaise: puja.duePaise, restPaise: march.restPaise, toPay: true });
		expect(await undo()).toEqual(undone);
		expect(books.undone).toEqual(['bonusPay:2026-27:march-form']);
		expect(books.balance('led_bank')).toBe(-puja.duePaise);
		await expect(
			payroll.undoBonus('2026-27', { paymentId: 'no-such-form', reason: 'x y z' }, HEAD, NOW),
		).rejects.toMatchObject({ response: { message: 'bonus_payment_not_found' } });
		expect(await pay(undone, 'march-form-2', '2027-04-11')).toMatchObject({ restPaise: 0 });
	});

	it('of two presses at the same moment, one pays', async () => {
		const { pay, view, books } = await desk(YEAR.slice(0, 6));
		const puja = await view();
		const results = await Promise.allSettled([
			pay(puja, 'puja-form-1', '2026-10-10'),
			pay(puja, 'puja-form-2', '2026-10-10'),
		]);
		expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(books.balance('led_bank')).toBe(-puja.duePaise);
	});

	it('paid in cash, is judged by the day’s limit and keeps the answer on the person’s payment', async () => {
		const answer = { exception: null, limitINR: 10_000, paidBeforeINR: 0, at: NOW.toISOString(), by: 'adm_head' };
		const answersFor = vi.fn(async () => [answer]);
		const cash = { leaves: async () => ({ id: 'led_box' }), answersFor };
		const { payroll, stores, view } = await desk(YEAR, [null, null, null, null, null, null, null, cash]);
		const { restPaise } = await view();
		const write = { requestKey: 'cash-form-1', bankLedgerId: 'led_box', paidOn: '2027-04-10', restPaise };
		await payroll.payBonus('2026-27', { ...write, cashOverLimit: 'not_deductible' }, HEAD, NOW);
		await payroll.payBonus('2026-27', { ...write, cashOverLimit: 'not_deductible' }, HEAD, NOW);
		expect(answersFor.mock.calls).toEqual([
			[
				expect.objectContaining({
					day: '2027-04-10',
					pick: 'not_deductible',
					paid: [
						{
							to: { supplierId: null, employeeId: ASHA.id, name: ASHA.name, pan: ASHA.pan },
							cashINR: restPaise / 100,
						},
					],
				}),
				expect.anything(),
			],
		]);
		expect((await stores.employees.get(ASHA.id))?.bonusPaid).toEqual([
			expect.objectContaining({ inCash: true, cashOverLimit: answer }),
		]);
	});

	it('counts in the year’s tax, the salary TDS return and Form 16 of the month it was paid', async () => {
		const { stores, run, pay, view } = await desk(YEAR.slice(0, 6));
		const puja = await view();
		await pay(puja, 'puja-form-1', '2026-10-10');
		for (const month of YEAR.slice(6, 11)) await run(month);
		const october = await stores.runs.get('2026-10');
		const salary = 21_000_00 * 12;
		expect((await stores.runs.get('2026-09'))?.rows[0]?.tax?.yearSalaryPaise).toBe(salary);
		expect(october?.rows[0]?.tax?.yearSalaryPaise).toBe(salary + puja.duePaise);
		const march = await run('2027-03');
		expect(march.rows[0]?.tax?.yearSalaryPaise).toBe(salary + puja.duePaise);
		// ₹500 of TDS typed in October, so the return has a line for the month.
		const typed = { ...(october as NonNullable<typeof october>) };
		await stores.runs.save({ ...typed, rows: typed.rows.map((r) => ({ ...r, tdsPaise: 500_00 })) }, typed.version);
		const returns = new PayrollReturnsService(
			...([
				stores.runs,
				stores.employees,
				...Array.from({ length: 12 }, () => ({ ruleSetEntries: async () => TDS_DUE_DATES.entries })),
			] as unknown as ConstructorParameters<typeof PayrollReturnsService>),
		);
		const file = await returns.file('tds', '2026-10');
		expect(file.text).toContain(`,2026-10,,${Math.round((21_000_00 + puja.duePaise) / 100)},500`);
		const rendered = vi.fn(async () => new Uint8Array());
		const form16 = new Form16Service(
			{ get: async () => (await stores.employees.get(ASHA.id)) as Employee },
			stores.runs,
			{ forMonth: async () => ({ incomeTax: INCOME_TAX_2026 }) } as never,
			{ getProfile: async () => ({ pan: 'AAACS1234K', tan: 'CALS12345A' }) } as never,
			{ sellerOf: async () => ({}), seller: async () => ({}), renderActive: rendered } as never,
			{ ruleSetEntries: async () => TDS_DUE_DATES.entries } as never,
		);
		await form16.pdf(ASHA.id, '2026-27');
		expect(JSON.stringify(rendered.mock.calls[0])).toContain(
			((salary + puja.duePaise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 }),
		);
	});
});
