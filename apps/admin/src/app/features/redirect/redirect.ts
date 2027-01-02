import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';

import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { codedRefusalKey } from '@data-access/services/error.service';
import { RedirectRow, RedirectService } from '@data-access/services/redirect.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { translatedOptions } from '@shared/ui/select/translated-options';
import { Table } from '@shared/ui/table/table';
import { adminBreadcrumb } from '@shared/util/admin-breadcrumb';

import type { SeoRedirectReason } from '@saha-textile/contracts';

const AUTOMATIC_REASONS = new Set(['slug_change', 'product_archived', 'category_move', 'category_archived']);

/** What wrote a redirect, each with the key of its word: the filter's choices and the list's Reason column. */
export const REDIRECT_REASONS: readonly { value: SeoRedirectReason; key: string }[] = [
	{ value: 'slug_change', key: 'rename' },
	{ value: 'product_archived', key: 'discontinue' },
	{ value: 'category_move', key: 'redirect_category_moved' },
	{ value: 'category_archived', key: 'redirect_category_archived' },
	{ value: 'legacy_woo', key: 'legacy' },
	{ value: 'manual', key: 'manual' },
];

/** What a redirect was written for: the kinds of record the API names. */
const ENTITY_WORDS: Readonly<Record<string, string>> = { product: 'product', category: 'category', blog_post: 'blog' };

/** A row as the list shows it, its reason and its kind of record in the reader's words. */
type ShownRedirect = RedirectRow & { reasonText: string; entityText: string };

@Component({
	selector: 'app-redirect',
	templateUrl: './redirect.html',
	imports: [PageWrapper, ReactiveFormsModule, TranslocoModule, FormFields, Table, Button, Select2, RouterLink],
})
export class Redirect {
	private api = inject(RedirectService);
	private fb = inject(FormBuilder);
	private router = inject(Router);
	private route = inject(ActivatedRoute);
	private transloco = inject(TranslocoService);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly formOnly = signal(this.router.url.includes('/create') || this.router.url.includes('/edit/'));
	readonly crumbs = adminBreadcrumb(['catalog', this.formOnly() ? 'form' : 'redirects']);

	readonly rows = signal<RedirectRow[]>([]);
	readonly error = signal<string | null>(null);
	readonly statuses = [
		{ value: '301', label: '301' },
		{ value: '302', label: '302' },
		{ value: '410', label: '410' },
	];

	readonly reasons = translatedOptions(() => [{ value: '', key: 'all' }, ...REDIRECT_REASONS]);
	readonly reasonFilter = signal('');
	private search = '';
	/** The row the form was filled from, as it read then. */
	private made: RedirectRow | null = null;

	readonly form = this.fb.nonNullable.group({
		sourcePath: ['', Validators.required],
		statusCode: ['301', Validators.required],
		targetPath: [''],
		reason: ['manual', Validators.required],
	});

	/** The rows left by the search and the filter. */
	private readonly found = signal<RedirectRow[]>([]);
	readonly tableConfig = computed<ITableConfig<ShownRedirect>>(() => ({
		columns: [
			{ title: 'path', dataField: 'sourcePath', holds: 'text', sortable: true },
			{ title: 'status', dataField: 'statusCode', holds: 'pill' },
			{ title: 'target', dataField: 'targetPath', holds: 'text' },
			{ title: 'reason', dataField: 'reasonText', holds: 'text' },
			{ title: 'entity', dataField: 'entityText', holds: 'label' },
			{ title: 'updated', dataField: 'updatedAt', holds: 'date', type: 'date' },
		],
		rowActions: [
			{ label: 'edit', actionToPerform: 'edit', icon: 'ri-pencil-line', permission: 'product.edit' },
			{ label: 'delete', actionToPerform: 'delete', icon: 'ri-delete-bin-line', permission: 'product.edit' },
		],
		data: this.inWords(this.found()),
		total: this.found().length,
	}));

	constructor() {
		this.reload();
		// The Release Console's Search engines screen opens `create?source=/missing/path` for a
		// "page not found" path, so the form starts with that path filled in.
		const source = this.route.snapshot.queryParamMap.get('source');
		if (source?.startsWith('/') && this.route.snapshot.url[0]?.path === 'create')
			this.form.patchValue({ sourcePath: source.slice(0, 500) });
	}

	reload() {
		this.api.list().subscribe({
			next: (rows) => {
				this.rows.set(rows);
				this.found.set(rows);
				const encoded = this.router.url.split('/edit/')[1]?.split('?')[0];
				if (!encoded) return;
				const row = rows.find((item) => item.sourcePath === decodeURIComponent(encoded));
				if (!row) return;
				this.made = row;
				// A row the system wrote keeps its path; only where it leads can change.
				if (AUTOMATIC_REASONS.has(row.reason)) this.form.controls.sourcePath.disable();
				this.form.patchValue({
					sourcePath: row.sourcePath,
					statusCode: String(row.statusCode),
					targetPath: row.targetPath ?? '',
					reason: row.reason,
				});
			},
			error: () => this.found.set([]),
		});
	}

	onTableChange(params?: Params) {
		this.search = String(params?.['search'] ?? '').toLowerCase();
		this.applyFilters();
	}

	setReason(reason: string) {
		this.reasonFilter.set(reason);
		this.applyFilters();
	}

	private applyFilters() {
		const reason = this.reasonFilter();
		this.found.set(
			this.inWords(this.rows()).filter(
				(row) =>
					(!reason || row.reason === reason) &&
					`${row.sourcePath} ${row.targetPath ?? ''} ${row.reasonText}`.toLowerCase().includes(this.search),
			),
		);
	}

	onAction(action: ITableClickedAction) {
		const row = action.data as RedirectRow;
		if (action.actionToPerform === 'edit') this.edit(row);
		if (action.actionToPerform === 'delete') this.remove(row);
	}

	edit(row: RedirectRow) {
		void this.router.navigate(['/redirect/edit', encodeURIComponent(row.sourcePath)]);
	}

	remove(row: RedirectRow) {
		this.api.remove(row.sourcePath).subscribe({ next: () => this.reload() });
	}

	save() {
		if (this.form.invalid) return;
		const value = this.form.getRawValue();
		this.api
			.save({
				sourcePath: value.sourcePath,
				statusCode: Number(value.statusCode) === 410 ? 410 : Number(value.statusCode) === 302 ? 302 : 301,
				targetPath: Number(value.statusCode) === 410 ? undefined : value.targetPath,
				reason: value.reason,
				// Under another old address it is a new row.
				expectedUpdatedAt: (this.made?.sourcePath === value.sourcePath && this.made.updatedAt) || null,
			})
			.subscribe({
				next: () => {
					this.error.set(null);
					void this.router.navigate(['/redirect']);
				},
				error: (error: unknown) => this.error.set(codedRefusalKey(error) ?? 'redirect_rejected'),
			});
	}

	/** The rows with their codes in words; read again when the language changes. */
	private inWords(rows: RedirectRow[]): ShownRedirect[] {
		const lang = this.lang();
		const word = (key: string) => this.transloco.translate(key, {}, lang);
		return rows.map((row) => ({
			...row,
			reasonText: word(REDIRECT_REASONS.find(({ value }) => value === row.reason)?.key ?? row.reason),
			entityText: row.entityType ? word(ENTITY_WORDS[row.entityType] ?? row.entityType) : '',
		}));
	}
}
