import { Component, inject } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { financialYearOfDay } from '@saha-textile/core-domain/purchasing';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { yearStartMonth } from '@core/accounts/company-year';
import { injectOpeningRange } from '@core/date-rules/opening-range';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { RangeBox } from '@shared/ui/range-box/range-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

export function yearStart(day: string, startMonth = yearStartMonth()): string {
	return financialYearOfDay(day, startMonth).from;
}

/**
 * Purchases › Bills that differ (brief 26 B12): posted bill lines whose HSN or GST rate is not our product's, with the
 * supplier's wording and the reason given, for the CA to review; exported like every list.
 */
@Component({
	selector: 'app-purchase-differences',
	imports: [RangeBox, PageWrapper, ReadFailed, TranslocoModule],
	templateUrl: './differences-page.html',
})
export class DifferencesPage {
	private readonly gateway = inject(PurchasingGateway);
	private readonly transloco = inject(TranslocoService);

	private readonly opening = injectOpeningRange('purchaseDifference.billedOn', (today) => ({
		from: yearStart(today),
		to: today,
	}));
	readonly from = this.opening.from;
	readonly to = this.opening.to;
	readonly rows = injectQuery(() => {
		const query = { from: this.from(), to: this.to() };
		return {
			queryKey: ['purchases', 'differences', query],
			queryFn: () => firstValueFrom(this.gateway.differences(query)),
			enabled: !!query.from && !!query.to && query.from <= query.to,
		};
	});

	exportRows(): void {
		const t = (key: string) => this.transloco.translate(key);
		downloadCsv(
			`bills-that-differ-${this.from()}-${this.to()}.csv`,
			[
				t('pe_diff_bill'),
				t('supplier'),
				t('pe_diff_entry'),
				t('pe_diff_ours'),
				t('pe_as_billed'),
				'HSN',
				'%',
				t('pe_differ_reason'),
			],
			(this.rows.data() ?? []).map((r) => [
				`${r.billNumber} · ${r.billDate}`,
				r.supplierName,
				r.entryNumber,
				r.title,
				r.descriptionOnBill,
				`${r.hsnOnBill ?? '—'} / ${r.productHsn ?? '—'}`,
				`${r.rateOnBill} / ${r.productRatePct ?? '—'}`,
				r.differReason,
			]),
		);
	}
}
