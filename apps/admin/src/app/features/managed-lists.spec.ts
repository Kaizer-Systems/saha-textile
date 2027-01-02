import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { HttpErrorResponse } from '@angular/common/http';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { SeoRedirectReason } from '@saha-textile/contracts';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, map, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refused as refusedWith } from '@core/accounts/cash-short.testing';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { ReviewsGateway } from '@core/media/reviews.gateway';
import { AuthStore } from '@core/state/auth.store';
import { AddonTemplateService } from '@data-access/services/addon-template.service';
import { BlogService } from '@data-access/services/blog.service';
import { FaqService } from '@data-access/services/faq.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductDraftService } from '@data-access/services/product-draft.service';
import { ProductService } from '@data-access/services/product.service';
import { RedirectService } from '@data-access/services/redirect.service';

import { AddonTemplate } from './addon-template/addon-template';
import { Blog } from './blog/blog';
import { Customer } from './customer/customer';
import { Faq } from './faq/faq';
import { Product } from './product/product';
import { Redirect, REDIRECT_REASONS } from './redirect/redirect';
import { Review } from './review/review';
import { Role } from './role/role';
import { Tag } from './tag/tag';
import { AdminUsers } from './user/user';

const client = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
const data = signal<unknown>(undefined);
const refetch = vi.fn();
let lastParams: (() => unknown) | undefined;
const query = (params?: () => unknown, extra?: () => unknown) => {
	lastParams = params;
	params?.();
	extra?.();
	return { data, refetch };
};

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQueryClient: () => client,
	injectMutation: (build: () => { mutationFn: (vars: unknown) => Promise<unknown>; onSuccess?: () => void }) => {
		const options = build();
		return { mutate: (vars: unknown) => void options.mutationFn(vars).then(() => options.onSuccess?.()) };
	},
}));
vi.mock('@jsverse/transloco', async (original) => ({
	...(await original<object>()),
	translateSignal: (key: string) => () => key,
}));
vi.mock('@data-access/queries/admin-customers.queries', () => ({
	injectAdminCustomersQuery: (p: () => unknown, v: () => unknown) => query(p, v),
}));
vi.mock('@data-access/queries/admin-users.queries', () => ({ injectAdminUsersQuery: (p: () => unknown) => query(p) }));
vi.mock('@data-access/queries/blog.queries', () => ({ injectBlogsQuery: (p: () => unknown) => query(p) }));
vi.mock('@data-access/queries/faq.queries', () => ({ injectFaqsQuery: (p: () => unknown) => query(p) }));
vi.mock('@data-access/queries/product.queries', () => ({ injectCatalogProductsQuery: (p: () => unknown) => query(p) }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => [{ id: 'ptag_1', name: 'Puja 2027' }] }),
}));
vi.mock('@data-access/queries/review.queries', () => ({
	injectModerationReviewsQuery: (p: () => unknown) => query(p),
}));
vi.mock('@data-access/queries/role.queries', () => ({ injectRolesQuery: (p: () => unknown) => query(p) }));
vi.mock('@data-access/queries/tag.queries', () => ({ injectTagsQuery: (p: () => unknown) => query(p) }));

const render = <T>(type: Type<T>, providers: unknown[] = [], url = '/list', template = '') => {
	const router = { url, navigateByUrl: vi.fn(), navigate: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: router }, ...(providers as never[])] });
	TestBed.overrideComponent(type, { set: { imports: [], template } });
	const fixture = TestBed.createComponent(type);
	TestBed.tick();
	return { fixture, page: fixture.componentInstance, router };
};
const settle = async () => {
	for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

afterEach(() => {
	data.set(undefined);
	refetch.mockClear();
	client.invalidateQueries.mockClear();
});

describe('Customer list', () => {
	const setup = () => {
		const gateway = { softDelete: vi.fn(() => of({})), restore: vi.fn(() => of({})) };
		const notification = { showSuccess: vi.fn() };
		const parts = render(Customer, [
			{ provide: AdminCustomersGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notification },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		]);
		return { ...parts, gateway, notification };
	};

	it('fills the table, falling back through the names', () => {
		const { page } = setup();
		expect(page.tableConfig().total).toBe(0);
		data.set({
			items: [
				{ id: 'c1', displayName: 'Asha', email: 'a@b.co', phone: '+91', createdAt: 'now', status: 'active' },
				{ id: 'c2', email: 'b@c.co', status: 'active' },
				{ id: 'c3', status: 'deleted' },
			],
			meta: { total: 3 },
		});
		TestBed.tick();
		const rows = page.tableConfig().data as { name: string; email: string; phone: string; created_at: unknown }[];
		expect(rows.map((row) => row.name)).toEqual(['Asha', 'b@c.co', 'c3']);
		expect(rows[2]).toMatchObject({ email: '', phone: '', created_at: null });
		expect(page.tableConfig().total).toBe(3);
		expect(page.viewOptions()).toHaveLength(2);
	});

	it('turns the table state into list parameters', () => {
		const { page } = setup();
		page.onTableChange({ page: 2, paginate: 10, search: ' asha ' });
		page.onTableChange({ search: '   ' });
		page.onTableChange({ search: 5 });
		page.onTableChange();
		expect(page.view()).toBe('live');
	});

	it('switches views, returning to the first page and keeping the search', () => {
		const { page } = setup();
		page.onViewChange({ value: 'live' } as never);
		expect(page.view()).toBe('live');
		page.onTableChange({ search: 'asha', paginate: 10 });
		page.onViewChange({ value: 'deleted' } as never);
		expect(page.view()).toBe('deleted');
		page.onTableChange({});
		page.onViewChange({ value: 'other' } as never);
		expect(page.view()).toBe('live');
	});

	it('edits a live customer only', () => {
		const { page, router } = setup();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'c1', status: 'deleted' } } as never);
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'c1', status: 'active' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/customer/edit/c1');
	});

	it('deletes and restores, then refreshes', async () => {
		const { page, gateway, notification } = setup();
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'c1' } } as never);
		page.onActionClicked({ actionToPerform: 'restore', data: { id: 'c1' } } as never);
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		await settle();
		expect(gateway.softDelete).toHaveBeenCalledWith('c1');
		expect(gateway.restore).toHaveBeenCalledWith('c1');
		expect(notification.showSuccess).toHaveBeenCalledWith('customer_deleted_successfully');
		expect(notification.showSuccess).toHaveBeenCalledWith('customer_restored');
	});
});

