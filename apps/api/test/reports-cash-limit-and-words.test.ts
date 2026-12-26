import type { FinancialStatement, StatementCompany } from '@saha-textile/contracts';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CashPaidOverLimitController, CashPaidOverLimitService } from '../src/reports/cash-paid-over-limit';
import { draftMark, noteSentence, statementBook, statementDocument } from '../src/reports/statement-documents';

/**
 * Cash paid to one person above the day's limit, for the CA (audit A-70), and the words a statement carries: its draft
 * mark (A-25) and its notes in words only.
 */

const paid = (id: string, day: string, rupees: number, over: Record<string, unknown> = {}) => ({
	kind: 'supplierBill',
	id,
	number: id.toUpperCase(),
	what: 'Bill',
	day,
	paise: rupees * 100,
	expenseBillId: null,
	payee: { supplierId: 'sup_1', employeeId: null, pan: 'AAACB1234F', name: 'Bishnupur Weavers' },
	answer: null,
	...over,
});
const RAJU = { supplierId: null, employeeId: null, pan: null, name: 'Raju Electric' };

function setup(rows: unknown[], options: { startMonth?: number | null; limits?: Record<string, number | null> } = {}) {
	const cashPaid = vi.fn(async (_from: string, _to: string) => rows);
	const limitOn = vi.fn(async (_code: string, day: string) => (options.limits ?? {})[day] ?? null);
	const get = vi.fn(async (id: string) =>
		id === 'eb_gone'
			? null
			: { id, lines: [{ asset: null }, { asset: id === 'eb_asset' ? { name: 'Loom' } : null }] },
	);
	const names = vi.fn(async (_ids: (string | null)[]) => (id: string | null) => (id ? `Name of ${id}` : null));
	const service = new CashPaidOverLimitService(
		{ cashPaid } as never,
		{
			getProfile: async () =>
				options.startMonth === null ? null : { financialYearStartMonth: options.startMonth ?? 4 },
		} as never,
		{ get } as never,
		{ limitOn } as never,
		{ names } as never,
	);
	return { service, cashPaid, limitOn, get, names };
}

