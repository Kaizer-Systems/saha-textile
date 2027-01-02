import { Component, OnInit, inject, input, output, signal, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ActiveLanguages } from '@core/i18n/active-languages';
import { istInputKept, utcToIstInput } from '@core/i18n/ist-time';
import { type ContentBlock, ContentBlocksGateway, type ContentBlockUpdate } from '@core/media/content-blocks.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { IAttachment } from '@data-access/interfaces/attachment.interface';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ImageUpload, type PickedAttachment, ImageUploadValue, onePicture } from '@shared/ui/image-upload/image-upload';
import { RangeBox, type RangeDays } from '@shared/ui/range-box/range-box';
import { translatedOptions } from '@shared/ui/select/translated-options';

type Band = 'desktop' | 'tablet' | 'phone';
const WIDE_SLOTS = new Set([
	'hero:main',
	'hero:slide_2',
	'hero:slide_3',
	'strip:main',
	'bar:main',
	'category_banner:main',
]);

/** One text box per active language. */
const localizedGroup = (locales: readonly string[]) =>
	new FormGroup(Object.fromEntries(locales.map((locale) => [locale, new FormControl('', { nonNullable: true })])));

/** The schedule boxes hold India time, whatever zone the computer is set to. */
const toLocal = (iso: string | null) => (iso ? utcToIstInput(iso) : '');
const clean = (map: Record<string, string>) =>
	Object.fromEntries(Object.entries(map).filter(([, value]) => value.trim()));

/**
 * One banner slot (owner log § Media → Banners): up to three images chosen by viewport width,
 * the "image contains text" switch, live text and alt per locale, link, schedule and status.
 * Built from the admin's existing field components and theme switch markup.
 */
@Component({
	selector: 'app-banner-slot-form',
	templateUrl: './banner-slot-form.html',
	imports: [
		ReactiveFormsModule,
		TranslocoModule,
		FormFields,
		ImageUpload,
		Button,
		Select2,
		HasPermissionDirective,
		RangeBox,
	],
})
export class BannerSlotForm implements OnInit {
	private readonly gateway = inject(ContentBlocksGateway);
	private readonly media = inject(MediaGateway);
	private readonly notifications = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly errors = inject(ErrorService);

	readonly ownerType = input<'home' | 'global'>('home');
	readonly position = input<'hero' | 'promo_wide' | 'newsletter_popup'>('hero');
	readonly slot = input.required<string>();
	readonly existing = input<ContentBlock | null>(null);
	readonly saved = output<void>();

	readonly locales = inject(ActiveLanguages).list();
	readonly bands: Band[] = ['desktop', 'tablet', 'phone'];
	readonly previews = signal<Record<Band, IAttachment | null>>({ desktop: null, tablet: null, phone: null });
	/** The version each chosen picture shows (R4-1; media step 4d), by photo id. */
	readonly imageVersions = signal<Record<string, string>>({});
	readonly saving = signal(false);
	/**
	 * When the banner this form was filled from was saved. The page reads every banner again after one is saved, and this
	 * form keeps what was typed in it: a newer banner of somebody else must not pass for the one it shows.
	 */
	private madeFrom: string | null = null;

	/** Status as the theme dropdown lists it (brief "Dropdowns, alerts and screen polish", dd-p1_033). */
	readonly statusOptions = translatedOptions(() =>
		(['draft', 'active', 'archived'] as const).map((status) => ({ value: status, key: 'banner_status_' + status })),
	);

	readonly form = new FormGroup({
		desktop: new FormControl<string | null>(null),
		tablet: new FormControl<string | null>(null),
		phone: new FormControl<string | null>(null),
		containsText: new FormControl(false, { nonNullable: true }),
		heading: localizedGroup(this.locales),
		subheading: localizedGroup(this.locales),
		ctaLabel: localizedGroup(this.locales),
		alt: localizedGroup(this.locales),
		linkHref: new FormControl('', { nonNullable: true }),
		linkExternal: new FormControl(false, { nonNullable: true }),
		status: new FormControl<'draft' | 'active' | 'archived'>('draft', { nonNullable: true }),
		startsAt: new FormControl('', { nonNullable: true }),
		endsAt: new FormControl('', { nonNullable: true }),
	});

	/** Wide slots shrink to a sliver on phones, so art with text needs its own phone image. */
	get phoneRequired(): boolean {
		return this.form.controls.containsText.value && WIDE_SLOTS.has(`${this.position()}:${this.slot()}`);
	}

