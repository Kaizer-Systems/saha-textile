import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { askAgain } from '@core/state/opened-record';
import { ProductTagService } from '@data-access/services/product-tag.service';

import type { AdminProductTagListQuery } from '@saha-textile/contracts';

/** Everything read about product tags sits under this key: a save, a new tag or a delete refreshes it all. */
export const PRODUCT_TAGS_KEY = ['product-tags'] as const;

/** One page of Products › Tags. */
export function injectProductTagListQuery(query: () => Partial<AdminProductTagListQuery>) {
	const tags = inject(ProductTagService);
	return injectQuery(() => ({
		queryKey: [...PRODUCT_TAGS_KEY, 'list', query()],
		queryFn: () => firstValueFrom(tags.list(query())),
	}));
}

/** Every tag's id and name. */
export function injectProductTagOptionsQuery() {
	const tags = inject(ProductTagService);
	return injectQuery(() => ({
		queryKey: [...PRODUCT_TAGS_KEY, 'options'],
		queryFn: () => firstValueFrom(tags.options()),
	}));
}

/** One tag for its form; nothing is read while `id` is null. */
export function injectProductTagQuery(id: () => string | null) {
	const tags = inject(ProductTagService);
	return injectQuery(() => ({
		queryKey: [...PRODUCT_TAGS_KEY, 'one', id()],
		enabled: id() !== null,
		// The form saves over the version it was opened on, so an earlier visit's answer is never kept for it.
		gcTime: 0,
		queryFn: () => firstValueFrom(tags.get(String(id()))),
		retry: askAgain,
	}));
}
