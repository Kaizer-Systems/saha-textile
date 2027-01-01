import { Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { importBars } from '@core/file-imports/import-bars';
import { ImportRuns } from '@core/file-imports/import-runs';
import { shortDateTime } from '@core/purchasing/purchasing-format';

import type { FileImportView } from '@saha-textile/contracts';

/** How far a file that is brought in has come, in bars, and what it waits for: the bars of Replace photo. */
@Component({
	selector: 'app-import-progress',
	imports: [TranslocoModule],
	templateUrl: './import-progress.html',
})
export class ImportProgress {
	private readonly runs = inject(ImportRuns);
	private readonly transloco = inject(TranslocoService);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly file = input.required<FileImportView>();

	private readonly run = computed(() => this.runs.runs().get(this.file().id));
	readonly bars = computed(() => {
		this.lang();
		return importBars(this.file(), this.run()?.sent ?? null, this.runs.words);
	});

	/** What it waits for; it goes on by itself. */
	readonly waits = computed(() => {
		this.lang();
		if (this.run()?.paused) return this.transloco.translate('import_paused');
		const { waiting } = this.file();
		if (!waiting) return null;
		const time = shortDateTime(waiting.since);
		if (waiting.for === 'room' && waiting.missingBytes !== null)
			return this.transloco.translate('import_wait_disk', { size: this.runs.words.size(waiting.missingBytes) });
		return this.transloco.translate(waiting.for === 'storage' ? 'import_wait_storage' : 'import_wait_again', {
			time,
		});
	});
}
