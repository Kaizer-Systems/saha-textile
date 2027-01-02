import { Component, computed, effect, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { injectOpeningRange } from '@core/date-rules/opening-range';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { unreadOf } from '@core/state/opened-record';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { GstMonthRow, GstYear } from '@saha-textile/contracts';

/** A GST financial year's first and last months, from the year the API read from rule data. */
export function financialYearMonths(year: Pick<GstYear, 'from' | 'to'>): { from: string; to: string } {
	return { from: year.from.slice(0, 7), to: year.to.slice(0, 7) };
}

/**
 * Accounts › GST › Input and output tax by month (brief 26 B11): for one GSTIN, each month's output tax, input credit
 * (beside what its GSTR-2B allows), credit reversed, tax paid in cash and credit carried, split CGST, SGST and IGST,
 * from the books, exported like every report.
 */
@Component({
	selector: 'app-gst-by-month-page',
	imports: [DateBox, PageWrapper, TranslocoModule, ReadFailed, Select2, Select2OptionDirective],
	templateUrl: './gst-by-month-page.html',
})
export class GstByMonthPage {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly transloco = inject(TranslocoService);
	/** "April 2026" for 2026-04, as the payroll screens name months. */
	readonly month = (month: string) => monthLabel(month, this.transloco.getActiveLang());

	readonly inr = (paise: number) => rupees(paise);
	readonly registrationId = signal('');
	/** GST's financial year today falls in, read from rule data by the API; the page opens on its months so far. */
	readonly gstYears = injectQuery(() => ({
		queryKey: GST_KEYS.years,
		queryFn: () => firstValueFrom(this.gateway.years()),
	}));
	private readonly opening = injectOpeningRange('booksView.month', () => {
		const year = this.gstYears.data()?.current;
		return year ? financialYearMonths(year) : null;
	});
	readonly from = this.opening.from;
	readonly to = this.opening.to;
	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly active = computed(() => (this.registrations.data() ?? []).filter((r) => r.active !== false));
	readonly rows = injectQuery(() => {
		const query = { gstRegistrationId: this.registrationId(), from: this.from(), to: this.to() };
		return {
			queryKey: GST_KEYS.byMonth(query),
			queryFn: () => firstValueFrom(this.gateway.byMonth(query)),
			enabled: !!query.gstRegistrationId && !!query.from && !!query.to && query.from <= query.to,
		};
	});
	/** What failed: the months are read for a GSTIN and a year. */
	readonly unread = computed(() => unreadOf(this.registrations, this.gstYears, this.rows));
	/** Whether it is known what the months hold: they have come, or the company has no GSTIN to read them for. */
	readonly answered = computed(() => !!this.rows.data() || (!!this.registrations.data() && !this.active().length));

	constructor() {
		effect(() => {
			const [first] = this.active();
			if (first && !this.registrationId()) this.registrationId.set(first.id);
		});
	}

	/** "CGST · SGST · IGST" under a total. */
	split(part: GstMonthRow['output']): string {
		return `${rupees(part.cgst)} · ${rupees(part.sgst)} · ${rupees(part.igst)}`;
	}

	exportRows(): void {
		const t = (key: string) => this.transloco.translate(key);
		const gstin = this.active().find((r) => r.id === this.registrationId())?.gstin ?? '';
		downloadCsv(
			`gst-by-month-${gstin}-${this.from()}-${this.to()}.csv`,
			[
				t('gst_month'),
				`${t('gst_output')} CGST`,
				`${t('gst_output')} SGST`,
				`${t('gst_output')} IGST`,
				`${t('gst_input')} CGST`,
				`${t('gst_input')} SGST`,
				`${t('gst_input')} IGST`,
				t('gst_in_2b'),
				t('gst_reversed'),
				t('gst_paid_cash'),
				t('gst_carried'),
			],
			(this.rows.data() ?? []).map((r) => [
				r.month,
				r.output.cgst / 100,
				r.output.sgst / 100,
				r.output.igst / 100,
				r.input.cgst / 100,
				r.input.sgst / 100,
				r.input.igst / 100,
				r.in2b ? r.in2b.total / 100 : null,
				r.reversed.total / 100,
				r.paidInCashPaise / 100,
				r.carried.total / 100,
			]),
		);
	}
}
