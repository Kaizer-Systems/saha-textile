import { Component, DOCUMENT, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, FormControl, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';

import { BLOG_GO_LIVE_WORDS, gapsFromError, goLiveToast } from '@core/catalog/go-live-report';
import { ActiveLanguages } from '@core/i18n/active-languages';
import {
	focusField,
	gapsByLocale,
	type LanguageGap,
	LocalizedFields,
	type LocalizedText,
	writtenIn,
} from '@core/i18n/localized-fields';
import { openedByQuery } from '@core/state/opened-record';
import { ITag } from '@data-access/interfaces/tag.interface';
import { injectTagQuery } from '@data-access/queries/tag.queries';
import { BlogService } from '@data-access/services/blog.service';
import { codedRefusalKey } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { MadeFrom } from '@shared/util/made-from';

import type { BlogTag } from '@saha-textile/contracts';

const LANGUAGE_FIELDS = ['name', 'description'];

/** An address from an English name. */
const slugFrom = (name: string): string =>
	name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

/** What the form shows for a tag. */
const onTheForm = (name: LocalizedText, description: LocalizedText, slug: string, live: boolean) => ({
	name: writtenIn(name),
	description: writtenIn(description),
	slug,
	live,
});

/** Add or change one blog tag. */
@Component({
	selector: 'app-form-tag',
	templateUrl: './form-tag.html',
	styleUrls: ['./form-tag.scss'],
	imports: [ReactiveFormsModule, FormFields, LanguageSwitch, Button, TranslocoModule, ReadFailed, RecordMissing],
})
export class FormTag {
	private router = inject(Router);
	private route = inject(ActivatedRoute);
	private formBuilder = inject(FormBuilder);
	private blogs = inject(BlogService);
	private queryClient = inject(QueryClient);
	private notifier = inject(NotificationService);
	private transloco = inject(TranslocoService);
	private page = inject<Document>(DOCUMENT);

	readonly type = input<string>(undefined);

	public form: FormGroup;
	public tag: ITag | null;

	readonly locales = inject(ActiveLanguages).list();
	readonly fields: LocalizedFields;
	readonly gaps = signal<Record<string, LanguageGap[]>>({});

	private readonly tagId = signal<number | string | undefined>(undefined);
	readonly tagQuery = injectTagQuery(() => this.tagId());
	readonly opened = openedByQuery(() => this.tagId() !== undefined, this.tagQuery);
	private readonly madeFrom = new MadeFrom<ReturnType<typeof onTheForm>>();

	constructor() {
		this.form = this.formBuilder.group({
			name: new FormControl('', [Validators.required]),
			description: new FormControl(),
			slug: new FormControl('', [Validators.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)]),
			status: new FormControl(true),
		});
		this.fields = new LocalizedFields(this.form, LANGUAGE_FIELDS, ['description']);

		// The form follows the saved tag while nothing was changed on it. After that what was typed stays.
		effect(() => {
			const tag = this.tagQuery.data();
			if (tag?.blog) untracked(() => this.fillFrom(tag, tag.blog as BlogTag));
		});
	}

	private fillFrom(tag: ITag, saved: BlogTag) {
		this.tag = tag;
		const live = saved.status === 'live';
		const values = onTheForm(saved.name, saved.description, saved.slug, live);
		if (!this.madeFrom.fillsWith(saved, values, this.shown())) return;
		this.form.patchValue({ slug: saved.slug, status: live });
		this.fields.load({ name: saved.name, description: saved.description });
		this.refreshMissing();
	}

	private shown() {
		const raw = this.form.getRawValue() as Record<string, unknown>;
		return onTheForm(
			this.fields.text('name'),
			this.fields.text('description'),
			String(raw['slug'] ?? '').trim(),
			!!raw['status'],
		);
	}

	ngOnInit() {
		this.route.params.subscribe((params) => {
			if (params['id']) this.tagId.set(String(params['id']));
		});
		this.refreshMissing();
	}

	switchLanguage(locale: string) {
		this.fields.switchTo(locale);
		this.refreshMissing();
	}

	openLanguageGap({ key, locale }: { key: string; locale: string }) {
		this.switchLanguage(locale);
		focusField(this.page, key);
	}

	private refreshMissing() {
		this.gaps.set(gapsByLocale(this.locales, (locale) => this.fields.gaps(locale)));
	}

	submit() {
		if (this.opened.waiting()) return;
		this.form.markAllAsTouched();
		const name = this.fields.text('name');
		if (!name['en']?.trim()) {
			this.switchLanguage('en');
			this.form.get('name')?.setErrors({ required: true });
			return;
		}
		if (this.form.controls['slug'].invalid) return;
		const raw = this.form.getRawValue() as Record<string, unknown>;
		const slug = typeof raw['slug'] === 'string' && raw['slug'].trim() ? raw['slug'].trim() : slugFrom(name['en']);
		const body = {
			name,
			description: this.fields.text('description'),
			slug,
			status: raw['status'] ? ('live' as const) : ('draft' as const),
			expectedUpdatedAt: this.madeFrom.expectedUpdatedAt,
		};
		const id = this.tag?.blog?.id ?? null;
		this.blogs.saveTerm('tags', id, body).subscribe({
			next: () => {
				void this.queryClient.invalidateQueries({ queryKey: ['tags'] });
				void this.queryClient.invalidateQueries({ queryKey: ['tag'] });
				this.notifier.showSuccess(this.transloco.translate('saved'));
				void this.router.navigateByUrl('/blog/tag');
			},
			error: (error: unknown) => {
				const gaps = gapsFromError(error);
				if (!gaps.length) {
					// The notice of the failed call says a reason that has words.
					if (!codedRefusalKey(error)) this.notifier.showError(this.transloco.translate('blog_rejected'));
					return;
				}
				goLiveToast(
					{ live: false, gaps },
					this.notifier,
					(key) => this.transloco.translate(key),
					BLOG_GO_LIVE_WORDS,
				);
				const locale = gaps.find((gap) => gap.locale)?.locale;
				if (locale) this.switchLanguage(locale);
			},
		});
	}
}
