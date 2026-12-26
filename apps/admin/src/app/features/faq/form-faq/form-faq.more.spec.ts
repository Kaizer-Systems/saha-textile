import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { FaqService } from '@data-access/services/faq.service';
import { NotificationService } from '@data-access/services/notification.service';

import { FormFaq } from './form-faq';

vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (params(), { data: () => undefined }),
}));
/** What the server answers for a search (no ids) and for the chosen products by their ids. */
const answers = vi.hoisted(() => ({ found: undefined as unknown, chosen: undefined as unknown }));
vi.mock('@data-access/queries/product.queries', () => ({
	injectCatalogProductsQuery: (query: () => { ids?: string[] }) => ({
		data: () => (query().ids ? answers.chosen : answers.found),
	}),
}));

describe('the FAQ form', () => {
	const make = (faq?: object) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: FaqService, useValue: { getFaqs: () => of({ data: faq ? [faq] : [] }) } },
				{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
				{
					provide: ActivatedRoute,
					useValue: {
						params: new BehaviorSubject(faq ? { id: 1 } : {}),
						snapshot: { paramMap: { get: () => null } },
					},
				},
				{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
				{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		});
		TestBed.overrideComponent(FormFaq, { set: { imports: [], template: '' } });
		return TestBed.createComponent(FormFaq).componentInstance;
	};

	it('offers no products and no categories before they are read', () => {
		const form = make();
		expect(form.productOptions()).toEqual([]);
		expect(form.categoryOptions()).toEqual([]);
	});

	it('shows a chosen product by its name when the search did not bring it', () => {
		answers.found = { items: [{ id: 'p1', title: 'Red saree' }] };
		answers.chosen = {
			items: [
				{ id: 'p1', title: 'Red saree' },
				{ id: 'p900', title: 'Tussar silk' },
			],
		};
		const form = make({ id: 1, faqId: 'f1', title: 'Q', description: 'A', productIds: ['p1', 'p900', 'gone'] });
		form.ngOnInit();
		expect(form.productOptions()).toEqual([
			{ value: 'p900', label: 'Tussar silk' },
			// A product that is no more keeps its place under its id, so it can be taken off.
			{ value: 'gone', label: 'gone' },
			{ value: 'p1', label: 'Red saree' },
		]);
	});
});
