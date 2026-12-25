import { describe, expect, it } from 'vitest';

import { reportOrder, reportProblems, reportRows, type ReportBooks } from '../src/templates/report-rules';
import { starterTemplates } from '../src/templates/starter';

import type {
	AccountGroup,
	AccountsTemplate,
	ChartTemplateContent,
	Ledger,
	ReportLine,
	ReportTemplateContent,
} from '@saha-textile/contracts';

/** Report templates (accounts templates plan AT6): the lines, the publishing checks and the preview figures. */

const now = '2026-11-24T08:00:00.000Z';
const library = starterTemplates(now);
const byCode = (code: string) => library.find((t) => t.code === code) as AccountsTemplate;
const common = (() => {
	const t = byCode('CH-COMMON');
	return t.versions[t.versions.length - 1]?.content as ChartTemplateContent;
})();
const line = (key: string, over: Partial<ReportLine> = {}): ReportLine => ({
	key,
	label: key,
	parentKey: null,
	sources: [],
	...over,
});
const report = (lines: ReportLine[], over: Partial<ReportTemplateContent> = {}): ReportTemplateContent => ({
	kind: 'report',
	columns: 'thisAndLast',
	notes: false,
	level: null,
	lines,
	...over,
});
const balanceSheet = { code: 'RP-TEST', appliesTo: { all: true, kinds: [] } };

describe('the lines of a report', () => {
	it('puts them in tree order, a line whose parent is missing at the top, leaving out loops and repeats', () => {
		const order = reportOrder([
			line('assets'),
			line('cash', { parentKey: 'assets' }),
			line('stray', { parentKey: 'gone' }),
			line('a', { parentKey: 'b' }),
			line('b', { parentKey: 'a' }),
			line('assets'),
		]);
		expect(order.map((row) => [row.line.key, row.depth])).toEqual([
			['assets', 0],
			['cash', 1],
			['stray', 0],
		]);
	});
});

describe('the publishing checks (AT6)', () => {
	it('passes lines whose sources every kind’s chart has', () => {
		const group = common.groups[0]?.key as string;
		const ledger = common.ledgers[0]?.key as string;
		const content = report([
			line('total'),
			line('cash', { parentKey: 'total', sources: [{ kind: 'role', key: 'cash' }] }),
			line('first', {
				parentKey: 'total',
				sources: [
					{ kind: 'group', key: group },
					{ kind: 'ledger', key: ledger },
				],
			}),
		]);
		expect(reportProblems(balanceSheet, content, library)).toEqual([]);
		expect(reportProblems(balanceSheet, report([line('heading')]), library)).toEqual([]);
	});

	it('names repeated keys, missing parents, loops and sources a kind’s chart lacks', () => {
		const content = report([
			line('x'),
			line('x'),
			line('y', { parentKey: 'nowhere' }),
			line('a', { parentKey: 'b' }),
			line('b', { parentKey: 'a' }),
			line('z', { sources: [{ kind: 'role', key: 'yacht_hire' }] }),
		]);
		const problems = reportProblems(
			{ code: 'RP-LLP', appliesTo: { all: false, kinds: ['llp'] } },
			content,
			library,
		);
		expect(problems).toEqual([
			'template_duplicate_key:x',
			'template_unknown_parent:y',
			'template_report_cycle:a',
			'template_report_cycle:b',
			'template_report_source:yacht_hire:llp',
		]);
		expect(
			reportProblems(balanceSheet, report([line('z', { sources: [{ kind: 'ledger', key: 'yacht' }] })]), library),
		).toHaveLength(5);
	});

	it('says when the charts a kind opens don’t fit together', () => {
		const clash: AccountsTemplate = {
			...byCode('CH-PROP'),
			code: 'CH-CLASH',
			appliesTo: { all: false, kinds: ['proprietorship'] },
		};
		const content = report([line('cash', { sources: [{ kind: 'role', key: 'cash' }] })]);
		expect(reportProblems(balanceSheet, content, [...library, clash])).toContain(
			'template_duplicate_key:capital_account',
		);
	});
});

const group = (id: string, nature: AccountGroup['nature'], parentId: string | null = null, roles: string[] = []) =>
	({ id, systemKey: id, name: id, parentId, nature, roles }) as unknown as AccountGroup;
const ledgerOf = (id: string, groupId: string, nature: Ledger['nature'], roles: string[] = []) =>
	({ id, systemKey: id, name: `Ledger ${id}`, groupId, nature, roles, active: true }) as unknown as Ledger;
