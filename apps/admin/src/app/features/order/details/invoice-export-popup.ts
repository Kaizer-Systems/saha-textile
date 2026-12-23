import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { dateWords } from '@core/i18n/date-language';

import type { TaxInvoice } from '@saha-textile/contracts';

/**
 * An export invoice's details (locations and money brief §6, decision 7; picture new-invoice-export): how it went out
 * (under the LUT without IGST, or paying IGST and claiming it back), the LUT it went under and the currency with its
 * rate. Opened only for an invoice made while export was on. An issued invoice is never edited, so it only shows them.
 */
@Component({
	selector: 'app-invoice-export-popup',
	imports: [TranslocoModule],
	templateUrl: './invoice-export-popup.html',
})
export class InvoiceExportPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);
	readonly invoice = signal<TaxInvoice | null>(null);
	readonly details = computed(() => this.invoice()?.export ?? null);

	/** "AD190326001234X · valid till 31 Mar 2027"; a dash when it paid IGST. */
	readonly lutText = computed(() => {
		const lut = this.details()?.lut;
		if (!lut) return '—';
		const till = dateWords(
			new Date(`${lut.validTill}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				year: 'numeric',
			}),
		);
		return this.transloco.translate('inv_export_lut_value', { arn: lut.arn, till });
	});
	/** "84.2300" rupees per unit, to four places; null for an invoice in rupees. */
	readonly rate = computed(() => {
		const rate = this.details()?.rateINR;
		return rate ? rate.toFixed(4) : null;
	});
}
