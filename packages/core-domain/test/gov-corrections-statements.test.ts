import { describe, expect, it } from 'vitest';

import type {
	AccountGroup,
	AccountsTemplate,
	Ledger,
	ReportLine,
	ReportPreviewRow,
	ReportTemplateContent,
} from '@saha-textile/contracts';

import { statementView } from '../src/reports/statement-view';
import { reportProblems, reportRows, type ReportBooks } from '../src/templates/report-rules';
import { starterTemplates } from '../src/templates/starter';
import { NCE_PROFIT_AND_LOSS_V2, SCHEDULE_III_PROFIT_AND_LOSS_V3 } from '../src/templates/starter-packs';

/**
 * Government corrections in the statements (E9, E10, 19 Dec 2026): a line leaves what another line reads (`except`),
 * the prior-period line's note names the period each amount belongs to, and a balance sheet's layout may carry a note
 * of contingent liabilities. The starter layouts and CH-COMMON v13 ship them as data.
 */

const group = (id: string, nature: AccountGroup['nature'], parentId: string | null = null) =>
	({ id, systemKey: id, name: id, parentId, nature, roles: [] }) as unknown as AccountGroup;
const ledgerOf = (id: string, groupId: string, nature: Ledger['nature'], roles: string[] = []) =>
	({ id, systemKey: id, name: `Ledger ${id}`, groupId, nature, roles, active: true }) as unknown as Ledger;
const line = (key: string, parentKey: string | null, over: Partial<ReportLine> = {}): ReportLine => ({
	key,
	label: key,
	parentKey,
	sources: [],
	...over,
});
const report = (lines: ReportLine[]): ReportTemplateContent => ({
	kind: 'report',
	columns: 'thisYear',
	notes: true,
	level: null,
	lines,
});

const books: ReportBooks = {
	groups: [
		group('sales_accounts', 'income'),
		group('indirect_expenses', 'expense'),
		group('prior_period_items', 'expense', 'indirect_expenses'),
	],
	ledgers: [
		ledgerOf('sales', 'sales_accounts', 'income'),
		ledgerOf('rent', 'indirect_expenses', 'expense'),
		ledgerOf('gst_ep', 'prior_period_items', 'expense'),
		// A prior-period ledger made at first use in books without the group: found by its role.
		ledgerOf('tax_ey', 'indirect_expenses', 'expense', ['tax_earlier_years']),
	],
};
const PRIOR = [
	{ kind: 'group' as const, key: 'prior_period_items' },
	{ kind: 'role' as const, key: 'tax_earlier_years' },
];
const layout = report([
	line('income', null, { sources: [{ kind: 'group', key: 'sales_accounts' }] }),
	line('expenses', null),
	line('other', 'expenses', { sources: [{ kind: 'group', key: 'indirect_expenses' }], except: PRIOR }),
	line('prior', 'expenses', { sources: PRIOR, noteRows: 'periods' }),
	line('profit', null, {
		sources: [
			{ kind: 'group', key: 'sales_accounts' },
			{ kind: 'group', key: 'indirect_expenses' },
		],
	}),
]);
const column = {
	closing: { sales: -10_000_000, rent: 2_000_000, gst_ep: 1_800_000, tax_ey: 500_000 },
	opening: {},
};

describe('a line that leaves what another line reads', () => {
	it('counts each prior-period ledger on its own line only, and the profit whole', () => {
		const { rows, problems } = reportRows(layout, books, column, null);
		const figure = (key: string) => (rows.find((r) => r.key === key) as ReportPreviewRow).thisYearPaise;
		expect(problems).toEqual([]);
		expect(figure('other')).toBe(2_000_000);
		expect(figure('prior')).toBe(2_300_000);
		expect(figure('profit')).toBe(5_700_000);
	});

	it('leaves out nothing for a source the books lack', () => {
		const lacking = report([
			line('other', null, {
				sources: [{ kind: 'group', key: 'indirect_expenses' }],
				except: [{ kind: 'group', key: 'not_in_these_books' }],
			}),
		]);
		const { rows } = reportRows(lacking, books, column, null);
		expect(rows[0]?.thisYearPaise).toBe(4_300_000);
	});

	it('checks what a line leaves out against each kind’s chart too', () => {
		const library = starterTemplates('2026-12-19T00:00:00.000Z');
		const content = report([line('x', null, { except: [{ kind: 'role', key: 'yacht_hire' }] })]);
		expect(reportProblems({ code: 'RP-T', appliesTo: { all: false, kinds: ['llp'] } }, content, library)).toEqual([
			'template_report_source:yacht_hire:llp',
		]);
	});
});

describe('the prior-period note by period (E9)', () => {
	const { rows } = reportRows(layout, books, column, null);
	const shape = {
		kind: 'profitLoss' as const,
		rows,
		books,
		compared: false,
		capitalAccount: null,
		firstNote: 1,
		span: 'year' as const,
		toCapital: false,
	};

	it('names each correction’s period and number, and anything else as other entries', () => {
		const view = statementView({
			...shape,
			periodRows: { prior: [{ label: 'Oct 2025 · GSTR-1 · GC/26-27/0002', paise: 1_800_000 }] },
		});
		const note = view.notes.find((n) => n.key === 'prior');
		expect(note?.rows).toEqual([
			{ ledgerId: null, label: 'Oct 2025 · GSTR-1 · GC/26-27/0002', words: null, paise: 1_800_000 },
			{ ledgerId: null, label: 'Other entries', words: null, paise: 500_000 },
		]);
		expect(view.notes.find((n) => n.key === 'other')?.rows.map((r) => r.ledgerId)).toEqual(['rent']);
	});

	it('reads a credit line’s figures as it does, and adds no other entries when the register holds it all', () => {
		const credit: ReportPreviewRow = {
			...(rows[0] as ReportPreviewRow),
			key: 'refunds',
			side: 'credit',
			thisYearPaise: 300,
		};
		const view = statementView({
			...shape,
			rows: [credit],
			periodRows: { refunds: [{ label: 'FY 2023-24 · GC/26-27/0001', paise: -300 }] },
		});
		expect(view.notes[0]?.rows).toEqual([
			{ ledgerId: null, label: 'FY 2023-24 · GC/26-27/0001', words: null, paise: 300 },
		]);
	});
});

