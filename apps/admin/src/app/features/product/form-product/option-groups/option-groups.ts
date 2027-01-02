import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbAccordionModule, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';

import { OPTION_LOOKS, usesPicture } from '@core/catalog/option-looks';
import { SwatchPictures } from '@core/catalog/swatch-pictures';
import { MediaGateway } from '@core/media/media.gateway';
import { picksAfter } from '@core/picks/picks-after';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { LookPreview, type LookPreviewValue } from '@shared/ui/look-preview/look-preview';
import { SwatchCut, type SwatchCutResult } from '@shared/ui/swatch-cut/swatch-cut';
import { omit } from '@shared/util/omit';

import type { IAttachment } from '@data-access/interfaces/attachment.interface';
import type { AddonTemplateRow } from '@data-access/services/addon-template.service';
import type { AttributeDefinition, ProductOptionGroup, ProductOptionTerm } from '@saha-textile/contracts';

const ROLES = ['variation_axis', 'named_add_on', 'filter_only', 'bundle_component_option'] as const;

const labelIn = (label: Readonly<Record<string, string>>, locale: string): string => label[locale] ?? '';

function termFrom(term: AttributeDefinition['terms'][number], position: number): ProductOptionTerm {
	return {
		code: term.code,
		label: term.label,
		...(term.subLabel ? { subLabel: term.subLabel } : {}),
		// Copied value: the attribute's own "none" mark, taken once when the value is picked, as where an add-on
		// group's base value starts. Kept as picked on purpose: from then on the product's Base value list decides it
		// (`withBase`), and a later change to the attribute's mark does not reach the product.
		isBase: term.isBase,
		// Copied values: the colours, the picture and its cut. A save of the attribute puts its correction to them in the
		// queue of attribute changes, and a product that still has them as picked follows (`valueCorrections`).
		...(term.hex ? { hex: term.hex } : {}),
		...(term.moreHex ? { moreHex: term.moreHex } : {}),
		...(term.swatchAssetId ? { swatchAssetId: term.swatchAssetId } : {}),
		...(term.swatchAssetId && term.swatchVersionId ? { swatchVersionId: term.swatchVersionId } : {}),
		addonTemplateIds: [],
		requiresMeasurements: false,
		sortOrder: position,
	};
}

const PLACEHOLDER = 'assets/images/product.png';

/**
 * An add-on group keeps exactly one base value: the value its Base value list names, marked on the product's own
 * copy of that value, and on no other. A base value that is no longer among the group's values is forgotten; a
 * group with none chosen starts on the value its attribute marks as the "none" value, when it offers one. A group
 * of any other role shows no Base value list, so it only forgets a starting value it no longer offers.
 */
export function withBase(group: ProductOptionGroup): ProductOptionGroup {
	const chosen = group.terms.find((term) => term.code === group.defaultTermCode);
	if (group.semanticRole !== 'named_add_on') return chosen ? group : { ...group, defaultTermCode: null };
	const base = (chosen ?? group.terms.find((term) => term.isBase))?.code ?? null;
	return {
		...group,
		defaultTermCode: base,
		terms: group.terms.map((term) =>
			term.isBase === (term.code === base) ? term : { ...term, isBase: term.code === base },
		),
	};
}

/** Add-on groups of a product that have no base value yet: the save waits for each of them. */
export const groupsWithoutBase = (groups: readonly ProductOptionGroup[]): ProductOptionGroup[] =>
	groups.filter((group) => group.semanticRole === 'named_add_on' && !group.defaultTermCode);

/**
 * The product's option groups. The role decides behaviour, the style only the look. A value is one
 * thing with a name in each language, so a pick here holds in every language; the picker offers
 * only values named in the language on screen, and flags a picked one that has no name there.
 */
