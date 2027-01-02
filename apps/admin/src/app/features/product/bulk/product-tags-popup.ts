import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { lostCodeOf } from '@saha-textile/http-transport';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PRODUCT_TAGS_KEY } from '@data-access/queries/product-tag.queries';
import { ProductService } from '@data-access/services/product.service';
import { TagBox } from '@features/tag/tag-box/tag-box';
import { PluralPipe } from '@shared/pipes/language.pipes';

/** One ticked product as the popup needs it: its id, and the state its pill counts. */
export interface TagPick {
	id: string;
	/** The state's word (a translation key) and the pill it wears in the list. */
	label: string;
	pill: string;
}

/**
 * Tags for many products at once (owner, 2026-12-25; picture 13e): some to put on every ticked product, some to take
 * off. Only tags the products have are offered to take off. Nothing on the shop changes, except the price of a product
 * that joins or leaves a sale by its tag.
 */
@Component({
	selector: 'app-product-tags-popup',
	templateUrl: './product-tags-popup.html',
	imports: [PluralPipe, TagBox, TranslocoModule],
})
export class ProductTagsPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly products = inject(ProductService);
	private readonly queryClient = inject(QueryClient);

	private readonly picks = signal<readonly TagPick[]>([]);
	readonly ids = computed(() => this.picks().map((pick) => pick.id));
	/** "3 Live", "1 Draft". */
	readonly states = computed(() => {
		const groups = new Map<string, { label: string; pill: string; count: number }>();
		for (const { label, pill } of this.picks()) {
			const group = groups.get(label) ?? { label, pill, count: 0 };
			group.count += 1;
			groups.set(label, group);
		}
		return [...groups.values()];
	});
	readonly putOn = signal<string[]>([]);
	readonly takeOff = signal<string[]>([]);
	/** The tags these products have between them, from a dry run. */
	private readonly onThem = signal<string[]>([]);
	readonly toTakeOff = computed(() => this.onThem().filter((id) => !this.putOn().includes(id)));
	readonly busy = signal(false);
	/** Why it stays open. Only an answer says that nothing changed: without one the change may have been made. */
	readonly failed = signal<string | null>(null);

	async start(picks: readonly TagPick[]): Promise<void> {
		this.picks.set(picks);
		try {
			const plan = await firstValueFrom(
				this.products.changeTags({ ids: this.ids(), dryRun: true, putOn: [], takeOff: [] }),
			);
			this.onThem.set(plan.tagsOnThem);
		} catch (error) {
			this.failed.set(lostCodeOf(error) ?? 'bulk_failed');
		}
	}

	/** A tag is put on or taken off, never both: one put on leaves the other box. */
	choosePutOn(ids: string[]): void {
		this.putOn.set(ids);
		this.takeOff.update((chosen) => chosen.filter((id) => !ids.includes(id)));
	}

	canConfirm(): boolean {
		return !this.busy() && this.putOn().length + this.takeOff().length > 0;
	}

	async confirm(): Promise<void> {
		if (!this.canConfirm()) return;
		this.busy.set(true);
		this.failed.set(null);
		try {
			const result = await firstValueFrom(
				this.products.changeTags({
					ids: this.ids(),
					dryRun: false,
					putOn: this.putOn(),
					takeOff: this.takeOff(),
				}),
			);
			void this.queryClient.invalidateQueries({ queryKey: [...PRODUCT_TAGS_KEY] });
			this.modal.close(result);
		} catch (error) {
			this.failed.set(lostCodeOf(error) ?? 'bulk_failed');
		} finally {
			this.busy.set(false);
		}
	}
}
