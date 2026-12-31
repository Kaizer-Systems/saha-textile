import { Component, computed, DestroyRef, inject, signal } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';

import { fileOf, type ExportFile, type ExportFiles } from './export-files';

import type { ZipPart } from './zip-file';
import type { ExportFormat } from '@saha-textile/contracts';

/** How the pop-up gets and gives the files. What doesn't go through has said so itself. */
export interface PartsMaker {
	/** In how many Excel files the whole list comes, where it is offered as Excel too; 0 where it isn't. */
	excel: number;
	/** Done when the next of many may be asked for: a series leaves the API room for everybody else. */
	turn(): Promise<void>;
	/** A file, made by the server; null when it couldn't be. */
	make(file: ExportFile): Promise<Blob | null>;
	/** Hands one file over: saved, or opened. */
	give(file: ExportFile, made: Blob): void;
	/** Saves files as one zip; false when it couldn't. */
	zip(name: string, parts: readonly ZipPart[]): Promise<boolean>;
}

/**
 * A list that came in several files: which one the person just got, what it holds, and the rest of them, the next one alone
 * or all in one zip. It opens once the first file is saved and stays until the person closes it.
 *
 * All of them are made one after another. When the person stops that, or one can't be made, those that are ready stay: the
 * person goes on from there, or takes them as they are. No file is made twice. Between two of them it waits for its turn
 * (`PartsMaker.turn`), without a word: the part it waits for is the one under way. From a PDF the whole list is offered as Excel
 * too, which closes the pop-up with `xlsx` for the caller to write. A day stays on one line (`wholeNumbers`).
 */
@Component({
	selector: 'app-export-parts-popup',
	imports: [TranslocoModule, WholeNumbersPipe],
	template: `
		@let parts = files().files;
		@let count =
			{
				ready: ready().length,
				parts: parts.length,
				many: ('export_many_' + format() | transloco),
			};
		<div class="modal-body">
			<i [class]="icon()"></i>
			<h5
				class="modal-title"
				id="export_parts_title"
			>
				@switch (shows()) {
					@case ('making') {
						{{ 'export_all_making' | transloco: count }}
					}
					@case ('stopped') {
						{{ 'export_all_stopped' | transloco: count }}
					}
					@case ('part') {
						{{ 'export_cut_title' | transloco: { one: ('export_one_' + format() | transloco) } }}
					}
					@default {
						{{ 'export_cut_done' | transloco }}
					}
				}
			</h5>
			@if (making()) {
				<p
					class="text-content"
					id="export_parts_now"
					role="status"
					[innerHTML]="now() | wholeNumbers"
				></p>
				<div
					class="progress mb-3"
					role="progressbar"
					aria-labelledby="export_parts_title"
					aria-valuemin="0"
					aria-valuemax="100"
					[attr.aria-valuenow]="percent()"
				>
					<div
						class="progress-bar theme-bg-color"
						[style.width.%]="percent()"
					></div>
				</div>
				<p class="text-content">{{ 'export_all_keep_open' | transloco }}</p>
			} @else {
				@let about = shows() === 'zip' ? files().zipped : shows() === 'last' ? files().together : files().asked;
				<p
					class="text-content"
					[innerHTML]="about | wholeNumbers"
				></p>
				<div
					class="alert text-start"
					id="export_parts_holds"
					role="status"
					[class.alert-success]="whole()"
					[class.alert-warning]="!whole()"
				>
					@switch (shows()) {
						@case ('zip') {
							{{ 'export_all_in_zip' | transloco: { file: zip() } }}
						}
						@case ('stopped') {
							<span [innerHTML]="parts[ready().length - 1]?.ready | wholeNumbers"></span>
						}
						@default {
							{{
								(shows() === 'last' ? 'export_cut_got_last' : 'export_cut_got')
									| transloco: { part: at() + 1, parts: parts.length }
							}}
							<span [innerHTML]="parts[at()]?.holds | wholeNumbers"></span>
						}
					}
				</div>
			}
			<div class="button-box flex-column">
				@switch (shows()) {
					@case ('making') {
						<button
							type="button"
							class="btn-md fw-bold btn btn-secondary w-100"
							id="export_parts_stop"
							(click)="stop()"
						>
							{{ 'export_all_stop' | transloco }}
						</button>
					}
					@case ('stopped') {
						@if (parts[ready().length]) {
							<button
								type="button"
								class="btn-theme btn-md fw-bold btn w-100 px-3 text-wrap"
								id="export_parts_go_on"
								[disabled]="busy()"
								(click)="getAll()"
							>
								{{ 'export_all_go_on' | transloco: { part: ready().length + 1, parts: parts.length } }}
							</button>
						}
						<button
							type="button"
							class="btn btn-outline btn-md fw-bold w-100 px-3 text-wrap"
							id="export_parts_take"
							[disabled]="busy()"
							(click)="take()"
						>
							{{ 'export_all_take' | transloco: count }}
						</button>
					}
					@case ('part') {
						<button
							type="button"
							class="btn-theme btn-md fw-bold btn w-100 px-3 text-wrap"
							id="export_parts_all"
							[disabled]="busy()"
							(click)="getAll()"
						>
							{{ 'export_all_get' | transloco: count }}
						</button>
						@if (next(); as part) {
							<button
								type="button"
								class="btn btn-outline btn-md fw-bold w-100 px-3 text-wrap"
								id="export_parts_next"
								[disabled]="busy()"
								(click)="getNext(part)"
							>
								<!-- One child: a button lays each of its children out beside the last. -->
								<span
									[innerHTML]="'export_cut_next' | transloco: { range: part.range } | wholeNumbers"
								></span>
							</button>
						}
						@if (excel()) {
							<button
								type="button"
								class="btn btn-outline btn-md fw-bold w-100 px-3 text-wrap"
								id="export_parts_excel"
								[disabled]="busy()"
								(click)="modal.close('xlsx')"
							>
								{{
									(excel() > 1 ? 'export_cut_excel_parts' : 'export_cut_excel')
										| transloco: { parts: excel() }
								}}
							</button>
						}
					}
				}
				@if (!making()) {
					<button
						type="button"
						class="btn-md fw-bold btn btn-secondary w-100"
						id="export_parts_close"
						(click)="modal.dismiss()"
					>
						{{ 'close' | transloco }}
					</button>
				}
			</div>
		</div>
	`,
})
export class ExportPartsPopup {
	readonly modal = inject(NgbActiveModal);