describe('cash paid to one person above the day’s limit', () => {
	const at = '2026-06-02T06:00:00.000Z';
	const rows = [
		// 6,000 + 7,000 to one supplier on one day: over 10,000 together, neither by itself.
		paid('pv_1', '2026-06-02', 6_000, { expenseBillId: 'eb_asset' }),
		paid('pv_2', '2026-06-02', 7_000, {
			expenseBillId: 'eb_plain',
			answer: {
				limitINR: 10_000,
				exception: { key: 'bank_holiday', name: 'Banks were closed' },
				by: 'adm_1',
				at,
			},
		}),
		// Within the limit, and on a day no limit was in force.
		paid('pv_3', '2026-06-03', 10_000),
		paid('pv_4', '2026-04-01', 90_000),
		// Paid anyway, not deductible; its bill is gone.
		paid('pv_5', '2026-06-02', 12_000, {
			payee: RAJU,
			expenseBillId: 'eb_gone',
			answer: { limitINR: 10_000, exception: null, by: null, at },
		}),
		// A petty expense the same day, on no bill of ours.
		paid('pty_6', '2026-06-02', 500, { kind: 'pettyExpense', payee: RAJU }),
	];
	const limits = { '2026-06-02': 10_000, '2026-06-03': 10_000, '2026-04-01': null };

	it('lists each person and day over that day’s own limit, with every payment and its answer', async () => {
		const { service, limitOn, get } = setup(rows, { limits });
		const report = await service.report({ year: '2026-27' });
		expect(report).toMatchObject({ year: '2026-27', from: '2026-04-01', to: '2027-03-31' });
		expect(report.rows.map((row) => [row.payee, row.pan, row.day, row.limitINR, row.paidINR])).toEqual([
			['Bishnupur Weavers', 'AAACB1234F', '2026-06-02', 10_000, 13_000],
			['Raju Electric', null, '2026-06-02', 10_000, 12_500],
		]);
		expect(
			report.rows.flatMap((row) =>
				row.payments.map((one) => [one.id, one.asset, one.answer, one.exception, one.answeredBy]),
			),
		).toEqual([
			['pv_1', true, 'not_answered', null, null],
			['pv_2', false, 'exception', 'Banks were closed', 'Name of adm_1'],
			['pv_5', false, 'not_deductible', null, null],
			['pty_6', false, 'not_answered', null, null],
		]);
		expect(report.totals).toEqual({ exceptionINR: 7_000, notDeductibleINR: 12_000, notAnsweredINR: 6_500 });
		// Each day's limit once, and each bill of a listed payment once.
		expect(limitOn.mock.calls.map(([, day]) => day)).toEqual(['2026-06-02', '2026-06-03', '2026-04-01']);
		expect(get.mock.calls.map(([id]) => id)).toEqual(['eb_asset', 'eb_plain', 'eb_gone']);
	});

	it('reads the company’s own year, and an April year while no company is saved', async () => {
		const january = setup([], { startMonth: 1 });
		await january.service.report({ year: '2026-27' });
		const none = setup([], { startMonth: null });
		expect(await none.service.report({ year: '2026-27' })).toMatchObject({ rows: [], from: '2026-04-01' });
		expect(none.cashPaid).toHaveBeenCalledWith('2026-04-01', '2027-03-31');
		expect(january.cashPaid.mock.calls[0]?.[0]).toMatch(/-01-01$/);
	});

	it('answers on its route, for those who read the accounts', async () => {
		const report = vi.fn(async () => 'the report');
		const controller = new CashPaidOverLimitController({ report } as never);
		expect(await controller.report({ year: '2026-27' })).toBe('the report');
		expect(report).toHaveBeenCalledWith({ year: '2026-27' });
		expect(new Reflector().get(PERMISSIONS_KEY, CashPaidOverLimitController.prototype.report)).toEqual([
			'accounts.index',
		]);
	});
});

describe('the words above a statement that is not final (A-25)', () => {
	const mark = (problems: string[], over: { kind?: string; apart?: boolean } = {}) =>
		draftMark({
			kind: over.kind ?? 'profitLoss',
			problems,
			checks: over.apart ? [{ kind: 'unbalanced' }] : [{ kind: 'balanced' }],
		} as never);

	it('are none for a clean one, and name each ledger and source that is wrong', () => {
		expect(mark([])).toBeNull();
		expect(mark(['report_ledger_left_out:Loan to staff', 'report_ledger_left_out:Odd & ends'])).toBe(
			'Draft: not final (on no line: Loan to staff, Odd & ends)',
		);
		expect(
			mark([
				'report_ledger_not_itemised:Round off',
				'report_source_unknown:group:grp_old',
				'report_total_missing',
			]),
		).toBe(
			'Draft: not final (in the profit but on no line above it: Round off; the layout reads what these books do not have: group grp_old; report_total_missing)',
		);
	});

	it('say the sides don’t balance on a balance sheet, or wherever they are apart, named or not', () => {
		expect(mark(['report_ledger_left_out:Loan to staff'], { kind: 'balanceSheet' })).toBe(
			'Draft: does not balance (on no line: Loan to staff)',
		);
		expect(mark([], { kind: 'balanceSheet', apart: true })).toBe('Draft: does not balance');
		expect(mark(['report_ledger_left_out:Loan to staff'], { apart: true })).toContain('Draft: does not balance (');
	});
});

