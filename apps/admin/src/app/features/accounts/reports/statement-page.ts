import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';

import type { CapitalAccount, CapitalAccountColumn, FinancialStatement, StatementKind } from '@saha-textile/contracts';

/** A statement figure: credit-side lines read credit as positive, as the layout says. */
export function statementFigure(paise: number | null): string {
	if (paise === null) return '—';
	return `${paise < 0 ? '−' : ''}${rupees(paise)}`;
}

/** A row's indent by its depth, the same steps as Chart of accounts. */
export function indent(depth: number): string {
	return ['ps-2', 'ps-4', 'ps-5', 'ps-5 ms-3', 'ps-5 ms-5'][Math.min(depth, 4)] ?? 'ps-2';
}

type Words = (key: string, params?: Record<string, string>) => string;

/** A capital account row: its words, and its figure in paise as it adds up (what goes out is negative). */
export interface CapitalRow {
	key: string;
	label: string;
	params: Record<string, string>;
	paise: (column: CapitalAccountColumn) => number;
}

/**
 * Revision 6, C3: the capital account's rows, in the order a capital account reads: the opening, what was brought in,
 * the year's profit or loss (a firm's partners: their share less TDS), drawings, anything else, and for a firm the
 * closing balance (a proprietor's is the owner's funds line above the rows).
 */
export function capitalRows(ca: CapitalAccount, asAt: string): CapitalRow[] {
	const first = ca.columns[0] as CapitalAccountColumn;
	const firm = ca.style === 'columns';
	const rows: CapitalRow[] = [
		{
			key: 'opening',
			// A firm's columns hold current accounts too, so its first row is a balance, not capital.
			label: firm ? 'cap_row_balance' : 'cap_row_opening',
			params: { date: shortDate(ca.openingOn) },
			paise: (c) => c.openingPaise,
		},
		{ key: 'brought_in', label: 'cap_row_brought_in', params: {}, paise: (c) => c.broughtInPaise },
		{
			key: 'profit',
			label: firm ? 'cap_row_share' : first.profitPaise < 0 ? 'cap_row_loss' : 'cap_row_profit',
			params: {},
			paise: (c) => c.profitPaise,
		},
		{ key: 'drawings', label: 'cap_row_drawings', params: {}, paise: (c) => 0 - c.drawingsPaise },
	];
	if (ca.columns.some((c) => c.otherPaise))
		rows.push({ key: 'other', label: 'cap_row_other', params: {}, paise: (c) => c.otherPaise });
	if (firm)
		rows.push({
			key: 'closing',
			label: 'cap_row_balance',
			params: { date: shortDate(asAt) },
			paise: (c) => c.closingPaise,
		});
	return rows;
}

/** What goes out of a capital account in brackets, as a capital account prints it. */
export function capitalFigure(paise: number): string {
	return paise < 0 ? `(${rupees(-paise)})` : rupees(paise);
}

/**
 * The statement's rows and figures as a spreadsheet file. With the words, a proprietor's capital account takes the
 * place of the profit row under the owner's funds, and a firm's partners' accounts follow the statement, as on screen.
 */
export function statementCsv(
	s: FinancialStatement,
	words?: Words,
): { header: string[]; rows: (string | number | null)[][] } {
	const last = (paise: number | null) => (s.lastAsAt ? [paise === null ? null : paise / 100] : []);
	const ca = words ? s.capitalAccount : null;
	const rows: (string | number | null)[][] = [];
	for (const r of s.rows) {
		if (ca?.replaces.includes(r.key)) continue;
		rows.push([`${'  '.repeat(r.depth)}${r.label}`, r.thisYearPaise / 100, ...last(r.lastYearPaise)]);
		if (ca?.style === 'rows' && words && ca.underKey === r.key)
			for (const row of capitalRows(ca, s.asAt))
				rows.push([
					`${'  '.repeat(r.depth + 1)}${words(row.label, row.params)}`,
					row.paise(ca.columns[0] as CapitalAccountColumn) / 100,
					...last(null),
				]);
	}
	if (ca?.style === 'columns' && words) {
		rows.push([], [words('cap_partners_title'), ...ca.columns.map((c) => c.name)]);
		for (const row of capitalRows(ca, s.asAt))
			rows.push([words(row.label, row.params), ...ca.columns.map((c) => row.paise(c) / 100)]);
	}
	return { header: ['', s.asAt, ...(s.lastAsAt ? [s.lastAsAt] : [])], rows };
}

const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Balance sheet and profit and loss (accounts brief U2): the layout installed for the kind of business, as at a day,
 * with last year-end beside it, at every location or one. PDF prints the page; Excel saves a spreadsheet file.
 */
@Component({
	selector: 'app-statement-page',
	imports: [PageWrapper, TranslocoModule, FormsModule, ExportMenu],
	templateUrl: './statement-page.html',
})
export class StatementPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly transloco = inject(TranslocoService);

	readonly figure = statementFigure;
	readonly indent = indent;
	readonly capitalRows = capitalRows;
	readonly capitalFigure = capitalFigure;
	private readonly words: Words = (key, params) => this.transloco.translate(key, params);

	/** A proprietor's capital account has one column: the row's figure in it. */
	ownerFigure(ca: CapitalAccount, row: CapitalRow): string {
		return capitalFigure(row.paise(ca.columns[0] as CapitalAccountColumn));
	}
	readonly kind = toSignal(this.route.paramMap.pipe(map((p) => (p.get('kind') ?? 'balanceSheet') as StatementKind)), {
		initialValue: 'balanceSheet' as StatementKind,
	});
	readonly asAt = signal(istToday());
	readonly locationId = signal('');
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly active = computed(() => (this.locations.data() ?? []).filter((l) => l.active));
	readonly statement = injectQuery(() => {
		const query = { asAt: this.asAt(), ...(this.locationId() ? { locationId: this.locationId() } : {}) };
		return {
			queryKey: REPORT_KEYS.statement(this.kind(), query),
			queryFn: () => firstValueFrom(this.gateway.statement(this.kind(), query)),
			enabled: /^\d{4}-\d{2}-\d{2}$/.test(query.asAt),
		};
	});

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

	day(date: string): string {
		return shortDate(date);
	}

	print(): void {
		window.print();
	}

	/** EX1: the statement's lines for the Export menu (CSV and Excel; its own PDF prints the statement layout). */
	exportSource(s: FinancialStatement): () => ExportSource {
		return () => {
			const { header, rows } = statementCsv(s, this.words);
			const name = this.transloco.translate(
				`report_${this.kind() === 'balanceSheet' ? 'balance_sheet' : 'profit_loss'}`,
			);
			return { fileName: `${name}-${s.asAt}`, title: name, header, rows, area: 'accounts' };
		};
	}

	download(s: FinancialStatement): void {
		const { header, rows } = statementCsv(s, this.words);
		downloadCsv(
			`${this.transloco.translate(`report_${this.kind() === 'balanceSheet' ? 'balance_sheet' : 'profit_loss'}`)}_${s.asAt}.csv`,
			header,
			rows,
		);
	}
}
