import { Component, computed, effect, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, type Observable } from 'rxjs';

import { refusalCode } from '@core/accounts/books-refusal';
import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { type DeliveryListColumnPick, pickDeliveryColumns } from '@core/accounts/delivery-list';
import { FileImportsGateway } from '@core/file-imports/file-imports.gateway';
import { ImportRuns } from '@core/file-imports/import-runs';
import { importRefusal, importTrouble, isForDeveloper } from '@core/file-imports/import-trouble';
import { signedRupees } from '@core/purchasing/purchasing-format';
import { ImportProgress } from '@shared/ui/file-import/import-progress';
import { ImportRows } from '@shared/ui/file-import/import-rows';
import { ConfirmationModal } from '@shared/ui/modal/confirmation-modal/confirmation-modal';

import { addsUp, counted, deliveryProblemKey } from './delivery-words';

import type { BillParcelsView, FileImportView } from '@saha-textile/contracts';

/** What the pop-up shows: it always opens where the list of this bill stands. */
type Step = 'file' | 'bars' | 'columns' | 'ready' | 'refused' | 'stopped';

/**
 * Split-charge brief DB1: "Upload the partner's list", a file of any length. It is sent and read in parts on the server;
 * here its tracking-number and amount columns are picked (remembered for the partner), its marked rows looked at, and
 * "Match" pressed. Nothing of it counts before every row is in and checked. Closing it stops nothing.
 */