const books: ReportBooks = {
	groups: [
		group('assets', 'asset'),
		group('current_assets', 'asset', 'assets'),
		group('cash_in_hand', 'asset', 'current_assets'),
		group('capital_account', 'equity'),
		group('sales_accounts', 'income'),
		group('indirect_expenses', 'expense'),
		group('sundry_creditors', 'liability'),
	],
	ledgers: [
		ledgerOf('cash', 'cash_in_hand', 'asset'),
		ledgerOf('capital', 'capital_account', 'equity'),
		ledgerOf('drawings', 'capital_account', 'equity'),
		ledgerOf('sales', 'sales_accounts', 'income'),
		ledgerOf('shop_rent', 'indirect_expenses', 'expense', ['rent']),
		ledgerOf('suppliers', 'sundry_creditors', 'liability'),
	],
};
const thisYear = {
	closing: {
		cash: 50_000,
		capital: -100_000,
		drawings: 20_000,
		sales: -300_000,
		shop_rent: 40_000,
		suppliers: -10_000,
	},
	opening: { cash: 99_999, sales: -100_000, shop_rent: 10_000 },
};
const lastYear = { closing: { cash: 30_000, capital: -100_000, sales: -100_000, shop_rent: 10_000 }, opening: {} };

describe('Preview with this company', () => {
	it('adds up each line: closing balances, the year’s movement for income and expense, credit lines read positive', () => {
		const content = report([
			line('assets'),
			line('cash', { parentKey: 'assets', sources: [{ kind: 'role', key: 'cash_in_hand' }] }),
			line('funds', {
				sources: [
					{ kind: 'ledger', key: 'capital' },
					{ kind: 'ledger', key: 'drawings' },
				],
			}),
			line('profit', {
				sources: [
					{ kind: 'group', key: 'sales_accounts' },
					{ kind: 'role', key: 'rent' },
				],
			}),
			line('creditors', { sources: [{ kind: 'group', key: 'sundry_creditors' }] }),
			line('current', {
				sources: [
					{ kind: 'group', key: 'current_assets' },
					{ kind: 'ledger', key: 'cash' },
				],
			}),
		]);
		const { rows, problems } = reportRows(content, books, thisYear, lastYear);
		expect(problems).toEqual([]);
		expect(rows.map((row) => [row.key, row.depth, row.side, row.thisYearPaise, row.lastYearPaise])).toEqual([
			['assets', 0, 'debit', 50_000, 30_000],
			['cash', 1, 'debit', 50_000, 30_000],
			['funds', 0, 'credit', 80_000, 100_000],
			['profit', 0, 'credit', 170_000, 90_000],
			['creditors', 0, 'credit', 10_000, 0],
			['current', 0, 'debit', 50_000, 30_000],
		]);
		expect(rows.every((row) => row.ledgers.length === 0)).toBe(true);
	});

	it('lists each line’s own ledgers with a note per line, and the year before only when shown', () => {
		const content = report(
			[
				line('heading'),
				line('funds', { parentKey: 'heading', sources: [{ kind: 'group', key: 'capital_account' }] }),
			],
			{ notes: true, columns: 'thisYear' },
		);
		const { rows } = reportRows(content, books, thisYear, null);
		expect(rows[0]).toMatchObject({
			key: 'heading',
			side: 'credit',
			thisYearPaise: 80_000,
			lastYearPaise: null,
			ledgers: [],
		});
		expect(rows[1]?.ledgers).toEqual([
			{ id: 'capital', name: 'Ledger capital', overdraft: false, thisYearPaise: 100_000, lastYearPaise: null },
			{ id: 'drawings', name: 'Ledger drawings', overdraft: false, thisYearPaise: -20_000, lastYearPaise: null },
		]);
		expect(reportRows(content, books, thisYear, lastYear).rows[1]?.ledgers[1]).toEqual({
			id: 'drawings',
			name: 'Ledger drawings',
			overdraft: false,
			thisYearPaise: -20_000,
			lastYearPaise: 0,
		});
	});

	it('names every source the books don’t have, and shows nothing for it', () => {
		const content = report([
			line('lost', {
				sources: [
					{ kind: 'ledger', key: 'yacht' },
					{ kind: 'group', key: 'nowhere' },
					{ kind: 'role', key: 'nobody' },
				],
			}),
		]);
		const { rows, problems } = reportRows(content, books, thisYear, lastYear);
		expect(problems).toEqual([
			'report_source_unknown:ledger:yacht',
			'report_source_unknown:group:nowhere',
			'report_source_unknown:role:nobody',
		]);
		expect(rows[0]).toMatchObject({ side: 'debit', thisYearPaise: 0, lastYearPaise: 0 });
	});
});

