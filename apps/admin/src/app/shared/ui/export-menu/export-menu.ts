import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { EXPORT_ROWS_MAX } from '@saha-textile/contracts/values';
import { firstValueFrom } from 'rxjs';

import { refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { runtimeConfig } from '@core/config/runtime-config';
import { ExportRefusal } from '@core/lists/every-row';
import { apiIssues, saveBlob } from '@core/purchasing/purchasing-format';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { cellText, filterText, type ExportFilter, type Translate } from './export-words';

import type { ExportColumn, ExportFormat, ExportRequestInput } from '@saha-textile/contracts';

type Cell = string | number | null;

/** What a screen exports: the same file name, header and rows its CSV download used, with the filters it had. */
export interface ExportSource {
	/** Without the extension: `trial-balance_2026-11-25`. */
	fileName: string;
	title: string;
	header: readonly string[];
	rows: ReadonlyArray<ReadonlyArray<Cell>>;
	filters?: readonly ExportFilter[];
	/** A column's kind by its place; numbers and `YYYY-MM-DD` dates are found by themselves. */
	kinds?: Readonly<Record<number, ExportColumn['kind']>>;
	area?: 'accounts' | 'other';
	/** The list has filters and no period: when one file can't take it, the reader is told to narrow the filters. */
	narrowedBy?: 'filters';
}

/** The shape of a screen's CSV writer (`downloadCsv`), so its own code can feed the Export menu too. */
export type CsvWriter = (fileName: string, header: readonly string[], rows: ReadonlyArray<ReadonlyArray<Cell>>) => void;

/** A screen's CSV code run once with a stand-in writer: what it would have saved, as an export. */
export function captured(
	title: string,
	area: 'accounts' | 'other',
	write: (save: CsvWriter) => void,
	more: Pick<ExportSource, 'narrowedBy'> = {},
): ExportSource | null {
	let out: ExportSource | null = null;
	write((fileName, header, rows) => {
		out = { fileName, title, header, rows, area, ...more };
	});
	return out;
}

/** A refusal of an export whose words are another page's. */
export const EXPORT_NAMED: Readonly<Record<string, string>> = {
	export_too_large: 'import_problem_export_too_large',
};

/** The request itself was over the server's size: a 413 that names no reason (a list too long for a PDF names its own). */
const tooMany = (error: unknown): boolean =>
	error instanceof HttpErrorResponse && error.status === 413 && !apiIssues(error).length;

/**
 * Why an export didn't go through, in the reader's words: too many rows for one file, or for a PDF (which says how many it
 * takes), a PDF the server couldn't draw, or that it failed. A list too long for one file is made shorter by its period, or
 * by its filters when it has no period (`narrowedBy`).
 */
export function exportRefusal(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate'>,
	list: Pick<ExportSource, 'narrowedBy' | 'rows'> | null = null,
): string {
	const refused = tooMany(error) ? new ExportRefusal('export_too_large') : error;
	if (list?.narrowedBy && refusalCode(refused) === 'export_too_large')
		return transloco.translate('export_problem_narrow_filters', { rows: list.rows.length.toLocaleString('en-IN') });
	const { key, params } = refusalWords(
		refused,
		'export_problem_',
		(word, values) => transloco.translate(word, values),
		{ named: EXPORT_NAMED },
	);
	return transloco.translate(key, params);
}

/** Whole words only, so "Days overdue" or "Net weight" stay numbers ("Tax rate %" too: rates are not money). */
const MONEY_WORDS =
	/₹|\b(amount|total|debit|credit|balance|value|paid|due|tax|price|cost|gross|net)\b(?!\s*(rate|weight|%|days?|count))/i;

/** Each column's kind: as given, else money for numbers under a money heading, number, date, or text. */
export function exportColumns(source: ExportSource): ExportColumn[] {
	return source.header.map((label, i) => {
		const given = source.kinds?.[i];
		if (given) return { key: `c${i}`, label, kind: given };
		const values = source.rows.map((row) => row[i]).filter((v) => v !== null && v !== '');
		const numbers = values.length > 0 && values.every((v) => typeof v === 'number');
		const dates = values.length > 0 && values.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v));
		const kind: ExportColumn['kind'] = numbers
			? MONEY_WORDS.test(label)
				? 'money'
				: 'number'
			: dates
				? 'date'
				: 'text';
		return { key: `c${i}`, label, kind };
	});
}