	async ngOnInit(): Promise<void> {
		const block = this.existing();
		if (!block) return;
		this.madeFrom = block.updatedAt ?? null;
		this.form.patchValue({
			desktop: block.images.desktop,
			tablet: block.images.tablet,
			phone: block.images.phone,
			containsText: block.containsText,
			heading: block.heading,
			subheading: block.subheading,
			ctaLabel: block.ctaLabel,
			alt: block.alt,
			linkHref: block.link?.href ?? '',
			linkExternal: block.link?.external ?? false,
			status: block.status,
			startsAt: this.shownAt('startsAt'),
			endsAt: this.shownAt('endsAt'),
		});
		this.imageVersions.set({ ...(block.imageVersions ?? {}) });
		for (const band of this.bands) {
			const id = block.images[band];
			const versionId = id ? block.imageVersions?.[id] : undefined;
			const image = id ? await firstValueFrom(this.media.get(id)).catch(() => null) : null;
			// A picture chosen or taken off while this one was being read stays as the person left it.
			if (!image || this.previews()[band] || this.form.controls[band].value !== id) continue;
			const shown = versionId ? ({ ...image, versionId } as IAttachment) : image;
			this.previews.update((current) => ({ ...current, [band]: shown }));
		}
	}

	pick(band: Band, value: ImageUploadValue): void {
		const selection = Array.isArray(value) ? value : onePicture(value);
		const image = Array.isArray(selection) ? (selection[0] ?? null) : selection;
		this.form.controls[band].setValue(image ? String(image.id) : null);
		this.previews.update((current) => ({ ...current, [band]: image }));
		const versionId = (image as PickedAttachment | null)?.versionId;
		if (image && versionId)
			this.imageVersions.update((versions) => ({ ...versions, [String(image.id)]: versionId }));
	}

	/** The start or the end as it was saved, as its box holds it. */
	shownAt(end: 'startsAt' | 'endsAt'): string {
		return toLocal(this.existing()?.[end] ?? null);
	}

	private readonly days = viewChild(RangeBox);

	setDays({ from, to }: RangeDays): void {
		this.form.patchValue({ startsAt: from, endsAt: to });
		this.form.markAsDirty();
	}

	/** What a box says, to the second it was saved with while nobody picks another. */
	private momentOf(end: 'startsAt' | 'endsAt'): string | null {
		return istInputKept(this.form.controls[end].value, this.existing()?.[end]);
	}

	async save(): Promise<void> {
		// A day that can't be used says so under its own box.
		if (this.form.invalid || this.days()?.invalid()) return;
		const value = this.form.getRawValue();
		if (!value.desktop) return this.notifications.showError(this.transloco.translate('banner_need_desktop'));
		if (this.phoneRequired && !value.phone)
			return this.notifications.showError(this.transloco.translate('banner_need_phone'));
		const block: ContentBlockUpdate = {
			expectedUpdatedAt: this.madeFrom,
			ownerType: this.ownerType(),
			ownerId: null,
			position: this.position(),
			slot: this.slot(),
			images: { desktop: value.desktop, tablet: value.tablet, phone: value.phone },
			imageVersions: this.imageVersions(),
			containsText: value.containsText,
			localeImages: this.existing()?.localeImages ?? {},
			heading: value.containsText ? {} : clean(value.heading),
			subheading: value.containsText ? {} : clean(value.subheading),
			ctaLabel: value.containsText ? {} : clean(value.ctaLabel),
			link: value.linkHref.trim() ? { href: value.linkHref.trim(), external: value.linkExternal } : null,
			alt: clean(value.alt),
			status: value.status,
			startsAt: this.momentOf('startsAt'),
			endsAt: this.momentOf('endsAt'),
		};
		this.saving.set(true);
		try {
			this.madeFrom = (await firstValueFrom(this.gateway.save(block))).updatedAt ?? null;
			this.notifications.showSuccess(this.transloco.translate('banner_saved'));
			this.saved.emit();
		} catch (error) {
			this.notifications.showError(this.errors.getClientErrorMessage(error, 'banner_not_saved'));
		} finally {
			this.saving.set(false);
		}
	}

	async remove(): Promise<void> {
		const block = this.existing();
		if (!block) return;
		await firstValueFrom(this.gateway.remove(block.key));
		this.madeFrom = null;
		this.notifications.showSuccess(this.transloco.translate('banner_removed'));
		this.saved.emit();
	}
}