describe('a balance sheet that leaves a ledger out (brief 26 B13)', () => {
	const withPayable: ReportBooks = {
		groups: [...books.groups, group('current_liabilities', 'liability')],
		ledgers: [
			...books.ledgers,
			ledgerOf('salary_payable', 'current_liabilities', 'liability'),
			ledgerOf('loan_payable', 'current_liabilities', 'liability'),
		],
	};
	const balances = {
		closing: { ...thisYear.closing, salary_payable: -5_000, loan_payable: 0 },
		opening: thisYear.opening,
	};
	const sheet = report([
		line('cash', { sources: [{ kind: 'group', key: 'cash_in_hand' }] }),
		line('funds', { sources: [{ kind: 'group', key: 'capital_account' }] }),
		line('creditors', { sources: [{ kind: 'group', key: 'sundry_creditors' }] }),
	]);

	it('names a balance-sheet ledger with a balance that no line reads, and none with nothing in it', () => {
		expect(reportRows(sheet, withPayable, balances, null).problems).toEqual([
			'report_ledger_left_out:Ledger salary_payable',
		]);
	});

	it('asks nothing of a report that holds no balance-sheet ledger (a profit and loss)', () => {
		const pl = report([line('profit', { sources: [{ kind: 'group', key: 'sales_accounts' }] })]);
		expect(reportRows(pl, withPayable, balances, null).problems).toEqual([]);
	});
});

