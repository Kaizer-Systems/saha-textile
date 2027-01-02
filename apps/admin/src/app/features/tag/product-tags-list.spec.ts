import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductTagService } from '@data-access/services/product-tag.service';

import { ProductTags, type ProductTagTableRow, useFromRefusal } from './product-tags/product-tags';

/** Products › Tags (pictures 13a, 13i and 13j): the list, and deleting tags, which stops at one a sale or coupon uses. */

const sale = { kind: 'sale', id: 'evt_1', name: 'Durga Puja <Sale>' };
const coupon = { kind: 'coupon', id: 'cpn_1', name: 'PUJA10' };
const layout = { kind: 'page', id: 'lay_1', name: 'Winter <weddings>', pageType: 'home' };
const tag = (id: string, name: string, over: object = {}) => ({
	id,
	name,
	description: '',
	products: 0,
	usedIn: [] as unknown[],
	createdAt: '2027-01-05T00:00:00.000Z',
	...over,
});
const silk = tag('tag_1', 'Silk & Zari', { description: 'Heavy <borders>', products: 4, usedIn: [sale, coupon] });
const puja = tag('tag_2', 'Puja', { products: 1 });
const plain = tag('tag_3', 'Linen');

/** The API's refusal of a delete, as it answers it. */
const inUse = (params: object) => ({
	error: { issues: [{ path: ['id'], code: 'product_tag_in_use', message: 'in use', params }] },
});

/** `answers`: what each question is answered with, in turn (true = its own button, false = closed). */
async function open(answers: boolean[] = [], items: unknown[] = [silk, puja, plain]) {
	const tags = {
		list: vi.fn((_query: unknown) => of({ items, total: 41 }) as never),
		remove: vi.fn((id: string) => of({ id }) as never),
	};
	const modals = {
		open: vi.fn((_popup: unknown, _options: unknown) => ({
			result: answers.shift() ? Promise.resolve(true) : Promise.reject(new Error('closed')),
		})),
	};
	const router = { navigate: vi.fn(() => Promise.resolve(true)) };
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
	const words = new BehaviorSubject<object>({ lang: 'en' });
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const refreshed = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: ProductTagService, useValue: tags },
			{ provide: ErrorService, useValue: { getClientErrorMessage: (error: Error) => `said: ${error.message}` } },
			{ provide: NotificationService, useValue: toasts },
			{ provide: NgbModal, useValue: modals },
			{ provide: Router, useValue: router },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) => {
						const said = params ? `${key}(${Object.values(params).join('|')})` : key;
						return (words.value as { lang: string }).lang === 'bn' ? `bn:${said}` : said;
					},
					selectTranslation: () => words,
					getTranslation: () => ({}),
					getActiveLang: () => (words.value as { lang: string }).lang,
				},
			},
		],
	});
	TestBed.overrideComponent(ProductTags, {
		set: { imports: [], template: '<ng-template #deletePopup /><ng-template #inUsePopup />' },
	});
	const fixture = TestBed.createComponent(ProductTags);
	const page = fixture.componentInstance;
	const rows = () => page.tableConfig().data as ProductTagTableRow[];
	const settle = async () => {
		for (let i = 0; i < 3; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 2));
		}
		fixture.detectChanges();
	};
	await settle();
	const table = {
		pickedRows: vi.fn((ids: string[]) => rows().filter((row) => ids.includes(row.id))),
		dropPicks: vi.fn(),
	};
	const setTable = (value: unknown) => ((page as unknown as { table: () => unknown }).table = () => value);
	setTable(table);
	/** The questions asked, by the title each is named by. */
	const asked = () =>
		modals.open.mock.calls.map(([, options]) => (options as { ariaLabelledBy: string }).ariaLabelledBy);
	const act = async (actionToPerform: string, data: unknown) => {
		page.onAction({ actionToPerform, data } as never);
		await settle();
	};
	return { page, tags, router, toasts, refreshed, words, rows, settle, table, setTable, asked, act };
}