/** The export request for a screen's rows in one format. On a PDF the days are written in the admin's language. */
export function exportRequest(source: ExportSource, format: ExportFormat, t: Translate): ExportRequestInput {
	const columns = exportColumns(source);
	return {
		format,
		title: source.title,
		fileName:
			source.fileName
				.toLowerCase()
				.replace(/\.csv$/, '')
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-+|-+$/g, '')
				.slice(0, 80) || 'export',
		filters: (source.filters ?? []).map((f) => ({ label: f.label, value: filterText(f, format, t) })),
		columns,
		rows: source.rows.map((row) =>
			Object.fromEntries(columns.map((c, i) => [c.key, cellText(row[i] ?? null, format)])),
		),
		area: source.area ?? 'other',
	};
}

/**
 * Export ▾ (brief 25 EX1): CSV, Excel or PDF of what the screen shows, written by the API (accounts exports are logged
 * there). Replaces the lists' "Download CSV" buttons, keeping CSV in it.
 */
@Component({
	selector: 'app-export-menu',
	imports: [NgbDropdownModule, TranslocoModule],
	// K2 A: the icon alone, named on hover, as drawn; no second caret beside it.
	styles: '[data-icon-only]::after { display: none; }',
	template: `
		<div
			ngbDropdown
			class="d-inline-block"
			placement="bottom-end"
		>
			<button
				type="button"
				class="btn btn-outline"
				ngbDropdownToggle
				[class.px-3]="iconOnly()"
				[attr.data-icon-only]="iconOnly() || null"
				[attr.title]="iconOnly() ? ('export_menu' | transloco) : null"
				[attr.aria-label]="iconOnly() ? ('export_menu' | transloco) : null"
				[disabled]="busy() || disabled()"
			>
				<i class="ri-download-2-line"></i>
				@if (!iconOnly()) {
					{{ 'export_menu' | transloco }}
				}
			</button>
			<div ngbDropdownMenu>
				@for (f of formats(); track f) {
					<button
						ngbDropdownItem
						type="button"
						[id]="id() + '_' + f"
						(click)="run(f)"
					>
						{{ 'export_as_' + f | transloco }}
					</button>
				}
			</div>
		</div>
	`,
})
export class ExportMenu {
	private readonly http = inject(HttpClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	/** Gives the rows to export when a format is picked (null: nothing to export yet); may fetch every page first. */
	readonly source = input.required<() => ExportSource | null | Promise<ExportSource | null>>();
	readonly id = input('export_menu');
	readonly disabled = input(false);
	/** K2 A: the download icon alone, with "Export" on hover, where a toolbar is short of room. */
	readonly iconOnly = input(false);
	/** The formats offered; a statement with its own printed layout leaves PDF to that. */
	readonly formats = input<ExportFormat[]>(['csv', 'xlsx', 'pdf']);
	readonly busy = signal(false);

	async run(format: ExportFormat): Promise<void> {
		this.busy.set(true);
		let source: ExportSource | null = null;
		try {
			source = await this.source()();
			if (!source) return;
			if (source.rows.length > EXPORT_ROWS_MAX) throw new ExportRefusal('export_too_large');
			const request = exportRequest(source, format, (key, params) => this.transloco.translate(key, params));
			const blob = await firstValueFrom(
				this.http.post(`${runtimeConfig.apiUrl}/admin/exports`, request, {
					...PAGE_EXPLAINS_ERRORS,
					responseType: 'blob',
				}),
			);
			saveBlob(`${request.fileName}.${format}`, blob);
		} catch (error) {
			this.notifier.showError(exportRefusal(error, this.transloco, source));
		} finally {
			this.busy.set(false);
		}
	}
}
