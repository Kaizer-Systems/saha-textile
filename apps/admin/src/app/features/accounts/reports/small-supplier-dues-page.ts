import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { escapeHtml, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { translateCount } from '@shared/pipes/language.pipes';
import { Table } from '@shared/ui/table/table';

import { openingYear, yearChoices } from '../year-close-page';

import type { IBaseRow, ITableConfig } from '@data-access/interfaces/table.interface';
import type { SmallSupplierDues } from '@saha-textile/contracts';

type Row = SmallSupplierDues['rows'][number];
type BillRow = IBaseRow & {
	opens: string[];
	supplier: string;
	bill: string;
	taken: string;
	last: string;
	owed: string;
};

/** Where each bill is seen; one from before the books started is on its supplier's page. */
const OPENS: Record<Row['kind'], (row: Row) => string[]> = {
	purchaseEntry: ({ id }) => ['/purchase-entries', id],
	expenseBill: ({ id }) => ['/expense-bills', id],
	selfInvoice: ({ id }) => ['/accounts/self-invoices', id],
	openingBill: ({ supplierId }) => ['/suppliers', supplierId],
};

/**
 * Accounts › Reports › Unpaid to small suppliers, for the CA: every bill of a micro or small supplier still unpaid when a
 * books year ended, with the last day the law gave to pay it (MSMED Act 2006, section 15), those past it totalled apart
 * from those still within it, the income-tax rule on them, and the suppliers nobody has asked about their registration.
 * Built like Cash paid above the limit: the shared table (cards below desktop width), the theme dropdown and the pages'
 * alert lines.
 */
@Component({
	selector: 'app-small-supplier-dues-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, Select2, Table],
	templateUrl: './small-supplier-dues-page.html',
})
export class SmallSupplierDuesPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly day = shortDate;
	readonly inr = rupees;
	/** The books years offered, as Close the year offers them; the page opens on the last one ended. */
	readonly years = yearChoices();
	readonly yearOptions: Select2Data = this.years.map((year) => ({ value: year, label: year }));
	readonly year = signal(openingYear(this.years));
	readonly report = injectQuery(() => ({
		queryKey: REPORT_KEYS.smallSupplierDues(this.year()),
		queryFn: () => firstValueFrom(this.gateway.smallSupplierDues(this.year())),
	}));

	pickYear(event: Select2UpdateEvent): void {
		const year = String(event.value ?? '');
		if (this.years.includes(year)) this.year.set(year);
	}

	open(row: BillRow): void {
		void this.router.navigate(row.opens);
	}

	/** How a bill stood when the year ended: within its days, unpaid on the last of them, or so many days late. */
	private standing({ late, daysLate }: Row): string {
		if (!late) return this.transloco.translate('ssd_in_time');
		if (!daysLate) return this.transloco.translate('ssd_on_last_day');
		return this.transloco.translate('ssd_days_late', {
			days: translateCount(this.transloco, 'days_count', daysLate),
		});
	}

	readonly table = computed<ITableConfig<BillRow>>(() => {
		this.lang();
		const words = (key: string, params: Record<string, string> = {}) => this.transloco.translate(key, params);
		const lines = (...parts: (string | null)[]) =>
			parts
				.filter((part): part is string => !!part)
				.map(escapeHtml)
				.join('<br>');
		const rows = (this.report.data()?.rows ?? []).map((row) => ({
			id: `${row.kind}:${row.id}`,
			opens: OPENS[row.kind](row),
			supplier: lines(
				row.supplierName,
				row.msme.udyam,
				`${words(`msme_size_${row.msme.size}`)} · ${words(`msme_activity_${row.msme.activity}`)}`,
			),
			bill: lines(row.billNumber || row.number, words('ssd_bill_total', { amount: this.inr(row.totalINR) })),
			taken: this.day(row.acceptedOn),
			last: lines(this.day(row.on), this.standing(row)),
			owed: this.inr(row.leftINR),
		}));
		return {
			// Columns sized to what they hold; below desktop width each bill is a small card.
			columns: [
				{ title: 'supplier', dataField: 'supplier', holds: 'name', html: true },
				{ title: 'their_bill_no', dataField: 'bill', holds: 'text', html: true },
				{ title: 'ssd_taken_on', dataField: 'taken', holds: 'date' },
				{ title: 'ssd_last_day', dataField: 'last', holds: 'text', html: true },
				{ title: 'ssd_unpaid', dataField: 'owed', holds: 'money', align: 'end' },
			],
			data: rows,
			total: rows.length,
		};
	});
}
