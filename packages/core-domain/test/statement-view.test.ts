import { describe, expect, it } from 'vitest';

import type {
	AccountGroup,
	CapitalAccount,
	Ledger,
	ReportLine,
	ReportPreviewRow,
	ReportSource,
	ReportTemplateContent,
} from '@saha-textile/contracts';

import { statementView, type StatementShape } from '../src/reports/statement-view';
import { reportRows, type ReportBooks } from '../src/templates/report-rules';

/**
 * Statements brief v2 (owner, 7 Dec 2026): an overdrawn bank or cash ledger is a bank overdraft, never negative cash;
 * statements read as headings, lines with notes, totals and checks in words.
 */

const group = (id: string, nature: AccountGroup['nature'], parentId: string | null = null, roles: string[] = []) =>
	({ id, systemKey: id, name: id, parentId, nature, roles }) as unknown as AccountGroup;
const ledgerOf = (id: string, groupId: string, nature: Ledger['nature'], roles: string[] = []) =>
	({ id, systemKey: id, name: `Ledger ${id}`, groupId, nature, roles, active: true }) as unknown as Ledger;
const groups = (...keys: string[]): ReportSource[] => keys.map((key) => ({ kind: 'group', key }));
const line = (key: string, parentKey: string | null, sources: ReportSource[] = []): ReportLine => ({
	key,
	label: key.replace(/_/g, ' '),
	parentKey,
	sources,
});
const report = (lines: ReportLine[], notes = true): ReportTemplateContent => ({
	kind: 'report',
	columns: 'thisAndLast',
	notes,
	level: null,
	lines,
});

const books: ReportBooks = {
	groups: [
		group('capital_account', 'equity'),
		group('loans_liability', 'liability'),
		group('secured_loans', 'liability', 'loans_liability'),
		group('bank_od', 'liability', 'loans_liability'),
		group('current_liabilities', 'liability'),
		group('suspense_account', 'liability', 'current_liabilities'),
		group('current_assets', 'asset'),
		group('bank_accounts', 'asset', 'current_assets'),
		group('cash_in_hand', 'asset', 'current_assets'),
		group('stock_in_hand', 'asset', 'current_assets'),
		group('investments', 'asset'),
		group('sales_accounts', 'income'),
		group('indirect_expenses', 'expense'),
	],
	ledgers: [
		ledgerOf('capital', 'capital_account', 'equity'),
		ledgerOf('loan', 'secured_loans', 'liability'),
		ledgerOf('icici_od', 'bank_od', 'liability'),
		ledgerOf('difference', 'suspense_account', 'liability', ['opening_balance_difference']),
		ledgerOf('hdfc', 'bank_accounts', 'asset'),
		ledgerOf('sbi', 'bank_accounts', 'asset'),
		ledgerOf('cash', 'cash_in_hand', 'asset'),
		ledgerOf('stock', 'stock_in_hand', 'asset'),
		ledgerOf('sales', 'sales_accounts', 'income'),
		ledgerOf('rent', 'indirect_expenses', 'expense'),
	],
};

/** A proprietor's balance sheet, as the starter layout reads one. */
const SHEET = report([
	line('funds', null),
	line('owners_funds', 'funds', groups('capital_account')),
	line('year_profit', 'owners_funds', groups('sales_accounts', 'indirect_expenses')),
	line('borrowings', 'funds', groups('secured_loans', 'bank_od')),
	line('other_liabilities', 'funds', groups('suspense_account')),
	line('assets', null),
	line('stock', 'assets', groups('stock_in_hand')),
	line('investments', 'assets', groups('investments')),
	line('cash_and_bank', 'assets', groups('cash_in_hand', 'bank_accounts')),
]);
/** HDFC overdrawn by ₹500 this year, in credit last year; ₹100 apart in the opening balances last year. */
const balances = {
	closing: {
		capital: -1_000,
		loan: -300,
		icici_od: -200,
		hdfc: 500,
		sbi: 700,
		cash: 100,
		stock: 400,
		sales: -900,
		rent: 500,
	},
	opening: { capital: -1_000, loan: -300, sbi: 700, cash: 100, stock: 400, difference: 0 },
};
const thisYear = { ...balances, closing: { ...balances.closing, hdfc: -500, sbi: 900, sales: -900, rent: 500 } };
const lastYear = {
	closing: { capital: -1_000, loan: -300, hdfc: 300, cash: 100, stock: 400, difference: 100, sales: 0 },
	opening: {},
};