describe('the list of tags', () => {
	it('shows each tag with what it is for, its products and what chooses its items by it, all as plain text', async () => {
		const { page, rows } = await open();
		expect(page.tableConfig().total).toBe(41);
		const [first, second] = rows();
		expect(first).toMatchObject({
			id: 'tag_1',
			title: 'Silk & Zari',
			products: 4,
			usedIn: 'tag_use_sale: Durga Puja &lt;Sale&gt;<br>tag_use_coupon: PUJA10',
			uses: [sale, coupon],
		});
		expect(first?.name).toContain('Silk &amp; Zari');
		expect(first?.name).toContain('Heavy &lt;borders&gt;</small>');
		expect(first?.productsText).toMatch(/^tag_products.*4/);
		expect(second?.usedIn).toBe('—');
		expect(second?.name).not.toContain('<small');
		expect(page.tableConfig().pickView?.(first as never)).toEqual({
			title: 'Silk & Zari',
			detail: first?.productsText,
		});
	});

	it('writes its rows again when the language changes', async () => {
		const { rows, words, settle } = await open();
		words.next({ lang: 'bn' });
		await settle();
		expect(rows()[0]?.usedIn).toMatch(/^bn:tag_use_sale/);
	});

	it('is empty when the tags can’t be read', async () => {
		const { page, tags, settle } = await open();
		tags.list.mockReturnValue(throwError(() => new Error('down')) as never);
		page.onTableChange({ page: 9 } as never);
		await settle();
		expect([page.tableConfig().data, page.tableConfig().total]).toEqual([[], 0]);
	});

	it('asks for the page, the order and the words searched, and by name from the first page otherwise', async () => {
		const { page, tags, settle } = await open();
		const byName = { search: undefined, sort: 'name', direction: 'asc', page: 1, pageSize: 30 };
		expect(tags.list).toHaveBeenLastCalledWith(byName);
		page.onTableChange({ search: ' silk ', field: 'createdAt', sort: 'desc', page: 2, paginate: 50 } as never);
		await settle();
		expect(tags.list).toHaveBeenLastCalledWith({
			search: 'silk',
			sort: 'createdAt',
			direction: 'desc',
			page: 2,
			pageSize: 50,
		});
		page.onTableChange();
		await settle();
		expect(page.query.data()).toBeDefined();
	});

	it('opens a tag to edit, or the products that have it', async () => {
		const { rows, router, act } = await open();
		await act('edit', rows()[0]);
		await act('products', rows()[1]);
		await act('something_else', rows()[1]);
		expect(router.navigate.mock.calls).toEqual([
			[['/tag/edit', 'tag_1']],
			[['/product'], { queryParams: { tag: 'tag_2' } }],
		]);
	});
});