describe('a profit and loss that lists its expense ledgers one by one (owner, 29 Nov 2026)', () => {
	const pnlBooks: ReportBooks = {
		groups: [
			...books.groups,
			group('direct_expenses', 'expense'),
			group('petty_expenses', 'expense', 'indirect_expenses', ['petty_expenses']),
		],
		ledgers: [
			...books.ledgers,
			ledgerOf('electricity', 'indirect_expenses', 'expense'),
			ledgerOf('tea', 'petty_expenses', 'expense'),
			ledgerOf('telephone', 'indirect_expenses', 'expense'),
			ledgerOf('freight', 'direct_expenses', 'expense'),
		],
	};
	const moved = {
		closing: { ...thisYear.closing, electricity: 9_000, tea: 700, telephone: 0, freight: 3_000 },
		opening: thisYear.opening,
	};
	const profit = line('profit', {
		sources: [
			{ kind: 'group', key: 'sales_accounts' },
			{ kind: 'group', key: 'indirect_expenses' },
			{ kind: 'group', key: 'direct_expenses' },
		],
	});

	it('names a ledger that moved but no line lists, when the statement lists others of its top group', () => {
		const pl = report([
			line('revenue', { sources: [{ kind: 'group', key: 'sales_accounts' }] }),
			line('rent', { sources: [{ kind: 'role', key: 'rent' }] }),
			profit,
		]);
		const { rows, problems } = reportRows(pl, pnlBooks, moved, null);
		// Freight's top group (direct expenses) is listed on no line but the profit, and the telephone didn't move.
		expect(problems).toEqual([
			'report_ledger_not_itemised:Ledger electricity',
			'report_ledger_not_itemised:Ledger tea',
		]);
		expect(rows.find((row) => row.key === 'profit')?.thisYearPaise).toBe(200_000 - 30_000 - 9_000 - 700 - 3_000);
	});

	it('asks nothing of a report with no line adding up the profit, or one listing every ledger', () => {
		const parts = report([
			line('revenue', { sources: [{ kind: 'group', key: 'sales_accounts' }] }),
			line('rent', { sources: [{ kind: 'role', key: 'rent' }] }),
		]);
		expect(reportRows(parts, pnlBooks, moved, null).problems).toEqual([]);
		const full = report([
			line('revenue', { sources: [{ kind: 'group', key: 'sales_accounts' }] }),
			line('expenses', { sources: [{ kind: 'group', key: 'indirect_expenses' }] }),
			profit,
		]);
		expect(reportRows(full, pnlBooks, moved, null).problems).toEqual([]);
	});

	it('finds the top group whatever the chart’s shape: a group not in the books, a parent gone, a loop', () => {
		const odd: ReportBooks = {
			groups: [
				group('orphan', 'expense', 'gone'),
				group('loop_a', 'expense', 'loop_b'),
				group('loop_b', 'expense', 'loop_a'),
			],
			ledgers: ['x', 'x2']
				.map((id) => ledgerOf(id, 'nowhere', 'expense'))
				.concat(
					['y', 'y2'].map((id) => ledgerOf(id, 'orphan', 'expense')),
					['z', 'z2'].map((id) => ledgerOf(id, 'loop_a', 'expense')),
				),
		};
		const of = (...keys: string[]) => keys.map((key) => ({ kind: 'ledger' as const, key }));
		const pl = report([
			line('some', { sources: of('x2', 'y2', 'z2') }),
			line('profit', { sources: of('x', 'x2', 'y', 'y2', 'z', 'z2') }),
		]);
		const each = { x: 1, x2: 1, y: 1, y2: 1, z: 1, z2: 1 };
		expect(reportRows(pl, odd, { closing: each, opening: {} }, null).problems).toEqual([
			'report_ledger_not_itemised:Ledger x',
			'report_ledger_not_itemised:Ledger y',
			'report_ledger_not_itemised:Ledger z',
		]);
	});

	it('reads nothing, and names nothing, for a role made at first use that no ledger plays yet', () => {
		const pl = report([line('pf', { sources: [{ kind: 'role', key: 'employer_pf' }] })]);
		expect(reportRows(pl, books, thisYear, null)).toMatchObject({ problems: [], rows: [{ thisYearPaise: 0 }] });
		expect(reportProblems(balanceSheet, pl, library)).toEqual([]);
	});

	it('version 2 of the company statement lists payroll’s heads and the ledgers made later; version 1 stays', () => {
		const versions = byCode('RP-SCH3-PL').versions;
		const sourcesOf = (content: unknown, key: string) =>
			(content as ReportTemplateContent).lines.find((l) => l.key === key)?.sources.map((s) => s.key);
		expect(versions.map((v) => v.validFrom.slice(0, 10))).toEqual([
			versions[0]?.validFrom.slice(0, 10),
			'2026-11-30',
			// Version 3 (E9, 19 Dec 2026): the prior-period line (gov-corrections-statements.test.ts).
			'2026-12-19',
			// Version 4: every other ledger under Indirect expenses; version 5: sales commission paid through payroll.
			'2026-12-23',
			'2026-12-24',
		]);
		expect(sourcesOf(versions[0]?.content, 'employees')).toEqual(['salaries']);
		expect(sourcesOf(versions[1]?.content, 'employees')).toEqual([
			'salaries',
			'payroll_salaries',
			'employer_pf',
			'employer_esi',
			'employer_lwf',
			'gratuity_expense',
			'bonus_expense',
		]);
		expect(sourcesOf(versions[1]?.content, 'other_expenses')?.slice(-7)).toEqual([
			'staff_reimbursements',
			'composition_tax',
			'petty_expenses',
			'loss_by_theft',
			'counterfeit_loss',
			'transit_loss',
			'bad_debts',
		]);
		expect(sourcesOf(versions[1]?.content, 'revenue')).toEqual(sourcesOf(versions[0]?.content, 'revenue'));
	});
});

describe('balance sheets reading each gateway’s own clearing (brief 26 revision 8)', () => {
	it('version 4 adds the three gateway clearings to other current assets, keeping version 3’s lines', () => {
		for (const code of ['RP-NCE-BS-PROP', 'RP-NCE-BS-FIRM', 'RP-LLP-BS', 'RP-SCH3-BS']) {
			const versions = byCode(code).versions;
			const [third, fourth] = versions.slice(2, 4).map((v) => v.content as ReportTemplateContent);
			const assets = (content: ReportTemplateContent | undefined) =>
				content?.lines.find((l) => l.key === 'other_current_assets')?.sources.map((s) => s.key);
			expect(
				fourth?.lines.map((l) => l.key),
				code,
			).toEqual(third?.lines.map((l) => l.key));
			expect(assets(fourth), code).toEqual([
				...(assets(third) ?? []),
				'gateway_clearing_ccavenue',
				'gateway_clearing_razorpay',
				'gateway_clearing_paypal',
			]);
			expect(versions[3]?.validFrom.slice(0, 10)).toBe('2026-12-01');
		}
	});
});