describe('a note in words only', () => {
	const text = (over: Record<string, unknown>) =>
		({ words: 'stockNotCounted', place: null, count: null, months: [], reason: 'Shop shut', ...over }) as never;
	const count = (days: number) => ({ number: 'SC/26-27/000009', on: '2027-04-02', days });

	it('says what a person settled, and their reason', () => {
		expect(noteSentence(text({ place: 'Barasat' }))).toBe(
			'Stock at Barasat was not physically counted at the year end. Reason: Shop shut',
		);
		expect(noteSentence(text({ words: 'stockCountedAfter', place: 'Barasat', count: count(2) }))).toContain(
			'(SC/26-27/000009), 2 days after the year end, and worked back to it.',
		);
		expect(noteSentence(text({ words: 'stockCountedBefore', place: 'Barasat', count: count(1) }))).toContain(
			', 1 day before the year end, and worked forward to it.',
		);
		expect(noteSentence(text({ words: 'payrollOutside', months: ['2026-04', '2026-05'] }))).toMatch(
			/^Payroll for .*2026, .*2026 was paid outside the accounting software\. Reason: Shop shut$/,
		);
	});

	it('prints as a sentence with no figure, wrapped in its cell of the notes sheet', async () => {
		const company = {
			tradeName: 'K.R. Marketing',
			legalName: 'Ananya Sen',
			kind: 'proprietorship',
			pan: 'AAAPK1234C',
			cin: null,
			llpin: null,
			people: [],
			address: '11/1A, K.B. Bose Road',
			place: 'Barasat',
			gstins: [],
			phone: '',
			email: '',
			here: null,
		} as StatementCompany;
		const statement = {
			kind: 'balanceSheet',
			from: '2026-04-01',
			to: '2027-03-31',
			financialYear: { label: '2026-27', from: '2026-04-01', to: '2027-03-31' },
			company,
			compare: null,
			locations: [],
			lines: [],
			problems: [],
			checks: [],
			capitalAccount: null,
			notes: [
				{
					number: 1,
					key: 'stock_count',
					title: '',
					kind: 'stockCount',
					rows: [],
					texts: [
						{ words: 'stockNotCounted', place: 'Barasat', count: null, months: [], reason: 'Shop shut' },
					],
					paise: 0,
					openingOn: null,
				},
				// Kept before notes in words were: nothing to say.
				{ number: 2, key: 'payroll', title: '', kind: 'payrollOutside', rows: [], paise: 0, openingOn: null },
				{
					number: 3,
					key: 'cash',
					title: 'Cash and bank',
					kind: 'ledgers',
					rows: [{ label: 'Cash', words: null, paise: 5_000_00 }],
					paise: 5_000_00,
					openingOn: null,
				},
			],
		} as unknown as FinancialStatement;
		const doc = statementDocument(statement, true);
		expect(doc.notes[0]).toEqual({
			number: 1,
			title: 'Stock count at the year end',
			rows: [
				{
					label: 'Stock at Barasat was not physically counted at the year end. Reason: Shop shut',
					paise: null,
				},
			],
			totalLabel: null,
			paise: 0,
		});
		expect(doc.notes[1]).toMatchObject({ title: 'Payroll paid outside the accounting software', rows: [] });
		const sheet = statementBook(doc).getWorksheet(doc.notesSheet);
		const found: {
			ledger: unknown;
			figure: unknown;
			wrap: boolean | undefined;
			numberWraps: boolean | undefined;
		}[] = [];
		sheet?.eachRow((row) => {
			if ([1, 3].includes(row.getCell(1).value as number))
				found.push({
					ledger: row.getCell(3).value,
					figure: row.getCell(4).value,
					wrap: row.getCell(3).alignment?.wrapText,
					numberWraps: row.getCell(4).alignment?.wrapText,
				});
		});
		expect(found[0]).toEqual({
			ledger: 'Stock at Barasat was not physically counted at the year end. Reason: Shop shut',
			figure: null,
			wrap: true,
			numberWraps: undefined,
		});
		expect(found[1]).toMatchObject({ ledger: 'Cash', figure: 5_000, wrap: undefined });
	});
});
