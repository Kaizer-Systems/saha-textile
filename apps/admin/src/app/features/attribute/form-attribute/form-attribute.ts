import { Component, computed, DOCUMENT, effect, inject, input, type Signal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { SWATCH_COLOURS_MAX } from '@saha-textile/contracts/values';
import { Subject, of } from 'rxjs';
import { map, startWith, switchMap, takeUntil } from 'rxjs/operators';

import { NAMED_COLOURS, nameOfColours } from '@core/catalog/colour-names';
import { OPTION_LOOKS, usesColour, usesPicture } from '@core/catalog/option-looks';
import { SwatchPictures } from '@core/catalog/swatch-pictures';
import { ActiveLanguages } from '@core/i18n/active-languages';
import {
	focusField,
	gapsByLocale,
	type LanguageGap,
	LocalizedFields,
	SOURCE_LOCALE,
} from '@core/i18n/localized-fields';
import { MediaGateway } from '@core/media/media.gateway';
import { OpenedRecord } from '@core/state/opened-record';
import { AttributeService } from '@data-access/services/attribute.service';
import { codedRefusalKey } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { type PickedAttachment, ImageUploadValue, onePicture } from '@shared/ui/image-upload/image-upload';
import { ImageUpload } from '@shared/ui/image-upload/image-upload';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';
import { LookPreview, type LookPreviewValue } from '@shared/ui/look-preview/look-preview';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { SwatchCut, type SwatchCutResult } from '@shared/ui/swatch-cut/swatch-cut';
import { omit } from '@shared/util/omit';

import type { IAttachment } from '@data-access/interfaces/attachment.interface';
import type { AdminAttributeWrite, AttributeDefinition, AttributeDefinitionTerm } from '@saha-textile/contracts';

const slugOf = (text: string): string =>
	text
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

const ROLES = ['filter_only', 'variation_axis', 'named_add_on', 'bundle_component_option'];
const FACET_STYLES = ['checkbox', 'swatch', 'chips', 'radio'];

/** What the picker shows for a value without a colour. */
const NO_COLOUR_YET = '#000000';

/** Sample colours for the preview of an attribute with no values yet. */
const SAMPLE_COLOURS = ['#1f4e96', '#b5157d', '#2e7d32'];

const blankTerm = (): AttributeDefinitionTerm => ({
	code: '',
	label: { en: '' },
	slug: '',
	aliases: [],
	isBase: false,
	hidden: false,
});

/** One attribute and its values. A value is one thing with a name in each language. */
@Component({
	selector: 'app-form-attribute',
	templateUrl: './form-attribute.html',
	styleUrls: ['./form-attribute.scss'],
	imports: [
		ReactiveFormsModule,
		FormFields,
		Button,
		TranslocoModule,
		Select2,
		LanguageSwitch,
		ImageUpload,
		LookPreview,
		ReadFailed,
		RecordMissing,
	],
})
export class FormAttribute {
	private page = inject<Document>(DOCUMENT);
	private route = inject(ActivatedRoute);
	private router = inject(Router);
	private formBuilder = inject(FormBuilder);
	private attributeService = inject(AttributeService);
	private queryClient = inject(QueryClient);
	private notifier = inject(NotificationService);
	private transloco = inject(TranslocoService);
	private readonly languages = inject(ActiveLanguages);
	private media = inject(MediaGateway);
	private swatches = inject(SwatchPictures);
	private readonly modals = inject(NgbModal);

	readonly type = input<string>(undefined);

	public form: FormGroup;
	readonly opened = new OpenedRecord();
	readonly locales = this.languages.list();
	readonly fields: LocalizedFields;
	readonly terms = signal<AttributeDefinitionTerm[]>([blankTerm()]);
	/** Each value's default picture, by image id, as the picker shows it. */
	readonly pictures = signal<ReadonlyMap<string, IAttachment>>(new Map());
	/** Set when editing: the code stays, because products point at it. */
	readonly code = signal<string | null>(null);
	/** The attribute's `updatedAt` as the form was filled, which the save names; null for a new one. */
	private expectedUpdatedAt: string | null = null;

	readonly styleOptions = OPTION_LOOKS.map((value) => ({ value, label: value }));
	private readonly translations = toSignal(this.transloco.selectTranslation());
	readonly roleOptions = computed(() => {
		this.translations();
		return ROLES.map((value) => ({ value, label: this.transloco.translate(`role_name_${value}`) }));
	});
	/** The most colours one circle shows. */
	readonly coloursMax = SWATCH_COLOURS_MAX;
	readonly facetStyleOptions = FACET_STYLES.map((value) => ({ value, label: value }));

	readonly nameGaps = signal<Record<string, LanguageGap[]>>({});
	/** Name plus every value, per language, for the Language switch. */
	readonly gaps = computed(() =>
		gapsByLocale(this.locales, (locale) => [
			...(this.nameGaps()[locale] ?? []),
			...this.terms().flatMap((term, index) =>
				term.label[locale]?.trim()
					? []
					: [{ key: `value_${index}`, label: 'value', name: this.guide(term) || String(index + 1) }],
			),
			// A second line is optional, but once written it is owed in every language.
			...this.terms().flatMap((term, index) =>
				this.hasNote(term) && !term.subLabel?.[locale]?.trim()
					? [
							{
								key: `value_note_${index}`,
								label: 'value_second_line',
								name: this.guide(term) || String(index + 1),
							},
						]
					: [],
			),
		]),
	);

	private destroy$ = new Subject<void>();

	/** The look picked in the form, for the live preview under it (brief A5). */
	readonly look: Signal<string>;

	/**
	 * What the preview draws: the values in the language on screen with their colour and default picture (the very
	 * square the shop shows); until values are named, three samples with grey pictures.
	 */
	readonly previewValues = computed<LookPreviewValue[]>(() => {
		// Read the words again once they load, or the samples keep their key.
		this.translations();
		const locale = this.fields.locale();
		const named = this.terms().filter((term) => (term.label[locale] || term.label['en'])?.trim());
		if (!named.length) {
			return SAMPLE_COLOURS.map((hex, index) => ({
				label: this.transloco.translate('look_preview_sample', { n: index + 1 }),
				hex,
				picture: null,
			}));
		}
		return named.map((term) => ({
			label: (term.label[locale] || term.label['en']) as string,
			subLabel: term.subLabel?.[locale] || term.subLabel?.['en'] || null,
			hex: term.hex ?? null,
			moreHex: term.moreHex,
			picture: term.swatchAssetId
				? (this.swatches.url(term.swatchAssetId, term.swatchVersionId) ??
					this.picture(term)?.original_url ??
					null)
				: null,
		}));
	});

	constructor() {
		this.form = this.formBuilder.group({
			name: new FormControl(''),
			style: new FormControl('rectangle', [Validators.required]),
			default_role: new FormControl('filter_only', [Validators.required]),
			use_as_filter: new FormControl(true),
			facet_style: new FormControl('checkbox'),
		});
		this.fields = new LocalizedFields(this.form, ['name']);
		const style = this.form.get('style') as FormControl<string>;
		this.look = toSignal(style.valueChanges.pipe(startWith(style.value)), { initialValue: style.value });
		effect(() => this.swatches.need(this.terms().flatMap((term) => term.swatchAssetId ?? [])));
	}

	get onSourceLanguage(): boolean {
		return this.fields.locale() === SOURCE_LOCALE;
	}

	get isColour(): boolean {
		return usesColour(this.form.get('style')?.value);
	}

	/** Picture styles give each value a default picture that products start with. */
	get isPicture(): boolean {
		return usesPicture(this.form.get('style')?.value);
	}

	/** True once the value's second line is written in any language. */
	hasNote(term: AttributeDefinitionTerm): boolean {
		return Object.values(term.subLabel ?? {}).some((text) => text.trim());
	}

	picture(term: AttributeDefinitionTerm): IAttachment | null {
		return term.swatchAssetId ? (this.pictures().get(term.swatchAssetId) ?? null) : null;
	}

	/**
	 * Cut (brief P11): a square of the value's default picture, made a picture of its own; or the whole photo again.
	 * Until the cut's own files are made, the field shows the picture it was cut from.
	 */
	async openCut(index: number, term: AttributeDefinitionTerm): Promise<void> {
		const chosen = term.swatchAssetId;
		if (!chosen) return;
		const locale = this.fields.locale();
		const popup = this.modals.open(SwatchCut, {
			size: 'xl',
			centered: true,
			scrollable: true,
			ariaLabelledBy: 'swatch_cut_title',
			windowClass: 'theme-modal',
		});
		void (popup.componentInstance as SwatchCut).start({
			pictureId: chosen,
			valueName: term.label[locale] || term.label['en'] || term.code,
		});
		const result = (await popup.result.catch(() => null)) as SwatchCutResult | null;
		if (!result) return;
		const id = result.kind === 'cut' ? result.id : result.photoId;
		const shown = this.pictures().get(chosen);
		if (shown && !this.pictures().has(id)) this.pictures.update((map) => new Map([...map, [id, { ...shown, id }]]));
		this.terms.update((rows) =>
			rows.map((row, position) => {
				if (position !== index) return row;
				const rest = omit(row, 'swatchVersionId');
				return {
					...rest,
					swatchAssetId: id,
					...(result.kind === 'cut' ? { swatchVersionId: result.versionId } : {}),
				};
			}),
		);
	}

	setPicture(index: number, value: ImageUploadValue) {
		const picked = Array.isArray(value) ? value : onePicture(value);
		const row = Array.isArray(picked) ? picked[0] : picked;
		if (row) this.pictures.update((map) => new Map([...map, [String(row.id), row]]));
		this.terms.update((rows) =>
			rows.map((term, position) => {
				if (position !== index) return term;
				const rest = omit(term, 'swatchAssetId', 'swatchVersionId');
				const versionId = (row as PickedAttachment | undefined)?.versionId;
				// The swatch keeps the version chosen in the picker (media brief: a place stores the photo and its version).
				return row
					? { ...rest, swatchAssetId: String(row.id), ...(versionId ? { swatchVersionId: versionId } : {}) }
					: rest;
			}),
		);
	}

	ngOnInit() {
		// A value's colours propose its name in every language at once, so the words of them all are asked for now.
		for (const locale of this.languages.adminList())
			this.transloco.load(locale).subscribe({ error: () => undefined });
		this.route.params
			.pipe(
				switchMap((params) => {
					if (!params['id']) return of(null);
					return this.opened.read(
						this.attributeService
							.getDefinitions()
							.pipe(map((rows) => rows.find((row) => row.code === params['id']) ?? null)),
					);
				}),
				takeUntil(this.destroy$),
			)
			.subscribe((definition) => {
				if (definition) this.load(definition);
				this.refreshMissing();
			});
	}

	private load(definition: AttributeDefinition) {
		this.code.set(definition.code);
		this.expectedUpdatedAt = definition.updatedAt ?? null;
		this.fields.load({ name: definition.label });
		this.terms.set(definition.terms);
		for (const id of new Set(definition.terms.flatMap((term) => term.swatchAssetId ?? []))) {
			this.media.get(id).subscribe({
				next: (row) => this.pictures.update((map) => new Map([...map, [id, row]])),
				error: () => undefined,
			});
		}
		this.form.patchValue({
			style: definition.defaultDisplayStyle,
			default_role: definition.defaultRole,
			use_as_filter: definition.filterConfig?.visible ?? true,
			facet_style: definition.filterConfig?.defaultFacetDisplayStyle ?? 'checkbox',
		});
	}

	switchLanguage(locale: string) {
		this.fields.switchTo(locale);
		this.refreshMissing();
	}

	openLanguageGap({ key, locale }: { key: string; locale: string }) {
		this.switchLanguage(locale);
		focusField(this.page, key);
	}

	refreshMissing() {
		this.nameGaps.set(gapsByLocale(this.locales, (locale) => this.fields.gaps(locale)));
	}

	guide(term: AttributeDefinitionTerm): string {
		return term.label['en'] ?? '';
	}

	private change(index: number, change: Partial<AttributeDefinitionTerm>) {
		this.terms.update((rows) => rows.map((row, position) => (position === index ? { ...row, ...change } : row)));
	}

	setName(index: number, term: AttributeDefinitionTerm, text: string) {
		const label = { ...term.label, [this.fields.locale()]: text };
		// A new value takes its slug from its English name; a saved one keeps it, as products use it.
		const naming = this.onSourceLanguage && !term.code;
		this.change(index, { label, ...(naming ? { slug: this.slugFor(term, text) } : {}) });
	}

	/** An address word from an English name; that of several colours leaves the "and" out: "black-green". */
	private slugFor(term: AttributeDefinitionTerm, name: string): string {
		return slugOf(term.moreHex ? name.replace(/\band\b/gi, ' ') : name);
	}

	/** The value's optional second line in the language on screen ("Medium" under "M"); empty clears it there. */
	setNote(index: number, term: AttributeDefinitionTerm, text: string) {
		const locale = this.fields.locale();
		const others = omit<Record<string, string>, string>(term.subLabel ?? {}, locale);
		const subLabel = text.trim() ? { ...others, [locale]: text.trim() } : others;
		if (Object.keys(subLabel).length) {
			this.change(index, { subLabel });
			return;
		}
		this.terms.update((rows) =>
			rows.map((row, position) => {
				if (position !== index) return row;
				return omit(row, 'subLabel');
			}),
		);
	}

	setSlug(index: number, text: string) {
		this.change(index, { slug: slugOf(text) });
	}

	/** A value's colours in the order its circle draws them. One without any starts on the one its picker shows. */
	coloursOf(term: AttributeDefinitionTerm): string[] {
		return [term.hex ?? NO_COLOUR_YET, ...(term.moreHex ?? [])];
	}

	/** One of a value's colours picked. One that it has already is put back: a circle shows each colour once. */
	setColour(index: number, term: AttributeDefinitionTerm, at: number, box: Pick<HTMLInputElement, 'value'>) {
		const colours = this.coloursOf(term);
		if (colours.some((hex, place) => place !== at && hex.toLowerCase() === box.value.toLowerCase())) {
			box.value = colours[at] as string;
			this.notifier.showError(this.transloco.translate('colour_twice'));
			return;
		}
		this.setColours(
			index,
			term,
			colours.map((hex, place) => (place === at ? box.value : hex)),
		);
	}

	/** "+": one more colour in the same circle, at first the next named one that the value doesn't have. */
	addColour(index: number, term: AttributeDefinitionTerm) {
		const colours = this.coloursOf(term);
		const has = new Set(colours.map((hex) => hex.toLowerCase()));
		// There are more named colours than one value can have, so one is always left.
		const next = Object.values(NAMED_COLOURS).find((hex) => !has.has(hex)) as string;
		this.setColours(index, term, [...colours, next]);
	}

	takeOffColour(index: number, term: AttributeDefinitionTerm, at: number) {
		this.setColours(
			index,
			term,
			this.coloursOf(term).filter((_, place) => place !== at),
		);
	}

	private setColours(index: number, before: AttributeDefinitionTerm, [hex, ...moreHex]: string[]) {
		const after = this.named(before, {
			...omit(before, 'moreHex'),
			hex,
			...(moreHex.length ? { moreHex } : {}),
		});
		this.terms.update((rows) => rows.map((row, position) => (position === index ? after : row)));
	}

	/**
	 * A value whose colours changed, with the name they propose in each language where its name is still empty or the
	 * one proposed before. A name somebody wrote stays, and so does that of a saved value whose one colour was only
	 * corrected. The address word of a new value goes with its English name; a saved one keeps its own, as products
	 * use it.
	 */
	private named(before: AttributeDefinitionTerm, after: AttributeDefinitionTerm): AttributeDefinitionTerm {
		if (after.code && !before.moreHex && !after.moreHex) return after;
		const others = this.terms().filter((term) => term !== before);
		const label = { ...after.label };
		for (const locale of this.locales) {
			const written = label[locale]?.trim();
			const proposed = this.proposed(after, others, locale);
			if (proposed && (!written || written === this.proposed(before, others, locale))) label[locale] = proposed;
		}
		const follows = !after.code && after.slug === this.slugFor(before, before.label[SOURCE_LOCALE] ?? '');
		return { ...after, label, ...(follows ? { slug: this.slugFor(after, label[SOURCE_LOCALE] ?? '') } : {}) };
	}

	/** The name a value's colours propose in a language; nothing without a colour or that language's words. */
	private proposed(
		term: AttributeDefinitionTerm,
		others: readonly AttributeDefinitionTerm[],
		locale: string,
	): string | undefined {
		if (!term.hex) return undefined;
		return nameOfColours(this.coloursOf(term), others, locale, (key, params, language) =>
			key in this.transloco.getTranslation(language)
				? this.transloco.translate(key, params, language)
				: undefined,
		);
	}

	setAliases(index: number, text: string) {
		this.change(index, {
			aliases: text
				.split(',')
				.map((word) => word.trim())
				.filter(Boolean),
		});
	}

	toggleHidden(index: number, term: AttributeDefinitionTerm) {
		this.change(index, { hidden: !term.hidden });
	}

	add() {
		this.terms.update((rows) => [...rows, blankTerm()]);
	}

	remove(index: number) {
		this.terms.update((rows) => rows.filter((_, position) => position !== index));
	}

	submit() {
		if (this.opened.waiting()) return;
		this.form.markAllAsTouched();
		const label = this.fields.text('name');
		const english = label['en']?.trim();
		if (!english) {
			this.switchLanguage('en');
			this.form.get('name')?.setErrors({ required: true });
			return;
		}
		const raw = this.form.getRawValue() as Record<string, unknown>;
		const terms = this.terms()
			.filter((term) => term.label['en']?.trim())
			.map((term) => {
				const slug = term.slug || this.slugFor(term, term.label['en'] as string);
				return { ...term, slug, code: term.code || slug };
			});
		const body: AdminAttributeWrite = {
			expectedUpdatedAt: this.expectedUpdatedAt,
			code: this.code() ?? slugOf(english),
			label: { ...label, en: english },
			defaultRole: raw['default_role'] as AdminAttributeWrite['defaultRole'],
			defaultDisplayStyle: raw['style'] as AdminAttributeWrite['defaultDisplayStyle'],
			valueType: usesColour(raw['style'] as string) ? 'color' : 'term',
			terms,
			filterConfig: {
				visible: Boolean(raw['use_as_filter']),
				sortOrder: 0,
				defaultFacetDisplayStyle: raw['facet_style'] as 'checkbox',
			},
		};
		this.attributeService.saveAttribute(body).subscribe({
			next: () => {
				void this.queryClient.invalidateQueries({ queryKey: ['attributes'] });
				void this.router.navigateByUrl('/attribute');
			},
			error: (error: unknown) => {
				// The notice of the failed call says a reason that has words.
				if (!codedRefusalKey(error)) this.notifier.showError(this.transloco.translate('attribute_rejected'));
			},
		});
	}

	ngOnDestroy() {
		this.destroy$.next();
		this.destroy$.complete();
	}
}