describe('deleting tags', () => {
	it('asks first, then deletes, says so and reads the tags and the products again', async () => {
		const { page, tags, toasts, table, refreshed, asked, act, router } = await open([true]);
		await act('bulk_remove', ['tag_2', 'tag_3']);
		expect(asked()).toEqual(['tag_delete_title']);
		expect(page.deleting().map((row) => row.id)).toEqual(['tag_2', 'tag_3']);
		expect(tags.remove.mock.calls).toEqual([['tag_2'], ['tag_3']]);
		expect(table.dropPicks).toHaveBeenCalledWith(['tag_2', 'tag_3']);
		expect(toasts.showSuccess.mock.calls).toEqual([['tag_was_deleted(Puja, Linen)']]);
		expect(refreshed.mock.calls.map(([what]) => what?.queryKey)).toEqual([['product-tags'], ['catalog-products']]);
		expect([page.refused(), router.navigate.mock.calls]).toEqual([[], []]);
	});

	it('deletes nothing when the question is closed, or when nothing is ticked', async () => {
		const closed = await open([false]);
		await closed.act('remove', closed.rows()[1]);
		expect([closed.asked(), closed.tags.remove.mock.calls]).toEqual([['tag_delete_title'], []]);
		expect(closed.toasts.showSuccess).not.toHaveBeenCalled();
		const none = await open();
		none.setTable(undefined);
		await none.act('bulk_remove', ['tag_2']);
		expect([none.asked(), none.tags.remove.mock.calls]).toEqual([[], []]);
	});

	it('does not ask to delete a tag a sale uses: it says which one, and opens it', async () => {
		const { page, rows, tags, router, asked, act } = await open([true]);
		await act('remove', rows()[0]);
		expect(asked()).toEqual(['tag_in_use_title']);
		expect(tags.remove).not.toHaveBeenCalled();
		expect(page.refused()).toEqual([{ tag: 'Silk & Zari', use: sale }]);
		expect(router.navigate.mock.calls).toEqual([[['/event/edit', 'evt_1']]]);
	});

	it('keeps a tag a coupon began to use meanwhile, deletes the others, and opens the coupon', async () => {
		const { page, tags, toasts, table, router, asked, act } = await open([true, true]);
		tags.remove.mockReturnValueOnce(
			throwError(() => inUse({ kind: 'coupon', useId: 'cpn_1', use: 'PUJA10' })) as never,
		);
		await act('bulk_remove', ['tag_2', 'tag_3']);
		expect(asked()).toEqual(['tag_delete_title', 'tag_in_use_title']);
		expect(table.dropPicks).toHaveBeenCalledWith(['tag_3']);
		expect(toasts.showSuccess.mock.calls).toEqual([['tag_was_deleted(Linen)']]);
		expect(page.refused()).toEqual([{ tag: 'Puja', use: coupon }]);
		expect(router.navigate.mock.calls).toEqual([[['/coupon/edit', 'cpn_1']]]);
	});

	it('names the page and the layout whose product row uses a tag, and opens that layout', async () => {
		const linen = tag('tag_4', 'Linen', { usedIn: [layout] });
		const { page, rows, tags, router, asked, act } = await open([true, true, true], [linen, puja]);
		expect(rows()[0]?.usedIn).toBe('tag_use_page: pb_page_home › Winter &lt;weddings&gt;');
		await act('remove', rows()[0]);
		expect([asked(), tags.remove.mock.calls]).toEqual([['tag_in_use_title'], []]);
		expect(page.refused()).toEqual([{ tag: 'Linen', use: layout }]);
		expect(page.useName(page.refused()[0]!.use)).toBe('pb_page_home › Winter <weddings>');
		expect(page.openPermission[page.refused()[0]!.use.kind]).toBe('theme_option.index');

		// A row that named it meanwhile: the refusal says the same.
		tags.remove.mockReturnValueOnce(
			throwError(() =>
				inUse({ kind: 'page', useId: 'lay_1', use: 'Winter <weddings>', pageType: 'home' }),
			) as never,
		);
		await act('remove', rows()[1]);
		expect(page.refused()).toEqual([{ tag: 'Puja', use: layout }]);
		const there = [['/page-builder', 'home', 'layouts', 'lay_1']];
		expect(router.navigate.mock.calls).toEqual([there, there]);
	});

	it('says what went wrong with any other failure, and opens nothing', async () => {
		const { page, rows, tags, toasts, router, setTable, act } = await open([true]);
		setTable(undefined);
		tags.remove.mockReturnValueOnce(throwError(() => new Error('no connection')) as never);
		await act('remove', rows()[1]);
		expect(toasts.showError.mock.calls).toEqual([['said: no connection']]);
		expect(toasts.showSuccess).not.toHaveBeenCalled();
		expect([page.refused(), router.navigate.mock.calls]).toEqual([[], []]);
	});

	it('stays on the list when the message about a tag in use is closed', async () => {
		const { rows, router, asked, act } = await open([false]);
		await act('remove', rows()[0]);
		expect([asked(), router.navigate.mock.calls]).toEqual([['tag_in_use_title'], []]);
	});

	it('reads what uses the tag only from that refusal', () => {
		expect(useFromRefusal(inUse({ kind: 'sale', useId: 'evt_9', use: 'Eid' }))).toEqual({
			kind: 'sale',
			id: 'evt_9',
			name: 'Eid',
		});
		expect(useFromRefusal(new Error('down'))).toBeNull();
	});
});
