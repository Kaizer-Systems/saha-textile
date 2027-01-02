import { Component, TemplateRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { PHOTO_UPLOAD_MAX_BYTES } from '@saha-textile/core-domain/media-files';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { lastValueFrom } from 'rxjs';

import { injectBrandQuery } from '@core/brand/brand.gateway';
import { MediaUploads } from '@core/media-library/media-uploads';
import {
	MediaProfilesGateway,
	type MediaProfileRefresh,
	type MediaProfileWrite,
} from '@core/media-profiles/media-profiles.gateway';
import { profileRefusalKey } from '@core/media-profiles/profile-refusal';
import { openedByQuery } from '@core/state/opened-record';
import { MEDIA_PROFILES_QUERY_KEY, injectMediaProfileQuery } from '@data-access/queries/media-profiles.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FileSizePipe, PluralPipe } from '@shared/pipes/language.pipes';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { translatedOptions } from '@shared/ui/select/translated-options';
import { MadeFrom } from '@shared/util/made-from';

import { IMAGE_TYPES, MB, fillKey, isIconProfile, profileNameKey } from '../profile-words';

import type { MediaFill, MediaProfile } from '@saha-textile/contracts';

type Fill = Exclude<MediaFill, 'as_is'>;

/** A photo shown in each fill card, so the four previews differ the way the real versions will. */
export const FILL_SAMPLE = 'assets/images/sign-in-saree-basket-1280.webp';
/** The family a new profile makes: one, of its own, named after the profile when it is saved. */
const NEW_FAMILY = 'own';

/** What the form shows for a saved profile: its own fields, its sizes, and the fills and types that are ticked. */
const onTheForm = (profile: MediaProfile) => ({
	fields: {
		name: profile.name,
		shapeWidth: profile.shape?.width ?? null,
		shapeHeight: profile.shape?.height ?? null,
		keepShape: !profile.shape,
		quality: profile.quality,
		minPx: profile.minSize?.px ?? null,
		minEdge: profile.minSize?.edge ?? ('width' as const),
		minMode: profile.minSize?.mode ?? ('warn' as const),
		maxMb: Math.round(profile.maxBytes / MB),
		enabled: profile.enabled,
	},
	widths: profile.widths,
	fills: [...profile.fills].sort(),
	accepts: [...profile.accepts].sort(),
});

/**
 * Settings › Image profiles › Add or Edit (media step 2c, Media brief F02). Edits apply to versions made from now
 * on; versions already made never change. Built only from existing pieces (DEC-UI-REUSE): the theme form rows,
 * `fm-chip` size chips, the `fm-fit-demo` fill cards from the Media brief, switches and the page wrapper.
 */
@Component({
	selector: 'app-image-profile-form',
	templateUrl: './image-profile-form.html',
	imports: [
		PageWrapper,
		ReactiveFormsModule,
		ReadFailed,
		RecordMissing,
		RouterLink,
		TranslocoModule,
		PluralPipe,
		FileSizePipe,
		Select2,
	],
})
export class ImageProfileForm {
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(MediaProfilesGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly uploads = inject(MediaUploads);
	private readonly refreshConfirm = viewChild<TemplateRef<unknown>>('profileRefresh');
	/** What “Bring older versions up to date” would remake, shown in its confirm popup. */
	readonly refreshing = signal<MediaProfileRefresh | null>(null);
	private readonly brand = injectBrandQuery();

	/** The smallest photo: which edge is measured, and what happens below it. */
	readonly edgeOptions = translatedOptions(() => [
		{ value: 'width', key: 'profile_px_wide' },
		{ value: 'short', key: 'profile_px_short' },
	]);
	readonly modeOptions = translatedOptions(() => [
		{ value: 'warn', key: 'profile_warn_only' },
		{ value: 'refuse', key: 'profile_refuse' },
	]);

	readonly key = signal<string | null>(this.route.snapshot.paramMap.get('key'));
	readonly query = injectMediaProfileQuery(this.key);
	readonly opened = openedByQuery(() => !!this.key(), this.query);
	/** The saved profile the form was filled from, which its save names. */
	private readonly madeFrom = new MadeFrom<ReturnType<typeof onTheForm>>();
	readonly profile = computed<MediaProfile | null>(() => this.query.data()?.profile ?? null);
	readonly photos = computed(() => this.query.data()?.photos ?? 0);
	readonly builtIn = computed(() => this.profile()?.builtIn === true);
	readonly icon = computed(() => !!this.profile() && isIconProfile(this.profile() as MediaProfile));
	readonly sample = FILL_SAMPLE;
	readonly types = IMAGE_TYPES;

	readonly form = new FormGroup({
		name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(60)] }),
		shapeWidth: new FormControl<number | null>(3, [Validators.min(1), Validators.max(100)]),
		shapeHeight: new FormControl<number | null>(4, [Validators.min(1), Validators.max(100)]),
		keepShape: new FormControl(false, { nonNullable: true }),
		quality: new FormControl<number | null>(null, [Validators.min(40), Validators.max(100)]),
		minPx: new FormControl<number | null>(null, [Validators.min(1), Validators.max(8192)]),
		minEdge: new FormControl<'width' | 'short'>('width', { nonNullable: true }),
		minMode: new FormControl<'warn' | 'refuse'>('warn', { nonNullable: true }),
		maxMb: new FormControl(PHOTO_UPLOAD_MAX_BYTES / MB, {
			nonNullable: true,
			validators: [Validators.required, Validators.min(1), Validators.max(PHOTO_UPLOAD_MAX_BYTES / MB)],
		}),
		enabled: new FormControl(true, { nonNullable: true }),
	});
	/** Sizes per family (F02 “Sizes made”); a new profile has one family. */
	readonly widths = signal<Record<string, number[]>>({ [NEW_FAMILY]: [480, 960, 1440, 1920] });
	readonly adding = signal<Record<string, string>>({});
	readonly fills = signal<Set<Fill>>(new Set(['crop', 'blur']));
	readonly accepts = signal<Set<string>>(new Set(['image/jpeg', 'image/png']));
	readonly keepShape = signal(false);
	readonly error = signal<string | null>(null);
	readonly saving = signal(false);
	/** Moves on every form change, so the fill previews follow the shape being typed. */
	private readonly changes = signal(0);

	readonly families = computed(() => Object.keys(this.widths()));
	readonly fillOptions = computed<Fill[]>(() =>
		this.icon() ? ['white', 'brand'] : ['white', 'blur', 'colour', 'crop'],
	);
	readonly brandColour = computed(() => this.brand.data()?.themeColor ?? '#417394');
	/** The fill cards are drawn at the profile's own shape. */
	readonly ratio = computed(() => {
		this.changes();
		const { shapeWidth, shapeHeight } = this.form.getRawValue();
		return shapeWidth && shapeHeight ? `${shapeWidth} / ${shapeHeight}` : '21 / 9';
	});

	constructor() {
		this.form.valueChanges.subscribe(() => this.changes.update((n) => n + 1));
		this.form.controls.keepShape.valueChanges.subscribe((keep) => {
			this.keepShape.set(keep);
			for (const control of [this.form.controls.shapeWidth, this.form.controls.shapeHeight]) {
				if (keep) control.disable({ emitEvent: false });
				else control.enable({ emitEvent: false });
			}
		});
		effect(() => {
			const profile = this.profile();
			if (!profile) return;
			const values = onTheForm(profile);
			const copy = { id: profile.key, updatedAt: profile.updatedAt };
			if (
				!this.madeFrom.fillsWith(
					copy,
					values,
					untracked(() => this.shown()),
				)
			)
				return;
			this.form.reset(values.fields);
			if (profile.builtIn) this.form.controls.name.disable();
			this.keepShape.set(!profile.shape);
			this.widths.set(structuredClone(profile.widths));
			this.fills.set(new Set(profile.fills as Fill[]));
			this.accepts.set(new Set(profile.accepts));
		});
	}

	familyKey(role: string): string {
		return role === NEW_FAMILY || role === this.key() ? 'profile_family_own' : `profile_family_${role}`;
	}

	title(): string {
		const profile = this.profile();
		if (!profile) return this.key() ? 'profile_edit' : 'profile_add';
		return 'profile_edit';
	}

	displayName(): string {
		const profile = this.profile();
		if (!profile) return '';
		return profile.builtIn ? this.transloco.translate(profileNameKey(profile)) : profile.name;
	}

	fillName(fill: Fill): string {
		return fillKey(fill, this.icon());
	}

	removeSize(role: string, width: number) {
		const list = this.widths()[role] ?? [];
		if (list.length <= 1) return;
		this.widths.update((all) => ({ ...all, [role]: list.filter((value) => value !== width) }));
	}

	setAdding(role: string, value: string) {
		this.adding.update((all) => ({ ...all, [role]: value }));
	}

	addSize(role: string) {
		const value = Number(this.adding()[role]);
		const list = this.widths()[role] ?? [];
		if (!Number.isInteger(value) || value < 16 || value > 8192 || list.includes(value) || list.length >= 12) {
			this.error.set(this.transloco.translate('profile_size_invalid'));
			return;
		}
		this.error.set(null);
		this.widths.update((all) => ({ ...all, [role]: [...list, value].sort((a, b) => a - b) }));
		this.setAdding(role, '');
	}

	toggleFill(fill: Fill) {
		this.fills.update((set) => {
			const next = new Set(set);
			if (next.has(fill)) next.delete(fill);
			else next.add(fill);
			return next;
		});
	}

	toggleType(mime: string) {
		this.accepts.update((set) => {
			const next = new Set(set);
			if (next.has(mime)) next.delete(mime);
			else next.add(mime);
			return next;
		});
	}

	/** The form as it stands, in the same shape as `onTheForm`. */
	private shown(): ReturnType<typeof onTheForm> {
		return {
			fields: this.form.getRawValue(),
			widths: this.widths(),
			fills: [...this.fills()].sort(),
			accepts: [...this.accepts()].sort(),
		};
	}

	private write(): MediaProfileWrite {
		const value = this.form.getRawValue();
		const keep = value.keepShape;
		return {
			name: value.name.trim(),
			shape:
				keep || !value.shapeWidth || !value.shapeHeight
					? null
					: { width: value.shapeWidth, height: value.shapeHeight },
			widths: this.widths(),
			quality: value.quality === null || `${value.quality}` === '' ? null : Number(value.quality),
			minSize: value.minPx ? { px: Number(value.minPx), edge: value.minEdge, mode: value.minMode } : null,
			fills: keep ? [] : this.fillOptions().filter((fill) => this.fills().has(fill)),
			maxBytes: Number(value.maxMb) * MB,
			accepts: this.types.map((type) => type.mime).filter((mime) => this.accepts().has(mime)),
			enabled: value.enabled,
		};
	}

	async save() {
		if (this.opened.waiting()) return;
		this.form.markAllAsTouched();
		if (this.form.invalid || this.accepts().size === 0) {
			this.error.set(this.transloco.translate('profile_form_invalid'));
			return;
		}
		this.saving.set(true);
		this.error.set(null);
		try {
			const key = this.key();
			const body = this.write();
			if (key) {
				const { name, ...rest } = { ...body, expectedUpdatedAt: this.madeFrom.expectedUpdatedAt };
				await lastValueFrom(this.gateway.update(key, this.builtIn() ? rest : { name, ...rest }));
			} else {
				await lastValueFrom(this.gateway.create(body));
			}
			this.notifier.showSuccess(this.transloco.translate('profile_saved'));
			await this.queryClient.invalidateQueries({ queryKey: MEDIA_PROFILES_QUERY_KEY });
			void this.router.navigate(['/setting/image-profiles']);
		} catch (error) {
			this.error.set(this.transloco.translate(profileRefusalKey(error)));
		} finally {
			this.saving.set(false);
		}
	}

	/**
	 * F02's “Bring older versions up to date” (media step 3e): photos whose versions of this profile were made with
	 * earlier settings are made again with today's, each like a Replace on its own original (old files kept 7 days).
	 */
	async bringUpToDate(): Promise<void> {
		const key = this.key();
		const template = this.refreshConfirm();
		const profile = this.profile();
		if (!key || !template || !profile) return;
		const name = profile.builtIn ? this.transloco.translate(profileNameKey(profile)) : profile.name;
		try {
			const preview = await lastValueFrom(this.gateway.refreshPreview(key));
			if (!preview.photos) {
				this.notifier.showSuccess(
					this.transloco.translate(preview.running ? 'profile_refresh_running' : 'profile_refresh_none', {
						name,
					}),
				);
				return;
			}
			this.refreshing.set(preview);
			const answer = await this.modals
				.open(template, { centered: true, windowClass: 'theme-modal text-center' })
				.result.catch(() => null);
			if (answer !== 'yes') return;
			const started = await lastValueFrom(this.gateway.refresh(key));
			if (started.started) {
				void this.uploads.followRefresh(name, started.started + preview.running, async () =>
					lastValueFrom(this.gateway.refreshPreview(key)),
				);
			}
			if (started.busy) {
				this.notifier.showError(this.transloco.translate('profile_refresh_busy', { count: started.busy }));
			}
		} catch {
			this.notifier.showError(this.transloco.translate('profile_refresh_failed_start'));
		}
	}
}