describe('balance sheets reading Money on its way to the bank (brief 26 revision 9, F7)', () => {
	it('arrives with the shared chart’s version 9, the group under current assets', () => {
		const latest = byCode('CH-COMMON').versions.find((v) => v.version === 9);
		expect(latest?.version).toBe(9);
		const content = latest?.content as { groups: { key: string; parentKey: string | null; name: string }[] };
		expect(content.groups.find((g) => g.key === 'money_on_its_way')).toMatchObject({
			name: 'Money on its way to the bank',
			parentKey: 'current_assets',
		});
	});

	it('version 5 adds the group and every payment method’s clearing to other current assets, keeping version 4’s lines', () => {
		for (const code of ['RP-NCE-BS-PROP', 'RP-NCE-BS-FIRM', 'RP-LLP-BS', 'RP-SCH3-BS']) {
			const versions = byCode(code).versions;
			const [fourth, fifth] = versions.slice(3, 5).map((v) => v.content as ReportTemplateContent);
			const assets = (content: ReportTemplateContent | undefined) =>
				content?.lines.find((l) => l.key === 'other_current_assets')?.sources.map((s) => `${s.kind}:${s.key}`);
			expect(
				fifth?.lines.map((l) => l.key),
				code,
			).toEqual(fourth?.lines.map((l) => l.key));
			expect(assets(fifth), code).toEqual([
				...(assets(fourth) ?? []),
				'group:money_on_its_way',
				'role:payment_method_clearing',
			]);
			expect(versions[4]?.validFrom.slice(0, 10)).toBe('2026-12-01');
		}
	});
});

describe('money paid before a supplier’s bills (brief 26 revision 10, H3, H7)', () => {
	it('arrives with the shared chart’s version 10: Advances to suppliers, Prepaid expenses and TDS receivable', () => {
		const latest = byCode('CH-COMMON').versions.find((v) => v.version === 10);
		expect(latest?.version).toBe(10);
		expect(latest?.validFrom.slice(0, 10)).toBe('2026-12-01');
		const content = latest?.content as { ledgers: { key: string; groupKey: string; name: string }[] };
		expect(
			content.ledgers
				.filter((l) => ['advances_to_suppliers', 'prepaid_expenses', 'tds_receivable'].includes(l.key))
				.map((l) => [l.key, l.groupKey, l.name]),
		).toEqual([
			['advances_to_suppliers', 'loans_and_advances', 'Advances to suppliers'],
			['prepaid_expenses', 'loans_and_advances', 'Prepaid expenses'],
			['tds_receivable', 'loans_and_advances', 'TDS receivable'],
		]);
	});

	it('adds PayPal mark-up refunded under indirect expenses in version 11, keeping version 10’s ledgers (CA A2.10)', () => {
		const versions = byCode('CH-COMMON').versions;
		const latest = versions.find((v) => v.version === 11);
		expect(latest?.version).toBe(11);
		const keys = (v: typeof latest) => (v?.content as { ledgers: { key: string }[] }).ledgers.map((l) => l.key);
		expect(keys(latest)).toEqual([...keys(versions.find((v) => v.version === 10)), 'paypal_markup_refunded']);
		const ledger = (
			latest?.content as { ledgers: { key: string; groupKey: string; name: string; roles: string[] }[] }
		).ledgers.at(-1);
		expect(ledger).toMatchObject({
			key: 'paypal_markup_refunded',
			groupKey: 'indirect_expenses',
			name: 'PayPal mark-up refunded',
			roles: ['paypal_markup_refunded'],
		});
		expect(latest?.source).toContain('A2.10');
	});

	it('adds Gift cards outstanding and Gift cards lapsed in version 12, keeping version 11’s ledgers (gift cards brief)', () => {
		const versions = byCode('CH-COMMON').versions;
		// Version 13 (government corrections, 19 Dec 2026) follows it (gov-corrections-statements.test.ts).
		const latest = versions[11];
		expect(latest?.version).toBe(12);
		expect(latest?.validFrom).toBe('2026-12-07');
		const keys = (v: typeof latest) => (v?.content as { ledgers: { key: string }[] }).ledgers.map((l) => l.key);
		expect(keys(latest)).toEqual([...keys(versions[10]), 'gift_cards_outstanding', 'gift_cards_lapsed']);
		expect(latest?.source).toContain('Gift cards outstanding');
	});
});
