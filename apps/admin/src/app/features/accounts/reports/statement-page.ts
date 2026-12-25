import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { dateWords } from '@core/i18n/date-language';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { openPdf, saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { accountsRange, rangeText } from '../accounts-period';

import type {
	CapitalAccount,
	CapitalAccountColumn,
	FinancialStatement,
	FinancialYearSpan,
	StatementCheck,
	StatementCompany,
	StatementCompare,
	StatementFileFormat,
	StatementKind,
	StatementNote,
	StatementNoteRow,
	StatementNoteText,
	StatementViewLine,
	StatementWords,
} from '@saha-textile/contracts';

/**
 * A statement figure as statements print it (statements brief v2): Indian grouping, two decimals, no ₹ (the page says
 * "amounts in ₹"), a loss in brackets; a blank column as a dash, and nothing as a dash where a report asks for one.
 */
export function statementAmount(paise: number | null, dash = false): string {
	if (paise === null) return '—';
	if (dash && paise === 0) return '–';
	const figure = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
		Math.abs(paise) / 100,
	);
	return paise < 0 ? `(${figure})` : figure;
}

/** A figure with ₹ and its sign, as cash flow and a location's page show one: a dash for none. */
export function statementFigure(paise: number | null): string {
	if (paise === null) return '—';
	return `${paise < 0 ? '−' : ''}${rupees(paise)}`;
}

/** A row's indent by its depth, the same steps as Chart of accounts. */
export function indent(depth: number): string {
	return ['ps-2', 'ps-4', 'ps-5', 'ps-5 ms-3', 'ps-5 ms-5'][Math.min(depth, 4)] ?? 'ps-2';
}

const LONG_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
/** "31 March 2026", in the admin's language (BN-3). */
export function longDate(day: string): string {
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	return dateWords(`${d} ${LONG_MONTHS[m - 1]} ${y}`);
}

const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Whether a period is one whole year to its last day (the API's own rule, `wholeYear`). */
export function wholeYear(from: string, to: string): boolean {
	const [y, m, d] = to.split('-').map(Number) as [number, number, number];
	const back = new Date(Date.UTC(y - 1, m - 1, d));
	if (back.getUTCMonth() !== m - 1) back.setUTCDate(0);
	return dayBefore(from) === back.toISOString().slice(0, 10);
}

/**
 * "FY 2025-26 · 1 Apr 2025 – 31 Mar 2026" when the period is the company's financial year as the API sends it (owner
 * lock, 12 Dec 2026: the year Settings › Company sets, never 1 April kept here), "FY 2026 · …" for a calendar year;
 * the days alone for any other period, or before the API has said.
 */
export function periodText(from: string, to: string, year?: FinancialYearSpan): string {
	const days = dateWords(rangeText({ from, to }));
	return from === year?.from && to === year.to ? `FY ${year.label} · ${days}` : days;
}

/** The words for a statement's own lines (a total, the year's result), by the contract's names. */
const LINE_WORDS: Record<StatementWords, string> = {
	total: 'stmt_total',
	totalOf: 'stmt_total_of',
	profitYear: 'stmt_profit_year',
	lossYear: 'stmt_loss_year',
	profitPeriod: 'stmt_profit_period',
	lossPeriod: 'stmt_loss_period',
	profitYearCapital: 'stmt_profit_year_capital',
	lossYearCapital: 'stmt_loss_year_capital',
	profitPeriodCapital: 'stmt_profit_period_capital',
	lossPeriodCapital: 'stmt_loss_period_capital',
};
const NOTE_WORDS: Record<NonNullable<StatementNoteRow['words']>, string> = {
	overdraft: 'stmt_overdraft',
	yearProfit: 'stmt_year_profit',
	yearLoss: 'stmt_year_loss',
	capitalOpening: 'stmt_as_on',
	capitalBroughtIn: 'cap_row_brought_in',
	capitalProfit: 'cap_row_profit',
	capitalLoss: 'cap_row_loss',
	capitalDrawings: 'cap_row_drawings',
	capitalOther: 'cap_row_other',
};

/** A partners' capital account row: its words, and its figure in paise as it adds up (what goes out is negative). */
export interface CapitalRow {
	key: string;
	label: string;
	params: Record<string, string>;
	paise: (column: CapitalAccountColumn) => number;
}

/**
 * Revision 6, C3: a firm's or an LLP's capital and current accounts, a column each, in the order a capital account
 * reads: the opening balance, what was brought in, the year's share less TDS, drawings, anything else, the closing.
 */
export function capitalRows(ca: CapitalAccount, asAt: string): CapitalRow[] {
	const rows: CapitalRow[] = [
		{
			key: 'opening',
			label: 'cap_row_balance',
			params: { date: shortDate(ca.openingOn) },
			paise: (c) => c.openingPaise,
		},
		{ key: 'brought_in', label: 'cap_row_brought_in', params: {}, paise: (c) => c.broughtInPaise },
		{ key: 'profit', label: 'cap_row_share', params: {}, paise: (c) => c.profitPaise },
		{ key: 'drawings', label: 'cap_row_drawings', params: {}, paise: (c) => 0 - c.drawingsPaise },
	];
	if (ca.columns.some((c) => c.otherPaise))
		rows.push({ key: 'other', label: 'cap_row_other', params: {}, paise: (c) => c.otherPaise });
	rows.push({
		key: 'closing',
		label: 'cap_row_balance',
		params: { date: shortDate(asAt) },
		paise: (c) => c.closingPaise,
	});
	return rows;
}

const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Balance sheet and profit and loss (accounts brief U2, statements brief v2 approved 7 Dec 2026): the page says what
 * the statement is, for whom and for when; a tool row with the theme's period picker (a period for profit and loss,
 * one day for the balance sheet), Compare with, Location ("Whole business" is the statutory statement) and Show notes;
 * a Note column whose lines open to their ledgers, each a link to its ledger statement; the balance sheet's checks in
 * words. PDF opens the API's real document; Excel saves its real workbook.
 */
