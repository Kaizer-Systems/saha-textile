import type {
	CapitalAccount,
	CapitalAccountColumn,
	ReportPreviewRow,
	StatementCheck,
	StatementColumn,
	StatementKind,
	StatementViewLine,
	StatementNote,
	StatementNoteRow,
	StatementNoteText,
	StatementWords,
} from '@saha-textile/contracts';

import { rolesOf } from '../ledger/roles';
import type { ReportBooks } from '../templates/report-rules';

/** A note in words: what a year's close settled by a person's word (`yearEndStockNote`, `payrollOutsideNote`). */
export interface StatementTextNote {
	kind: 'stockCount' | 'payrollOutside';
	texts: StatementNoteText[];
}

/** What a statement is worked out from, besides its layout's rows (`reportRows`). */
export interface StatementShape {
	kind: StatementKind;
	rows: readonly ReportPreviewRow[];
	books: ReportBooks;
	/** Whether a compared column is shown (a blank one still is, with dashes). */
	compared: boolean;
	capitalAccount: CapitalAccount | null;
	/** The number the first note takes: a balance sheet's notes follow the profit and loss account's. */
	firstNote: number;
	/** A whole year (`year`) or a shorter or other span (`period`), for the profit and loss account's last line. */
	span: 'year' | 'period';
	/** A proprietor's profit or loss is taken to the capital account, and its last line says so. */
	toCapital: boolean;
	/**
	 * E9: for each line whose layout notes it by period (`noteRows: 'periods'`), what the government corrections register
	 * posted to its ledgers, one row per correction, debit positive.
	 */
	periodRows?: Readonly<Record<string, readonly { label: string; paise: number }[]>>;
	/** E10: a balance sheet's contingent liabilities note (the layout's title), after the lines' notes; none when empty. */
	contingent?: { title: string; rows: readonly { label: string; paise: number }[] } | null;
	/** A-27, C-19: a note in words about the year's close, last of all; none when it says nothing. */
	yearClose?: StatementTextNote | null;
}

export interface StatementView {
	lines: StatementViewLine[];
	notes: StatementNote[];
	checks: StatementCheck[];
}

const PERIOD = new Set(['income', 'expense']);

/** The profit and loss account's last line, by its sign, its span and whether it goes to the capital account. */
function resultWords(paise: number, shape: StatementShape): StatementWords {
	const sign = paise < 0 ? 'loss' : 'profit';
	const span = shape.span === 'year' ? 'Year' : 'Period';
	return `${sign}${span}${shape.toCapital ? 'Capital' : ''}` as StatementWords;
}

/**
 * A note of ledgers: each ledger with a figure in the statement's own column, an overdrawn one as a bank overdraft
 * (first), the rest largest first.
 * On a balance sheet the year's income and expense ledgers (a line holding the year's result) read as one row.
 */
function ledgerRows(row: ReportPreviewRow, shape: StatementShape): StatementNoteRow[] {
	const nature = new Map(shape.books.ledgers.map((ledger) => [ledger.id, ledger.nature]));
	const period = (id: string) => shape.kind === 'balanceSheet' && PERIOD.has(nature.get(id) ?? '');
	const out: StatementNoteRow[] = row.ledgers
		.filter((ledger) => ledger.thisYearPaise !== 0 && !period(ledger.id))
		.map((ledger): StatementNoteRow => ({
			ledgerId: ledger.id,
			label: ledger.name,
			words: ledger.overdraft ? 'overdraft' : null,
			paise: ledger.thisYearPaise,
		}))
		// Bank overdrafts first, then the largest figure first (what is taken off, last).
		.sort((a, b) => Number(b.words === 'overdraft') - Number(a.words === 'overdraft') || b.paise - a.paise);
	const result = row.ledgers.filter((ledger) => period(ledger.id)).reduce((sum, l) => sum + l.thisYearPaise, 0);
	if (result) out.push({ ledgerId: null, label: '', words: result < 0 ? 'yearLoss' : 'yearProfit', paise: result });
	return out;
}

