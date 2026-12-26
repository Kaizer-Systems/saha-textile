import type { CashOverLimit } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	CASH_EXCEPTIONS,
	cashDaysOver,
	cashExceptionCovers,
	cashOverLimitRows,
	cashPaidOver,
	entriesInForce,
	payeeKeys,
	samePayee,
	type CashPaid,
	type CashPayee,
} from '../src/index';

/** Cash paid to one person in a day above the income-tax limit (audit A-70): what is over, and the CA's list. */

const payee = (patch: Partial<CashPayee> = {}): CashPayee => ({
	supplierId: null,
	pan: null,
	name: 'Kanai Transport',
	...patch,
});
const answer = (key: string | null): CashOverLimit => ({
	exception: key ? { key, name: `The ${key}`, source: 'rule', ruleSet: 'RS-CASH-EXCEPTIONS', version: 1 } : null,
	limitINR: 10_000,
	paidBeforeINR: 0,
	at: '2026-11-20T06:00:00.000Z',
	by: 'adm_1',
});
const paid = (rupees: number, patch: Partial<CashPaid> = {}): CashPaid => ({
	kind: 'paymentVoucher',
	id: `pv_${rupees}`,
	number: `PV/${rupees}`,
	day: '2026-11-20',
	paise: Math.round(rupees * 100),
	payee: payee(),
	what: 'EB/1',
	expenseBillId: null,
	answer: null,
	...patch,
});

describe('cash paid to one person in a day', () => {
	it.each<[string, Partial<CashPayee>, Partial<CashPayee>, boolean]>([
		['the same name typed two ways', { name: ' kanai  transport' }, {}, true],
		['two names', { name: 'Kanai Lorry' }, {}, false],
		['one PAN under two names', { pan: 'ABCPK1234L', name: 'K Transport' }, { pan: 'ABCPK1234L' }, true],
		['one name with two PANs: two people', { pan: 'ABCPK1234L' }, { pan: 'ABCPX9999L' }, false],
		['one supplier whose name changed', { supplierId: 's1', name: 'Old' }, { supplierId: 's1', name: 'New' }, true],
		['two suppliers of one name, no PAN: counted together', { supplierId: 's1' }, { supplierId: 's2' }, true],
		['a PAN known on one side only: by the name', { pan: 'ABCPK1234L' }, {}, true],
		['one employee whose name changed', { employeeId: 'e1', name: 'Old' }, { employeeId: 'e1', name: 'New' }, true],
		['two employees of one name, no PAN: two people', { employeeId: 'e1' }, { employeeId: 'e2' }, false],
		['an employee and a petty payee of that name', { employeeId: 'e1' }, {}, true],
		['no name on either', { name: '' }, { name: ' ' }, false],
	])('%s', (_what, a, b, same) => {
		expect([samePayee(payee(a), payee(b)), samePayee(payee(b), payee(a))]).toEqual([same, same]);
	});

	it('names every way a payee is known, in one order, so two payments take their turns the same way', () => {
		expect(payeeKeys(payee({ supplierId: 's1', pan: 'ABCPK1234L' }))).toEqual([
			'name:kanai transport',
			'pan:ABCPK1234L',
			'supplier:s1',
		]);
	});

	it.each<[string, number | null, number, CashPaid[], { before: number; total: number } | null]>([
		['nothing before, at the limit', 10_000, 10_000, [], null],
		['nothing before, a paisa above', 10_000, 10_000.01, [], { before: 0, total: 10_000.01 }],
		['up to the limit with one before', 10_000, 4_000, [paid(6_000)], null],
		['past it with one before', 10_000, 4_000.5, [paid(6_000)], { before: 6_000, total: 10_000.5 }],
		['another person the same day', 10_000, 6_000, [paid(9_000, { payee: payee({ name: 'Ratan' }) })], null],
		['no limit in force that day', null, 90_000, [paid(90_000)], null],
	])('%s', (_what, limit, rupees, sameDay, over) => {
		expect(
			cashPaidOver({
				limitPaise: limit === null ? null : limit * 100,
				payee: payee(),
				paise: Math.round(rupees * 100),
				sameDay,
			}),
		).toEqual(over && { beforePaise: over.before * 100, totalPaise: Math.round(over.total * 100) });
	});

	it('offers an exception with a limit of its own only within it, and one without a limit always', () => {
		expect(
			[35_000, 35_000.01].map((inr) => cashExceptionCovers({ limitINR: 35_000 }, Math.round(inr * 100))),
		).toEqual([true, false]);
		expect(cashExceptionCovers({ limitINR: null }, 90_000_000)).toBe(true);
	});

	it('has one entry of each exception in force on a day, under the Rules of that day', () => {
		const on = (day: string) => entriesInForce(CASH_EXCEPTIONS.entries, day);
		const keys = (day: string) => on(day).map((entry) => entry.key);
		expect(new Set(keys('2026-03-31')).size).toBe(keys('2026-03-31').length);
		expect(keys('2026-04-01')).toEqual(keys('2026-03-31'));
		expect(on('2026-03-31')[0]?.source).toContain('6DD');
		expect(on('2026-04-01')[0]?.source).toContain('rule 26');
		expect(on('2017-03-31')).toEqual([]);
	});
});

describe('the CA’s list of cash above the limit', () => {
	const limitOn = (day: string) => (day < '2026-04-01' ? null : 10_000);

	it('lists every payment of a person’s day over that day’s limit, joined by PAN or name, with its answer', () => {
		const pan = 'ABCPK1234L';
		const over = cashDaysOver(
			[
				paid(6_000),
				paid(3_000, { payee: payee({ supplierId: 's1', pan, name: 'KT' }), expenseBillId: 'eb_1' }),
				// Known by name to the first and by PAN to the second: one person.
				paid(2_000, { payee: payee({ pan }), answer: answer(null) }),
				paid(12_000, { day: '2026-11-21', payee: payee({ name: 'Weaver' }), answer: answer('cottage') }),
				// Within the limit, or on a day with none.
				paid(10_000, { day: '2026-11-22' }),
				paid(99_000, { day: '2026-03-31' }),
			],
			limitOn,
		);
		const list = cashOverLimitRows(over, {
			named: (id) => (id ? 'Meera' : null),
			isAsset: (id) => id === 'eb_1',
		});
		expect(list.rows.map((row) => [row.day, row.payee, row.pan, row.paidINR])).toEqual([
			['2026-11-20', 'KT', pan, 11_000],
			['2026-11-21', 'Weaver', null, 12_000],
		]);
		expect(
			list.rows.flatMap((row) =>
				row.payments.map((p) => [p.amountINR, p.answer, p.exception, p.asset, p.answeredBy]),
			),
		).toEqual([
			[6_000, 'not_answered', null, false, null],
			[3_000, 'not_answered', null, true, null],
			[2_000, 'not_deductible', null, false, 'Meera'],
			[12_000, 'exception', 'The cottage', false, 'Meera'],
		]);
		expect(list.totals).toEqual({ exceptionINR: 12_000, notDeductibleINR: 2_000, notAnsweredINR: 9_000 });
	});
});
