import { Component, DOCUMENT, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { map, of, Subject, switchMap, takeUntil } from 'rxjs';

import { ActiveLanguages } from '@core/i18n/active-languages';
import {
	focusField,
	gapsByLocale,
	type LanguageGap,
	LocalizedFields,
	SOURCE_LOCALE,
} from '@core/i18n/localized-fields';
import { PickNames } from '@core/picks/pick-names';
import { FaqScope, IFaq } from '@data-access/interfaces/faq.interface';
import { injectCategoriesQuery } from '@data-access/queries/category.queries';
import { FaqService } from '@data-access/services/faq.service';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';
import { PickBox } from '@shared/ui/pick-box/pick-box';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

const idList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);

@Component({
	selector: 'app-form-faq',
	templateUrl: './form-faq.html',
	styleUrls: ['./form-faq.scss'],
	imports: [
		Select2,
		ReactiveFormsModule,
		FormFields,
		Button,
		TranslocoModule,
		LanguageSwitch,
		AdvancedDropdown,
		PickBox,
		RecordMissing,
	],
	providers: [PickNames],
})
export class FormFaq {
	private page = inject<Document>(DOCUMENT);
	private faqService = inject(FaqService);
	private router = inject(Router);
	private route = inject(ActivatedRoute);
	private formBuilder = inject(FormBuilder);

	readonly type = input<string>(undefined);

	readonly scopes = [
		{ value: 'global', label: 'global' },
		{ value: 'category', label: 'category' },
		{ value: 'product', label: 'product' },
		{ value: 'mixed', label: 'mixed' },
	];

	public form: FormGroup;
	/** The question being edited; none on the page that adds one. */
	public faq: IFaq | undefined;
	/** The question this page was opened for is still on its way, or could not be read: nothing can be saved over it. */
	readonly waiting = signal(false);
	/** Nobody has the question this page was opened for: the page says so in place of the form. */
	readonly missing = signal(false);
	readonly fields: LocalizedFields;
	readonly locales = inject(ActiveLanguages).list();
	readonly gaps = signal<Record<string, LanguageGap[]>>({});

	private destroy$ = new Subject<void>();

	/** The product form's category tree picker and product search, instead of typed ids. */
	private readonly categoriesQuery = injectCategoriesQuery(() => ({ type: 'product', status: 1 }));
	readonly categoryOptions = computed(() => this.categoriesQuery.data()?.data ?? []);
	readonly selectedCategories = signal<string[]>([]);
	selectCategories(ids: string[]) {
		if (!Array.isArray(ids)) return;
		this.selectedCategories.set(ids);
		this.form.controls['categoryIds'].setValue(ids);
	}

	constructor() {
		this.form = this.formBuilder.group({
			title: new FormControl(''),
			description: new FormControl(''),
			status: new FormControl(true),
			scope: new FormControl('global'),
			categoryIds: new FormControl<string[]>([]),
			productIds: new FormControl<string[]>([]),
		});
		this.fields = new LocalizedFields(this.form, ['title', 'description']);
	}

	get onSourceLanguage(): boolean {
		return this.fields.locale() === SOURCE_LOCALE;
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
		this.gaps.set(gapsByLocale(this.locales, (locale) => this.fields.gaps(locale)));
	}

	ngOnInit() {
		this.route.params
			.pipe(
				switchMap((params) => {
					this.waiting.set(!!params['id']);
					this.missing.set(false);
					if (!params['id']) return of();
					return this.faqService
						.getFaqs()
						.pipe(map((res) => res.data.find((faq) => faq.id === params['id']) ?? null));
				}),
				takeUntil(this.destroy$),
			)
			.subscribe((faq) => {
				if (!faq) return this.missing.set(true);
				this.faq = faq;
				this.form.patchValue({
					status: faq.status,
					scope: faq.scope ?? 'global',
					categoryIds: faq.categoryIds ?? [],
					productIds: faq.productIds ?? [],
				});
				this.selectedCategories.set(faq.categoryIds ?? []);
				this.waiting.set(false);
				this.fields.load({
					title: { en: faq.title, bn: faq.titleBn ?? '' },
					description: { en: faq.description, bn: faq.descriptionBn ?? '' },
				});
				this.refreshMissing();
			});
		this.refreshMissing();
	}

	submit() {
		if (this.waiting()) return;
		this.form.markAllAsTouched();
		const title = this.fields.text('title');
		const description = this.fields.text('description');
		if (!title['en']?.trim() || !description['en']?.trim()) {
			this.switchLanguage(SOURCE_LOCALE);
			if (!title['en']?.trim()) this.form.controls['title'].setErrors({ required: true });
			if (!description['en']?.trim()) this.form.controls['description'].setErrors({ required: true });
			return;
		}
		const raw = this.form.getRawValue() as {
			status: boolean;
			scope: FaqScope;
			categoryIds: unknown;
			productIds: unknown;
		};
		this.faqService
			.save({
				...raw,
				title: title['en'],
				description: description['en'],
				titleBn: title['bn'] ?? '',
				descriptionBn: description['bn'] ?? '',
				categoryIds: idList(raw.categoryIds),
				productIds: idList(raw.productIds),
				id: this.faq?.id,
			})
			.pipe(takeUntil(this.destroy$))
			.subscribe(() => void this.router.navigateByUrl('/faq'));
	}
}
