import { Component, computed, inject, input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { childCategories } from '@core/catalog/category-scope';
import { Params } from '@data-access/interfaces/core.interface';
import { injectCategoriesQuery } from '@data-access/queries/category.queries';

@Component({
	selector: 'app-collection-category-filter',
	templateUrl: './collection-category-filter.html',
	styleUrls: ['./collection-category-filter.scss'],
	imports: [],
})
export class CollectionCategoryFilter {
	private route = inject(ActivatedRoute);
	private router = inject(Router);

	private readonly categoriesQuery = injectCategoriesQuery();

	readonly filter = input<Params>();

	/** Only this page's children. A last-level category has nothing to narrow. */
	readonly categories = computed(() =>
		childCategories(this.categoriesQuery.data()?.data ?? [], this.filter()?.['path']),
	);
	public selectedCategories: string[] = [];

	ngOnChanges() {
		const filter = this.filter();
		this.selectedCategories = filter!['category'] ? filter!['category'].split(',') : [];
	}

	/**
	 * A tick turns its value on or off against the address, never against the box: a tick made before the page wakes
	 * is replayed once it does (Angular's event replay), and by then waking has drawn the box from the address again,
	 * unticked, so the box read as the opposite of what the shopper did and the tick undid itself (CI, 5 Dec 2026).
	 */
	applyFilter(event: Event) {
		const value = (event?.target as HTMLInputElement | null)?.value;
		if (!value) return;
		const index = this.selectedCategories.indexOf(value);
		if (index < 0) this.selectedCategories.push(value);
		else this.selectedCategories.splice(index, 1);

		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: {
				category: this.selectedCategories.length ? this.selectedCategories.join(',') : null,
			},
			queryParamsHandling: 'merge', // preserve the existing query params in the route
			skipLocationChange: false, // do trigger navigation
		});
	}

	// check if the item are selected
	checked(item: string) {
		if (this.selectedCategories?.indexOf(item) != -1) {
			return true;
		}
		return false;
	}
}