@Component({
	selector: 'app-option-groups',
	templateUrl: './option-groups.html',
	// The Images tab's tile and badge, reused as they are for the swatch pictures.
	styleUrls: ['../product-images/product-images.scss'],
	imports: [FormsModule, TranslocoModule, NgbAccordionModule, Select2, FormFields, LookPreview],
})
export class OptionGroups {
	readonly groups = model.required<ProductOptionGroup[]>();
	readonly definitions = input.required<readonly AttributeDefinition[]>();
	readonly locale = input.required<string>();
	readonly templates = input<readonly AddonTemplateRow[]>([]);
	/** Attributes whose variant rows are already saved. */
	readonly savedAxes = input<readonly string[]>([]);
	/** A select keeps what was clicked, so a refused role change draws it again from the data. */
	readonly redrawing = signal(false);
	private transloco = inject(TranslocoService);
	/** One measurement template per product, asked for by any option that measures. */
	readonly templateCode = model<string | null>(null);
	/** The product's photos in Images-tab order: the tiles a swatch picture is chosen from. */
	readonly photos = input<readonly string[]>([]);
	/** Preview address of each image, shared with the Images tab. */
	readonly tiles = model<ReadonlyMap<string, string>>(new Map());
	/** The version the product shows of each of its photos (Images tab); a swatch made from one draws that version. */
	readonly versions = input<Readonly<Record<string, string>>>({});

	private readonly swatches = inject(SwatchPictures);

	/**
	 * Each group's live preview (brief A5): this product's own values, prices and swatch pictures, each the very square
	 * the shop draws (the value's own version, else the product's version of that photo); none draws grey. Without the
	 * Media Library permission the photo's versions cannot be read, so the preview crops the photo's thumbnail to its
	 * middle square: exactly the shop's square for an "as is" version, the centre rather than the focus for a Crop one.
	 */
	readonly previews = computed<LookPreviewValue[][]>(() =>
		this.groups().map((group) =>
			group.terms.map((term) => ({
				label: this.termLabel(term),
				subLabel: term.subLabel?.[this.locale()] || term.subLabel?.['en'] || null,
				hex: term.hex ?? null,
				moreHex: term.moreHex,
				picture: term.swatchAssetId
					? (this.swatches.url(
							term.swatchAssetId,
							term.swatchVersionId ?? this.versions()[term.swatchAssetId],
						) ??
						this.tiles().get(term.swatchAssetId) ??
						null)
					: null,
				price: term.priceDeltaINR ?? null,
			})),
		),
	);

	private media = inject(MediaGateway);
	private readonly modals = inject(NgbModal);
	/** The value the media library is choosing a picture for. */
	private target: { index: number; code: string } | null = null;
	private requested = new Set<string>();

	constructor() {
		effect(() =>
			this.swatches.need(
				this.groups().flatMap((group) => group.terms.flatMap((term) => term.swatchAssetId ?? [])),
			),
		);
		// A value brings its default picture from Settings › Attributes; fetch any preview not yet known.
		effect(() => {
			const known = this.tiles();
			const chosen = this.groups().flatMap((group) => group.terms.flatMap((term) => term.swatchAssetId ?? []));
			const missing = [...new Set(chosen)].filter((id) => !known.has(id) && !this.requested.has(id));
			for (const id of missing) {
				this.requested.add(id);
				this.media.get(id).subscribe({
					next: (row) => this.tiles.update((tiles) => new Map([...tiles, [id, row.original_url]])),
					error: () => undefined,
				});
			}
		});
	}

	readonly templateOptions = computed(() =>
		this.templates().map((row) => ({ value: row.code, label: labelIn(row.label, this.locale()) || row.code })),
	);

	private readonly translations = toSignal(this.transloco.selectTranslation());
	readonly roleOptions = computed(() => {
		this.translations();
		return ROLES.map((value) => ({ value, label: this.transloco.translate(`role_name_${value}`) }));
	});
	/** Every look the shop draws, the same list as Admin › Attributes (the picture tiles and the four looks from the renders included). */
	readonly styleOptions = OPTION_LOOKS.map((value) => ({ value, label: value }));
	/** Picture looks take a swatch picture per value. */
	readonly usesPicture = usesPicture;
	readonly attributeOptions = computed(() =>
		this.definitions()
			.filter((row) => !this.groups().some((group) => group.attributeCode === row.code))
			.map((row) => ({ value: row.code, label: labelIn(row.label, this.locale()) || row.code })),
	);

	title(group: ProductOptionGroup): string {
		return labelIn(group.label, this.locale()) || group.attributeCode;
	}