/** A proprietor's capital account as a note: the opening, what was brought in, the result, drawings, anything else. */
function capitalRows(column: CapitalAccountColumn): StatementNoteRow[] {
	const row = (words: StatementNoteRow['words'], paise: number): StatementNoteRow => ({
		ledgerId: null,
		label: '',
		words,
		paise,
	});
	return [
		row('capitalOpening', column.openingPaise),
		row('capitalBroughtIn', column.broughtInPaise),
		row(column.profitPaise < 0 ? 'capitalLoss' : 'capitalProfit', column.profitPaise),
		row('capitalDrawings', 0 - column.drawingsPaise),
		...(column.otherPaise ? [row('capitalOther', column.otherPaise)] : []),
	];
}

/**
 * Statements brief v2 (owner, 7 Dec 2026): a layout's rows as the statement reads them, on screen, in the PDF and in
 * Excel. A top-level line with lines under it is a heading, its lines, then its total ("Total" ruled twice below for a
 * balance sheet's two sides; "Total income" ruled once for a profit and loss account's sections). The profit and loss
 * account's last top-level line is its result, named by its sign. A line with nothing in any column shown is left out.
 * Each line left with ledgers (or a proprietor's capital account) gets a note, numbered in the order the lines read.
 * The layout stays data: nothing here names one of its lines.
 */
export function statementView(shape: StatementShape): StatementView {
	const replaced = new Set(shape.capitalAccount?.style === 'rows' ? shape.capitalAccount.replaces : []);
	const rows = shape.rows.filter((row) => !replaced.has(row.key));
	const kids = (index: number): number[] => {
		const out: number[] = [];
		const depth = (rows[index] as ReportPreviewRow).depth;
		for (let at = index + 1; at < rows.length && (rows[at] as ReportPreviewRow).depth > depth; at += 1)
			if ((rows[at] as ReportPreviewRow).depth === depth + 1) out.push(at);
		return out;
	};
	const tops = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.depth === 0);
	const last = (tops.at(-1) ?? { index: -1 }).index;
	const result = shape.kind === 'profitLoss' && tops.length > 1 && !kids(last).length ? last : -1;
	const lastOf = (row: ReportPreviewRow) => (shape.compared ? row.lastYearPaise : null);
	const shows = (row: ReportPreviewRow) => row.thisYearPaise !== 0 || Boolean(lastOf(row));
	const lines: StatementViewLine[] = [];
	const notes: StatementNote[] = [];
	const lineOf = (row: ReportPreviewRow, kind: StatementViewLine['kind'], words: StatementWords | null = null) => ({
		key: row.key,
		kind,
		label: row.label,
		words,
		depth: row.depth,
		note: null as number | null,
		thisPaise: row.thisYearPaise as number | null,
		lastPaise: lastOf(row),
		warn: [] as StatementColumn[],
	});
	const noteFor = (row: ReportPreviewRow): Omit<StatementNote, 'number'> | null => {
		const capital = shape.capitalAccount;
		if (capital?.style === 'rows' && capital.underKey === row.key) {
			// A proprietor's capital account has the one column (`capitalAccountPlan`).
			const column = capital.columns[0] as CapitalAccountColumn;
			return {
				key: row.key,
				title: row.label,
				kind: 'capital',
				rows: capitalRows(column),
				paise: column.closingPaise,
				openingOn: capital.openingOn,
			};
		}
		const byPeriod = shape.periodRows?.[row.key];
		const found = byPeriod ? periodNoteRows(row, byPeriod) : ledgerRows(row, shape);
		return found.length
			? {
					key: row.key,
					title: row.label,
					kind: 'ledgers',
					rows: found,
					paise: row.thisYearPaise,
					openingOn: null,
				}
			: null;
	};
	const walk = (index: number): void => {
		const row = rows[index] as ReportPreviewRow;
		const under = kids(index);
		if (row.depth === 0 && under.length) {
			lines.push({ ...lineOf(row, 'heading'), thisPaise: null, lastPaise: null });
			under.forEach(walk);
			const side = shape.kind === 'balanceSheet';
			lines.push({
				...lineOf(row, side ? 'grand' : 'total', side ? 'total' : 'totalOf'),
				key: `${row.key}:total`,
			});
			return;
		}
		if (index === result) {
			lines.push(lineOf(row, 'grand', resultWords(row.thisYearPaise, shape)));
			return;
		}
		if (!under.length && !shows(row)) return;
		const line = lineOf(row, 'line');
		const note = under.length ? null : noteFor(row);
		if (note) {
			line.note = shape.firstNote + notes.length;
			notes.push({ number: line.note, ...note });
		}
		lines.push(line);
		under.forEach(walk);
	};
	tops.forEach(({ index }) => walk(index));
	const contingent = shape.contingent;
	if (contingent?.rows.length)
		notes.push({
			number: shape.firstNote + notes.length,
			key: 'contingent',
			title: contingent.title,
			kind: 'contingent',
			rows: contingent.rows.map((r) => ({ ledgerId: null, label: r.label, words: null, paise: r.paise })),
			paise: contingent.rows.reduce((sum, r) => sum + r.paise, 0),
			openingOn: null,
		});
	const said = shape.yearClose;
	if (said?.texts.length)
		notes.push({
			number: shape.firstNote + notes.length,
			key: said.kind,
			title: '',
			kind: said.kind,
			rows: [],
			texts: said.texts,
			paise: 0,
			openingOn: null,
		});
	return { lines, notes, checks: shape.kind === 'balanceSheet' ? balanceChecks(rows, lines, shape) : [] };
}

