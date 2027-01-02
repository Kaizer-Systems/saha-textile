import { Component, computed, DOCUMENT, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, type Select2Data } from 'ng-select2-component';
import { map } from 'rxjs';

import { ActiveLanguages } from '@core/i18n/active-languages';
import {
	focusField,
	gapsByLocale,
	type LanguageGap,
	LocalizedFields,
	SOURCE_LOCALE,
} from '@core/i18n/localized-fields';
import { injectMissingLanguage, keepMissing } from '@core/i18n/missing-language';
import { AuthStore } from '@core/state/auth.store';
import { OpenedRecord } from '@core/state/opened-record';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { AddonTemplateRow, AddonTemplateService } from '@data-access/services/addon-template.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';
import { MissingLanguageNotice } from '@shared/ui/missing-language-notice/missing-language-notice';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { Table } from '@shared/ui/table/table';
import { omit } from '@shared/util/omit';

type Measure = AddonTemplateRow['fields'][number];
/** A template as its table shows it: its code stands as the row's id, its source-language label as the name. */
type AddonTemplateTableRow = AddonTemplateRow & { id: string; name: string };

const codeOf = (text: string): string =>
	text
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

const number = (text: string): number | null => (text.trim() === '' ? null : Number(text));

/** What saving a template asks on the server: `POST /admin/catalog/addon-templates` names both. */
const SAVE_NEEDS = ['product.edit', 'product.price'];

@Component({
	selector: 'app-addon-template',
	templateUrl: './addon-template.html',
	imports: [
		HasPermissionDirective,
		MissingLanguageNotice,
		PageWrapper,
		ReactiveFormsModule,
		TranslocoModule,
		FormFields,
		Table,
		Button,
		RouterLink,
		LanguageSwitch,
		Select2,
		ReadFailed,
		RecordMissing,
	],
})
export class AddonTemplate {
	/** A measurement's unit as a theme dropdown (brief "Dropdowns, alerts and screen polish", dd-p4b_012). */
	readonly unitOptions: Select2Data = [
		{ value: 'in', label: 'in' },
		{ value: 'cm', label: 'cm' },
	];
	private page = inject<Document>(DOCUMENT);
	private api = inject(AddonTemplateService);
	private fb = inject(FormBuilder);
	private router = inject(Router);
	private auth = inject(AuthStore);
	readonly saveNeeds = SAVE_NEEDS;
	/** Add and Edit are offered only to someone the server lets save. */
	readonly maySave = computed(() => SAVE_NEEDS.every((code) => this.auth.permissions().includes(code)));
	readonly formOnly = signal(this.router.url.includes('/create') || this.router.url.includes('/edit/'));

	/** The template a form was opened for. */
	readonly opened = new OpenedRecord();
	/** Its code, which a saved template keeps: under another code a save would add a second one. */
	readonly code = signal<string | null>(null);
	/** `updatedAt` of the template the form was filled from, which its save names. */
	private copy: string | null = null;
	readonly rows = signal<AddonTemplateRow[]>([]);
	readonly measures = signal<Measure[]>([]);
	readonly sizeGuide = signal<AddonTemplateRow['sizeGuide']>([]);

	readonly form = this.fb.nonNullable.group({
		code: ['', Validators.required],
		label: [''],
		priceINR: [0, Validators.required],
	});

	readonly locales = inject(ActiveLanguages).list();
	/** Opened from Settings › Languages: only add-on templates still missing one language's text. */
	readonly missing = injectMissingLanguage('addon_templates');

	readonly text = new LocalizedFields(this.form, ['label']);
	private readonly nameGaps = signal<Record<string, LanguageGap[]>>({});
	/** Name plus every field label, per language, for the Language switch. */
	readonly gaps = computed(() =>
		gapsByLocale(this.locales, (locale) => [
			...(this.nameGaps()[locale] ?? []).map((gap) => ({ ...gap, label: 'name' })),
			...this.measures().flatMap((row, index) =>
				row.label[locale]?.trim()
					? []
					: [
							{
								key: `field_${index}`,
								label: 'measurement_field',
								name: this.guide(row) || String(index + 1),
							},
						],
			),
		]),
	);

	readonly tableConfig = signal<ITableConfig<AddonTemplateTableRow>>({
		columns: [
			{ title: 'name', dataField: 'name', holds: 'name', sortable: true },
			{ title: 'code', dataField: 'code', holds: 'number', sortable: true },
			{ title: 'price', dataField: 'priceINR', holds: 'money' },
		],
		rowActions: [
			// Saving a template asks the server for both (it carries a price); removing one asks Edit products alone.
			{ label: 'edit', actionToPerform: 'edit', icon: 'ri-pencil-line', permission: SAVE_NEEDS },
			{ label: 'delete', actionToPerform: 'delete', icon: 'ri-delete-bin-line', permission: 'product.edit' },
		],
		data: [],
		total: 0,
	});

	constructor() {
		// The missing ids can arrive after the rows: draw the list again when they do.
		effect(() => {
			if (this.missing.ids()) this.show(untracked(this.rows));
		});
		this.reload();
	}

	get onSourceLanguage(): boolean {
		return this.text.locale() === SOURCE_LOCALE;
	}

