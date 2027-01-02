import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FaqService } from '@data-access/services/faq.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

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
						params: new BehaviorSubject(faq ? { id: 'f1' } : {}),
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
		const form = make({ id: 'f1', title: 'Q' }, { getFaqs: () => answer, save });
		form.ngOnInit();
		expect(form.opened.waiting()).toBe(true);
		form.submit();
		expect(save).not.toHaveBeenCalled();
		answer.next({ data: [{ id: 'f1', title: 'Q', description: 'A', productIds: ['p1', 'gone'] }] });
		expect(form.opened.waiting()).toBe(false);
		form.submit();
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1', productIds: ['p1', 'gone'] }));
	});
});

describe('the address of a question', () => {
	const entry = (id: string, question: string) => ({
		id,
		question: { en: question },
		answer: { en: `${question}, answered` },
		status: 'live',
		scope: 'global',
		categoryIds: [],
		productIds: [],
		updatedAt: '2027-01-01T04:30:00.000Z',
	});
	/** The edit page as a person has it in front of them, over a list that has these questions by now. */
	const open = async (id: string, items: object[]) => {
		vi.useFakeTimers();
		const shop = new ShopAnswers();
		shop.answers.set('catalog/faq', { items, total: items.length });
		const opened = await openForm(shop, FormFaq, { id, picker: 0, inputs: { type: 'edit' } });
		return { ...opened, shop };
	};
	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = '';
	});

	it('opens that question, wherever it stands in the list by now', async () => {
		const { page, el, shop, settle } = await open('f1', [entry('f0', 'Added since'), entry('f1', 'Do you ship?')]);
		expect(el.querySelector<HTMLInputElement>('#title, [name=title]')?.value).toBe('Do you ship?');
		page.submit();
		await settle();
		expect(shop.saved('catalog/faq/f1')).toMatchObject({
			question: { en: 'Do you ship?' },
			expectedUpdatedAt: '2027-01-01T04:30:00.000Z',
		});
	});

	it.each(['f_gone', '1'])('says that nobody has it, and saves nothing, at %s', async (id) => {
		const { page, el, shop, settle } = await open(id, [entry('f1', 'Do you ship?')]);
		expect(el.querySelector('.alert.alert-warning')?.textContent?.trim()).toBe('answer_not_found');
		expect(el.querySelector('form')).toBeNull();
		page.form.patchValue({ title: 'New', description: 'New' });
		page.submit();
		await settle();
		expect(shop.sent).toEqual([]);
	});
});