describe('the contingent liabilities note (E10)', () => {
	const { rows } = reportRows(layout, books, column, null);
	const base = {
		kind: 'balanceSheet' as const,
		rows,
		books,
		compared: false,
		capitalAccount: null,
		firstNote: 4,
		span: 'year' as const,
		toCapital: false,
	};

	it('comes after the lines’ notes under the layout’s title, totalled, and only when something is disputed', () => {
		const view = statementView({
			...base,
			contingent: {
				title: 'Contingent liabilities',
				rows: [
					{
						label: 'GC/26-27/0001 · Income tax, FY 2023-24: assessment order of 12 Nov 2026, under appeal',
						paise: 17_856_000,
					},
					{ label: 'GC/26-27/0005 · GST, Oct 2025: demand order, under appeal', paise: 100 },
				],
			},
		});
		const last = view.notes.at(-1);
		expect(last).toMatchObject({
			key: 'contingent',
			kind: 'contingent',
			title: 'Contingent liabilities',
			paise: 17_856_100,
		});
		expect(last?.number).toBe(4 + view.notes.length - 1);
		expect(
			statementView({ ...base, contingent: { title: 'Contingent liabilities', rows: [] } }).notes.at(-1)?.key,
		).not.toBe('contingent');
		expect(statementView({ ...base, contingent: null }).notes.some((n) => n.kind === 'contingent')).toBe(false);
	});
});

describe('the starter data (CH-COMMON v13, the layouts)', () => {
	const library = starterTemplates('2026-12-19T00:00:00.000Z');
	const latest = (code: string) => {
		const t = library.find((x) => x.code === code) as AccountsTemplate;
		return t.versions[t.versions.length - 1] as AccountsTemplate['versions'][number];
	};

	it('adds the register’s group and ledgers to the shared chart', () => {
		const versions = library.find((x) => x.code === 'CH-COMMON')?.versions ?? [];
		const v13 = versions.find((v) => v.version === 13);
		const content = v13?.content as { groups: { key: string }[]; ledgers: { key: string; groupKey: string }[] };
		expect(content.groups.map((g) => g.key)).toContain('prior_period_items');
		expect(content.ledgers.find((l) => l.key === 'tax_paid_under_protest')?.groupKey).toBe('loans_and_advances');
	});

	it('gives every profit and loss a prior-period line and every balance sheet the contingent note', () => {
		expect(NCE_PROFIT_AND_LOSS_V2.lines.find((l) => l.key === 'prior_period')?.noteRows).toBe('periods');
		expect(NCE_PROFIT_AND_LOSS_V2.lines.find((l) => l.key === 'other_expenses')?.except).toHaveLength(4);
		expect(SCHEDULE_III_PROFIT_AND_LOSS_V3.lines.find((l) => l.key === 'tax')?.sources).toContainEqual({
			kind: 'role',
			key: 'tax_earlier_years',
		});
		for (const code of ['RP-NCE-PL', 'RP-LLP-PL', 'RP-SCH3-PL'])
			expect((latest(code).content as ReportTemplateContent).lines.some((l) => l.key === 'prior_period')).toBe(
				true,
			);
		for (const code of ['RP-NCE-BS-PROP', 'RP-NCE-BS-FIRM', 'RP-LLP-BS'])
			expect((latest(code).content as ReportTemplateContent).contingentNote).toBe('Contingent liabilities');
		expect((latest('RP-SCH3-BS').content as ReportTemplateContent).contingentNote).toBe(
			'Contingent liabilities and commitments (to the extent not provided for)',
		);
	});
});

const NO_BALANCES = { closing: {}, opening: {} };

describe('a line that catches what no other line reads', () => {
	it('names a group the books lack, and leaves out only ledgers it can find', () => {
		const rest = (key: string, except: ReportLine['except'] = []) =>
			line('others', null, { sources: [{ kind: 'rest', key }], except });
		expect(reportRows(report([rest('nowhere')]), books, NO_BALANCES, null).problems).toEqual([
			'report_source_unknown:rest:nowhere',
		]);
		const except = [{ kind: 'rest' as const, key: 'indirect_expenses' }, ...PRIOR];
		const caught = reportRows(report([rest('indirect_expenses', except)]), books, column, null);
		expect(caught.problems.filter((problem) => problem.startsWith('report_source_unknown'))).toEqual([]);
		// Rent alone: the prior-period ledgers are left for another line to read.
		expect(caught.rows.map((row) => [row.key, Math.abs(row.thisYearPaise)])).toEqual([['others', 2_000_000]]);
	});
});

describe('the note about the year’s close', () => {
	it('comes last, in words, and only when it says something', () => {
		const view = (texts: string[]) =>
			statementView({
				kind: 'profitLoss',
				rows: [],
				lines: [],
				firstNote: 3,
				yearClose: { kind: 'yearNotClosed', texts },
			} as never).notes;
		expect(view([])).toEqual([]);
		expect(view(['The year is open.'])).toEqual([
			expect.objectContaining({ number: 3, key: 'yearNotClosed', texts: ['The year is open.'], paise: 0 }),
		]);
	});
});