@Component({
	selector: 'app-bill-parcels-upload',
	imports: [ConfirmationModal, ImportProgress, ImportRows, Select2, Select2OptionDirective, TranslocoModule],
	templateUrl: './bill-parcels-upload.html',
})
export class BillParcelsUploadPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(DeliveryBillsGateway);
	private readonly imports = inject(FileImportsGateway);
	private readonly runs = inject(ImportRuns);
	private readonly transloco = inject(TranslocoService);

	readonly view = signal<BillParcelsView | null>(null);
	readonly fields = ['tracking', 'amount'] as const;
	readonly counted = counted;
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** The file that was chosen, before it is sent. */
	readonly chosen = signal<File | null>(null);
	/** A corrected file is being chosen in the place of one that can't go on. */
	readonly anew = signal(false);
	/** The marked rows are being looked at. */
	readonly looking = signal(false);

	private readonly id = signal<string | null>(null);
	readonly run = computed(() => this.runs.runs().get(this.id() ?? '') ?? null);
	readonly file = computed(() => this.run()?.file ?? null);

	readonly step = computed<Step>(() => {
		const run = this.run();
		if (!run || this.anew()) return 'file';
		const { state, head } = run.file;
		if (state === 'arriving') return run.sent === null ? 'file' : 'bars';
		if (state === 'columns') return head ? 'columns' : 'bars';
		if (state === 'placing') return 'ready';
		if (state === 'needs_you') return 'refused';
		return state === 'stopped' ? 'stopped' : 'bars';
	});

	readonly heading = computed(() => this.file()?.head?.heading ?? []);
	private readonly picked = signal<DeliveryListColumnPick | null>(null);
	/** The partner's remembered columns or a guess, until somebody picks. */
	readonly columns = computed(
		() => this.picked() ?? pickDeliveryColumns(this.heading(), this.view()?.columns ?? null),
	);
	readonly columnsFit = computed(() => {
		const { tracking, amount } = this.columns();
		return tracking !== null && amount !== null && tracking !== amount;
	});

	/** Why the import stands still, in a sentence; and whether only the developer can find the cause. */
	readonly trouble = computed(() => {
		const file = this.file();
		if (!file) return '';
		return this.step() === 'refused' ? importRefusal(file, this.runs.words) : importTrouble(file, this.runs.words);
	});
	readonly forDeveloper = computed(() => {
		const file = this.file();
		return !!file && isForDeveloper(file);
	});
	readonly count = this.runs.words.count;

	/**
	 * What the file says and what comes in, to be compared before "Match": the amounts as they were read, and those with the
	 * answers against the bill. Null while a row waits for its answer, since neither would be whole then.
	 */
	readonly sums = computed(() => {
		const [view, file] = [this.view(), this.file()];
		if (!view || !file || file.open) return null;
		const read = Number(file.sums['amount'] ?? 0);
		const comesIn = read + Number(file.answered['amount'] ?? 0);
		const differs = comesIn - Math.round(view.bill.taxableINR * 100);
		const totals = { rowsINR: comesIn / 100, differenceINR: differs / 100 };
		return {
			inFile: signedRupees(read / 100),
			...addsUp(view.bill, totals, (key, params) => this.transloco.translate(key, params)),
		};
	});

	constructor() {
		effect(() => {
			if (this.file()?.state === 'brought_in') this.modal.close(true);
		});
	}

	start(view: BillParcelsView): void {
		this.view.set(view);
		if (view.importing) this.runs.take(view.importing);
		// The card may have been read before its list was sent, and the list may have gone on since.
		const standing = [...this.runs.runs().values()].find(
			({ file }) => file.kind === 'parcels' && file.placeId === view.bill.id && file.state !== 'brought_in',
		);
		if (!standing) return;
		this.id.set(standing.file.id);
		void this.runs.lookAt(standing.file.id);
	}

	setColumn(field: 'tracking' | 'amount', value: string): void {
		this.picked.set({ ...this.columns(), [field]: value === '' ? null : Number(value) });
	}

	/** A heading as the list writes it, or "Column 3" for an empty one. */
	headingName(index: number): string {
		return this.heading()[index]?.trim() || this.transloco.translate('bank_column_n', { n: index + 1 });
	}

	/** One press: the button is off until it is answered, and a refusal is said here. */
	private async press(work: () => Promise<FileImportView>): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const file = await work();
			this.runs.take(file);
			this.id.set(file.id);
		} catch (error) {
			const key = deliveryProblemKey(refusalCode(error));
			this.error.set(key ? this.transloco.translate(key) : this.runs.why(error));
			// Somebody else may have changed it: how it stands now is what the next press is for.
			const standing = this.file();
			if (standing) await this.runs.lookAt(standing.id);
		} finally {
			this.busy.set(false);
		}
	}

	private pressAt(work: (file: FileImportView) => Observable<FileImportView>): Promise<void> {
		const file = this.file();
		return file ? this.press(() => firstValueFrom(work(file))) : Promise.resolve();
	}

	/** Sends the chosen file, or goes on with it where an upload of the same one stopped. */
	send(): Promise<void> {
		const [view, file] = [this.view(), this.chosen()];
		if (!view || !file) return Promise.resolve();
		return this.press(async () => {
			const begun = await this.runs.bring(file, (start) => this.gateway.import(view.bill.id, start));
			this.chosen.set(null);
			this.anew.set(false);
			this.picked.set(null);
			return begun;
		});
	}

	pickColumns(): Promise<void> {
		const { tracking, amount } = this.columns();
		if (tracking === null || amount === null) return Promise.resolve();
		return this.pressAt(({ id }) => this.imports.pickColumns(id, { tracking, amount }));
	}

	/** "Match": every row comes in, and then counts at once. Also "Try again" after a refused last step. */
	match(): Promise<void> {
		this.looking.set(false);
		return this.pressAt(({ id, choices }) => this.imports.bringIn(id, choices));
	}

	chooseAgain(): Promise<void> {
		return this.pressAt(({ id }) => this.imports.chooseAgain(id));
	}

	async giveUp(): Promise<void> {
		const file = this.file();
		if (!file || this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			await this.runs.giveUp(file.id);
			this.modal.close(false);
		} catch (error) {
			this.error.set(this.runs.why(error));
		} finally {
			this.busy.set(false);
		}
	}
}