@Component({
	selector: 'app-statement-page',
	imports: [WholeNumbersPipe, PageWrapper, TranslocoModule, FormsModule, RouterLink, PeriodPicker],
	templateUrl: './statement-page.html',
	styleUrl: './statement-page.scss',
})
export class StatementPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly transloco = inject(TranslocoService);

	readonly amount = statementAmount;
	readonly indent = indent;
	readonly capitalRows = capitalRows;
	readonly presets = ACCOUNTS_PRESETS;
	readonly periodText = (from: string, to: string): string =>
		periodText(from, to, this.statement.data()?.financialYear);
	readonly dayText = (from: string) => shortDate(from);
	readonly kind = toSignal(this.route.paramMap.pipe(map((p) => (p.get('kind') ?? 'balanceSheet') as StatementKind)), {
		initialValue: 'balanceSheet' as StatementKind,
	});
	readonly sheet = computed(() => this.kind() === 'balanceSheet');
	/** Profit and loss: this financial year to today at first; the balance sheet: as at today. */
	readonly range = signal(accountsRange({ period: 'this_fy' }));
	readonly asAt = signal(istToday());
	readonly compare = signal<StatementCompare>('yearBefore');
	readonly locationId = signal('');
	readonly showNotes = signal(true);
	readonly opened = signal<ReadonlySet<string>>(new Set());
	readonly busy = signal(false);
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly active = computed(() => (this.locations.data() ?? []).filter((l) => l.active));
	readonly query = computed(() => ({
		...(this.sheet() ? { asAt: this.asAt() } : { from: this.range().from, to: this.range().to }),
		compare: this.compare(),
		...(this.locationId() ? { locationId: this.locationId() } : {}),
	}));
	readonly statement = injectQuery(() => {
		const query = this.query();
		return {
			queryKey: REPORT_KEYS.statement(this.kind(), query),
			queryFn: () => firstValueFrom(this.gateway.statement(this.kind(), query)),
		};
	});
	/**
	 * The balance sheet's "Compare with" names the day it compares with: the company's last year-end, from the year the
	 * API sends ("The year before" until it has).
	 */
	readonly lastYearEnd = computed(() => {
		const year = this.statement.data()?.financialYear;
		return year ? shortDate(dayBefore(year.from)) : null;
	});

	/** The page's title: the statement's own name ("Statement of profit and loss" for a company or an LLP). */
	title(company: StatementCompany | undefined): string {
		if (this.sheet()) return 'stmt_title_bs';
		return company && company.kind !== 'proprietorship' && company.kind !== 'partnership'
			? 'stmt_title_pl_company'
			: 'stmt_title_pl';
	}

	/** "K.R. Marketing · for the year ended 31 March 2026 · amounts in ₹" (a location's name when it is one). */
	subLine(s: FinancialStatement): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		const span = this.sheet()
			? t('stmt_as_at', { date: longDate(s.to) })
			: wholeYear(s.from, s.to)
				? t('stmt_for_year_ended', { date: longDate(s.to) })
				: t('stmt_for_period', { from: longDate(s.from), to: longDate(s.to) });
		return [
			s.company.tradeName,
			...(s.location ? [t('stmt_location_only', { name: s.location.name })] : []),
			span,
			t('stmt_amounts_in'),
		]
			.filter(Boolean)
			.join(' · ');
	}

	/** A figure column's heading: as at a day, a year ended on a day, or the period's days. */
	columnHead(from: string, to: string): string {
		if (this.sheet()) return this.transloco.translate('stmt_col_as_at', { date: shortDate(to) });
		if (wholeYear(from, to)) return this.transloco.translate('stmt_col_year_ended', { date: shortDate(to) });
		return `${shortDate(from)} – ${shortDate(to)}`;
	}

	/** The info line when the compared column lies before the books start. */
	blankText(s: FinancialStatement): string {
		const start = shortDate(s.booksStartOn as string);
		return this.sheet()
			? this.transloco.translate('stmt_books_start_blank', {
					start,
					date: shortDate((s.compare as { to: string }).to),
				})
			: this.transloco.translate('stmt_first_year', { date: start });
	}

	/** A line's words: the layout's own, or a total or the year's result in the reader's language. */
	lineLabel(line: StatementViewLine): string {
		if (!line.words) return line.label;
		const label = `${line.label.charAt(0).toLowerCase()}${line.label.slice(1)}`;
		return this.transloco.translate(LINE_WORDS[line.words], { label });
	}

	/** A note row's words: its ledger, an overdraft by its ledger, the year's result, a capital account's row. */
	noteLabel(note: StatementNote, row: StatementNoteRow): string {
		if (!row.words) return row.label;
		return this.transloco.translate(NOTE_WORDS[row.words], {
			name: row.label,
			date: shortDate(note.openingOn),
		});
	}

	/** A balance sheet's check in words. */
	checkText(check: StatementCheck, s: FinancialStatement): string {
		// Whole rupees read without paise in a sentence ("6,70,000 apart").
		const amount = statementAmount(Math.abs(check.paise)).replace(/\.00$/, '');
		const date = shortDate(check.column === 'this' ? s.to : s.compare?.to);
		if (check.kind === 'balanced') return this.transloco.translate('stmt_balanced', { amount });
		// Brief "Gift cards" (7 Dec 2026): the open gift card lots against the Gift cards outstanding ledger.
		if (check.kind === 'giftCardsAgree') return this.transloco.translate('stmt_gift_cards_agree', { amount });
		if (check.kind === 'giftCardsApart')
			return this.transloco.translate('stmt_gift_cards_apart', {
				ledger: amount,
				lots: statementAmount(Math.abs(check.lotsPaise ?? 0)).replace(/\.00$/, ''),
			});
		if (check.kind === 'unbalanced')
			return this.transloco.translate(check.column === 'this' ? 'stmt_unbalanced' : 'stmt_unbalanced_last', {
				amount,
				date,
			});
		const key =
			check.column === 'this'
				? 'stmt_opening_this'
				: check.cleared
					? 'stmt_opening_cleared'
					: 'stmt_opening_still';
		return this.transloco.translate(key, { amount, date, line: check.line ?? '', to: shortDate(s.to) });
	}

	/** A problem in words: a ledger no line reads (brief 26 B13), or a source the books don't have. */
	problemText(problem: string): string {
		// Owner, 29 Nov 2026: also a ledger in the profit that no line above it lists (the company profit and loss).
		const named = [
			['report_ledger_left_out:', 'statement_ledger_left_out'],
			['report_ledger_not_itemised:', 'statement_ledger_not_itemised'],
		] as const;
		const found = named.find(([prefix]) => problem.startsWith(prefix));
		return found
			? this.transloco.translate(found[1], { ledger: problem.slice(found[0].length) })
			: this.transloco.translate('statement_source_missing', { source: problem });
	}

	noteOf(s: FinancialStatement, number: number | null): StatementNote | undefined {
		return s.notes.find((note) => note.number === number);
	}

	/** E10: the notes under no line (contingent liabilities), shown below the statement. */
	notesUnderNoLine(s: FinancialStatement): StatementNote[] {
		return s.notes.filter((note) => note.kind === 'contingent');
	}

	/**
	 * A-27, C-19: the notes in words, from the year's close: warehouses not physically counted and far-off counts
	 * accepted (a balance sheet at the year's end), and months whose payroll was paid outside the app (profit and loss).
	 */
	notesInWords(s: FinancialStatement): StatementNote[] {
		return s.notes.filter((note) => !!note.texts?.length);
	}

	/** One line of a note in words, with the reason given at the year's close. */
	noteSentence(text: StatementNoteText): string {
		const lang = this.transloco.getActiveLang();
		return this.transloco.translate(`stmt_say_${text.words}`, {
			place: text.place ?? '',
			day: shortDate(text.count?.on),
			number: text.count?.number ?? '',
			days: text.count?.days ?? 0,
			months: text.months.map((month) => monthLabel(month, lang)).join(', '),
			reason: text.reason,
		});
	}

	toggle(key: string): void {
		const next = new Set(this.opened());
		if (!next.delete(key)) next.add(key);
		this.opened.set(next);
	}

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
	}

	setDay(choice: PeriodChoice): void {
		this.asAt.set(choice.from as string);
	}

	/** PDF opens the real document; Excel saves the workbook, both from the API, with the screen's choices. */
	async file(format: StatementFileFormat): Promise<void> {
		this.busy.set(true);
		const query = { ...this.query(), notes: this.showNotes() ? ('yes' as const) : ('no' as const) };
		// A refusal is shown by the admin's error toast; the buttons come back either way.
		const blob = await firstValueFrom(this.gateway.statementFile(this.kind(), format, query)).catch(() => null);
		this.busy.set(false);
		if (!blob) return;
		if (format === 'pdf') return openPdf(blob);
		const name = this.sheet()
			? `balance-sheet-${this.asAt()}`
			: `profit-and-loss-${this.range().from}-to-${this.range().to}`;
		saveBlob(`${name}.xlsx`, blob);
	}
}
