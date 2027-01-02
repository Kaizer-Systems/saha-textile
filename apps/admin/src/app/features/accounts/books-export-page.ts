import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { financialYearOfDay } from '@saha-textile/core-domain/purchasing';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BooksImportGateway } from '@core/accounts/books-import.gateway';
import { yearStartMonth } from '@core/accounts/company-year';
import { REPORTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { injectOpeningRange } from '@core/date-rules/opening-range';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { RangeBox } from '@shared/ui/range-box/range-box';

import type { BooksExportFormat } from '@saha-textile/contracts';

export const EXPORT_FORMATS: readonly BooksExportFormat[] = [
	'tally_xml',
	'trial_balance_csv',
	'ledger_lines_csv',
	'edit_log_csv',
];

/**
 * The books year a day falls in, up to that day. The year starts in the company's own month (Settings › Company, as
 * `/me` sent it); no month is written here.
 */
export function yearToDate(today: string, startMonth = yearStartMonth()): { from: string; to: string } {
	return { from: financialYearOfDay(today, startMonth).from, to: today };
}

/**
 * Export the books (accounts brief W4): for the CA, an auditor or another program. Every export is logged; personal
 * numbers never leave. The PDF set and the GST portal files come from Reports and the GST pages.
 */
@Component({
	selector: 'app-books-export-page',
	imports: [RangeBox, PageWrapper, TranslocoModule, RouterLink, Select2, Select2OptionDirective],
	templateUrl: './books-export-page.html',
})
export class BooksExportPage {
	private readonly gateway = inject(BooksImportGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);

	readonly formats = EXPORT_FORMATS;
	readonly format = signal<BooksExportFormat>('tally_xml');
	private readonly opening = injectOpeningRange('booksView.asAt', yearToDate);
	readonly from = this.opening.from;
	readonly to = this.opening.to;
	readonly locationId = signal('');
	readonly busy = signal(false);
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));

	async make(): Promise<void> {
		this.busy.set(true);
		try {
			const file = await firstValueFrom(
				this.gateway.export({
					format: this.format(),
					from: this.from(),
					to: this.to(),
					...(this.locationId() ? { locationId: this.locationId() } : {}),
				}),
			);
			const type = file.fileName.endsWith('.xml') ? 'application/xml' : 'text/csv';
			saveBlob(file.fileName, new Blob([file.text], { type: `${type};charset=utf-8` }));
			this.notifier.showSuccess(this.transloco.translate('export_made'));
		} catch (error) {
			this.notifier.showError(
				dateRefusal(error, (key, params) => this.transloco.translate(key, params)) ??
					pageProblem(error, this.transloco, REPORTS_PAGES, 'import_problem_failed'),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
