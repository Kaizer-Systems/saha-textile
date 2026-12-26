import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import type { ExportFile, ExportFiles } from './export-files';
import type { ExportFormat } from '@saha-textile/contracts';

/**
 * A list that came in several files: which one the person just got, what it holds, and the next one. It opens once the
 * first file is saved and stays until the person closes it. From a PDF the whole list is offered as Excel too, which closes
 * the pop-up with `xlsx` for the caller to write.
 */
@Component({
	selector: 'app-export-parts-popup',
	imports: [TranslocoModule],
	template: `
		<div class="modal-body">
			<i
				[class]="
					last()
						? 'ri-checkbox-circle-line icon-box wo-bg'
						: 'ri-error-warning-line icon-box wo-bg text-warning'
				"
			></i>
			<h5
				class="modal-title"
				id="export_parts_title"
			>
				@if (last()) {
					{{ 'export_cut_done' | transloco }}
				} @else {
					{{ 'export_cut_title' | transloco: { one: ('export_one_' + format() | transloco) } }}
				}
			</h5>
			<p class="text-content">{{ last() ? files().together : files().asked }}</p>
			<div
				class="alert text-start"
				id="export_parts_holds"
				role="status"
				[class.alert-success]="last()"
				[class.alert-warning]="!last()"
			>
				{{
					(last() ? 'export_cut_got_last' : 'export_cut_got')
						| transloco: { part: at() + 1, parts: files().files.length }
				}}
				{{ files().files[at()]?.holds }}
			</div>
			<div class="button-box flex-column">
				@if (next(); as part) {
					<button
						type="button"
						class="btn-theme btn-md fw-bold btn w-100 px-3 text-wrap"
						id="export_parts_next"
						[disabled]="busy()"
						(click)="getNext(part)"
					>
						{{ 'export_cut_next' | transloco: { range: part.range } }}
					</button>
					@if (format() === 'pdf') {
						<button
							type="button"
							class="btn btn-outline btn-md fw-bold w-100 px-3 text-wrap"
							id="export_parts_excel"
							[disabled]="busy()"
							(click)="modal.close('xlsx')"
						>
							{{ 'export_cut_excel' | transloco }}
						</button>
					}
				}
				<button
					type="button"
					class="btn-md fw-bold btn btn-secondary w-100"
					id="export_parts_close"
					(click)="modal.dismiss()"
				>
					{{ 'close' | transloco }}
				</button>
			</div>
		</div>
	`,
})
export class ExportPartsPopup {
	readonly modal = inject(NgbActiveModal);

	readonly files = signal<ExportFiles>({ files: [], asked: '', together: '' });
	readonly format = signal<ExportFormat>('pdf');
	/** The file the person got last, by its place. */
	readonly at = signal(0);
	readonly busy = signal(false);
	readonly next = computed(() => this.files().files[this.at() + 1]);
	readonly last = computed(() => !this.next());

	/** Makes and saves a file; false when it couldn't be made, which it has said itself. */
	private get: (file: ExportFile) => Promise<boolean> = async () => false;

	start(files: ExportFiles, format: ExportFormat, get: (file: ExportFile) => Promise<boolean>): void {
		this.files.set(files);
		this.format.set(format);
		this.get = get;
	}

	async getNext(file: ExportFile): Promise<void> {
		this.busy.set(true);
		if (await this.get(file)) this.at.update((at) => at + 1);
		this.busy.set(false);
	}
}