describe('Admin users list', () => {
	const setup = () => {
		const gateway = { setStatus: vi.fn(() => of(undefined)) };
		return { ...render(AdminUsers, [{ provide: AdminUsersGateway, useValue: gateway }]), gateway };
	};

	it('fills the table, falling back through the names', () => {
		const { page } = setup();
		expect(page.tableConfig().total).toBe(0);
		data.set({
			items: [
				{ id: 'u1', displayName: 'Asha', email: 'a@b.co', role: 'admin', createdAt: 'now', status: 'active' },
				{ id: 'u2', username: 'bina', role: 'staff', status: 'disabled' },
				{ id: 'u3', email: 'c@d.co', role: 'staff', status: 'disabled' },
				{ id: 'u4', role: 'staff', status: 'disabled' },
			],
			meta: { total: 4 },
		});
		TestBed.tick();
		const rows = page.tableConfig().data as { name: string; status: string }[];
		expect(rows.map((row) => row.name)).toEqual(['Asha', 'bina', 'c@d.co', 'u4']);
		expect(rows.map((row) => row.status)).toEqual(['1', '0', '0', '0']);
		page.onTableChange({ page: 1 });
	});

	it('edits and sets a status', async () => {
		const { page, router, gateway } = setup();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'u1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/admin-user/edit/u1');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'u1', status: 1 } } as never);
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'u1', status: 0 } } as never);
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		await settle();
		expect(gateway.setStatus).toHaveBeenCalledWith('u1', { status: 'active' });
		expect(gateway.setStatus).toHaveBeenCalledWith('u1', { status: 'disabled' });
		expect(client.invalidateQueries).toHaveBeenCalled();
	});
});

describe('Role list', () => {
	const setup = () => {
		const gateway = { remove: vi.fn((_id: string) => of(undefined)) };
		return { ...render(Role, [{ provide: AdminRolesGateway, useValue: gateway }]), gateway };
	};

	it('fills the table', () => {
		const { page } = setup();
		data.set({ data: [{ id: 'r1' }], total: 1 });
		TestBed.tick();
		expect(page.tableConfig().total).toBe(1);
		page.onTableChange({ page: 1 });
	});

	it('protects system roles from edit and delete', async () => {
		const { page, router, gateway } = setup();
		for (const role of [
			{ id: 'r1', isSystem: true },
			{ id: 'r2', system_reserve: '1' },
		]) {
			page.onActionClicked({ actionToPerform: 'edit', data: role } as never);
			page.onActionClicked({ actionToPerform: 'delete', data: role } as never);
		}
		await settle();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		expect(gateway.remove).not.toHaveBeenCalled();
	});

	it('edits and deletes a custom role', async () => {
		const { page, router, gateway } = setup();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'r1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/role/edit/r1');
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'r1' } } as never);
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		await settle();
		expect(gateway.remove).toHaveBeenCalledWith('r1');
		expect(client.invalidateQueries).toHaveBeenCalled();
	});

	it('deletes in bulk, skipping protected rows', async () => {
		const { page, gateway } = setup();
		data.set({
			data: [{ id: 'r1' }, { id: 'r2', isSystem: true }, { id: 'r3', system_reserve: '1' }],
			total: 3,
		});
		TestBed.tick();
		page.onActionClicked({ actionToPerform: 'deleteAll', data: ['r1', 'r2', 'r3', 'r9'] } as never);
		page.deleteAll(undefined as never);
		await settle();
		expect(gateway.remove.mock.calls.map(([id]) => id)).toEqual(['r1', 'r9']);
	});
});

