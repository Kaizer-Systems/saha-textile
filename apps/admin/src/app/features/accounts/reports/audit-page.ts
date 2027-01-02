import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { indiaStampOf, istDay } from '@saha-textile/core-domain/days';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { dateWords } from '@core/i18n/date-language';
import { ExportRefusal, everyRow } from '@core/lists/every-row';
import { downloadCsv, escapeHtml } from '@core/purchasing/purchasing-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, type CsvWriter, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { accountsRange } from '../accounts-period';

import type { AuditChip, AuditReportRow } from '@saha-textile/contracts';

export const AUDIT_CHIPS: readonly AuditChip[] = [
	'all',
	'edits',
	'backdated',
	'cancelled',
	'unlocks',
	'takeovers',
	'superAdmin',
];

/** When, as the table shows it: the day and time in India. */
export function whenText(at: string): string {
	return dateWords(
		new Date(at).toLocaleString('en-IN', {
			day: '2-digit',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hour12: false,
			timeZone: 'Asia/Kolkata',
		}),
	);
}

/** What a change is about, its kind and its number or id. */
const documentText = (row: AuditReportRow): string => `${row.entityType ?? ''} ${row.entityId ?? ''}`.trim();

/** As the table shows it. An id of the system's own can be longer than the column, so it may go on a line after any `_`. */
export const documentCell = (row: AuditReportRow): string => escapeHtml(documentText(row)).replaceAll('_', '_<wbr>');

/**
 * The audit report (accounts brief U8): every change across the books in a period with who made it, by kind, searched;
 * Export for the CA saves every matching row as a spreadsheet file.
 */
@Component({
	selector: 'app-audit-page',
	imports: [WholeNumbersPipe, PageWrapper, TranslocoModule, FormsModule, RouterLink, PeriodPicker, ExportMenu],
	templateUrl: './audit-page.html',
})
export class AuditPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly chips = AUDIT_CHIPS;
	readonly presets = ACCOUNTS_PRESETS;
	readonly when = whenText;
	readonly documentOf = documentCell;
	readonly chip = signal<AuditChip>('all');
	readonly q = signal('');
	readonly page = signal(1);
	readonly range = signal(accountsRange({ period: 'this_month' }));
	readonly report = injectQuery(() => {
		const query = {
			...this.range(),
			chip: this.chip(),
			page: this.page(),
			...(this.q().trim() ? { q: this.q().trim() } : {}),
		};
		return {
			queryKey: REPORT_KEYS.audit(query),
			queryFn: () => firstValueFrom(this.gateway.audit(query)),
		};
	});

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
		this.page.set(1);
	}

	pick(chip: AuditChip): void {
		this.chip.set(chip);
		this.page.set(1);
	}

	pages(total: number): number[] {
		return Array.from({ length: Math.max(1, Math.ceil(total / 50)) }, (_, i) => i + 1);
	}

	/** EX1: for the Export menu, written by the same code as the CSV (it fetches every row first). */
	readonly exportSource = async (): Promise<ExportSource | null> => {
		let out: ExportSource | null = null;
		await this.export((fileName, header, rows, cut) => {
			const title = this.transloco.translate('report_audit_report');
			out = { fileName, title, header, rows, area: 'accounts', ...cut };
		});
		return out;
	};

	/**
	 * Every row of the period, chip and search. A period with more changes than the server reads for one report
	 * (`complete` false) is refused, since its file would be short.
	 */
	async export(save: CsvWriter = downloadCsv): Promise<void> {
		const range = this.range();
		const query = {
			...range,
			chip: this.chip(),
			pageSize: 500,
			...(this.q().trim() ? { q: this.q().trim() } : {}),
		};
		const all = await everyRow(
			async (page) => {
				const part = await firstValueFrom(this.gateway.audit({ ...query, page }));
				if (part.complete === false) throw new ExportRefusal('export_too_large');
				return part;
			},
			(row) => row.id,
			{ waits: true },
		);
		const t = (key: string) => this.transloco.translate(key);
		save(
			`audit_${range.from}_${range.to}.csv`,
			[t('when_india_time'), t('audit_who'), t('audit_document'), t('audit_what'), t('audit_detail')],
			all.map((r) => [indiaStampOf(r.at), r.who, documentText(r), r.action, r.detail]),
			{ days: all.map((r) => istDay(r.at)), asked: range },
		);
	}
}
