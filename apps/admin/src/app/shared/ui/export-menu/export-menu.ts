import { Component, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';

import { NotificationService } from '@data-access/services/notification.service';

import { exportRefusal, type ExportSource } from './export-source';
import { ExportWriter } from './export-writer';

import type { ExportFormat } from '@saha-textile/contracts';

export { captured, type CsvWriter, type ExportCut, type ExportSource } from './export-source';

/**
 * Export ▾ (brief 25 EX1): CSV, Excel or PDF of what the screen shows, written by the API (accounts exports are logged
 * there). Replaces the lists' "Download CSV" buttons, keeping CSV in it. A list too long for one file comes in several.
 */
@Component({
	selector: 'app-export-menu',
	imports: [NgbDropdownModule, TranslocoModule],
	// K2 A: the icon alone, named on hover, as drawn; no second caret beside it.
	styles: '[data-icon-only]::after { display: none; }',
	template: `
		<div
			ngbDropdown
			class="d-inline-block"
			placement="bottom-end"
		>
			<button
				type="button"
				class="btn btn-outline"
				ngbDropdownToggle
				[class.px-3]="iconOnly()"
				[attr.data-icon-only]="iconOnly() || null"
				[attr.title]="iconOnly() ? ('export_menu' | transloco) : null"
				[attr.aria-label]="iconOnly() ? ('export_menu' | transloco) : null"
				[disabled]="busy() || disabled()"
			>
				<i class="ri-download-2-line"></i>
				@if (!iconOnly()) {
					{{ 'export_menu' | transloco }}
				}
			</button>
			<div ngbDropdownMenu>
				@for (f of formats(); track f) {
					<button
						ngbDropdownItem
						type="button"
						[id]="id() + '_' + f"
						(click)="run(f)"
					>
						{{ 'export_as_' + f | transloco }}
					</button>
				}
			</div>
		</div>
	`,
})
export class ExportMenu {
	private readonly writer = inject(ExportWriter);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	/** Gives the rows to export when a format is picked (null: nothing to export yet); may fetch every page first. */
	readonly source = input.required<() => ExportSource | null | Promise<ExportSource | null>>();
	readonly id = input('export_menu');
	readonly disabled = input(false);
	/** K2 A: the download icon alone, with "Export" on hover, where a toolbar is short of room. */
	readonly iconOnly = input(false);
	/** The formats offered; a statement with its own printed layout leaves PDF to that. */
	readonly formats = input<ExportFormat[]>(['csv', 'xlsx', 'pdf']);
	readonly busy = signal(false);

	async run(format: ExportFormat): Promise<void> {
		this.busy.set(true);
		let source: ExportSource | null = null;
		try {
			source = await this.source()();
			if (!source) return;
			await this.writer.write(source, format);
		} catch (error) {
			this.notifier.showError(exportRefusal(error, this.transloco, source));
		} finally {
			this.busy.set(false);
		}
	}
}