describe('Tag list', () => {
	const tagSetup = (save = () => of({ id: 't' }) as never) => {
		const blogs = { saveTerm: vi.fn(save), deleteTerm: vi.fn(() => of(undefined)) };
		const toasts = { showError: vi.fn(), showSuccess: vi.fn() };
		const providers = [
			{ provide: BlogService, useValue: blogs },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: toasts },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		];
		return { blogs, toasts, ...render(Tag, providers) };
	};
	const blogTag = {
		id: 'btag_1',
		slug: 'silk',
		name: { en: 'Silk' },
		description: {},
		status: 'draft',
		updatedAt: '2026-12-31T10:00:00.000Z',
	};

	it('fills the table and opens the edit screen', () => {
		const { page, router } = tagSetup();
		expect(page.tableConfig().total).toBe(0);
		data.set({ data: [{ id: 1 }], total: 1 });
		TestBed.tick();
		expect(page.tableConfig().total).toBe(1);
		page.onTableChange({ page: 1 });
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 1 } } as never);
		expect(router.navigateByUrl).toHaveBeenLastCalledWith('/blog/tag/edit/1');
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
	});

	it('switches, deletes and bulk-deletes blog tags through the blog API', () => {
		const { page, blogs } = tagSetup();
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'btag_1', status: 1, blog: blogTag } } as never);
		expect(blogs.saveTerm).toHaveBeenCalledWith('tags', 'btag_1', {
			name: { en: 'Silk' },
			description: {},
			slug: 'silk',
			status: 'live',
			expectedUpdatedAt: blogTag.updatedAt,
		});
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'btag_1', blog: blogTag } } as never);
		page.onActionClicked({ actionToPerform: 'deleteAll', data: ['btag_2'] } as never);
		expect(blogs.deleteTerm).toHaveBeenCalledWith('tags', 'btag_1');
		expect(blogs.deleteTerm).toHaveBeenCalledWith('tags', 'btag_2');
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['tags'] });
	});

	it('names what a blog tag needs when its switch is refused', () => {
		const refusal = new HttpErrorResponse({
			status: 400,
			error: { error: { issues: [{ path: ['name', 'bn'], code: 'go_live_blocked', message: 'x' }] } },
		});
		const { page, toasts } = tagSetup(() => throwError(() => refusal) as never);
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'btag_1', status: 1, blog: blogTag } } as never);
		expect(toasts.showError).toHaveBeenCalledWith('blog_go_live_blocked বাংলা: blog_gap_name');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'btag_1', status: 0 } } as never);
		expect(toasts.showError).toHaveBeenCalledTimes(1);
		// A reason with words of its own is said by the notice of the failed call, not here a second time.
		const said = tagSetup(() => throwError(() => refusedWith('web_address_taken')) as never);
		said.page.onActionClicked({
			actionToPerform: 'status',
			data: { id: 'btag_1', status: 1, blog: blogTag },
		} as never);
		expect(said.toasts.showError).not.toHaveBeenCalled();
	});
});

describe('Blog list', () => {
	const blogSetup = () => {
		const blogs = {
			goLive: vi.fn((_id: string) => of({ live: true, gaps: [] })),
			setStatus: vi.fn((_id: string, status: string) =>
				of(
					status === 'live'
						? { live: false, gaps: [{ field: 'title', locale: 'bn' }] }
						: { live: false, gaps: [] },
				),
			),
			deletePost: vi.fn(() => of(undefined)),
		};
		const toasts = { showError: vi.fn(), showSuccess: vi.fn() };
		const providers = [
			{ provide: BlogService, useValue: blogs },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: toasts },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		];
		return { blogs, toasts, ...render(Blog, providers) };
	};

	it('fills the table from the query and opens a post', () => {
		const { page, router } = blogSetup();
		expect(page.tableConfig()).toMatchObject({ data: [], total: 0 });
		data.set({ data: [{ id: 'blg_1' }], total: 1 });
		TestBed.tick();
		expect(page.tableConfig()).toMatchObject({ data: [{ id: 'blg_1' }], total: 1 });
		page.onTableChange({ page: 2 });
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'blg_1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/blog/edit/blg_1');
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
	});

	it('goes live, takes down and deletes through the API with the blog words', () => {
		const { page, blogs, toasts } = blogSetup();
		page.onActionClicked({ actionToPerform: 'go_live', data: { id: 'blg_1' } } as never);
		expect(toasts.showSuccess).toHaveBeenCalledWith('blog_go_live_done');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'blg_1', status: 1 } } as never);
		expect(toasts.showError).toHaveBeenCalledWith('blog_go_live_blocked বাংলা: blog_gap_title');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'blg_1', status: 0 } } as never);
		expect(blogs.setStatus).toHaveBeenLastCalledWith('blg_1', 'draft');
		expect(toasts.showSuccess).toHaveBeenCalledWith('blog_taken_down');
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'blg_1' } } as never);
		page.onActionClicked({ actionToPerform: 'deleteAll', data: ['blg_2'] } as never);
		expect(blogs.deletePost).toHaveBeenCalledWith('blg_2');
		expect(toasts.showSuccess).toHaveBeenCalledWith('blog_deleted');
	});

	it('puts every ticked post live, skips live ones and names what stops the rest', () => {
		const { page, blogs, toasts } = blogSetup();
		data.set({
			data: [
				{ id: 'a', title: 'Ready', status: '0' },
				{ id: 'b', title: 'Already live', status: '1' },
				{ id: 'c', title: 'Missing Bengali', status: '0' },
				{ id: 'd', title: 'Broken', status: '0' },
				{ id: 'e', title: 'Not ticked', status: '0' },
			],
			total: 5,
		});
		TestBed.tick();
		blogs.goLive.mockImplementation(((id: string) =>
			id === 'a'
				? of({ live: true, gaps: [] })
				: id === 'c'
					? of({ live: false, gaps: [{ field: 'content', locale: 'bn' }] })
					: throwError(() => new Error('no'))) as never);
		page.onActionClicked({ actionToPerform: 'bulk_go_live', data: ['a', 'b', 'c', 'd'] } as never);
		expect(blogs.goLive.mock.calls.map(([id]) => id)).toEqual(['a', 'c', 'd']);
		expect(toasts.showSuccess).toHaveBeenCalledWith('blog_bulk_live');
		expect(toasts.showError).toHaveBeenCalledWith('Missing Bengali: বাংলা: blog_gap_content');
		expect(toasts.showError).toHaveBeenCalledWith('Broken: blog_rejected');
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['blogs'] });
	});

	it('takes every ticked live post off the shop and leaves drafts alone', () => {
		const { page, blogs, toasts } = blogSetup();
		data.set({
			data: [
				{ id: 'a', title: 'Live', status: '1' },
				{ id: 'b', title: 'Draft', status: '0' },
				{ id: 'c', title: 'Live too', status: '1' },
			],
			total: 3,
		});
		TestBed.tick();
		blogs.setStatus.mockImplementation(((id: string) =>
			id === 'c' ? throwError(() => new Error('no')) : of({ live: false, gaps: [] })) as never);
		page.onActionClicked({ actionToPerform: 'bulk_take_down', data: ['a', 'b', 'c'] } as never);
		expect(blogs.setStatus.mock.calls).toEqual([
			['a', 'draft'],
			['c', 'draft'],
		]);
		expect(toasts.showSuccess).toHaveBeenCalledWith('blog_bulk_taken_down');
		expect(toasts.showError).toHaveBeenCalledWith('blog_rejected');
	});

	it('says when a delete is refused', () => {
		const { page, blogs, toasts } = blogSetup();
		blogs.deletePost.mockReturnValueOnce(throwError(() => new Error('no')) as never);
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'blg_1' } } as never);
		expect(toasts.showError).toHaveBeenCalledWith('blog_rejected');
		// A reason with words of its own is said by the notice of the failed call, not here a second time.
		toasts.showError.mockClear();
		blogs.deletePost.mockReturnValueOnce(throwError(() => refusedWith('blog_post_not_found')) as never);
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'blg_1' } } as never);
		expect(toasts.showError).not.toHaveBeenCalled();
	});
});

