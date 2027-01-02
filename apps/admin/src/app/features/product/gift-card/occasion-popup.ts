import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { languageName } from '@saha-textile/core-domain/languages';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { OCCASION_KINDS } from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { SeasonPicker } from '@shared/ui/season-picker/season-picker';
import { translatedOptions } from '@shared/ui/select/translated-options';

import type { GiftCardOccasion, GiftCardOccasionKind, GiftCardSeason } from '@saha-textile/contracts';

/**
 * Add an occasion (picture gh-admin-add-occasion, approved 7 Dec 2026): its name in each language (the form's one
 * Language switch), its kind, its season (set once, on the occasion: the range calendar with Every year), and whether
 * the shop shows it. Edit uses the same popup.
 */
@Component({
	selector: 'app-occasion-popup',
	templateUrl: './occasion-popup.html',
	imports: [TranslocoModule, FormsModule, SeasonPicker, Select2],
})
export class OccasionPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GiftCardsGateway);
	private readonly transloco = inject(TranslocoService);
	readonly locales = inject(ActiveLanguages).list();

	readonly kinds = OCCASION_KINDS;
	/** Kind as the theme dropdown lists it (dd-kind): three options, so no search box (it appears from 10). */
	readonly kindData = translatedOptions(() => this.kinds.map((k) => ({ value: k, key: 'gh_kind_' + k })));
	/** Set by the page when editing. */
	readonly occasion = signal<GiftCardOccasion | null>(null);
	readonly language = signal(this.locales[0] ?? 'en');
	readonly names = signal<Record<string, string>>({});
	readonly kind = signal<GiftCardOccasionKind>('festival');
	readonly season = signal<GiftCardSeason | null>(null);
	readonly live = signal(true);
	readonly busy = signal(false);
	readonly problem = signal('');

	readonly name = computed(() => this.names()[this.language()] ?? '');
	readonly ready = computed(() => !!(this.names()['en'] ?? '').trim() && !this.busy());

	languageName(code: string): string {
		return languageName(code);
	}

	/** The page hands the occasion it edits. */
	edit(occasion: GiftCardOccasion): void {
		this.occasion.set(occasion);
		this.names.set({ ...occasion.name });
		this.kind.set(occasion.kind);
		this.season.set(occasion.season);
		this.live.set(occasion.live);
	}

	pickKind(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.kind.set(event.value as GiftCardOccasionKind);
	}

	setName(value: string): void {
		this.names.update((names) => ({ ...names, [this.language()]: value }));
	}

	async save(): Promise<void> {
		const write = {
			name: Object.fromEntries(Object.entries(this.names()).map(([code, text]) => [code, text.trim()])),
			kind: this.kind(),
			season: this.season(),
			live: this.live(),
		};
		this.busy.set(true);
		this.problem.set('');
		try {
			const current = this.occasion();
			this.modal.close(
				await firstValueFrom(
					current
						? this.gateway.saveOccasion(current.id, { ...write, expectedUpdatedAt: current.updatedAt })
						: this.gateway.addOccasion(write),
				),
			);
		} catch (error) {
			this.problem.set(giftCardRefusal(error, this.transloco) ?? this.transloco.translate('gh_occasion_failed'));
		} finally {
			this.busy.set(false);
		}
	}
}
