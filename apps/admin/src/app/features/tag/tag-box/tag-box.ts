import { isPlatformBrowser } from '@angular/common';
import { Component, ElementRef, PLATFORM_ID, computed, inject, input, output, viewChild } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { AuthStore } from '@core/state/auth.store';
import { PRODUCT_TAGS_KEY, injectProductTagOptionsQuery } from '@data-access/queries/product-tag.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductTagService } from '@data-access/services/product-tag.service';

/** A name as two people type it: the same letters, whatever their case and spaces. */
const plain = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/**
 * The box that picks product tags, the same on the product form, the bundle builder, many products at once, a sale, a
 * launch and a coupon. Its chips hold tag ids; the names come with the list, so a renamed tag reads right everywhere.
 *
 * Where a new tag may be added (`adds`), someone who may add tags types a name that no tag has and presses Enter.
 */
@Component({
	selector: 'app-tag-box',
	templateUrl: './tag-box.html',
	imports: [Select2, TranslocoModule],
})
export class TagBox {
	private readonly tags = inject(ProductTagService);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private readonly list = viewChild(Select2);

	readonly boxId = input.required<string>();
	readonly chosen = input<readonly string[]>([]);
	/** Only these tags are offered (Take off: the ones the products have); null offers every tag. */
	readonly only = input<readonly string[] | null>(null);
	/** Whether a tag that does not exist yet can be added here. */
	readonly adds = input(false);
	readonly placeholder = input('select_tags');
	readonly changed = output<string[]>();

	private readonly query = injectProductTagOptionsQuery();
	readonly canAdd = computed(() => this.adds() && this.auth.permissions().includes('tag.create'));
	/** A new tag on its way to the API: a second Enter meanwhile adds nothing. */
	private adding = false;

	/** The names to pick from. A tag deleted since keeps its chip, so it can be taken off. */
	readonly options = computed<Select2Option[] | null>(() => {
		const all = this.query.data();
		if (!all) return null;
		const only = this.only();
		const known = new Set(all.map((tag) => tag.id));
		return [
			...all.filter((tag) => !only || only.includes(tag.id)).map((tag) => ({ value: tag.id, label: tag.name })),
			...this.chosen()
				.filter((id) => !known.has(id))
				.map((id) => ({ value: id, label: this.transloco.translate('tag_deleted') })),
		];
	});
	readonly value = computed(() => [...this.chosen()]);

	constructor() {
		// The list handles Enter itself and stops it there, so it is read on its way down.
		if (this.isBrowser)
			(inject(ElementRef).nativeElement as HTMLElement).addEventListener(
				'keydown',
				(event) => {
					const box = event.target as HTMLInputElement;
					if (event.key === 'Enter' && this.isNew(box.value)) {
						event.preventDefault();
						event.stopPropagation();
						void this.add(box.value);
					}
				},
				true,
			);
	}

	pick(event: Pick<Select2UpdateEvent, 'value'>): void {
		const ids = (Array.isArray(event.value) ? event.value : []).map(String);
		if (ids.join('|') !== this.chosen().join('|')) this.changed.emit(ids);
	}

	/** Whether Enter adds a tag: a name is typed, and no tag on offer has those letters. */
	isNew(typed: string | undefined): boolean {
		const name = plain(typed ?? '');
		return this.canAdd() && !!name && !(this.options() ?? []).some((row) => plain(row.label).includes(name));
	}

	/** Adds the tag and picks it. A refused name is shown by the error notice; the chips stay as they were. */
	async add(name: string): Promise<void> {
		if (this.adding) return;
		this.adding = true;
		const made = await firstValueFrom(this.tags.save(null, { name, description: '', revision: 0 })).catch(
			() => null,
		);
		this.adding = false;
		if (!made) return;
		await this.queryClient.invalidateQueries({ queryKey: [...PRODUCT_TAGS_KEY] });
		this.changed.emit([...this.chosen(), made.id]);
		this.list()?.toggleOpenAndClose(false, false);
		this.notifier.showSuccess(this.transloco.translate('tag_added', { name: made.name }));
	}
}
