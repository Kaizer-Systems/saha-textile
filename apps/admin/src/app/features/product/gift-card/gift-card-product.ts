import { CdkDrag, type CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, type Observable } from 'rxjs';

import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { OCCASION_KINDS, seasonText } from '@core/gift-cards/gift-card-words';
import { GIFT_CARD_KEYS, GiftCardsGateway, injectGiftCardDesigns } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';

import { BulkDesignsPopup } from './bulk-designs-popup';
import { DesignPopup } from './design-popup';
import { OccasionPopup } from './occasion-popup';

import type { GiftCardDesign, GiftCardOccasion, GiftCardOccasionKind } from '@saha-textile/contracts';

/**
 * Products › Gift card (owner, 7 Dec 2026; picture gh-admin-occasions): the gift card product's occasions and the designs
 * under each. Occasions drag to order; open one to see its designs (drag to order, click one to change its art, text
 * colour or Live; the dashed tile adds one); Add an occasion, Add designs in bulk. It is the Occasions and designs tab
 * of Products › Gift card (GiftCardTabs).
 */
@Component({
	selector: 'app-gift-card-product',
	templateUrl: './gift-card-product.html',
	styleUrl: './gift-card-product.scss',
	imports: [TranslocoModule, GiftCardPreview, CdkDropList, CdkDrag, CdkDragHandle, Select2, Select2OptionDirective],
})
export class GiftCardProduct {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly data = injectGiftCardDesigns();
	/** Changing occasions and designs takes product.edit; the rest only reads. */
	readonly canEdit = computed(() => this.auth.permissions().includes('product.edit'));
	readonly kinds = OCCASION_KINDS;
	readonly kind = signal<GiftCardOccasionKind | ''>('');
	readonly open = signal<ReadonlySet<string>>(new Set());
	/** The order as dragged, until the list reads again. */
	private readonly moved = signal<readonly string[] | null>(null);

	readonly occasions = computed(() => {
		const all = this.data.data()?.occasions ?? [];
		const order = this.moved();
		const sorted = order ? [...all].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : all;
		return sorted.filter((o) => !this.kind() || o.kind === this.kind());
	});
	readonly designCount = computed(() => this.data.data()?.designs.length ?? 0);
	readonly occasionCount = computed(() => this.data.data()?.occasions.length ?? 0);

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	name(occasion: GiftCardOccasion, code: string): string {
		return occasion.name[code] || '';
	}

	season(occasion: GiftCardOccasion): string {
		return seasonText(occasion.season, this.t);
	}

	designsOf(occasion: GiftCardOccasion): GiftCardDesign[] {
		return (this.data.data()?.designs ?? []).filter((d) => d.occasionId === occasion.id);
	}

	sold(occasion: GiftCardOccasion): number {
		return this.data.data()?.sold?.[occasion.id] ?? 0;
	}

	isOpen(occasion: GiftCardOccasion): boolean {
		return this.open().has(occasion.id);
	}

	toggle(occasion: GiftCardOccasion): void {
		const next = new Set(this.open());
		if (next.has(occasion.id)) next.delete(occasion.id);
		else next.add(occasion.id);
		this.open.set(next);
	}

	private refresh(): Promise<void> {
		return this.queryClient.invalidateQueries({ queryKey: GIFT_CARD_KEYS.designs });
	}

	/** The save before the one asked for now. */
	private before: Promise<void> = Promise.resolve();

	/**
	 * Saves and reads the list again, one save after the other: what a save was made from is what the one before it left,
	 * however fast they are asked for.
	 */
	private run(work: () => Observable<unknown>): Promise<void> {
		this.before = this.before.then(async () => {
			try {
				await firstValueFrom(work());
				await this.refresh();
			} catch (error) {
				this.notifier.showError(giftCardRefusal(error, this.transloco) ?? this.t('gh_save_failed'));
			}
		});
		return this.before;
	}

	/** Dragged: the new order is kept at once (only whole lists are ordered, so a filter drags nothing). */
	async dropOccasion(event: CdkDragDrop<GiftCardOccasion[]>): Promise<void> {
		const shown = this.moved() ?? (this.data.data()?.occasions ?? []).map((o) => o.id);
		const ids = [...shown];
		moveItemInArray(ids, event.previousIndex, event.currentIndex);
		this.moved.set(ids);
		await this.run(() => this.gateway.orderOccasions(ids, shown));
		// Saved or not, the list shows its own order again, unless another one was dragged meanwhile.
		if (this.moved() === ids) this.moved.set(null);
	}

	dropDesign(occasion: GiftCardOccasion, event: CdkDragDrop<GiftCardDesign[]>): Promise<void> {
		const dragged = (this.designsOf(occasion)[event.previousIndex] as GiftCardDesign).id;
		return this.run(() => {
			const shown = this.designsOf(occasion).map((d) => d.id);
			const ids = shown.filter((id) => id !== dragged);
			ids.splice(event.currentIndex, 0, dragged);
			return this.gateway.orderDesigns(ids, shown);
		});
	}

	setLive(occasion: GiftCardOccasion, live: boolean): Promise<void> {
		return this.run(() => {
			// As the page has read it by now.
			const now = this.data.data()?.occasions.find(({ id }) => id === occasion.id) ?? occasion;
			return this.gateway.saveOccasion(now.id, {
				expectedUpdatedAt: now.updatedAt,
				name: now.name,
				kind: now.kind,
				season: now.season,
				live,
			});
		});
	}

	async editOccasion(occasion: GiftCardOccasion | null): Promise<void> {
		const ref = this.modals.open(OccasionPopup, { centered: true });
		if (occasion) (ref.componentInstance as OccasionPopup).edit(occasion);
		if (await ref.result.catch(() => null)) await this.refresh();
	}

	async editDesign(occasion: GiftCardOccasion, design: GiftCardDesign | null): Promise<void> {
		const ref = this.modals.open(DesignPopup, { centered: true, size: 'xl' });
		(ref.componentInstance as DesignPopup).prepare(this.data.data()?.occasions ?? [], occasion.id, design);
		if (await ref.result.catch(() => null)) await this.refresh();
	}

	async bulk(): Promise<void> {
		const ref = this.modals.open(BulkDesignsPopup, { centered: true, size: 'lg' });
		(ref.componentInstance as BulkDesignsPopup).occasions.set(this.data.data()?.occasions ?? []);
		if (await ref.result.catch(() => null)) await this.refresh();
	}
}
