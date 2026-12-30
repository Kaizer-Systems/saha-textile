import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { catchError, firstValueFrom, of } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { injectAdminUsersQuery } from '@data-access/queries/admin-users.queries';
import { CategoryService } from '@data-access/services/category.service';
import { categoryPaths } from '@features/purchasing/purchase-entry/draft-product-popup';
import { LineSearch } from '@features/purchasing/shared/line-search';

import { injectStockPlaces } from './stock-places';

import type { AdminCategoryRow, PurchaseItemOption, StockCount, StockCountScope } from '@saha-textile/contracts';

/** Whether the scope names something to count (some categories, some SKUs). */
export function scopeReady(scope: StockCountScope): boolean {
	if (scope.kind === 'categories') return scope.categoryIds.length > 0;
	if (scope.kind === 'skus') return scope.variantIds.length > 0;
	return true;
}

/**
 * Start a stock count (c02): the whole shop, some categories, a list of SKUs, or items that
 * differed last time. Blind by default, so counters count what is there. The shop keeps selling;
 * sales during the count are added back.
 */
@Component({
	selector: 'app-count-start',
	templateUrl: './count-start.html',
	imports: [FormsModule, LineSearch, Select2, TranslocoModule],
})
export class CountStart {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(StockGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly categories = inject(CategoryService);

	readonly kind = signal<StockCountScope['kind']>('all');
	readonly categoryIds = signal<string[]>([]);
	readonly items = signal<PurchaseItemOption[]>([]);
	readonly blind = signal(true);
	/**
	 * SC1: where the count is taken ('' for every location). A count corrects stock where it is taken, so it is taken at
	 * one of the reader's own locations (brief "Locations, refunds and money from abroad" §2–3, approved 2026-12-07),
	 * read without Settings rights (a Location manager has none); every location only for someone who works at each.
	 */
	readonly places = injectStockPlaces();
	readonly warehouses = this.places.mine;
	/** All Stock's location, when the count starts from there (§2). */
	readonly preset = signal<string | null>(null);
	private readonly picked = signal<string | null>(null);
	readonly locationId = computed(() => this.picked() ?? this.defaultWhere());
	/** All Stock's location, else every location for someone who works at each, else the header's or their first. */
	private readonly defaultWhere = computed(() => {
		const mine = this.places.mine();
		const has = (id: string | null) => !!id && mine.some((place) => place.id === id);
		const preset = this.preset();
		if (has(preset)) return preset as string;
		if (this.places.everywhere()) return '';
		const start = this.places.start();
		return has(start) ? start : (mine[0]?.id ?? '');
	});
	readonly counterIds = signal<string[]>([]);
	readonly label = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	private readonly rows = toSignal(
		this.categories.getCategoryRows().pipe(catchError(() => of([] as AdminCategoryRow[]))),
		{
			initialValue: [] as AdminCategoryRow[],
		},
	);
	readonly categoryOptions = computed<Select2Data>(() =>
		categoryPaths(this.rows(), this.transloco.getActiveLang()).map((option) => ({
			value: option.id,
			label: option.label,
		})),
	);
	private readonly canListStaff = computed(() => this.auth.permissions().includes('admin_user.index'));
	private readonly staff = injectAdminUsersQuery(() => ({ every: true }));
	readonly staffOptions = computed<Select2Data>(() => {
		if (!this.canListStaff()) return [];
		const data = this.staff.data() as
			| {
					items?: Array<{
						id: string;
						displayName?: string | null;
						username?: string | null;
						email?: string | null;
					}>;
			  }
			| undefined;
		// Named as Users names a person (browser check, 2 Dec: an email in a picker that capitalises every word read
		// "Owner@Saha-Textile.Test"); the email only when there is nothing else.
		return (data?.items ?? []).map((user) => ({
			value: user.id,
			label: user.displayName || user.username || user.email || user.id,
		}));
	});

	readonly scope = computed<StockCountScope>(() => ({
		kind: this.kind(),
		categoryIds: this.kind() === 'categories' ? this.categoryIds() : [],
		variantIds: this.kind() === 'skus' ? this.items().map((item) => item.variantId) : [],
	}));
	readonly canStart = computed(() => !this.busy() && scopeReady(this.scope()));

	setWhere(id: string): void {
		this.picked.set(id);
	}

	chooseCategories(event: Select2UpdateEvent): void {
		this.categoryIds.set(Array.isArray(event.value) ? event.value.map(String) : []);
	}

	chooseCounters(event: Select2UpdateEvent): void {
		this.counterIds.set(Array.isArray(event.value) ? event.value.map(String) : []);
	}

	add(option: PurchaseItemOption): void {
		if (!this.items().some((item) => item.variantId === option.variantId))
			this.items.update((list) => [...list, option]);
	}

	/** Opened from "Items to count again": a list of SKUs with those items on it, counted where their goods came in. */
	countThese(items: readonly PurchaseItemOption[], locationId: string | null): void {
		this.preset.set(locationId);
		this.kind.set('skus');
		this.items.set([...items]);
		this.label.set(this.transloco.translate('count_again_title'));
	}

	remove(variantId: string): void {
		this.items.update((list) => list.filter((item) => item.variantId !== variantId));
	}

	async start(): Promise<void> {
		if (!this.canStart()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const count: StockCount = await firstValueFrom(
				this.gateway.startCount({
					scope: this.scope(),
					locationId: this.locationId() || null,
					blind: this.blind(),
					counterIds: this.counterIds(),
					label: this.label().trim(),
				}),
			);
			this.modal.close(count);
		} catch (error) {
			this.error.set(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
