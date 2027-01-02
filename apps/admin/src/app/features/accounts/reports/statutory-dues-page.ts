import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { escapeHtml, pill, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel, returnName } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { Table } from '@shared/ui/table/table';

import type { IBaseRow, ITableConfig } from '@data-access/interfaces/table.interface';
import type { StatutoryDue } from '@saha-textile/contracts';

/** How many days ahead "due soon" may look; the API takes any number of days up to its own cap. */
export const DUE_WITHIN_CHOICES = [7, 15, 30, 60, 90] as const;

/** The theme pill each state of a due wears. */
const DUE_PILLS: Record<StatutoryDue['status'], string> = {
	overdue: 'cancelled',
	soon: 'pending',
	later: 'draft',
};

interface DueRow extends IBaseRow {
	what: string;
	period: string;
	due: string;
	owed: string;
	status: string;
}

/**
 * A due's period as people read it: a month by its name; the annual return's financial year (`2026-27`, which reads
 * like a month) and anything else as it is.
 */
export function duePeriod(due: Pick<StatutoryDue, 'kind' | 'period'>, lang: string): string {
	const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(due.period) && !due.kind.startsWith('GSTR-9');
	return month ? monthLabel(due.period, lang) : due.period;
}

/**
 * Accounts › Reports › Statutory dues: every GST, TDS and payroll payment or return that is overdue, due soon or
 * due later, with the money still owed where there is any, and the notes the API sends with them (TDS deducted with
 * no TAN yet; GSTINs whose due dates could not be read). Built from the shared table (cards below desktop width), the
 * theme dropdown and the pages' alert lines.
 */
@Component({
	selector: 'app-statutory-dues-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, Select2, Table],
	templateUrl: './statutory-dues-page.html',
})
export class StatutoryDuesPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly day = shortDate;
	readonly month = (month: string) => monthLabel(month, this.transloco.getActiveLang());
	/** "Due soon" looks this many days ahead. */
	readonly within = signal<number>(DUE_WITHIN_CHOICES[0]);
	readonly withinOptions = computed<Select2Data>(() =>
		DUE_WITHIN_CHOICES.map((days) => ({
			value: String(days),
			label: this.transloco.translate('dues_within_days', { days }),
		})),
	);
	readonly dues = injectQuery(() => ({
		queryKey: REPORT_KEYS.statutoryDues(this.within()),
		queryFn: () => firstValueFrom(this.gateway.statutoryDues(this.within())),
	}));

	pickWithin(event: Select2UpdateEvent): void {
		const days = Number(event.value);
		if (DUE_WITHIN_CHOICES.some((choice) => choice === days)) this.within.set(days);
	}

	/** What a due is, in words: a GST return by its own name, TDS payable, or a payroll return. */
	private what(due: StatutoryDue): string {
		const t = (key: string) => this.transloco.translate(key);
		const name =
			due.area === 'gst'
				? due.kind
				: due.area === 'tds'
					? t('dues_tds_payment')
					: returnName(due, this.transloco);
		return due.of
			? `${escapeHtml(name)}<small class="text-muted d-block">${escapeHtml(due.of)}</small>`
			: escapeHtml(name);
	}

	readonly table = computed<ITableConfig<DueRow>>(() => {
		const lang = this.transloco.getActiveLang();
		const rows = this.dues.data()?.rows ?? [];
		return {
			// Columns sized to what they hold; below desktop width each due is a small card.
			columns: [
				{ title: 'dues_col_what', dataField: 'what', holds: 'text', html: true },
				{ title: 'dues_col_period', dataField: 'period', holds: 'label', html: true },
				{ title: 'dues_col_due', dataField: 'due', holds: 'date', html: true },
				{ title: 'dues_col_owed', dataField: 'owed', holds: 'money', align: 'end', html: true },
				{ title: 'status', dataField: 'status', holds: 'pill', html: true },
			],
			data: rows.map((due, index) => ({
				id: `${due.area}:${due.kind}:${due.period}:${due.of ?? ''}:${index}`,
				what: this.what(due),
				period: escapeHtml(duePeriod(due, lang)),
				due: escapeHtml(shortDate(due.due)),
				owed: due.owedPaise === null ? '—' : escapeHtml(rupees(due.owedPaise)),
				status: pill(DUE_PILLS[due.status], this.transloco.translate(`dues_status_${due.status}`)),
			})),
			total: rows.length,
		};
	});
}
