import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductDraftService } from '@data-access/services/product-draft.service';
import { ProductService } from '@data-access/services/product.service';

import { ProductTagsPopup } from './bulk/product-tags-popup';
import { Product } from './product';

/** Tags on the product list: the Tag filter, and tags put on or taken off the ticked products. */

const h = vi.hoisted(() => ({ asked: (): unknown => undefined }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => [{ id: 'ptag_1', name: 'Puja 2027' }] }),
}));
vi.mock('@data-access/queries/product.queries', () => ({
	injectCatalogProductsQuery: (params: () => unknown) => {
		h.asked = params;
		return { data: () => ({ items: [], total: 0 }), refetch: vi.fn() };
	},
}));

const outcome = (id: string, is: 'done' | 'skipped' | 'refused', reason: string | null = null) => ({
	id,
	title: id,
	outcome: is,
	reason,
	gaps: [],
	copyId: null,
	copySku: null,
});
const picked = [
	{ id: 'p1', title: 'Maroon Banarasi', status_label: 'Live', status_class: 'fm-chip ok' },
	{ id: 'p2', title: 'Blue Jamdani', status_label: 'Draft', status_class: 'fm-chip' },
];

function list(answer: unknown = null, rows: unknown[] = picked) {
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
	const start = vi.fn();
	const result = answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
	result.catch(() => undefined);
	const modals = { open: vi.fn(() => ({ componentInstance: { start }, result })) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: AuthStore, useValue: { permissions: () => ['product.edit'] } },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
			{ provide: ProductService, useValue: {} },
			{ provide: NotificationService, useValue: toasts },
			{ provide: NgbModal, useValue: modals },
			{ provide: ProductDraftService, useValue: { list: () => of({ items: [], mine: 0 }) } },
			{ provide: PLATFORM_ID, useValue: 'browser' },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: { count?: number }) => (params ? `${key}(${params.count})` : key),
					langChanges$: of('en'),
					getActiveLang: () => 'en',
				},
			},
		],
	});
	TestBed.overrideComponent(Product, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(Product).componentInstance;
	const table = {
		tableData: { page: 4 } as Record<string, unknown>,
		dropPicks: vi.fn(),
		markPicks: vi.fn(),
		pickedRows: vi.fn(() => rows),
	};
	const setTable = (value: unknown) => ((page as unknown as { table: () => unknown }).table = () => value);
	setTable(table);
	return { page, table, setTable, toasts, modals, start };
}

describe('the Tag filter', () => {
	it('narrows the list to the tag from its first page, and shows every product again when cleared', () => {
		const { page, table, setTable } = list();
		page.onTableChange({ page: 4, paginate: 30 } as never);
		expect(h.asked()).toMatchObject({ page: 4, tag: undefined });
		page.setTag('ptag_1');
		expect(table.tableData['page']).toBe(1);
		expect(h.asked()).toMatchObject({ page: 1, pageSize: 30, tag: 'ptag_1' });
		// Before the table is drawn the choice still counts.
		setTable(undefined);
		page.setTag('');
		expect(h.asked()).toMatchObject({ page: 1, tag: undefined });
	});
});

describe('tags for the ticked products', () => {
	const press = async (view: ReturnType<typeof list>) => {
		view.page.onActionClicked({ actionToPerform: 'bulk_tags', data: ['p1', 'p2'] } as never);
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
		return view;
	};

	it('opens the popup on the ticked products with their status, and reports each one after', async () => {
		const rows = [outcome('p1', 'done'), outcome('p2', 'refused', 'changed')];
		const { modals, start, table, toasts } = await press(list({ rows }));
		expect(modals.open).toHaveBeenCalledWith(ProductTagsPopup, expect.objectContaining({ centered: true }));
		expect(start).toHaveBeenCalledWith([
			{ id: 'p1', label: 'Live', pill: 'fm-chip ok' },
			{ id: 'p2', label: 'Draft', pill: 'fm-chip' },
		]);
		expect(table.dropPicks).toHaveBeenCalledWith(['p1']);
		expect(table.markPicks).toHaveBeenCalledWith(new Map([['p2', 'bulk_why_changed']]));
		expect(toasts.showSuccess.mock.calls).toEqual([['bulk_report_tags(1)']]);
		expect(toasts.showError.mock.calls).toEqual([['bulk_report_refused(1)']]);
	});

	it('says so when every product already had the tags as chosen', async () => {
		const { toasts } = await press(list({ rows: [outcome('p1', 'skipped'), outcome('p2', 'skipped')] }));
		expect(toasts.showSuccess.mock.calls).toEqual([['tag_bulk_same']]);
		expect(toasts.showError).not.toHaveBeenCalled();
	});

	it('does nothing with no product ticked, before the table is drawn, or when the popup is closed', async () => {
		expect((await press(list(null, []))).modals.open).not.toHaveBeenCalled();
		const bare = list();
		bare.setTable(undefined);
		expect((await press(bare)).modals.open).not.toHaveBeenCalled();
		const closed = await press(list(new Error('closed')));
		expect(closed.modals.open).toHaveBeenCalledOnce();
		expect([closed.table.dropPicks.mock.calls, closed.toasts.showSuccess.mock.calls]).toEqual([[], []]);
	});
});
