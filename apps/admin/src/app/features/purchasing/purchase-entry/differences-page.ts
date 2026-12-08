import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

/** India's date today, and the financial year's first day. */
const today = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export function yearStart(day: string): string {
	const year = Number(day.slice(0, 4));
	return `${Number(day.slice(5, 7)) >= 4 ? year : year - 1}-04-01`;
}

/**
 * Purchases › Bills that differ (brief 26 B12): posted bill lines whose HSN or GST rate is not our product's, with the
 * supplier's wording and the reason given, for the CA to review; exported like every list.
 */
@Component({
	selector: 'app-purchase-differences',
	imports: [PageWrapper, TranslocoModule, FormsModule],
	templateUrl: './differences-page.html',
})
export class DifferencesPage {
	private readonly gateway = inject(PurchasingGateway);
	private readonly transloco = inject(TranslocoService);

	readonly to = signal(today());
	readonly from = signal(yearStart(today()));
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
