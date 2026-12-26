import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { ProductService } from '@data-access/services/product.service';

export function injectProductsQuery(params: () => Params) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['products', params()],
		queryFn: () => firstValueFrom(productService.getProducts(params())),
	}));
}

export function injectCatalogProductsQuery(
	query: () => {
		search?: string;
		page?: number;
		pageSize?: number;
		missing?: string | null;
		tag?: string;
		/** Only these products; none of them asks for nothing. */
		ids?: readonly string[];
	},
) {
	const productService = inject(ProductService);
	return injectQuery(() => ({
		queryKey: ['catalog-products', query()],
		queryFn: () => firstValueFrom(productService.getCatalogProducts(query())),
		enabled: query().ids?.length !== 0,
	}));
}
