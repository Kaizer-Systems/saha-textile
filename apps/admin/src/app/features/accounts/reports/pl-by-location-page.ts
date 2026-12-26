import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { wholeYear } from '@saha-textile/core-domain/days';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { openPdf, saveBlob } from '@core/purchasing/purchasing-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { accountsRange } from '../accounts-period';
import { indent, longDate, periodText, statementAmount } from './statement-page';

import type { PlByLocation, StatementFileFormat } from '@saha-textile/contracts';

/**
 * Profit and loss by location (accounts brief U3, statements brief v2 approved 7 Dec 2026): how each location did, the
 * head office's costs in their own column, Total being the company's profit and loss. Short codes head the columns
 * with the names under them, the label column stays put while the figures scroll sideways, a dash where a location has
 * nothing, losses in brackets. Show notes adds the lines under each section. PDF and Excel come from the API.
 */
@Component({
	selector: 'app-pl-by-location-page',
	imports: [PageWrapper, TranslocoModule, FormsModule, PeriodPicker],
	templateUrl: './pl-by-location-page.html',
	styleUrl: './statement-page.scss',
})
export class PlByLocationPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly presets = ACCOUNTS_PRESETS;
	readonly amount = statementAmount;
	readonly indent = indent;
	readonly periodText = (from: string, to: string): string => periodText(from, to, this.report.data()?.financialYear);
	readonly range = signal(accountsRange({ period: 'this_fy' }));
	readonly showNotes = signal(false);
	readonly busy = signal(false);
	readonly report = injectQuery(() => {
		const query = this.range();
		return {
			queryKey: REPORT_KEYS.plByLocation(query),
			queryFn: () => firstValueFrom(this.gateway.plByLocation(query)),
		};
	});

	/** "K.R. Marketing · for the year ended 31 March 2026 · amounts in ₹ · how each location did; …". */
	subLine(r: PlByLocation): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		const span = wholeYear(r.from, r.to)
			? t('stmt_for_year_ended', { date: longDate(r.to) })
			: t('stmt_for_period', { from: longDate(r.from), to: longDate(r.to) });
		return [r.company?.tradeName ?? '', span, t('stmt_amounts_in'), t('stmt_plloc_about')]
			.filter(Boolean)
			.join(' · ');
	}

	/** The lines shown: the top ones, or every one with Show notes. */
	rows(r: PlByLocation): PlByLocation['rows'] {
		return r.rows.filter((row) => this.showNotes() || row.depth === 0);
	}

	/** The account's last line (the profit or loss), ruled above and twice below. */
	isResult(r: PlByLocation, key: string): boolean {
		const tops = r.rows.filter((row) => row.depth === 0);
		return tops.length > 1 && tops.at(-1)?.key === key;
	}

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
	}

	async file(format: StatementFileFormat): Promise<void> {
		this.busy.set(true);
		const query = { ...this.range(), notes: this.showNotes() ? ('yes' as const) : ('no' as const) };
		// A refusal is shown by the admin's error toast; the buttons come back either way.
		const blob = await firstValueFrom(this.gateway.plByLocationFile(format, query)).catch(() => null);
		this.busy.set(false);
		if (!blob) return;
		if (format === 'pdf') return openPdf(blob);
		saveBlob(`pl-by-location-${this.range().from}-to-${this.range().to}.xlsx`, blob);
	}
}
