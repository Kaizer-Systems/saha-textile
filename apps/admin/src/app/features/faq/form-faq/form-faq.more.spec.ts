import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { FaqService } from '@data-access/services/faq.service';
import { NotificationService } from '@data-access/services/notification.service';

import { FormFaq } from './form-faq';

vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (params(), { data: () => undefined }),
}));

describe('the FAQ form', () => {
	const make = (faq?: object, service: object = { getFaqs: () => of({ data: faq ? [faq] : [] }) }) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: FaqService, useValue: service },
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

	it('offers no categories before they are read', () => {
		expect(make().categoryOptions()).toEqual([]);
	});

	it('saves nothing until the question it was opened for is read', () => {
		const save = vi.fn(() => of({}));
		const answer = new Subject<{ data: object[] }>();
		const form = make({ id: 1, title: 'Q' }, { getFaqs: () => answer, save });
		form.ngOnInit();
		expect(form.waiting()).toBe(true);
		form.submit();
		expect(save).not.toHaveBeenCalled();
		answer.next({ data: [{ id: 1, faqId: 'f1', title: 'Q', description: 'A', productIds: ['p1', 'gone'] }] });
		expect(form.waiting()).toBe(false);
		form.submit();
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['p1', 'gone'] }));
	});
});
