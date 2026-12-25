import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { BehaviorSubject, firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminLanguagesGateway } from '@core/admin-languages/admin-languages.gateway';

import { Category, keepBranches } from './category';

import type { ICategory } from '@data-access/interfaces/category.interface';

const tree = vi.hoisted(() => ({
	data: [
		{ id: 'bcat_1', name: 'Saree guides', subcategories: [] },
		{ id: 'bcat_2', name: 'Weaving', subcategories: [] },
	],
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => {
		params();
		return { data: () => ({ data: tree.data, total: 2 }) };
	},
}));

async function open(categoryType: string, query: Record<string, string>) {
	const params = new BehaviorSubject(convertToParamMap(query));
	const missing = vi.fn(() => of({ ids: ['bcat_2'] }));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: params, snapshot: { queryParamMap: params.value } },
			},
			{ provide: AdminLanguagesGateway, useValue: { missing } },
		],
	});
	TestBed.overrideComponent(Category, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Category);
	fixture.componentRef.setInput('categoryType', categoryType);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	return { page, missing, shown: await firstValueFrom(page.category$) };
}

describe('the blog category list opened from Settings › Languages', () => {
	it('keeps only the blog categories still missing that language', async () => {
		const { shown, missing, page } = await open('post', { missing: 'bn' });
		expect(page.missing().code()).toBe('bn');
		expect(shown?.data.map((row) => row.id)).toEqual(['bcat_2']);
		expect(missing).toHaveBeenCalledWith('blog_categories', 'bn');
	});

	it('asks for the shop’s categories on their own page, and lists all when nothing is filtered', async () => {
		const shop = await open('product', { missing: 'bn' });
		expect(shop.missing).toHaveBeenCalledWith('categories', 'bn');
		const all = await open('product', {});
		expect(all.page.missing().code()).toBeNull();
		expect(all.shown?.data.map((row) => row.id)).toEqual(['bcat_1', 'bcat_2']);
		expect(all.missing).not.toHaveBeenCalled();
	});

	it('keeps the parents that lead to a category still missing the language, and no other branch', () => {
		const named = (id: string, subcategories?: ICategory[]) => ({ id, name: id, subcategories }) as ICategory;
		const kept = keepBranches(
			[named('sarees', [named('tant'), named('silk')]), named('fabric', [named('cotton')]), named('gifts')],
			new Set(['silk', 'gifts']),
		);
		expect(kept.map((row) => [row.id, row.subcategories?.map((child) => child.id)])).toEqual([
			['sarees', ['silk']],
			['gifts', []],
		]);
	});
});
