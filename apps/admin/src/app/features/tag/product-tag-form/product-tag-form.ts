import { Component, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';

import { openedByQuery } from '@core/state/opened-record';
import { PRODUCT_TAGS_KEY, injectProductTagQuery } from '@data-access/queries/product-tag.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductTagService } from '@data-access/services/product-tag.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { translateCount } from '@shared/pipes/language.pipes';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

/**
 * Add or change one product tag (owner, 2026-12-25; picture 13b): its name and what it is for. Whatever has the tag
 * holds the tag itself, never its name, so a new name shows on every product, sale, launch and coupon at once.
 */
@Component({
	selector: 'app-product-tag-form',
	templateUrl: './product-tag-form.html',
	imports: [Button, FormFields, PageWrapper, ReactiveFormsModule, ReadFailed, RecordMissing, TranslocoModule],
})
export class ProductTagForm {
	private readonly router = inject(Router);
	private readonly tags = inject(ProductTagService);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	/** The admin's language file, so the sentence is built again once it has loaded. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });

	private readonly params = toSignal(inject(ActivatedRoute).paramMap);
	/** Null adds a tag. */
	readonly id = computed(() => this.params()?.get('id') ?? null);
	readonly query = injectProductTagQuery(() => this.id());
	readonly opened = openedByQuery(() => this.id() !== null, this.query);
	/** The version this form was opened on; a save on an older one is refused. */
	private revision = 0;
	private loaded: string | null = null;

	readonly form = new FormGroup({
		name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.pattern(/\S/)] }),
		description: new FormControl('', { nonNullable: true }),
	});

	/** Where a new name shows ("6 products and Durga Puja Sale 2027"); nothing while the tag is nowhere. */
	readonly follows = computed(() => {
		this.words();
		const tag = this.query.data();
		if (!tag) return '';
		const parts = [
			...(tag.products ? [translateCount(this.transloco, 'tag_products', tag.products)] : []),
			// A page's product row shows the tag's products and nowhere its name.
			...tag.usedIn.flatMap((use) => (use.kind === 'page' ? [] : [use.name])),
		];
		if (!parts.length) return '';
		return this.transloco.translate('tag_new_name_shows', {
			where: new Intl.ListFormat(this.transloco.getActiveLang()).format(parts),
		});
	});

	constructor() {
		effect(() => {
			const tag = this.query.data();
			// Read once: a refresh in the background never writes over what is being typed.
			if (!tag || this.loaded === tag.id) return;
			this.loaded = tag.id;
			this.revision = tag.revision;
			this.form.setValue({ name: tag.name, description: tag.description });
		});
	}

	submit(): void {
		if (this.opened.waiting()) return;
		this.form.markAllAsTouched();
		if (this.form.invalid) return;
		this.tags.save(this.id(), { ...this.form.getRawValue(), revision: this.revision }).subscribe({
			next: () => {
				void this.queryClient.invalidateQueries({ queryKey: [...PRODUCT_TAGS_KEY] });
				this.notifier.showSuccess(this.transloco.translate('saved'));
				void this.router.navigateByUrl('/tag');
			},
			// The error notice says why: another tag has this name, or someone else changed this one first.
			error: () => undefined,
		});
	}
}