	reload() {
		const encoded = this.router.url.split('/edit/')[1]?.split('?')[0];
		if (!encoded) {
			this.api.list().subscribe({
				next: (rows) => {
					this.rows.set(rows);
					this.show(rows);
				},
				error: () => this.show([]),
			});
			return;
		}
		const code = decodeURIComponent(encoded);
		this.code.set(code);
		this.opened
			.read(this.api.list().pipe(map((rows) => rows.find((item) => item.code === code))))
			.subscribe((row) => {
				this.copy = row.updatedAt ?? null;
				this.form.patchValue({ code: row.code, priceINR: row.priceINR });
				this.text.load({ label: row.label });
				this.measures.set(row.fields);
				this.sizeGuide.set(row.sizeGuide);
				this.refreshMissing();
			});
	}

	switchLanguage(locale: string) {
		this.text.switchTo(locale);
		this.refreshMissing();
	}

	openLanguageGap({ key, locale }: { key: string; locale: string }) {
		this.switchLanguage(locale);
		focusField(this.page, key);
	}

	refreshMissing() {
		this.nameGaps.set(gapsByLocale(this.locales, (locale) => this.text.gaps(locale)));
	}

	guide(row: Measure): string {
		return row.label[SOURCE_LOCALE] ?? '';
	}

	/** A new field has no code until it is saved, so the guide keys it the way saving will. */
	fieldCode(row: Measure): string {
		return row.code || codeOf(this.guide(row));
	}

	addGuideRow() {
		this.sizeGuide.update((rows) => [...rows, { size: '', values: {} }]);
	}

	removeGuideRow(index: number) {
		this.sizeGuide.update((rows) => rows.filter((_, position) => position !== index));
	}

	setGuideSize(index: number, size: string) {
		this.sizeGuide.update((rows) =>
			rows.map((row, position) => (position === index ? { ...row, size: size.trim() } : row)),
		);
	}

	setGuideValue(index: number, code: string, text: string) {
		const value = number(text);
		this.sizeGuide.update((rows) =>
			rows.map((row, position) => {
				if (position !== index) return row;
				const others = omit(row.values, code);
				return { ...row, values: value ? { ...others, [code]: value } : others };
			}),
		);
	}

	addField() {
		this.measures.update((rows) => [...rows, { code: '', label: {}, unit: 'in', min: null, max: null, step: 0.5 }]);
	}

	removeField(index: number) {
		this.measures.update((rows) => rows.filter((_, position) => position !== index));
	}

	setLabel(index: number, row: Measure, text: string) {
		this.change(index, { label: { ...row.label, [this.text.locale()]: text } });
	}

	setUnit(index: number, unit: string) {
		this.change(index, { unit: unit === 'cm' ? 'cm' : 'in' });
	}

	setLimit(index: number, key: 'min' | 'max' | 'step', text: string) {
		this.change(index, { [key]: number(text) });
	}

	private change(index: number, part: Partial<Measure>) {
		this.measures.update((rows) => rows.map((row, position) => (position === index ? { ...row, ...part } : row)));
	}

	onTableChange(params?: Params) {
		const term = String(params?.['search'] ?? '').toLowerCase();
		this.show(
			this.rows().filter((row) => `${row.label[SOURCE_LOCALE] ?? ''} ${row.code}`.toLowerCase().includes(term)),
		);
	}

	onAction(action: ITableClickedAction) {
		const row = action.data as AddonTemplateRow;
		if (action.actionToPerform === 'edit') this.edit(row);
		if (action.actionToPerform === 'delete') this.remove(row);
	}

	private get section(): string {
		return this.router.url.includes('/addon-template') ? '/addon-template' : '/measurement';
	}

	/** Opens a template's form, for someone who may save it; a row press does nothing for anyone else. */
	edit(row: AddonTemplateRow) {
		if (!this.maySave()) return;
		void this.router.navigate([this.section, 'edit', encodeURIComponent(row.code)]);
	}

	remove(row: AddonTemplateRow) {
		this.api.remove(row.code).subscribe({ next: () => this.reload() });
	}

	save() {
		if (this.opened.waiting()) return;
		const label = this.text.text('label');
		if (!label[SOURCE_LOCALE]?.trim()) {
			this.switchLanguage(SOURCE_LOCALE);
			this.form.controls.label.setErrors({ required: true });
			return;
		}
		if (this.form.invalid) return;
		const { code, priceINR } = this.form.getRawValue();
		const fields = this.measures()
			.filter((row) => row.label[SOURCE_LOCALE]?.trim())
			.map((row) => ({ ...row, code: this.fieldCode(row) }));
		const kept = new Set(fields.map((row) => row.code));
		const sizeGuide = this.sizeGuide()
			.filter((row) => row.size)
			.map(({ size, values }) => ({
				size,
				values: Object.fromEntries(Object.entries(values).filter(([key]) => kept.has(key))),
			}));
		this.api
			.save({ code, label, priceINR: Number(priceINR), fields, sizeGuide, expectedUpdatedAt: this.copy })
			.subscribe({ next: () => void this.router.navigate([this.section]) });
	}

	private show(all: AddonTemplateRow[]) {
		const rows = keepMissing(all, this.missing.ids(), (row) => row.code);
		const data = rows.map((row) => ({ ...row, id: row.code, name: row.label[SOURCE_LOCALE] ?? row.code }));
		this.tableConfig.update((config) => ({ ...config, data, total: rows.length }));
	}
}
