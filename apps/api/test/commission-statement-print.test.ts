import { describe, expect, it } from 'vitest';

import { type CommissionStatementLine, commissionStatementData } from '../src/documents/commission-statement-print';

/**
 * A person's sales commission statement as it prints (Salesman and commission brief, d1 and d2): each line's bill,
 * piece, rule and standing in words, a return and a changed salesman said on the line, and the month's figures.
 */

const trace = (
	over: Partial<NonNullable<CommissionStatementLine['trace']>> = {},
): CommissionStatementLine['trace'] => ({
	stepId: 's1',
	path: [],
	band: null,
	otherwise: false,
	result: 'percent',
	percent: 2.5,
	unitAmountINR: null,
	delayDays: null,
	...over,
});

const line = (over: Partial<CommissionStatementLine> = {}): CommissionStatementLine => ({
	kind: 'earned',
	orderNumber: 'ST-2604-000009',
	invoiceNumber: 'TI/26-27/000021',
	itemTitle: 'Tant saree',
	saleDate: '2026-04-05',
	taxableINR: 4_000,
	amountINR: 100,
	earnedINR: 100,
	ruleSetName: 'Barasat sales staff',
	ruleSetVersion: 1,
	trace: trace(),
	payDate: '2026-05-31',
	cuts: [],
	takesBack: null,
	standing: 'due',
	payrollMonth: '2026-05',
	...over,
});

const cut = (reason: 'return' | 'salesmanChanged'): CommissionStatementLine['cuts'][number] => ({
	at: '2026-04-09T08:00:00.000Z',
	by: null,
	amountINR: 100,
	creditNoteId: null,
	creditNoteNumber: null,
	reason,
});
const takenBack = (
	over: Partial<NonNullable<CommissionStatementLine['takesBack']>>,
): CommissionStatementLine['takesBack'] => ({
	entryId: 'ce_1',
	creditNoteId: null,
	creditNoteNumber: null,
	reason: 'return',
	paidMonth: null,
	...over,
});

const statement = (rows: CommissionStatementLine[], ruleSetName: string | null = 'Barasat sales staff') =>
	commissionStatementData({
		seller: { name: 'K.R. Marketing', lines: ['Barasat'] },
		printedOn: '2026-06-02',
		statement: {
			month: '2026-05',
			employee: {
				id: 'emp_1',
				name: 'Sohini Pal',
				code: 'E015',
				designation: 'Sales',
				locationId: 'loc_bar',
				locationName: 'Barasat',
				ruleSetName,
			},
			figures: { earnedThisYearINR: 1_914.29, onHoldINR: 60, dueINR: 100, paidINR: 40, takenBackINR: -20 },
			rows,
		},
	});
const cells = (row: CommissionStatementLine) => statement([row]).rows?.[0]?.cells;

describe('a sales commission statement as it prints (d2)', () => {
	it('says the payroll month, the day it was printed, the person and the month’s figures', () => {
		const data = statement([line()]);
		expect(data).toMatchObject({
			doc: 'commissionStatement',
			number: 'Payroll month May 2026',
			date: 'As on 2 Jun 2026',
			values: { month: 'May 2026', employeeName: 'Sohini Pal', commissionRuleSet: 'Barasat sales staff' },
		});
		expect(data.totals?.totals).toEqual([
			{ label: 'Earned this year', value: '₹1,914.29' },
			{ label: 'Paid this year', value: '₹40.00' },
			{ label: 'Taken back this year', value: '−₹20.00' },
			{ label: 'On hold for later months', value: '₹60.00' },
			{ label: 'Due in May 2026', value: '₹100.00' },
		]);
		expect(data.rows?.[0]?.cells).toEqual({
			saleDate: '5 Apr 2026',
			bill: 'TI/26-27/000021',
			commissionItem: 'Tant saree',
			taxable: '₹4,000.00',
			commissionRule: 'V1 · 2.5%',
			amount: '₹100.00',
			payDate: '31 May 2026',
			payrollMonth: 'May 2026',
			standing: 'Due in May',
		});
	});

	it('leaves the rule set empty for a shop with none now', () => {
		expect(statement([], null).values['commissionRuleSet']).toBe('');
	});

	it('names the order on a bill without a tax invoice, also when it is taken back', () => {
		expect(cells(line({ invoiceNumber: null }))?.['bill']).toBe('ST-2604-000009');
		expect(
			cells(line({ kind: 'takeBack', invoiceNumber: null, amountINR: -20, takesBack: takenBack({}) })),
		).toMatchObject({ bill: 'ST-2604-000009', commissionItem: 'Return of ST-2604-000009', amount: '−₹20.00' });
	});

	it('says which rule a line earned by: its band, the otherwise branch, a set amount and the days it waits', () => {
		const rule = (over: Partial<CommissionStatementLine>) => cells(line(over))?.['commissionRule'];
		expect(rule({ trace: trace({ band: 3, delayDays: 90 }) })).toBe('V1 · band 3 · 2.5% · 90 days');
		expect(rule({ trace: trace({ otherwise: true }) })).toBe('V1 · otherwise · 2.5%');
		expect(rule({ trace: trace({ result: 'amount', percent: null, unitAmountINR: 25 }) })).toBe('V1 · ₹25.00');
		// Kept without its version or its working: the rule set's name stands for it.
		expect(rule({ ruleSetVersion: null, trace: null })).toBe('Barasat sales staff');
		expect(rule({ trace: trace({ percent: null }) })).toBe('V1');
		expect(rule({ trace: trace({ result: 'amount', percent: null }) })).toBe('V1');
	});

	it('strikes a line cut to nothing with what it had earned, and says why it was cut', () => {
		expect(
			cells(line({ amountINR: 0, standing: 'takenBack', payrollMonth: null, cuts: [cut('return')] })),
		).toMatchObject({
			commissionItem: 'Tant saree, returned 9 Apr 2026',
			amount: '₹0.00 (was ₹100.00)',
			payDate: '',
			payrollMonth: 'not paid',
			standing: 'Taken back',
		});
		expect(cells(line({ cuts: [cut('return'), cut('salesmanChanged')] }))?.['commissionItem']).toBe(
			'Tant saree, salesman changed 9 Apr 2026',
		);
	});

	it('names the credit note, the day and the month it was paid in on a line taken back', () => {
		const back = line({
			kind: 'takeBack',
			amountINR: -40,
			standing: 'paid',
			takesBack: takenBack({ creditNoteNumber: 'CN/26-27/000002', paidMonth: '2026-04' }),
		});
		expect(cells(back)).toMatchObject({
			saleDate: '31 May 2026',
			bill: 'CN/26-27/000002',
			commissionItem: 'Return of TI/26-27/000021',
			commissionRule: 'paid in April',
			standing: 'Paid',
		});
		const changed = line({ ...back, takesBack: takenBack({ reason: 'salesmanChanged' }), standing: 'onHold' });
		expect(cells(changed)).toMatchObject({
			bill: 'TI/26-27/000021',
			commissionItem: 'Salesman changed on TI/26-27/000021',
			commissionRule: '',
			standing: 'On hold',
		});
	});
});