	/**
	 * Each group's values that can be picked in this language, with every value the product has already. One hidden in
	 * Settings › Attributes, taken off that list, or without a name in this language keeps its chip, which says so, until
	 * a person takes it out: a value that leaves the group unseen would take its price and picture with it and switch
	 * its variants off, stock and all.
	 */
	readonly valueOptions = computed(() => {
		this.translations();
		return this.groups().map((group) => {
			const terms = this.definitions().find((row) => row.code === group.attributeCode)?.terms;
			const offered = (terms ?? [])
				.filter((term) => !term.hidden && labelIn(term.label, this.locale()))
				.map((term) => ({ value: term.code, label: labelIn(term.label, this.locale()) }));
			const shown = new Set(offered.map((row) => row.value));
			const kept = group.terms
				.filter((term) => !shown.has(term.code))
				.map((term) => {
					const name = labelIn(term.label, this.locale()) || labelIn(term.label, 'en') || term.code;
					const listed = terms?.find((row) => row.code === term.code);
					// No list of values yet (or none any more) says nothing about this one.
					const word = listed?.hidden
						? 'pb_change_hidden'
						: terms && !listed
							? 'option_value_off_list'
							: null;
					return { value: term.code, label: word ? this.transloco.translate(word, { name }) : name };
				});
			return [...kept, ...offered];
		});
	});

	picked(group: ProductOptionGroup): string[] {
		return group.terms.map((term) => term.code);
	}

	/** Values already picked that have no name in this language. */
	unnamed(group: ProductOptionGroup): ProductOptionTerm[] {
		return group.terms.filter((term) => !labelIn(term.label, this.locale()));
	}

	baseOptions(group: ProductOptionGroup) {
		return group.terms.map((term) => ({
			value: term.code,
			label: labelIn(term.label, this.locale()) || term.code,
		}));
	}

	add(event: Select2UpdateEvent): void {
		const definition = this.definitions().find((row) => row.code === event.value);
		if (!definition) return;
		const role =
			definition.defaultRole === 'descriptive' || definition.defaultRole === 'search'
				? 'filter_only'
				: definition.defaultRole;
		const group = {
			attributeCode: definition.code,
			label: definition.label,
			semanticRole: role,
			displayStyle: definition.defaultDisplayStyle,
			requiredSelection: false,
			defaultTermCode: null,
			terms: definition.terms.slice(0, 1).map(termFrom),
		} as ProductOptionGroup;
		this.groups.update((rows) => [...rows, withBase(group)]);
	}

	remove(index: number): void {
		this.groups.update((rows) => rows.filter((_, position) => position !== index));
	}

	/** Every change to a group goes through here, so an add-on group's base value always follows its Base value list. */
	update(index: number, change: Partial<ProductOptionGroup>): void {
		this.groups.update((rows) =>
			rows.map((row, position) => (position === index ? withBase({ ...row, ...change }) : row)),
		);
	}

	pick(index: number, group: ProductOptionGroup, event: Pick<Select2UpdateEvent, 'value'>): void {
		const listed = this.valueOptions()
			.slice(index, index + 1)
			.flatMap((rows) => rows.map((row) => row.value));
		const codes = picksAfter(this.picked(group), listed, event.value);
		const definition = this.definitions().find((row) => row.code === group.attributeCode);
		const terms = codes.flatMap((code, position) => {
			const held = group.terms.find((term) => term.code === code);
			if (held) return [held];
			const known = definition?.terms.find((term) => term.code === code);
			return known ? [termFrom(known, position)] : [];
		});
		this.update(index, { terms });
	}

	/** Leaving the axis role retires saved variant rows, so that needs a yes first. */
	setRole(index: number, group: ProductOptionGroup, semanticRole: ProductOptionGroup['semanticRole']) {
		const losesRows = group.semanticRole === 'variation_axis' && semanticRole !== 'variation_axis';
		if (losesRows && this.savedAxes().includes(group.attributeCode)) {
			if (!window.confirm(this.transloco.translate('role_change_confirm'))) {
				this.redrawing.set(true);
				setTimeout(() => this.redrawing.set(false));
				return;
			}
		}
		this.update(index, { semanticRole });
	}

	setMeasures(index: number, group: ProductOptionGroup, code: string, requiresMeasurements: boolean) {
		const terms = group.terms.map((term) => (term.code === code ? { ...term, requiresMeasurements } : term));
		this.update(index, { terms });
	}

