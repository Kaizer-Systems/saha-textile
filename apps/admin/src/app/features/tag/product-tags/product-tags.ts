import { Component, TemplateRef, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { apiIssueParams, apiIssues, escapeHtml, nameLines } from '@core/purchasing/purchasing-format';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { PRODUCT_TAGS_KEY, injectProductTagListQuery } from '@data-access/queries/product-tag.queries';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductTagService } from '@data-access/services/product-tag.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { PluralPipe, translateCount } from '@shared/pipes/language.pipes';
import { Table } from '@shared/ui/table/table';

import type { AdminProductTagRow, ProductTagUse } from '@saha-textile/contracts';

export interface ProductTagTableRow {
	id: string;
	/** The name cell: the name, and what the tag is for under it. */
	name: string;
	title: string;
	products: number;
	productsText: string;
	usedIn: string;
	uses: ProductTagUse[];
	createdAt: string | undefined;
}

/** A tag that was not deleted, and what still chooses its items by it. */
interface RefusedTag {
	tag: string;
	use: ProductTagUse;
}

/** Who may open each kind of thing that uses a tag. */
const OPEN_PERMISSION: Readonly<Record<ProductTagUse['kind'], string>> = {
	sale: 'event.edit',
	launch: 'event.edit',
	coupon: 'coupon.edit',
	page: 'theme_option.index',
};

/** What still uses the tag, from the API's refusal; null for any other failure. */
export function useFromRefusal(error: unknown): ProductTagUse | null {
	if (apiIssues(error)[0]?.code !== 'product_tag_in_use') return null;
	const { kind, useId, use, pageType } = apiIssueParams(error);
	return {
		kind: kind as ProductTagUse['kind'],
		id: String(useId),
		name: String(use),
		...(pageType ? { pageType: String(pageType) } : {}),
	};
}

/**
 * Products › Tags (owner, 2026-12-25; pictures 13a, 13i and 13j): staff's own names for groups of products, how many
 * products have each, and the sales, launches, coupons and pages that choose their items by it. A tag one of these still
 * uses is not deleted; the page says which, and opens it. Blog tags are a list of their own under Blog.
 */
@Component({
	selector: 'app-product-tags',
	templateUrl: './product-tags.html',
	imports: [HasPermissionDirective, PageWrapper, PluralPipe, RouterModule, Table, TranslocoModule],
})
export class ProductTags {
	private readonly router = inject(Router);
	private readonly tags = inject(ProductTagService);
	private readonly errors = inject(ErrorService);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly modals = inject(NgbModal);

	private readonly table = viewChild(Table);
	private readonly deletePopup = viewChild.required<TemplateRef<unknown>>('deletePopup');
	private readonly inUsePopup = viewChild.required<TemplateRef<unknown>>('inUsePopup');
	/** The words of the language in use: new each time its file has arrived, so the rows are written again in it. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: null });

	/** The tags the delete question is about. */
	readonly deleting = signal<ProductTagTableRow[]>([]);
	/** The tags that were not deleted. */
	readonly refused = signal<RefusedTag[]>([]);
	readonly openPermission = OPEN_PERMISSION;

	private readonly params = signal<Params>({});
	readonly query = injectProductTagListQuery(() => ({
		search: String(this.params()['search'] ?? '').trim() || undefined,
		sort: this.params()['field'] === 'createdAt' ? 'createdAt' : 'name',
		direction: this.params()['sort'] === 'desc' ? 'desc' : 'asc',
		page: Number(this.params()['page']) || 1,
		pageSize: Number(this.params()['paginate']) || 30,
	}));

	readonly tableConfig = signal<ITableConfig<ProductTagTableRow>>({
		columns: [
			{ title: 'No.', dataField: 'no', holds: 'count', type: 'no' },
			{ title: 'name', dataField: 'name', holds: 'name', html: true, sortable: true, sort_direction: 'desc' },
			{ title: 'products', dataField: 'productsText', holds: 'count', action: 'products' },
			{ title: 'tag_used_in', dataField: 'usedIn', holds: 'text', html: true },
			{
				title: 'created_at',
				dataField: 'createdAt',
				holds: 'date',
				type: 'date',
				date_format: 'd MMM yyyy',
				sortable: true,
				sort_direction: 'desc',
			},
		],
		// The delete asks in a question of its own (`remove`): how many products the tag comes off.
		rowActions: [
			{ label: 'edit', actionToPerform: 'edit', icon: 'ri-pencil-line', permission: 'tag.edit' },
			{ label: 'delete', actionToPerform: 'remove', icon: 'ri-delete-bin-line', permission: 'tag.destroy' },
		],
		bulkActions: [
			{
				label: 'delete',
				actionToPerform: 'bulk_remove',
				icon: 'ri-delete-bin-line',
				permission: 'tag.destroy',
				direct: true,
			},
		],
		pickView: (row) => ({ title: row.title, detail: row.productsText }),
		bulkDelete: false,
		data: [],
		total: 0,
	});