/** Somebody signed in with these rights. */
const signedIn = (...permissions: string[]) => ({
	provide: AuthStore,
	useValue: { permissions: signal(permissions) },
});

const productDeps = () => [
	signedIn('product.publish'),
	{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
	{ provide: ProductService, useValue: { goLive: vi.fn() } },
	{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
	{
		provide: TranslocoService,
		useValue: { translate: (key: string) => key, langChanges$: of('en'), getActiveLang: () => 'en' },
	},
	{
		provide: ProductDraftService,
		useValue: {
			list: vi.fn(() =>
				of({
					items: [
						{ id: 'd1', kind: 'edit', productId: 'p2' },
						{ id: 'd2', kind: 'new', productId: null },
					],
					total: 2,
					mine: 2,
				}),
			),
		},
	},
];

describe('Product list', () => {
	it('remembers the rows on screen for Save and next when opening one', () => {
		const { page, router } = render(Product, productDeps());
		data.set({
			items: [
				{ id: 'p1', stock: 1 },
				{ id: 'p2', stock: 0 },
			],
			total: 2,
		});
		TestBed.tick();
		page.edit({ id: 'p1' } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/product/edit/p1');
		expect(JSON.parse(sessionStorage.getItem('st_admin_product_queue') ?? '[]')).toEqual(['p1', 'p2']);
		sessionStorage.clear();
	});

	it('passes only a text search on to the catalogue', () => {
		const { page } = render(Product, productDeps());
		const params = lastParams;
		page.onTableChange({ search: 'silk', page: 2, paginate: 30 });
		expect(params?.()).toEqual({ search: 'silk', page: 2, pageSize: 30, missing: null });
		page.onTableChange({ search: 5 });
		expect(params?.()).toEqual({ search: undefined, page: 1, pageSize: 15, missing: null });
	});

	it('maps the catalogue rows', async () => {
		const { page } = render(Product, productDeps());
		// The drafts are read page by page, so they come a moment later.
		await vi.waitFor(() => expect((page as unknown as { drafted: () => Set<string> }).drafted().size).toBe(1));
		expect(page.tableConfig().total).toBe(0);
		data.set({
			items: [
				{
					id: 'p1',
					slug: 's',
					title: 'T',
					sku: 'K',
					sellingFromINR: 10,
					thumbnailUrl: 'u',
					stock: 2,
					status: 'live',
				},
				{
					id: 'p2',
					slug: 's',
					title: 'T',
					sku: 'K',
					sellingFromINR: 10,
					thumbnailUrl: null,
					stock: 0,
					status: 'draft',
				},
			],
			total: 2,
		});
		TestBed.tick();
		expect(page.tableConfig().data![0]).toMatchObject({
			product_thumbnail: { original_url: 'u' },
			status: 'live',
			status_switch: '1',
			status_label: 'product_state_live',
		});
		// The stock pill names the list's own word, so it follows the admin's language.
		expect(page.tableConfig().data![0]?.stock).toBe('<div class="status-in_stock"><span>in_stock</span></div>');
		// Q4 = A: a product never live reads "Not live yet"; your draft of changes shows as a chip.
		expect(page.tableConfig().data![1]).toMatchObject({
			product_thumbnail: null,
			status_switch: '0',
			status_label: 'product_state_not_live_yet',
		});
		expect(page.tableConfig().data![1]?.name).toContain('product_draft_of_changes');
		expect(page.tableConfig().data![1]?.stock).toBe(
			'<div class="status-out_of_stock"><span>out_of_stock</span></div>',
		);
		// Q3 = B: no Approve or Store column.
		expect(page.tableConfig().columns?.map((column) => column.dataField)).not.toContain('store_name');
		expect(page.tableConfig().columns?.map((column) => column.dataField)).not.toContain('is_approved');
	});

	it('opens a row, and passes the table state to the query', () => {
		const { page, router } = render(Product, productDeps());
		page.onTableChange({ search: 'silk', page: 2, paginate: 10 });
		TestBed.tick();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'p1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/product/edit/p1');
		for (const actionToPerform of ['other', undefined]) {
			page.onActionClicked({ actionToPerform, data: {} } as never);
		}
	});
});

describe('FAQ list', () => {
	const setup = () => {
		const service = { save: vi.fn(() => of({})), remove: vi.fn(() => of({})) };
		return { ...render(Faq, [{ provide: FaqService, useValue: service }]), service };
	};

	it('fills the table', () => {
		const { page } = setup();
		expect(page.tableConfig().total).toBe(0);
		data.set({
			data: [
				{ id: 'f1', status: true },
				{ id: 'f2', status: false },
			],
			total: 2,
		});
		TestBed.tick();
		expect(page.tableConfig().total).toBe(2);
		expect(page.tableConfig().data?.map((row) => (row as unknown as { status: string }).status)).toEqual([
			'1',
			'0',
		]);
		page.onTableChange({ page: 1 });
	});

	it('edits, flips the status and deletes', () => {
		const { page, router, service } = setup();
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'f1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/faq/edit/f1');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'f1', status: 0 } } as never);
		expect(service.save).toHaveBeenCalledWith({ id: 'f1', status: false });
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'f1', status: 1 } } as never);
		expect(service.save).toHaveBeenLastCalledWith({ id: 'f1', status: true });
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'f1' } } as never);
		expect(service.remove).toHaveBeenCalledWith('f1');
		page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		expect(refetch).toHaveBeenCalledTimes(3);
	});

	it('reads the list again when somebody else saved the question first', () => {
		const { page, service } = setup();
		service.save.mockReturnValueOnce(throwError(() => refusedWith('stale_revision')) as never);
		const updatedAt = '2027-01-01T04:30:00.000Z';
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'f1', status: 1, updatedAt } } as never);
		expect(service.save).toHaveBeenCalledWith({ id: 'f1', status: true, updatedAt });
		expect(refetch).toHaveBeenCalledOnce();
	});

	it('deletes the ticked questions together, whatever stands in their place by now', () => {
		const { page, service } = setup();
		// f1 and f3 were ticked; since then another question came in at the top.
		data.set({ data: [{ id: 'f0' }, { id: 'f1' }, { id: 'f2' }, { id: 'f3' }], total: 4 });
		TestBed.tick();
		page.onActionClicked({ actionToPerform: 'deleteAll', data: ['f1', 'f3'] } as never);
		expect(service.remove.mock.calls).toEqual([['f1'], ['f3']]);
		expect(refetch).toHaveBeenCalledOnce();
	});
});

