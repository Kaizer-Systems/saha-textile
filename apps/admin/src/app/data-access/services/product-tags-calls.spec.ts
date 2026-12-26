import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ProductService } from './product.service';

/** Tags in the product list's calls: listing the products of one tag, and changing the tags of many at once. */
describe('the product calls for tags', () => {
	const setup = () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		return { products: TestBed.inject(ProductService), http: TestBed.inject(HttpTestingController) };
	};

	it('lists only the products with the tag, and names no tag for all of them', () => {
		const { products, http } = setup();
		products.getCatalogProducts({ tag: 'tag_bridal', page: 2 }).subscribe();
		const tagged = http.expectOne((r) => r.url.endsWith('/admin/catalog/products'));
		expect(tagged.request.params.toString()).toBe('tag=tag_bridal&page=2');
		tagged.flush({ items: [], total: 0 });
		products.getCatalogProducts({}).subscribe();
		expect(http.expectOne((r) => r.url.endsWith('/admin/catalog/products')).request.params.keys()).toEqual([]);
	});

	it('puts tags on and takes tags off in one request', () => {
		const { products, http } = setup();
		const body = { ids: ['p1', 'p2'], add: ['tag_bridal'], remove: ['tag_sale'], dryRun: true };
		products.changeTags(body as never).subscribe();
		const call = http.expectOne((r) => r.url.endsWith('/admin/catalog/products/bulk/tags'));
		expect([call.request.method, call.request.body]).toEqual(['POST', body]);
	});
});