	constructor() {
		effect(() => {
			const page = this.query.data();
			this.words();
			this.tableConfig.update((config) => ({
				...config,
				data: (page?.items ?? []).map((tag) => this.row(tag)),
				total: page?.total ?? 0,
			}));
		});
	}

	private row(tag: AdminProductTagRow): ProductTagTableRow {
		const uses = tag.usedIn.map((use) =>
			escapeHtml(`${this.transloco.translate(`tag_use_${use.kind}`)}: ${this.useName(use)}`),
		);
		return {
			id: tag.id,
			name: `${nameLines(tag.name)}${
				tag.description ? `<small class="text-muted d-block">${escapeHtml(tag.description)}</small>` : ''
			}`,
			title: tag.name,
			products: tag.products,
			productsText: translateCount(this.transloco, 'tag_products', tag.products),
			usedIn: uses.join('<br>') || '—',
			uses: tag.usedIn,
			createdAt: tag.createdAt,
		};
	}

	/** What uses the tag by name: a layout with the page it arranges in front, as the builder's top bar shows it. */
	useName(use: ProductTagUse): string {
		return use.pageType ? `${this.transloco.translate(`pb_page_${use.pageType}`)} › ${use.name}` : use.name;
	}

	onTableChange(data?: Params): void {
		this.params.set({ ...data });
	}

	onAction(action: ITableClickedAction): void {
		const row = action.data as ProductTagTableRow;
		if (action.actionToPerform === 'edit') this.edit(row);
		else if (action.actionToPerform === 'products')
			void this.router.navigate(['/product'], { queryParams: { tag: row.id } });
		else if (action.actionToPerform === 'remove') void this.remove([row]);
		else if (action.actionToPerform === 'bulk_remove')
			void this.remove(this.table()?.pickedRows<ProductTagTableRow>(action.data as string[]) ?? []);
	}

	edit(row: ProductTagTableRow): void {
		void this.router.navigate(['/tag/edit', row.id]);
	}

	/** Asks, then deletes each tag; the ones something still uses stay, and the page says what uses them. */
	async remove(rows: ProductTagTableRow[]): Promise<void> {
		const free = rows.filter((row) => !row.uses.length);
		const refused: RefusedTag[] = rows.flatMap((row) =>
			row.uses.slice(0, 1).map((use) => ({ tag: row.title, use })),
		);
		const gone: ProductTagTableRow[] = [];
		if (free.length) {
			this.deleting.set(free);
			if (!(await this.answer(this.open(this.deletePopup(), 'tag_delete_title')))) return;
			for (const row of free) {
				try {
					await firstValueFrom(this.tags.remove(row.id));
					gone.push(row);
				} catch (error) {
					const use = useFromRefusal(error);
					if (use) refused.push({ tag: row.title, use });
					else this.notifier.showError(this.errors.getClientErrorMessage(error));
				}
			}
			this.table()?.dropPicks(gone.map((row) => row.id));
			void this.queryClient.invalidateQueries({ queryKey: [...PRODUCT_TAGS_KEY] });
			void this.queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
		}
		if (gone.length)
			this.notifier.showSuccess(
				this.transloco.translate('tag_was_deleted', { name: gone.map((row) => row.title).join(', ') }),
			);
		this.refused.set(refused);
		const [first] = refused;
		if (first && (await this.answer(this.open(this.inUsePopup(), 'tag_in_use_title')))) this.openUse(first.use);
	}

	private openUse(use: ProductTagUse): void {
		if (use.pageType) void this.router.navigate(['/page-builder', use.pageType, 'layouts', use.id]);
		else void this.router.navigate([use.kind === 'coupon' ? '/coupon/edit' : '/event/edit', use.id]);
	}

	private open(popup: TemplateRef<unknown>, title: string): NgbModalRef {
		return this.modals.open(popup, {
			ariaLabelledBy: title,
			centered: true,
			windowClass: 'theme-modal text-center',
		});
	}

	private answer(popup: NgbModalRef): Promise<boolean> {
		return popup.result.then(
			() => true,
			() => false,
		);
	}
}
