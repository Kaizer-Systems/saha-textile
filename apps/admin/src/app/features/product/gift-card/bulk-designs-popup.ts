import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { ArtReader } from '@core/gift-cards/art-reader';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { bulkName, checkArt, fileNamesOccasion, leftSide } from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';

import type { GiftCardOccasion } from '@saha-textile/contracts';

/** One chosen file: the occasion its name files it under, its place, and how it went. */
export interface BulkRow {
	file: File;
	occasion: GiftCardOccasion | null;
	order: number;
	/** Why it can't be added (its name, no such occasion, or its checks), or why it wasn't; else null. */
	problem: string | null;
	state: 'waiting' | 'adding' | 'added' | 'failed';
}

/** One the next press adds: nothing is wrong with it, or it was tried and failed. */
const toAdd = ({ state, problem }: BulkRow): boolean => state === 'failed' || (state === 'waiting' && !problem);

/**
 * Add designs in bulk (owner, 7 Dec 2026; not drawn, so the plainest reuse of Add a design's parts): several pictures at
 * once, each filed by its name (`saha-textile-gift-card-01-durga-puja-2.png` is Durga Puja's second design), checked as
 * Add a design checks it, and added in that order with the text colour its picture suggests. Names that don't match
 * are listed with the reason. One that failed is tried again by the next press, and the ones added are left alone.
 */
@Component({
	selector: 'app-bulk-designs-popup',
	templateUrl: './bulk-designs-popup.html',
	imports: [TranslocoModule],
})
export class BulkDesignsPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GiftCardsGateway);
	private readonly reader = inject(ArtReader);
	private readonly transloco = inject(TranslocoService);

	readonly occasions = signal<readonly GiftCardOccasion[]>([]);
	readonly rows = signal<BulkRow[]>([]);
	readonly busy = signal(false);
	readonly done = signal(false);
	readonly addable = computed(() => this.rows().filter(toAdd).length);
	readonly ready = computed(() => this.addable() > 0 && !this.busy());

	occasionName(row: BulkRow): string {
		return row.occasion?.name[this.transloco.getActiveLang()] || row.occasion?.name['en'] || '';
	}

	/** Each file filed by its name and checked, in occasion and design order. */
	async choose(files: FileList | null): Promise<void> {
		const rows: BulkRow[] = [];
		for (const file of Array.from(files ?? [])) {
			const parsed = bulkName(file.name);
			const occasion = parsed
				? (this.occasions().find((o) => fileNamesOccasion(o.name['en'] ?? '', parsed.occasion)) ?? null)
				: null;
			let problem: string | null = !parsed ? 'gd_bulk_bad_name' : !occasion ? 'gd_bulk_no_occasion' : null;
			if (!problem) {
				const reading = await this.reader.read(file).catch(() => null);
				problem = reading && checkArt(reading.facts).ok ? null : 'gd_bulk_failed_checks';
			}
			rows.push({ file, occasion, order: parsed?.order ?? 0, problem, state: 'waiting' });
		}
		rows.sort((a, b) => this.occasionName(a).localeCompare(this.occasionName(b)) || a.order - b.order);
		this.rows.set(rows);
		this.done.set(false);
	}

	private mark(row: BulkRow, state: BulkRow['state'], problem: string | null = null): void {
		this.rows.update((rows) => rows.map((r) => (r === row ? Object.assign(row, { state, problem }) : r)));
	}

	/** Adds each one in turn, its picture with it; a failure is shown on its row and the rest go on. */
	async add(): Promise<void> {
		this.busy.set(true);
		for (const row of this.rows().filter(toAdd)) {
			this.mark(row, 'adding');
			try {
				const reading = await this.reader.read(row.file);
				const artKey = await this.gateway.storeArt(row.file, reading.facts.type);
				await firstValueFrom(
					this.gateway.addDesign(
						{
							occasionId: (row.occasion as GiftCardOccasion).id,
							name: {},
							textTone: leftSide(reading.pixels, 'light').suggested,
							wordsSide: 'left',
							live: true,
							artKey,
						},
						row.file.name,
					),
				);
				this.mark(row, 'added');
			} catch (error) {
				this.mark(row, 'failed', giftCardRefusal(error, this.transloco) ?? 'gd_save_failed');
			}
		}
		this.busy.set(false);
		this.done.set(true);
	}

	close(): void {
		this.modal.close(this.rows().some((row) => row.state === 'added'));
	}
}
