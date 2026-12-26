import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { EXPORT_ROWS_MAX } from '@saha-textile/contracts/values';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { ExportRefusal } from '@core/lists/every-row';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { exportFiles, type ExportFile } from './export-files';
import { ExportPartsPopup } from './export-parts-popup';
import { exportRefusal, type ExportSource } from './export-source';

import type { ExportFormat } from '@saha-textile/contracts';

/** What becomes of a finished file: saved by its name, or opened. */
export type HandOver = (fileName: string, file: Blob) => void;

/**
 * Writes what a screen shows as a file, on the server. A list too long for one file comes in several: the first is handed
 * over at once, and a pop-up says what it holds and gives the next ones.
 */
@Injectable({ providedIn: 'root' })
export class ExportWriter {
	private readonly http = inject(HttpClient);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	/** Done once the first file is handed over; throws when that one can't be made. */
	async write(source: ExportSource, format: ExportFormat, handOver: HandOver = saveBlob): Promise<void> {
		const files = exportFiles(source, format, (key, params) => this.transloco.translate(key, params));
		const [first] = files.files as [ExportFile];
		if (first.request.rows.length > EXPORT_ROWS_MAX) throw new ExportRefusal('export_too_large');
		await this.make(first, handOver);
		if (files.files.length > 1) void this.offerTheRest(source, files, format, handOver);
	}

	private async make({ request }: ExportFile, handOver: HandOver): Promise<void> {
		const file = await firstValueFrom(
			this.http.post(`${runtimeConfig.apiUrl}/admin/exports`, request, {
				...PAGE_EXPLAINS_ERRORS,
				responseType: 'blob',
			}),
		);
		handOver(`${request.fileName}.${request.format}`, file);
	}

	private async offerTheRest(
		source: ExportSource,
		files: ReturnType<typeof exportFiles>,
		format: ExportFormat,
		handOver: HandOver,
	): Promise<void> {
		const popup = this.modals.open(ExportPartsPopup, {
			centered: true,
			// A click beside it doesn't close it: the parts still to come would be gone with it.
			backdrop: 'static',
			windowClass: 'theme-modal text-center',
			ariaLabelledBy: 'export_parts_title',
		});
		(popup.componentInstance as ExportPartsPopup).start(files, format, (file) =>
			this.said(this.make(file, handOver), source),
		);
		const wants = await popup.result.catch(() => null);
		// The whole list as Excel is saved, also where the PDF was opened.
		if (wants === 'xlsx') await this.said(this.write(source, 'xlsx'), source);
	}

	/** Whether it went through; if not, the reason has been shown. */
	private said(work: Promise<void>, source: ExportSource): Promise<boolean> {
		return work.then(
			() => true,
			(error: unknown) => {
				this.notifier.showError(exportRefusal(error, this.transloco, source));
				return false;
			},
		);
	}
}