describe('an overdrawn bank account is a bank overdraft (statements brief v2)', () => {
	it('counts it on the line that reads the bank overdraft group, for the column it is overdrawn in', () => {
		const { rows, problems } = reportRows(SHEET, books, thisYear, lastYear);
		expect(problems).toEqual([]);
		const row = (key: string) => rows.find((r) => r.key === key) as ReportPreviewRow;
		// Borrowings: the loan 300, ICICI's overdraft 200 and HDFC overdrawn by 500 this year; last year the loan only.
		expect([row('borrowings').thisYearPaise, row('borrowings').lastYearPaise]).toEqual([1_000, 300]);
		// Cash and bank: SBI 900 and cash 100 this year (never −500 of HDFC); HDFC's 300 last year.
		expect([row('cash_and_bank').thisYearPaise, row('cash_and_bank').lastYearPaise]).toEqual([1_000, 400]);
		// The overdraft comes first in the borrowings note, by name and marked; nothing for it under cash this year.
		expect(row('borrowings').ledgers).toEqual([
			{ id: 'hdfc', name: 'Ledger hdfc', overdraft: true, thisYearPaise: 500, lastYearPaise: 0 },
			{ id: 'loan', name: 'Ledger loan', overdraft: false, thisYearPaise: 300, lastYearPaise: 300 },
			{ id: 'icici_od', name: 'Ledger icici_od', overdraft: false, thisYearPaise: 200, lastYearPaise: 0 },
		]);
		expect(row('cash_and_bank').ledgers.find((l) => l.id === 'hdfc')).toEqual({
			id: 'hdfc',
			name: 'Ledger hdfc',
			overdraft: false,
			thisYearPaise: 0,
			lastYearPaise: 300,
		});
		// Investments read a group with no ledgers: nothing, and not a problem.
		expect(row('investments').thisYearPaise).toBe(0);
	});

	it('reads the overdraft line as credit even with no liability of its own, and the lines above it', () => {
		const onlyOverdraft = report([
			line('top', null),
			line('borrowed', 'top', [{ kind: 'role', key: 'bank_od' }]),
			line('money', null, groups('bank_accounts')),
		]);
		const plain: ReportBooks = { ...books, ledgers: books.ledgers.filter((l) => l.id !== 'icici_od') };
		const { rows } = reportRows(onlyOverdraft, plain, thisYear, null);
		expect(rows.map((r) => [r.key, r.side, r.thisYearPaise, r.lastYearPaise])).toEqual([
			['top', 'credit', 500, null],
			['borrowed', 'credit', 500, null],
			['money', 'debit', 900, null],
		]);
	});

	it('leaves it where it is when no line reads the overdraft group, or the books have none', () => {
		const noLine = report([
			line('stock', null, [{ kind: 'ledger', key: 'stock' }]),
			line('money', null, groups('bank_accounts')),
		]);
		expect(reportRows(noLine, books, thisYear, null).rows[1]?.thisYearPaise).toBe(400);
		const noGroup: ReportBooks = {
			groups: books.groups.filter((g) => g.id !== 'bank_od'),
			ledgers: books.ledgers.filter((l) => l.id !== 'icici_od'),
		};
		expect(reportRows(SHEET, noGroup, thisYear, null).rows.find((r) => r.key === 'cash_and_bank')).toMatchObject({
			thisYearPaise: 500,
		});
	});

	it('moves only money ledgers some other line reads, and never one the overdraft line reads itself', () => {
		const ownBank = report([
			line('borrowings', null, groups('bank_od', 'bank_accounts')),
			line('cash', null, groups('cash_in_hand')),
		]);
		const { rows } = reportRows(ownBank, books, thisYear, null);
		// HDFC (−500) and SBI (900) stay on the borrowings line that reads them, as they are; ICICI's 200 with them.
		expect(rows[0]).toMatchObject({ thisYearPaise: -200, ledgers: expect.any(Array) });
		expect(rows[0]?.ledgers.every((l) => !l.overdraft)).toBe(true);
		const overdrawnCash = { closing: { cash: -50 }, opening: {} };
		const noNotes = report(
			[line('borrowings', null, groups('bank_od')), line('stock', null, groups('stock_in_hand'))],
			false,
		);
		// Cash no line reads is left out (named), not moved; and without notes no ledgers are listed.
		const unread = reportRows(noNotes, books, overdrawnCash, null);
		expect(unread.rows.map((r) => [r.thisYearPaise, r.ledgers])).toEqual([
			[0, []],
			[0, []],
		]);
		expect(unread.problems).toEqual(['report_ledger_left_out:Ledger cash']);
	});
});

