import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { type DeliveryListColumnPick, pickDeliveryColumns, readDeliveryList } from '@core/accounts/delivery-list';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { parseCsv } from '@features/purchasing/shared/sheet-rows';

import { counted, deliveryProblemKey } from './delivery-words';

import type { BillParcelsView } from '@saha-textile/contracts';

/**
 * Split-charge brief DB1: "Upload the partner's list". The settlement import's file and column steps, copied: the CSV
 * is read in the browser (Excel saved as CSV first), its tracking-number and amount columns picked (remembered for the
 * partner), and the rows sent to be matched to parcels by tracking number.
 */
@Component({
	selector: 'app-bill-parcels-upload',
	imports: [TranslocoModule, Select2, Select2OptionDirective],
	templateUrl: './bill-parcels-upload.html',
})
export class BillParcelsUploadPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(DeliveryBillsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly view = signal<BillParcelsView | null>(null);
	readonly table = signal<readonly (readonly string[])[]>([]);
	readonly fileName = signal('');
	readonly columns = signal<DeliveryListColumnPick>({ tracking: null, amount: null });
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly fields = ['tracking', 'amount'] as const;
	readonly counted = counted;

	readonly heading = computed(() => this.table()[0] ?? []);
	readonly read = computed(() => readDeliveryList(this.table(), this.columns()));
	/** The picked columns by their headings, remembered for the partner; null until both are picked. */
	readonly names = computed(() => {
		const { tracking, amount } = this.columns();
		return tracking === null || amount === null
			? null
			: { tracking: this.headingName(tracking), amount: this.headingName(amount) };
	});
	readonly canSave = computed(() => !this.busy() && this.read().rows.length > 0);

	start(view: BillParcelsView): void {
		this.view.set(view);
	}

	/** Reads the CSV in the browser and picks its columns: the partner's remembered ones, else a guess. */
	async readFile(file: File | null | undefined): Promise<void> {
		if (!file) return;
		const table = parseCsv(await file.text());
		this.table.set(table);
		this.fileName.set(file.name);
		this.columns.set(pickDeliveryColumns(table[0] ?? [], this.view()?.columns ?? null));
	}

	setColumn(field: 'tracking' | 'amount', value: string): void {
		this.columns.update((columns) => ({ ...columns, [field]: value === '' ? null : Number(value) }));
	}

	/** A heading as the list writes it, or "Column 3" for an empty one. */
	headingName(index: number): string {
		return this.heading()[index]?.trim() || this.transloco.translate('bank_column_n', { n: index + 1 });
	}

	async save(): Promise<void> {
		const view = this.view();
		const names = this.names();
		if (!view || !names || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const saved = await firstValueFrom(
				this.gateway.upload(view.bill.id, {
					fileName: this.fileName(),
					columns: names,
					rows: this.read().rows,
					version: view.match?.version ?? null,
				}),
			);
			this.modal.close(saved);
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const key = deliveryProblemKey(message);
			this.error.set(key ? this.transloco.translate(key) : message);
		} finally {
			this.busy.set(false);
		}
	}
}
