import type { AccountGroup, BusinessKind, ChartTemplateContent, Ledger } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { reportRows, type ReportBooks, type ReportColumn } from '../src/templates/report-rules';
import { latestVersion, mergeCharts, published, unlockedFor } from '../src/templates/rules';
import { starterTemplates } from '../src/templates/starter';
import { STARTER_REPORTS } from '../src/templates/starter-packs';

/**
 * Audit A-25: a balance sheet balances whatever ledgers the books hold, and a profit and loss account names every
 * expense it adds into the profit. The guard: for every kind of company, on the chart that kind's books start from
 * plus a ledger made later straight under every group (as first-use ledgers and an accountant's own are), the newest
 * published layout reads every ledger, so the two sides agree to the paisa. It fails the day a system ledger, or a
 * ledger made at first use, is put where no published layout reads it.
 */

const KINDS: readonly BusinessKind[] = [
	'proprietorship',
	'partnership',
	'llp',
	'private_limited',
	'private_limited_opc',
];
const library = starterTemplates('2026-12-23T00:00:00.000Z');

/** The books a kind starts from, with one ledger made later straight under every group. */
function booksOf(kind: BusinessKind): ReportBooks {
	const chart = mergeCharts(
		published(unlockedFor(library, kind))
			.map((template) => latestVersion(template).content)
			.filter((content): content is ChartTemplateContent => content.kind === 'chart'),
	);
	const natureOf = new Map(chart.groups.map((group) => [group.key, group.nature]));
	const at = '2026-12-23T00:00:00.000Z';
	const groups = chart.groups.map(
		(group, order) =>
			({
				id: group.key,
				systemKey: group.key,
				name: group.name,
				parentId: group.parentKey,
				nature: group.nature,
				tradingAccount: group.tradingAccount,
				roles: group.roles,
				order,
				createdAt: at,
				updatedAt: at,
			}) as AccountGroup,
	);
	const ledger = (id: string, systemKey: string | null, name: string, groupKey: string, roles: string[]) =>
		({
			id,
			systemKey,
			name,
			groupId: groupKey,
			nature: natureOf.get(groupKey),
			handPosting: true,
			roles,
			active: true,
			createdAt: at,
			updatedAt: at,
			updatedBy: null,
		}) as Ledger;
	return {
		groups,
		ledgers: [
			...chart.ledgers.map((row) => ledger(row.key, row.key, row.name, row.groupKey, row.roles)),
			...chart.groups.map((group) =>
				ledger(`later_${group.key}`, null, `Made later under ${group.name}`, group.key, []),
			),
		],
	};
}

/** A set of books in balance: every ledger holds something different, and the first capital ledger takes the gap. */
function balancesOf(books: ReportBooks): ReportColumn {
	const closing: Record<string, number> = {};
	books.ledgers.forEach((ledger, index) => {
		const paise = (index + 1) * 1_01;
		closing[ledger.id] = ['asset', 'expense'].includes(ledger.nature) ? paise : -paise;
	});
	const capital = books.ledgers.find((ledger) => ledger.nature === 'equity') as Ledger;
	const gap = Object.values(closing).reduce((sum, paise) => sum + paise, 0);
	closing[capital.id] = (closing[capital.id] ?? 0) - gap;
	return { closing, opening: {} };
}

const newest = (code: string) => {
	const report = STARTER_REPORTS.find((row) => row.code === code) as (typeof STARTER_REPORTS)[number];
	return report.later[report.later.length - 1]?.content ?? report.content;
};
const sheetsOf = (kind: BusinessKind, ending: string) =>
	STARTER_REPORTS.filter((row) => row.kinds.includes(kind) && row.code.includes(ending)).map((row) => row.code);

describe('the newest published statement layouts read every ledger (A-25)', () => {
	it.each(KINDS)('%s: the balance sheet balances with a ledger made later under every group', (kind) => {
		const books = booksOf(kind);
		const column = balancesOf(books);
		const codes = sheetsOf(kind, '-BS');
		expect(codes.length).toBeGreaterThan(0);
		for (const code of codes) {
			const { rows, problems } = reportRows(newest(code), books, column, null);
			expect(problems.filter((p) => p.startsWith('report_ledger_left_out'))).toEqual([]);
			expect(problems.filter((p) => p.startsWith('report_source_unknown:rest'))).toEqual([]);
			const [liabilities, assets] = rows.filter((row) => row.depth === 0);
			expect(liabilities?.thisYearPaise).toBe(assets?.thisYearPaise);
			expect(assets?.thisYearPaise).toBeGreaterThan(0);
		}
	});

	it.each(KINDS)('%s: the profit and loss names every expense and income it adds into the profit', (kind) => {
		const books = booksOf(kind);
		const column = balancesOf(books);
		for (const code of sheetsOf(kind, '-PL')) {
			const { problems } = reportRows(newest(code), books, column, null);
			expect(problems.filter((p) => p.startsWith('report_ledger_not_itemised'))).toEqual([]);
		}
	});

	it('a ledger made later under Current liabilities is on the Other line, named in its note with its own figure', () => {
		const books = booksOf('proprietorship');
		const column = balancesOf(books);
		const { rows } = reportRows(newest('RP-NCE-BS-PROP'), books, column, null);
		const other = rows.find((row) => row.key === 'other_current_liabilities');
		const caught = other?.ledgers.find((ledger) => ledger.id === 'later_current_liabilities');
		expect(caught).toMatchObject({
			caught: true,
			thisYearPaise: -(column.closing['later_current_liabilities'] ?? 0),
		});
		// A debit balance caught under liabilities shows with its sign in the note, never netted out of sight.
		const debit = { ...column, closing: { ...column.closing, later_current_liabilities: 5_00 } };
		const again = reportRows(newest('RP-NCE-BS-PROP'), books, debit, null).rows.find(
			(row) => row.key === 'other_current_liabilities',
		);
		expect(again?.ledgers.find((ledger) => ledger.id === 'later_current_liabilities')?.thisYearPaise).toBe(-5_00);
	});

	it('the version before left such a ledger out, which is what the new one puts right', () => {
		const books = booksOf('proprietorship');
		const report = STARTER_REPORTS.find((row) => row.code === 'RP-NCE-BS-PROP') as (typeof STARTER_REPORTS)[number];
		const before = report.later[report.later.length - 2]?.content;
		expect(before).toBeDefined();
		const { problems } = reportRows(before as NonNullable<typeof before>, books, balancesOf(books), null);
		expect(problems).toContain('report_ledger_left_out:Made later under Current liabilities');
	});

	it('a ledger another line already reads is never taken by a catch-all', () => {
		const books = booksOf('private_limited');
		const { rows } = reportRows(newest('RP-SCH3-BS'), books, balancesOf(books), null);
		const seen = rows.flatMap((row) => row.ledgers.map((ledger) => ledger.id));
		expect(new Set(seen).size).toBe(seen.length);
	});
});