const preview = (over: Partial<ReportPreviewRow> & { key: string }): ReportPreviewRow => ({
	label: over.key,
	depth: 0,
	side: 'debit',
	thisYearPaise: 0,
	lastYearPaise: 0,
	ledgers: [],
	...over,
});
const shapeOf = (over: Partial<StatementShape>): StatementShape => ({
	kind: 'profitLoss',
	rows: [],
	books,
	compared: true,
	capitalAccount: null,
	firstNote: 1,
	span: 'year',
	toCapital: true,
	...over,
});
const led = (id: string, thisYearPaise: number, over: Partial<ReportPreviewRow['ledgers'][number]> = {}) => ({
	id,
	name: `Ledger ${id}`,
	overdraft: false,
	thisYearPaise,
	lastYearPaise: null,
	...over,
});

describe('a profit and loss account as it reads', () => {
	const rows = [
		preview({ key: 'income', label: 'Income', side: 'credit', thisYearPaise: 1_000, lastYearPaise: null }),
		preview({
			key: 'revenue',
			label: 'Revenue',
			depth: 1,
			side: 'credit',
			thisYearPaise: 1_000,
			lastYearPaise: null,
			ledgers: [led('sales', 1_100), led('returns', -100), led('nothing', 0)],
		}),
		preview({
			key: 'other_income',
			label: 'Other income',
			depth: 1,
			side: 'credit',
			thisYearPaise: 0,
			lastYearPaise: null,
		}),
		preview({ key: 'expenses', label: 'Expenses', thisYearPaise: 3_000, lastYearPaise: null }),
		preview({
			key: 'other',
			label: 'Other expenses',
			depth: 1,
			thisYearPaise: 3_000,
			lastYearPaise: null,
			ledgers: [led('rent', 3_000)],
		}),
		preview({
			key: 'profit',
			label: 'Profit (loss) for the year',
			side: 'credit',
			thisYearPaise: -2_000,
			lastYearPaise: null,
		}),
	];

	it('reads as headings, lines with notes, section totals and the loss taken to the capital account', () => {
		const view = statementView(shapeOf({ rows }));
		expect(view.lines.map((l) => [l.key, l.kind, l.words, l.note, l.thisPaise, l.lastPaise])).toEqual([
			['income', 'heading', null, null, null, null],
			['revenue', 'line', null, 1, 1_000, null],
			['income:total', 'total', 'totalOf', null, 1_000, null],
			['expenses', 'heading', null, null, null, null],
			['other', 'line', null, 2, 3_000, null],
			['expenses:total', 'total', 'totalOf', null, 3_000, null],
			['profit', 'grand', 'lossYearCapital', null, -2_000, null],
		]);
		// Other income has nothing in any column, so it is left out; a ledger with nothing is left out of its note.
		expect(view.notes).toEqual([
			{
				number: 1,
				key: 'revenue',
				title: 'Revenue',
				kind: 'ledgers',
				rows: [
					{ ledgerId: 'sales', label: 'Ledger sales', words: null, paise: 1_100 },
					{ ledgerId: 'returns', label: 'Ledger returns', words: null, paise: -100 },
				],
				paise: 1_000,
				openingOn: null,
			},
			{
				number: 2,
				key: 'other',
				title: 'Other expenses',
				kind: 'ledgers',
				rows: [{ ledgerId: 'rent', label: 'Ledger rent', words: null, paise: 3_000 }],
				paise: 3_000,
				openingOn: null,
			},
		]);
		expect(view.checks).toEqual([]);
	});

	it('names the last line by its sign and span, for a proprietor or anyone else', () => {
		const last = (thisYearPaise: number, over: Partial<StatementShape>) =>
			statementView(
				shapeOf({
					rows: [rows[0] as ReportPreviewRow, { ...(rows[5] as ReportPreviewRow), thisYearPaise }],
					...over,
				}),
			).lines.at(-1)?.words;
		expect(last(500, {})).toBe('profitYearCapital');
		expect(last(500, { span: 'period' })).toBe('profitPeriodCapital');
		expect(last(-1, { span: 'period' })).toBe('lossPeriodCapital');
		expect(last(0, { toCapital: false })).toBe('profitYear');
		expect(last(-1, { toCapital: false })).toBe('lossYear');
		expect(last(5, { toCapital: false, span: 'period' })).toBe('profitPeriod');
		expect(last(-5, { toCapital: false, span: 'period' })).toBe('lossPeriod');
	});

	it('has no last line when the layout ends in a section or has one line, and keeps the year before when compared', () => {
		expect(statementView(shapeOf({ rows: [] }))).toEqual({ lines: [], notes: [], checks: [] });
		const sectionLast = statementView(shapeOf({ rows: rows.slice(0, 5) }));
		expect(sectionLast.lines.at(-1)).toMatchObject({ key: 'expenses:total', kind: 'total' });
		const single = statementView(
			shapeOf({
				rows: [preview({ key: 'profit', thisYearPaise: 5, lastYearPaise: 7, ledgers: [led('sales', 5)] })],
			}),
		);
		expect(single.lines).toEqual([
			{
				key: 'profit',
				kind: 'line',
				label: 'profit',
				words: null,
				depth: 0,
				note: 1,
				thisPaise: 5,
				lastPaise: 7,
				warn: [],
			},
		]);
		const lastOnly = statementView(
			shapeOf({ rows: [preview({ key: 'old', thisYearPaise: 0, lastYearPaise: 9 })], compared: false }),
		);
		// Not compared: the year before is not shown, and a line with nothing this year goes.
		expect(lastOnly.lines).toEqual([]);
		const compared = statementView(
			shapeOf({ rows: [preview({ key: 'old', thisYearPaise: 0, lastYearPaise: 9 })] }),
		);
		expect(compared.lines[0]).toMatchObject({ thisPaise: 0, lastPaise: 9, note: null });
	});

	it('shows a line with lines under it below the top, with its figure and no note of its own', () => {
		const nested = statementView(
			shapeOf({
				rows: [
					preview({ key: 'top', thisYearPaise: 5 }),
					preview({ key: 'middle', depth: 1, thisYearPaise: 0 }),
					preview({ key: 'leaf', depth: 2, thisYearPaise: 5, ledgers: [led('rent', 5)] }),
					preview({ key: 'end', thisYearPaise: 5 }),
				],
			}),
		);
		expect(nested.lines.map((l) => [l.key, l.kind, l.depth, l.note])).toEqual([
			['top', 'heading', 0, null],
			['middle', 'line', 1, null],
			['leaf', 'line', 2, 1],
			['top:total', 'total', 0, null],
			['end', 'grand', 0, null],
		]);
	});
});