describe('Review moderation', () => {
	const setup = () => {
		const gateway = { moderate: vi.fn(() => of({})) };
		const modal = { open: vi.fn() };
		const queries = { invalidateQueries: vi.fn(async () => undefined) };
		const notification = { showSuccess: vi.fn(), showError: vi.fn() };
		const parts = render(
			Review,
			[
				{ provide: ReviewsGateway, useValue: gateway },
				{ provide: NgbModal, useValue: modal },
				{ provide: QueryClient, useValue: queries },
				{ provide: NotificationService, useValue: notification },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
			'/review',
			'<ng-template #photosModal></ng-template>',
		);
		parts.fixture.detectChanges();
		return { ...parts, gateway, modal, queries, notification };
	};
	const row = (photos: unknown[], extra: Record<string, unknown> = {}) => ({
		review: { id: 'r1', userId: 'u1', productId: 'p1', rating: 5, status: 'pending', ...extra },
		photos,
	});

	it('maps the rows, falling back to the ids', () => {
		const { page } = setup();
		expect(page.tableConfig().total).toBe(0);
		data.set({
			items: [
				{
					...row([{ thumbUrl: 't' }], { title: 'Lovely', body: 'Soft drape' }),
					productName: 'Red',
					customerName: 'Asha',
				},
				row([{ thumbUrl: null }]),
				row([]),
			],
			total: 3,
		});
		TestBed.tick();
		const rows = page.tableConfig().data as unknown as Record<string, unknown>[];
		expect(rows[0]).toMatchObject({
			consumer_name: 'Asha',
			product_name: 'Red',
			review: 'Lovely — Soft drape',
			photo_count: 1,
		});
		expect(rows[1]).toMatchObject({ product_review_image: null, consumer_name: 'u1', product_name: 'p1' });
		expect(rows[2]).toMatchObject({ product_review_image: null });
		page.onTableChange({ page: 1 });
	});

	it('opens the photos', async () => {
		const { page, modal } = setup();
		await page.onActionClicked({
			actionToPerform: 'photos',
			data: { source: { photos: [{ assetId: 'a' }] } },
		} as never);
		expect(page.openPhotos()).toEqual([{ assetId: 'a' }]);
		expect(modal.open).toHaveBeenCalledOnce();
	});

	it('ignores an unknown action', async () => {
		const { page, gateway } = setup();
		await page.onActionClicked({ actionToPerform: 'other', data: {} } as never);
		expect(gateway.moderate).not.toHaveBeenCalled();
	});

	it('approves and rejects, then refreshes', async () => {
		const { page, gateway, queries, notification } = setup();
		await page.onActionClicked({ actionToPerform: 'approve', data: { id: 'r1' } } as never);
		expect(gateway.moderate).toHaveBeenCalledWith('r1', 'approve');
		expect(notification.showSuccess).toHaveBeenLastCalledWith('review_approved');
		await page.onActionClicked({ actionToPerform: 'reject', data: { id: 'r1' } } as never);
		expect(notification.showSuccess).toHaveBeenLastCalledWith('review_rejected');
		expect(queries.invalidateQueries).toHaveBeenCalledTimes(2);
	});

	it('says when moderation fails', async () => {
		const { page, gateway, notification } = setup();
		gateway.moderate.mockReturnValue(throwError(() => new Error('down')) as never);
		await page.onActionClicked({ actionToPerform: 'approve', data: { id: 'r1' } } as never);
		expect(notification.showError).toHaveBeenCalledExactlyOnceWith('review_moderation_failed');
	});
});

describe('Redirects', () => {
	const rows = [
		{ id: '1', sourcePath: '/old', statusCode: 301, targetPath: '/new', reason: 'manual' },
		{ id: '2', sourcePath: '/gone', statusCode: 410, reason: 'slug_change' },
	];
	const langChanges$ = new BehaviorSubject('en');
	const setup = (url = '/redirect', answer: unknown = of(rows)) => {
		const api = {
			list: vi.fn(() => answer),
			remove: vi.fn(() => of(undefined)),
			save: vi.fn(() => of({})),
		};
		// The page reads `?source=` from its route (the Release Console's Add redirect link).
		const [path = '', query = ''] = url.split('?');
		const route = {
			snapshot: {
				queryParamMap: convertToParamMap(Object.fromEntries(new URLSearchParams(query))),
				url: path
					.split('/')
					.filter(Boolean)
					.slice(1)
					.map((segment) => ({ path: segment })),
			},
		};
		return {
			...render(
				Redirect,
				[
					{ provide: RedirectService, useValue: api },
					{ provide: ActivatedRoute, useValue: route },
					{
						provide: TranslocoService,
						useValue: {
							translate: (key: string, _params?: object, lang = langChanges$.value) => `${lang}:${key}`,
							langChanges$,
							selectTranslation: () => langChanges$.pipe(map((lang) => ({ lang }))),
							getActiveLang: () => langChanges$.value,
						},
					},
				],
				url,
			),
			api,
		};
	};

	it('starts a new redirect from the path the Release Console sends', () => {
		expect(setup('/redirect/create?source=/missing/page').page.form.getRawValue().sourcePath).toBe('/missing/page');
		// Only a path, and only on the create screen.
		expect(setup('/redirect/create?source=https://x.test/a').page.form.getRawValue().sourcePath).toBe('');
		expect(setup('/redirect?source=/missing/page').page.form.getRawValue().sourcePath).toBe('');
	});

	it('loads the list and knows its mode', () => {
		const { page } = setup();
		expect(page.tableConfig().total).toBe(2);
		expect(page.formOnly()).toBe(false);
		expect(setup('/redirect/create').page.formOnly()).toBe(true);
	});

	it('shows nothing when the list fails', () => {
		expect(
			setup(
				'/redirect',
				throwError(() => new Error('down')),
			).page.tableConfig().total,
		).toBe(0);
	});

	it('fills the form from the address, locking automatic rows', () => {
		const manual = setup(`/redirect/edit/${encodeURIComponent('/old')}?x=1`).page;
		expect(manual.form.getRawValue()).toMatchObject({ sourcePath: '/old', statusCode: '301', targetPath: '/new' });
		expect(manual.form.controls.sourcePath.disabled).toBe(false);
		const automatic = setup(`/redirect/edit/${encodeURIComponent('/gone')}`).page;
		expect(automatic.form.controls.sourcePath.disabled).toBe(true);
		expect(automatic.form.getRawValue().targetPath).toBe('');
		const unknown = setup('/redirect/edit/nope').page;
		expect(unknown.form.getRawValue().sourcePath).toBe('');
	});

	it('filters by text and reason', () => {
		const { page } = setup();
		page.onTableChange({ search: 'NEW' });
		expect(page.tableConfig().total).toBe(1);
		page.onTableChange();
		expect(page.tableConfig().total).toBe(2);
		page.setReason('slug_change');
		expect(page.tableConfig().total).toBe(1);
	});

	it('says each reason and kind of record in the filter’s words, in the reader’s language', () => {
		const written = [
			{ id: '1', sourcePath: '/a', statusCode: 410, reason: 'legacy_woo' },
			{ id: '2', sourcePath: '/b', statusCode: 410, reason: 'product_archived', entityType: 'product' },
			{ id: '3', sourcePath: '/c', statusCode: 301, reason: 'slug_change', entityType: 'blog_post' },
			{ id: '4', sourcePath: '/d', statusCode: 301, reason: 'other_code', entityType: 'other_kind' },
		];
		const { page } = setup('/redirect', of(written));
		const shown = () => page.tableConfig().data?.map((row) => [row.reasonText, row.entityText]);
		expect(shown()).toEqual([
			['en:legacy', ''],
			['en:discontinue', 'en:product'],
			['en:rename', 'en:blog'],
			['en:other_code', 'en:other_kind'],
		]);
		// The search reads the words on the page.
		page.onTableChange({ search: 'legacy' });
		expect(page.tableConfig().data?.map((row) => row.sourcePath)).toEqual(['/a']);
		langChanges$.next('bn');
		expect(shown()).toEqual([['bn:legacy', '']]);
		langChanges$.next('en');
	});

	it.each(['en', 'bn'])('has a word for every reason the API writes, in %s', (lang) => {
		const words = JSON.parse(
			readFileSync(resolve(__dirname, `../../../public/assets/i18n/${lang}.json`), 'utf8'),
		) as Record<string, string>;
		expect(REDIRECT_REASONS.map(({ value }) => value).sort()).toEqual([...SeoRedirectReason.options].sort());
		expect(REDIRECT_REASONS.filter(({ key }) => !words[key])).toEqual([]);
	});

	it('offers every reason in the filter in words, and follows the language', () => {
		const { page } = setup();
		const keys = ['all', ...REDIRECT_REASONS.map(({ key }) => key)];
		expect(page.reasons().map(({ value }) => value)).toEqual(['', ...REDIRECT_REASONS.map(({ value }) => value)]);
		expect(page.reasons().map(({ label }) => label)).toEqual(keys.map((key) => `en:${key}`));
		langChanges$.next('bn');
		TestBed.tick();
		expect(page.reasons().map(({ label }) => label)).toEqual(keys.map((key) => `bn:${key}`));
		langChanges$.next('en');
	});

	it('edits and deletes a row', () => {
		const { page, router, api } = setup();
		page.onAction({ actionToPerform: 'edit', data: rows[0] } as never);
		expect(router.navigate).toHaveBeenCalledWith(['/redirect/edit', encodeURIComponent('/old')]);
		page.onAction({ actionToPerform: 'delete', data: rows[0] } as never);
		expect(api.remove).toHaveBeenCalledWith('/old');
		expect(api.list).toHaveBeenCalledTimes(2);
		page.onAction({ actionToPerform: 'other', data: rows[0] } as never);
	});

	it('saves each status, dropping the target for a 410', () => {
		const { page, api } = setup();
		page.save();
		expect(api.save).not.toHaveBeenCalled();
		for (const [statusCode, expected] of [
			['301', 301],
			['302', 302],
			['410', 410],
		] as const) {
			page.form.patchValue({ sourcePath: '/a', statusCode, targetPath: '/b' });
			page.save();
			expect(api.save.mock.lastCall).toBeDefined();
			expect((api.save.mock.lastCall as unknown[])[0]).toMatchObject({ statusCode: expected });
		}
		expect((api.save.mock.lastCall as unknown[])[0]).toMatchObject({ targetPath: undefined });
		expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/redirect']);
	});

	it('names the copy a row was made from, and none for a new one or under another old address', () => {
		const updatedAt = '2027-01-01T04:30:00.000Z';
		const open = (url: string, row: object = { updatedAt }) => {
			const { page, api } = setup(url, of([{ ...rows[0], ...row }]));
			return (sourcePath: string) => {
				page.form.patchValue({ sourcePath, targetPath: '/b' });
				page.save();
				return (api.save.mock.lastCall as unknown as [{ expectedUpdatedAt: string | null }])[0]
					.expectedUpdatedAt;
			};
		};
		const edit = `/redirect/edit/${encodeURIComponent('/old')}`;
		expect([open(edit)('/old'), open(edit)('/other')]).toEqual([updatedAt, null]);
		expect([open(edit, {})('/old'), open('/redirect/create')('/old')]).toEqual([null, null]);
	});

	it('says when a save is refused', () => {
		const { page, api } = setup();
		api.save.mockReturnValue(throwError(() => new Error('refused')) as never);
		page.form.patchValue({ sourcePath: '/a' });
		page.save();
		expect(page.error()).toBe('redirect_rejected');
		api.save.mockReturnValue(throwError(() => refusedWith('redirect_would_loop')) as never);
		page.save();
		expect(page.error()).toBe('refused_redirect_would_loop');
	});
});

describe('Add-on templates', () => {
	const chest = { code: 'chest', label: { en: 'Chest', bn: 'বুক' }, unit: 'in', min: 24, max: 50, step: 0.5 };
	const rows = [
		{
			code: 'fall',
			label: { en: 'Fall', bn: 'ভাঁজ' },
			priceINR: 100,
			fields: [chest],
			sizeGuide: [{ size: 'M', values: { chest: 36 } }],
		},
	];
	const setup = (url = '/addon-template', answer: unknown = of(rows)) => {
		const api = { list: vi.fn(() => answer), remove: vi.fn(() => of(undefined)), save: vi.fn(() => of({})) };
		const deps = [signedIn('product.edit', 'product.price'), { provide: AddonTemplateService, useValue: api }];
		return { ...render(AddonTemplate, deps, url), api };
	};

	it('loads the list, or nothing on failure', () => {
		expect(setup().page.tableConfig().data).toEqual([{ ...rows[0], id: 'fall', name: 'Fall' }]);
		const bare = setup('/addon-template', of([{ code: 'x', label: {}, priceINR: 0, fields: [] }]));
		expect(bare.page.tableConfig().data[0]).toMatchObject({ name: 'x' });
		expect(
			setup(
				'/addon-template',
				throwError(() => new Error('down')),
			).page.tableConfig().total,
		).toBe(0);
	});

	it('fills the form from the address', () => {
		const { page } = setup('/addon-template/edit/fall?x=1');
		expect(page.form.getRawValue()).toMatchObject({ code: 'fall', label: 'Fall', priceINR: 100 });
		expect(page.measures()).toEqual([chest]);
		expect(page.gaps()).toEqual({ en: [], bn: [] });
		expect(setup('/addon-template/edit/none').page.form.getRawValue().code).toBe('');
		expect(setup('/addon-template/create').page.formOnly()).toBe(true);
	});

	it('finds a template that has no English name by its code', () => {
		const { page } = setup('/addon-template', of([{ code: 'bare', label: {}, priceINR: 0, fields: [] }]));
		page.onTableChange({ search: 'bare' });
		expect(page.tableConfig().total).toBe(1);
	});

	it('edits fields in the language on screen, and counts what is missing', () => {
		const { page } = setup('/addon-template/create');
		expect(page.gaps()).toEqual({ en: [], bn: [] });
		expect(page.onSourceLanguage).toBe(true);
		page.addField();
		page.addField();
		page.setLabel(0, page.measures()[0] as never, 'Waist');
		page.setUnit(0, 'cm');
		page.setUnit(1, 'in');
		page.setLimit(0, 'min', '22');
		page.setLimit(0, 'max', '');
		expect(page.measures()[0]).toMatchObject({ label: { en: 'Waist' }, unit: 'cm', min: 22, max: null });
		expect(page.guide(page.measures()[0] as never)).toBe('Waist');
		expect(page.guide(page.measures()[1] as never)).toBe('');
		page.switchLanguage('bn');
		expect(page.onSourceLanguage).toBe(false);
		page.setLabel(0, page.measures()[0] as never, 'কোমর');
		expect(page.measures()[0]?.label).toEqual({ en: 'Waist', bn: 'কোমর' });
		expect(page.gaps()['bn']?.length).toBe(2);
		page.removeField(1);
		expect(page.measures()).toHaveLength(1);
	});

	it('filters by text', () => {
		const { page } = setup();
		page.onTableChange({ search: 'zzz' });
		expect(page.tableConfig().total).toBe(0);
		page.onTableChange();
		expect(page.tableConfig().total).toBe(1);
	});

	it('edits under whichever section it was opened from, and deletes', () => {
		const { page, router, api } = setup();
		page.onAction({ actionToPerform: 'edit', data: rows[0] } as never);
		expect(router.navigate).toHaveBeenCalledWith(['/addon-template', 'edit', 'fall']);
		const other = setup('/measurement');
		other.page.edit(rows[0] as never);
		expect(other.router.navigate).toHaveBeenCalledWith(['/measurement', 'edit', 'fall']);
		page.onAction({ actionToPerform: 'delete', data: rows[0] } as never);
		expect(api.remove).toHaveBeenCalledWith('fall');
		page.onAction({ actionToPerform: 'other', data: rows[0] } as never);
	});

	it('needs an English name and a code, then saves and returns to the list', () => {
		const { page, api, router } = setup('/measurement/create');
		page.switchLanguage('bn');
		page.save();
		expect(page.onSourceLanguage).toBe(true);
		expect(page.form.controls.label.errors).toEqual({ required: true });
		page.form.patchValue({ label: 'Blouse' });
		page.save();
		expect(api.save).not.toHaveBeenCalled();
		page.form.patchValue({ code: 'c', priceINR: '50' as never });
		page.addField();
		page.addField();
		page.setLabel(0, page.measures()[0] as never, 'Upper Arm');
		page.save();
		expect((api.save.mock.lastCall as unknown[])[0]).toMatchObject({
			code: 'c',
			label: { en: 'Blouse' },
			priceINR: 50,
			fields: [{ code: 'upper-arm', label: { en: 'Upper Arm' } }],
		});
		expect(router.navigate).toHaveBeenLastCalledWith(['/measurement']);
	});

	it('keeps the code of a saved field', () => {
		const { page, api } = setup('/addon-template/edit/fall');
		page.save();
		expect((api.save.mock.lastCall as unknown[])[0]).toMatchObject({
			fields: [{ code: 'chest' }],
			expectedUpdatedAt: null,
		});
		const updatedAt = '2027-01-01T04:30:00.000Z';
		const read = setup('/addon-template/edit/fall', of([{ ...rows[0], updatedAt }]));
		read.page.save();
		expect((read.api.save.mock.lastCall as unknown[])[0]).toMatchObject({ expectedUpdatedAt: updatedAt });
	});

	it('edits the size guide, and saves only named sizes and fields that still exist', () => {
		const { page, api } = setup('/addon-template/edit/fall');
		const [field] = page.measures();
		expect(page.fieldCode(field as never)).toBe('chest');
		expect(page.fieldCode({ code: '', label: { en: 'Upper Arm' } } as never)).toBe('upper-arm');
		page.addGuideRow();
		page.addGuideRow();
		page.setGuideSize(1, ' L ');
		page.setGuideValue(1, 'chest', '40');
		page.setGuideValue(1, 'gone', '1');
		page.setGuideValue(0, 'chest', '');
		page.setGuideValue(0, 'chest', '38');
		page.removeGuideRow(2);
		page.save();
		expect((api.save.mock.lastCall as unknown[])[0]).toMatchObject({
			sizeGuide: [
				{ size: 'M', values: { chest: 38 } },
				{ size: 'L', values: { chest: 40 } },
			],
		});
	});

	it('jumps to a field from the language to-do list', () => {
		vi.useFakeTimers();
		const { page } = setup('/addon-template/edit/fall');
		const input = document.createElement('input');
		input.id = 'field_0';
		document.body.appendChild(input);
		page.setLabel(0, page.measures()[0] as never, 'Chest');
		page.openLanguageGap({ key: 'field_0', locale: 'bn' });
		vi.runAllTimers();
		expect(page.text.locale()).toBe('bn');
		expect(document.activeElement).toBe(input);
		input.remove();
		vi.useRealTimers();
	});

	it('lists a field with no English name by its place', () => {
		const { page } = setup('/measurement/create');
		page.addField();
		expect(page.gaps()['en']).toContainEqual({ key: 'field_0', label: 'measurement_field', name: '1' });
	});
});