/**
 * E9: a prior-period line's note by the period each amount belongs to ("FY 2023-24 · GC/26-27/0001"), as the line reads
 * its side, and whatever else its ledgers hold (an entry typed by hand) as Other entries.
 */
function periodNoteRows(
	row: ReportPreviewRow,
	byPeriod: readonly { label: string; paise: number }[],
): StatementNoteRow[] {
	const shown = (paise: number) => (row.side === 'credit' ? 0 - paise : paise);
	const out: StatementNoteRow[] = byPeriod.map((r) => ({
		ledgerId: null,
		label: r.label,
		words: null,
		paise: shown(r.paise),
	}));
	const other = row.thisYearPaise - out.reduce((sum, r) => sum + r.paise, 0);
	if (other) out.push({ ledgerId: null, label: 'Other entries', words: null, paise: other });
	return out;
}

/**
 * A balance sheet's checks: whether its two sides agree in each column shown (said in words when they do, for the
 * statement's own column), and any difference in the opening balances (the ledger playing that role) in a column,
 * with the line it sits in marked. For the compared column, whether the statement's own day has it cleared.
 */
function balanceChecks(
	rows: readonly ReportPreviewRow[],
	lines: StatementViewLine[],
	shape: StatementShape,
): StatementCheck[] {
	const tops = rows.filter((row) => row.depth === 0);
	const credit = tops.filter((row) => row.side === 'credit');
	const debit = tops.filter((row) => row.side === 'debit');
	const checks: StatementCheck[] = [];
	if (credit.length && debit.length) {
		const total = (side: readonly ReportPreviewRow[], pick: (row: ReportPreviewRow) => number) =>
			side.reduce((sum, row) => sum + pick(row), 0);
		const own = (row: ReportPreviewRow) => row.thisYearPaise;
		const gap = total(credit, own) - total(debit, own);
		checks.push(
			gap
				? { kind: 'unbalanced', column: 'this', paise: gap, line: null, cleared: null }
				: { kind: 'balanced', column: 'this', paise: total(credit, own), line: null, cleared: null },
		);
		if (shape.compared && tops.every((row) => row.lastYearPaise !== null)) {
			const before = (row: ReportPreviewRow) => row.lastYearPaise as number;
			const lastGap = total(credit, before) - total(debit, before);
			if (lastGap) checks.push({ kind: 'unbalanced', column: 'last', paise: lastGap, line: null, cleared: null });
		}
	}
	const differences = new Set(
		shape.books.ledgers
			.filter((ledger) => rolesOf(ledger).includes('opening_balance_difference'))
			.map((ledger) => ledger.id),
	);
	for (const row of rows)
		for (const ledger of row.ledgers.filter((l) => differences.has(l.id))) {
			const line = lines.find((l) => l.key === row.key);
			const columns: [StatementColumn, number | null][] = [
				['this', ledger.thisYearPaise],
				['last', shape.compared ? ledger.lastYearPaise : null],
			];
			for (const [column, paise] of columns) {
				if (!paise) continue;
				checks.push({
					kind: 'openingDifference',
					column,
					paise: Math.abs(paise),
					line: row.label,
					cleared: column === 'last' ? ledger.thisYearPaise === 0 : null,
				});
				if (line && !line.warn.includes(column)) line.warn.push(column);
			}
		}
	return checks;
}