	readonly files = signal<ExportFiles>({ files: [], asked: '', together: '', zipped: '' });
	readonly format = signal<ExportFormat>('pdf');
	readonly excel = signal(0);
	/** The file the person got last on its own, by its place. */
	readonly at = signal(0);
	/** The files made for the zip so far, from the first on. */
	readonly ready = signal<readonly ZipPart[]>([]);
	/** The next file alone is being made, or those that are ready are being put in their zip. */
	readonly busy = signal(false);
	/** All files are being made, one after another. */
	readonly making = signal(false);
	/** The zip with all of them, once it is saved. */
	readonly zip = signal('');

	readonly next = computed(() => this.files().files[this.at() + 1]);
	/** What the pop-up is about now: more is ready than the person has got only after a stop. */
	readonly shows = computed(() => {
		if (this.making()) return 'making';
		if (this.zip()) return 'zip';
		if (!this.next()) return 'last';
		return this.ready().length > this.at() + 1 ? 'stopped' : 'part';
	});
	readonly whole = computed(() => this.shows() === 'zip' || this.shows() === 'last');
	readonly icon = computed(() => {
		if (this.making())
			return `${this.format() === 'pdf' ? 'ri-file-pdf-line' : 'ri-file-excel-line'} icon-box wo-bg`;
		return this.whole()
			? 'ri-checkbox-circle-line icon-box wo-bg'
			: 'ri-error-warning-line icon-box wo-bg text-warning';
	});
	readonly percent = computed(() => Math.round((this.ready().length / this.files().files.length) * 100));
	/** The part being made; the last one's words stay while the zip is put together. */
	readonly now = computed(() => {
		const { files } = this.files();
		return files[Math.min(this.ready().length, files.length - 1)]?.now;
	});

	/** Given with the files by `start`, which whoever opens the pop-up calls at once. */
	private maker!: PartsMaker;
	/** The files asked for so far, each once: one that was under way when the person stopped is the one they go on with. */
	private readonly made = new Map<ExportFile, Promise<Blob | null>>();
	/** Counts the starts and stops, so that a round which was stopped does nothing more. */
	private round = 0;

	constructor() {
		inject(DestroyRef).onDestroy(() => this.stop());
	}

	/** The files, the first of them as it was just given, and how the others are got. */
	start(files: ExportFiles, format: ExportFormat, first: Blob, maker: PartsMaker): void {
		this.files.set(files);
		this.format.set(format);
		this.excel.set(maker.excel);
		this.maker = maker;
		this.ready.set(files.files.slice(0, 1).map((file) => ({ name: fileOf(file), data: first })));
	}

	/** The next one alone. */
	async getNext(file: ExportFile): Promise<void> {
		this.busy.set(true);
		const made = await this.part(file);
		if (made) {
			this.maker.give(file, made);
			this.at.update((at) => at + 1);
		}
		this.busy.set(false);
	}

	/** Every one that isn't ready yet, one after another, and then all of them in one zip. */
	async getAll(): Promise<void> {
		this.round += 1;
		const { round } = this;
		this.making.set(true);
		for (const file of this.files().files.slice(this.ready().length)) {
			// One that was under way when the person stopped needs no turn again.
			if (!this.made.has(file)) await this.maker.turn();
			if (round !== this.round) return;
			const data = await this.part(file);
			if (round !== this.round) return;
			if (!data) return this.stop();
			this.ready.update((ready) => [...ready, { name: fileOf(file), data }]);
		}
		this.zip.set(await this.saveReady());
		this.stop();
	}

	/** Ends the making. What is ready stays, and the one under way is kept for going on. */
	stop(): void {
		this.round += 1;
		this.making.set(false);
	}

	/** Those that are ready, in a zip of their own. The person can go on from there all the same. */
	async take(): Promise<void> {
		this.busy.set(true);
		await this.saveReady();
		this.busy.set(false);
	}

	/** The name of the zip with all that is ready, once it is saved; nothing when it couldn't be. */
	private async saveReady(): Promise<string> {
		const ready = this.ready();
		const { zip } = this.files().files[ready.length - 1] as ExportFile;
		return (await this.maker.zip(zip, ready)) ? zip : '';
	}

	private part(file: ExportFile): Promise<Blob | null> {
		const known = this.made.get(file);
		if (known) return known;
		const made = this.maker.make(file).then((data) => {
			// One that couldn't be made is asked for anew the next time.
			if (!data) this.made.delete(file);
			return data;
		});
		this.made.set(file, made);
		return made;
	}
}