const capitalAccount: CapitalAccount = {
	style: 'rows',
	underKey: 'owners_funds',
	replaces: ['year_profit'],
	openingOn: '2025-04-01',
	columns: [
		{
			name: '',
			openingPaise: 1_000,
			broughtInPaise: 100,
			profitPaise: -400,
			drawingsPaise: 50,
			otherPaise: 0,
			closingPaise: 650,
		},
	],
};

describe('a balance sheet as it reads', () => {
	const { rows } = reportRows(SHEET, books, thisYear, lastYear);

	it('reads its two sides as headings with a total each, notes numbered after the profit and loss account’s', () => {
		const view = statementView(shapeOf({ kind: 'balanceSheet', rows, capitalAccount, firstNote: 5 }));
		expect(view.lines.map((l) => [l.key, l.kind, l.words, l.note, l.thisPaise, l.lastPaise, l.warn])).toEqual([
			['funds', 'heading', null, null, null, null, []],
			['owners_funds', 'line', null, 5, 1_400, 1_000, []],
			['borrowings', 'line', null, 6, 1_000, 300, []],
			['other_liabilities', 'line', null, null, 0, -100, ['last']],
			['funds:total', 'grand', 'total', null, 2_400, 1_200, []],
			['assets', 'heading', null, null, null, null, []],
			['stock', 'line', null, 7, 400, 400, []],
			['cash_and_bank', 'line', null, 8, 1_000, 400, []],
			['assets:total', 'grand', 'total', null, 1_400, 800, []],
		]);
		// The proprietor's capital account is the owner's funds note; borrowings name the overdraft.
		expect(view.notes[0]).toEqual({
			number: 5,
			key: 'owners_funds',
			title: 'owners funds',
			kind: 'capital',
			rows: [
				{ ledgerId: null, label: '', words: 'capitalOpening', paise: 1_000 },
				{ ledgerId: null, label: '', words: 'capitalBroughtIn', paise: 100 },
				{ ledgerId: null, label: '', words: 'capitalLoss', paise: -400 },
				{ ledgerId: null, label: '', words: 'capitalDrawings', paise: -50 },
			],
			paise: 650,
			openingOn: '2025-04-01',
		});
		expect(view.notes[1]?.rows).toEqual([
			{ ledgerId: 'hdfc', label: 'Ledger hdfc', words: 'overdraft', paise: 500 },
			{ ledgerId: 'loan', label: 'Ledger loan', words: null, paise: 300 },
			{ ledgerId: 'icici_od', label: 'Ledger icici_od', words: null, paise: 200 },
		]);
		// Both columns are apart here (a made-up sheet): said in words; the opening difference was cleared this year.
		expect(view.checks).toEqual([
			{ kind: 'unbalanced', column: 'this', paise: 1_000, line: null, cleared: null },
			{ kind: 'unbalanced', column: 'last', paise: 400, line: null, cleared: null },
			{ kind: 'openingDifference', column: 'last', paise: 100, line: 'other liabilities', cleared: true },
		]);
	});

	it('says when both sides agree, and an opening difference still open in either column', () => {
		const sides = [
			preview({ key: 'funds', side: 'credit', thisYearPaise: 1_752, lastYearPaise: 1_298 }),
			preview({
				key: 'other',
				depth: 1,
				side: 'credit',
				thisYearPaise: 1_752,
				lastYearPaise: 1_298,
				ledgers: [
					led('difference', -70, { lastYearPaise: -70 }),
					led('payables', 1_822, { lastYearPaise: 1_368 }),
				],
			}),
			preview({ key: 'assets', thisYearPaise: 1_752, lastYearPaise: 1_298 }),
			preview({ key: 'cash', depth: 1, thisYearPaise: 1_752, lastYearPaise: 1_298 }),
		];
		const view = statementView(shapeOf({ kind: 'balanceSheet', rows: sides }));
		expect(view.checks).toEqual([
			{ kind: 'balanced', column: 'this', paise: 1_752, line: null, cleared: null },
			{ kind: 'openingDifference', column: 'this', paise: 70, line: 'other', cleared: null },
			{ kind: 'openingDifference', column: 'last', paise: 70, line: 'other', cleared: false },
		]);
		expect(view.lines.find((l) => l.key === 'other')?.warn).toEqual(['this', 'last']);
		// Not compared: the compared column is never checked.
		const own = statementView(shapeOf({ kind: 'balanceSheet', rows: sides, compared: false }));
		expect(own.checks.map((c) => c.column)).toEqual(['this', 'this']);
	});

	it('checks no balance on a sheet with one side, and marks no line it leaves out', () => {
		const oneSide = statementView(
			shapeOf({
				kind: 'balanceSheet',
				rows: [
					preview({ key: 'funds', side: 'credit', thisYearPaise: 0, lastYearPaise: null }),
					preview({
						key: 'hidden',
						depth: 1,
						side: 'credit',
						thisYearPaise: 0,
						lastYearPaise: null,
						ledgers: [
							led('difference', 0, { lastYearPaise: 0 }),
							led('difference', 0, { lastYearPaise: 5 }),
						],
					}),
				],
			}),
		);
		// The line shows nothing this year and the year before is blank, so it is left out; its difference still told.
		expect(oneSide.lines.map((l) => l.key)).toEqual(['funds', 'funds:total']);
		expect(oneSide.checks).toEqual([
			{ kind: 'openingDifference', column: 'last', paise: 5, line: 'hidden', cleared: true },
		]);
		const twice = statementView(
			shapeOf({
				kind: 'balanceSheet',
				rows: [
					preview({
						key: 'shown',
						side: 'credit',
						thisYearPaise: 9,
						ledgers: [led('difference', 3), led('difference', 4)],
					}),
				],
			}),
		);
		expect(twice.lines[0]?.warn).toEqual(['this']);
		expect(twice.checks.map((c) => c.paise)).toEqual([3, 4]);
	});

	it('reads the year’s income and expense on a balance sheet line as one row of profit or loss', () => {
		const firm = statementView(
			shapeOf({
				kind: 'balanceSheet',
				rows: [
					preview({
						key: 'year_profit',
						side: 'credit',
						thisYearPaise: 300,
						ledgers: [led('sales', 900), led('rent', -500), led('capital', -100)],
					}),
				],
			}),
		);
		expect(firm.notes[0]?.rows).toEqual([
			{ ledgerId: 'capital', label: 'Ledger capital', words: null, paise: -100 },
			{ ledgerId: null, label: '', words: 'yearProfit', paise: 400 },
		]);
		const loss = statementView(
			shapeOf({
				kind: 'balanceSheet',
				rows: [preview({ key: 'year_profit', side: 'credit', thisYearPaise: -1, ledgers: [led('rent', -1)] })],
			}),
		);
		expect(loss.notes[0]?.rows).toEqual([{ ledgerId: null, label: '', words: 'yearLoss', paise: -1 }]);
		// A capital account with something else posted shows that too.
		const other = statementView(
			shapeOf({
				kind: 'balanceSheet',
				rows: [preview({ key: 'owners_funds', side: 'credit', thisYearPaise: 9 })],
				capitalAccount: {
					...capitalAccount,
					columns: [
						{
							...(capitalAccount.columns[0] as CapitalAccount['columns'][number]),
							profitPaise: 5,
							otherPaise: 3,
						},
					],
				},
			}),
		);
		expect(other.notes[0]?.rows.map((r) => [r.words, r.paise])).toEqual([
			['capitalOpening', 1_000],
			['capitalBroughtIn', 100],
			['capitalProfit', 5],
			['capitalDrawings', -50],
			['capitalOther', 3],
		]);
	});
});
