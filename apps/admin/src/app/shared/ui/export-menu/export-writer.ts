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

import { exportFiles, fileOf, type ExportFile, type ExportFiles } from './export-files';
import { ExportPace } from './export-pace';
import { ExportPartsPopup } from './export-parts-popup';
import { exportRefusal, type ExportSource } from './export-source';
import { zipFile } from './zip-file';

import type { Translate } from './export-words';
import type { ExportFormat } from '@saha-textile/contracts';

/** What becomes of a finished file: saved by its name, or opened. */
export type HandOver = (fileName: string, file: Blob) => void;

/**
 * Writes what a screen shows as a file, on the server. A list too long for one file comes in several: the first is handed
 * over at once, and a pop-up says what it holds and gives the next ones, one by one or all in a zip.
 */
@Injectable({ providedIn: 'root' })
export class ExportWriter {
	private readonly http = inject(HttpClient);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly t: Translate = (key, params) => this.transloco.translate(key, params);
	/** One for every export of this admin, since the API counts them all together. */
	private readonly pace = new ExportPace();

	/** Done once the first file is handed over; throws when that one can't be made. */
	async write(source: ExportSource, format: ExportFormat, handOver: HandOver = saveBlob): Promise<void> {
		const files = exportFiles(source, format, this.t);
		const [first] = files.files as [ExportFile];
		// Only a paper that is never cut comes with more rows than a file takes.
		if (first.request.rows.length > EXPORT_ROWS_MAX) throw new ExportRefusal('export_too_large');
		const made = await this.make(first);
		handOver(fileOf(first), made);
		if (files.files.length > 1) void this.offerTheRest(source, files, format, made, handOver);
	}

	private async make({ request }: ExportFile): Promise<Blob> {
		const askedAt = Date.now();
		const answer = await firstValueFrom(
			this.http.post(`${runtimeConfig.apiUrl}/admin/exports`, request, {
				...PAGE_EXPLAINS_ERRORS,
				observe: 'response',
				responseType: 'blob',
			}),
		);
		this.pace.heard(askedAt, answer.headers);
		return answer.body as Blob;
	}

	/**
	 * A file the pop-up asks for. When the API takes no more calls for now, it is asked for again once the API says so, by
	 * itself; null when nobody waits for it any more.
	 */
	private async makeInTime(file: ExportFile, awaited: () => boolean): Promise<Blob | null> {
		for (;;) {
			try {
				return await this.make(file);
			} catch (error) {
				if (!this.pace.refused(error)) throw error;
			}
			await this.pace.turn();
			if (!awaited()) return null;
		}
	}

	private async offerTheRest(
		source: ExportSource,
		files: ExportFiles,
		format: ExportFormat,
		first: Blob,
		handOver: HandOver,
	): Promise<void> {
		const modal = this.modals.open(ExportPartsPopup, {
			centered: true,
			// A click beside it doesn't close it: the parts still to come would be gone with it.
			backdrop: 'static',
			// Nor does Esc while the files are being made; Stop ends that.
			beforeDismiss: () => !popup.making(),
			windowClass: 'theme-modal text-center',
			ariaLabelledBy: 'export_parts_title',
		});
		const popup = modal.componentInstance as ExportPartsPopup;
		let open = true;
		popup.start(files, format, first, {
			// From a PDF the whole list is offered as Excel too, in as many files as that takes.
			excel: format === 'pdf' ? exportFiles(source, 'xlsx', this.t).files.length : 0,
			turn: () => this.pace.turn(),
			make: (file) =>
				this.said(
					this.makeInTime(file, () => open),
					source,
				),
			give: (file, made) => handOver(fileOf(file), made),
			zip: async (name, parts) => {
				const zip = await this.said(zipFile(parts), source);
				if (zip) saveBlob(name, zip);
				return !!zip;
			},
		});
		const wants = await modal.result.catch(() => null);
		open = false;
		// The whole list as Excel is saved, also where the PDF was opened.
		if (wants === 'xlsx') await this.said(this.write(source, 'xlsx'), source);
	}

	/** What came of it; null when it didn't go through, and then the reason has been shown. */
	private said<Made>(work: Promise<Made>, source: ExportSource): Promise<Made | null> {
		return work.catch((error: unknown) => {
			this.notifier.showError(exportRefusal(error, this.transloco, source));
			return null;
		});
	}
}
