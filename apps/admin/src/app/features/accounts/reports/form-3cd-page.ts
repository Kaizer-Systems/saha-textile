import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { escapeHtml, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { Table } from '@shared/ui/table/table';

import { openingYear, yearChoices } from '../year-close-page';
import { caroQty } from './caro-stock-page';

import type { IBaseRow, ITableConfig } from '@data-access/interfaces/table.interface';
import type { Clause35Report } from '@saha-textile/contracts';

type Item = Clause35Report['items'][number];

/** The quantity columns, in the order the form's clause lists them. */
const QUANTITIES = [
	'opening',
	'openingLoaded',
	'purchases',
	'purchaseReturns',
	'sales',
	'salesReturns',
	'shortage',
	'excess',
	'other',
	'closing',
] as const satisfies readonly (keyof Item)[];

type QuantityRow = IBaseRow & { title: string } & Record<(typeof QUANTITIES)[number], string>;

/**
 * Accounts › Reports › Form 3CD quantities: the quantities of goods traded in a books year, item by item (opening,
 * purchases, sales, returns, shortage, excess, closing), and whether a tax audit applies on the year's turnover by
 * the limits in force. Built from the shared table (cards below desktop width), the theme dropdown and the pages'
 * alert lines.
 */
@Component({
	selector: 'app-form-3cd-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, Select2, Table],
	templateUrl: './form-3cd-page.html',
})
export class Form3cdPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly day = shortDate;
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	/** The books years offered, as Close the year offers them; the page opens on the last one ended. */
	readonly years = yearChoices();
	readonly yearOptions: Select2Data = this.years.map((year) => ({ value: year, label: year }));
	readonly year = signal(openingYear(this.years));
	readonly report = injectQuery(() => ({
		queryKey: REPORT_KEYS.form3cd(this.year()),
		queryFn: () => firstValueFrom(this.gateway.form3cdQuantities(this.year())),
	}));

	pickYear(event: Select2UpdateEvent): void {
		const year = String(event.value ?? '');
		if (this.years.includes(year)) this.year.set(year);
	}

	readonly table = computed<ITableConfig<QuantityRow>>(() => {
		const items = this.report.data()?.items ?? [];
		return {
			// Columns sized to what they hold; below desktop width each item is a small card.
			compact: true,
			columns: [
				{ title: 'item', dataField: 'title', holds: 'name', html: true },
				...QUANTITIES.map((field) => ({
					title: `c35_${field}`,
					dataField: field,
					holds: 'count' as const,
					align: 'end' as const,
				})),
			],
			data: items.map((item) => ({
				id: item.productId,
				title: escapeHtml(item.title),
				...(Object.fromEntries(QUANTITIES.map((field) => [field, caroQty(item, item[field])])) as Record<
					(typeof QUANTITIES)[number],
					string
				>),
			})),
			total: items.length,
		};
	});
}
