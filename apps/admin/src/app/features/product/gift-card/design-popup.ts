import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { languageName } from '@saha-textile/core-domain/languages';
import { firstValueFrom } from 'rxjs';

import { ArtReader, type ArtReading } from '@core/gift-cards/art-reader';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { ART_HEIGHT, ART_WIDTH, checkArt, leftSide } from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';

import type { GiftCardDesign, GiftCardOccasion, GiftCardTextTone, GiftCardWordsSide } from '@saha-textile/contracts';

/** A design's picture saved: added (or changed), then put in storage and checked and made into its sizes. */
export async function saveDesignArt(
	gateway: GiftCardsGateway,
	designId: string,
	file: File,
	type: 'image/png' | 'image/jpeg',
): Promise<GiftCardDesign> {
	const upload = await firstValueFrom(gateway.artUpload(designId, type));
	await gateway.putFile(upload, file);
	return firstValueFrom(gateway.artSave(designId, upload.key));
}

/**
 * Add a design (picture gd-add, approved 7 Dec 2026; without the season, which belongs to the occasion): the picture
 * with the words laid over it and the template's safe zones, the size and corner rule written under the picker, the
 * checks run the moment a file is chosen, its own name in each language (optional), its occasion, the text colour
 * (suggested from the picture) and Live. Changing a design keeps its art unless another file is chosen.
 */
@Component({
	selector: 'app-design-popup',
	templateUrl: './design-popup.html',
	imports: [TranslocoModule, FormsModule, GiftCardPreview, Select2],
})
export class DesignPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GiftCardsGateway);
	private readonly reader = inject(ArtReader);
	private readonly transloco = inject(TranslocoService);
	readonly locales = inject(ActiveLanguages).list();

	readonly occasions = signal<readonly GiftCardOccasion[]>([]);
	readonly design = signal<GiftCardDesign | null>(null);
	readonly occasionId = signal('');
	readonly language = signal(this.locales[0] ?? 'en');
	readonly names = signal<Record<string, string>>({});
	readonly tone = signal<GiftCardTextTone>('light');
	/** The art's calm side, where the words sit (gift card face brief, 11 Dec 2026). */
	readonly side = signal<GiftCardWordsSide>('left');
	readonly live = signal(true);
	readonly zones = signal(true);
	readonly file = signal<File | null>(null);
	readonly reading = signal<ArtReading | null>(null);
	readonly busy = signal(false);
	readonly problem = signal('');

	readonly name = computed(() => this.names()[this.language()] ?? '');
	readonly occasionName = computed(() => {
		const occasion = this.occasions().find((o) => o.id === this.occasionId());
		return occasion ? occasion.name[this.language()] || occasion.name['en'] || '' : '';
	});
	/** The occasions for the theme's search-select (type to filter), named in the form's language. */
	readonly occasionData = computed<Select2Data>(() =>
		this.occasions().map((o) => ({ value: o.id, label: o.name[this.language()] || o.name['en'] || '' })),
	);
	readonly checks = computed(() => {
		const reading = this.reading();
		return reading ? checkArt(reading.facts) : null;
	});
	readonly left = computed(() => {
		const reading = this.reading();
		return reading ? leftSide(reading.pixels, this.tone()) : null;
	});
	/** A picture is needed for a new design; a design being changed keeps its own. */
	readonly ready = computed(() => !!this.occasionId() && !this.busy() && (this.checks()?.ok ?? !!this.design()?.art));

	languageName(code: string): string {
		return languageName(code);
	}

	/** The page hands the occasions, the one the design goes under, and the design being changed (if any). */
	prepare(occasions: readonly GiftCardOccasion[], occasionId: string, design: GiftCardDesign | null): void {
		this.occasions.set(occasions);
		this.occasionId.set(design?.occasionId ?? occasionId);
		this.design.set(design);
		this.names.set({ ...(design?.name ?? {}) });
		this.tone.set(design?.textTone ?? 'light');
		this.side.set(design?.wordsSide ?? 'left');
		this.live.set(design?.live ?? true);
	}

	pickOccasion(event: Select2UpdateEvent): void {
		if (event.value !== null && event.value !== undefined) this.occasionId.set(String(event.value));
	}

	setName(value: string): void {
		this.names.update((names) => ({ ...names, [this.language()]: value }));
	}

	/** The checks run the moment a file is chosen; the text colour suggested is taken unless one was picked. */
	async choose(file: File | undefined): Promise<void> {
		if (!file) return;
		this.problem.set('');
		try {
			const reading = await this.reader.read(file);
			this.file.set(file);
			this.reading.set(reading);
			this.tone.set(leftSide(reading.pixels, this.tone()).suggested);
		} catch {
			this.problem.set(this.transloco.translate('gd_check_not_image'));
		}
	}

	/** "2048 × 1292 px, the right shape" or the plain fix with the picture's own figures. */
	sizeLine(): string {
		const reading = this.reading() as ArtReading;
		const { width, height } = reading.facts;
		return this.checks()?.size
			? this.transloco.translate('gd_check_size_ok', { width: ART_WIDTH, height: ART_HEIGHT })
			: this.transloco.translate('gd_check_size_bad', {
					width,
					height,
					needWidth: ART_WIDTH,
					needHeight: ART_HEIGHT,
				});
	}

	kindLine(): string {
		const { type, bytes } = (this.reading() as ArtReading).facts;
		const mb = (bytes / 1024 / 1024).toFixed(1);
		const kind = type === 'image/png' ? 'PNG' : type === 'image/jpeg' ? 'JPG' : '';
		return this.checks()?.kind
			? this.transloco.translate('gd_check_kind_ok', { kind, mb })
			: this.transloco.translate('gd_check_kind_bad', { mb });
	}

	leftLine(): string {
		const left = this.left() as ReturnType<typeof leftSide>;
		const key = left.calm ? 'gd_check_left_ok' : 'gd_check_left_busy';
		return this.transloco.translate(key, {
			tone: this.transloco.translate(`gd_tone_${this.tone()}_word`),
			contrast: left.contrast,
		});
	}

	async template(): Promise<void> {
		saveBlob('saha-textile-gift-card-template.png', await this.reader.template());
	}

	async save(): Promise<void> {
		const write = {
			occasionId: this.occasionId(),
			name: Object.fromEntries(
				Object.entries(this.names())
					.map(([code, text]) => [code, text.trim()])
					.filter(([, text]) => text),
			),
			textTone: this.tone(),
			wordsSide: this.side(),
			live: this.live(),
		};
		this.busy.set(true);
		this.problem.set('');
		try {
			const current = this.design();
			const saved = await firstValueFrom(
				current
					? this.gateway.saveDesign(current.id, { ...write, expectedUpdatedAt: current.updatedAt })
					: this.gateway.addDesign(write),
			);
			// Its picture is saved after it: when that fails, the next press is made from this copy.
			if (current) this.design.set(saved);
			const file = this.file();
			const type = this.reading()?.facts.type as 'image/png' | 'image/jpeg';
			this.modal.close(file ? await saveDesignArt(this.gateway, saved.id, file, type) : saved);
		} catch (error) {
			this.problem.set(giftCardRefusal(error, this.transloco) ?? this.transloco.translate('gd_save_failed'));
		} finally {
			this.busy.set(false);
		}
	}
}