	setOverride(index: number, group: ProductOptionGroup, code: string, value: string): void {
		const amount = value === '' ? undefined : Math.max(0, Math.round(Number(value)));
		const terms = group.terms.map((term) => {
			if (term.code !== code) return term;
			const rest = omit(term, 'priceDeltaINR');
			return amount === undefined ? rest : { ...rest, priceDeltaINR: amount };
		});
		this.update(index, { terms });
	}

	termLabel(term: ProductOptionTerm): string {
		return labelIn(term.label, this.locale()) || term.code;
	}

	/** The product's photos, then a library picture already chosen that is not one of them. */
	swatchTiles(term: ProductOptionTerm): { id: string; url: string }[] {
		const ids = [...this.photos()];
		if (term.swatchAssetId && !ids.includes(term.swatchAssetId)) ids.push(term.swatchAssetId);
		return ids.map((id) => ({ id, url: this.tiles().get(id) ?? PLACEHOLDER }));
	}

	/**
	 * Tapping a photo makes it the value's swatch; tapping the chosen one again clears it. One of the product's own
	 * photos stores no version of its own: the shop draws the version the product's gallery stores.
	 */
	chooseSwatch(index: number, group: ProductOptionGroup, code: string, assetId: string): void {
		const terms = group.terms.map((term) => {
			if (term.code !== code) return term;
			const rest = omit(term, 'swatchAssetId', 'swatchVersionId');
			return term.swatchAssetId === assetId ? rest : { ...rest, swatchAssetId: assetId };
		});
		this.update(index, { terms });
	}

	/**
	 * Cut (brief P11): a square of the value's chosen picture, made a picture of its own; or the whole photo again. A cut
	 * keeps its own version (Swatch cut 1:1); the whole photo draws the version the product's gallery stores.
	 */
	async openCut(index: number, group: ProductOptionGroup, term: ProductOptionTerm): Promise<void> {
		const chosen = term.swatchAssetId;
		if (!chosen) return;
		const popup = this.modals.open(SwatchCut, {
			size: 'xl',
			centered: true,
			scrollable: true,
			ariaLabelledBy: 'swatch_cut_title',
			windowClass: 'theme-modal',
		});
		void (popup.componentInstance as SwatchCut).start({
			pictureId: chosen,
			valueName: this.termLabel(term),
			price: term.priceDeltaINR ?? null,
		});
		const result = (await popup.result.catch(() => null)) as SwatchCutResult | null;
		if (!result) return;
		const id = result.kind === 'cut' ? result.id : result.photoId;
		// Until the cut's own files are made, its tile shows the picture it was cut from.
		const shown = this.tiles().get(chosen);
		if (shown && !this.tiles().has(id)) this.tiles.update((tiles) => new Map([...tiles, [id, shown]]));
		const terms = group.terms.map((row) => {
			if (row.code !== term.code) return row;
			const rest = omit(row, 'swatchVersionId');
			return {
				...rest,
				swatchAssetId: id,
				...(result.kind === 'cut' ? { swatchVersionId: result.versionId } : {}),
			};
		});
		this.update(index, { terms });
	}

	/** The Media picker (media step 4d): any photo, one at a time. */
	async openLibrary(index: number, code: string): Promise<void> {
		this.target = { index, code };
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'fm_pick_title_swatch',
			accept: 'image',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		const row = picked?.[0];
		if (row)
			this.fromLibrary({ id: row.assetId, original_url: row.thumbnailUrl ?? '' } as IAttachment, row.versionId);
	}

	/**
	 * A picture from the library: any image, such as a fabric close-up, or one just uploaded. It keeps the version
	 * chosen in the picker, so the swatch never silently changes version.
	 */
	fromLibrary(picked: IAttachment | IAttachment[], versionId: string | null = null): void {
		const row = Array.isArray(picked) ? picked[0] : picked;
		const target = this.target;
		const group = target ? this.groups()[target.index] : undefined;
		if (!row || !target || !group) return;
		const id = String(row.id);
		this.tiles.update((tiles) => new Map([...tiles, [id, row.original_url]]));
		const terms = group.terms.map((term) => {
			if (term.code !== target.code) return term;
			const rest = omit(term, 'swatchVersionId');
			return { ...rest, swatchAssetId: id, ...(versionId ? { swatchVersionId: versionId } : {}) };
		});
		this.update(target.index, { terms });
	}
}
