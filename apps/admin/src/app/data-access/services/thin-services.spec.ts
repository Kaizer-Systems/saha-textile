import { HttpClient } from '@angular/common/http';
import { NgZone, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AddonTemplateService } from './addon-template.service';
import { AttachmentService } from './attachment.service';
import { AuthService } from './auth.service';
import { BlogService } from './blog.service';
import { CartService } from './cart.service';
import { CategoryService } from './category.service';
import { CountryService } from './country.service';
import { CouponService } from './coupon.service';
import { CurrencyService } from './currency.service';
import { CustomerLedgerService } from './customer-ledger.service';
import { DashboardService } from './dashboard.service';
import { ErrorService } from './error.service';
import { FaqService } from './faq.service';
import { LoggingService } from './logging.service';
import { NavService } from './nav.service';
import { NotificationService } from './notification.service';
import { OrderStatusService } from './order-status.service';
import { OrderService } from './order.service';
import { PageService } from './page.service';
import { PointService } from './point.service';
import { ProductService } from './product.service';
import { RedirectService } from './redirect.service';
import { RefundService } from './refund.service';
import { ReviewService } from './review.service';
import { SettingService } from './setting.service';
import { ShippingService } from './shipping.service';
import { StateService } from './state.service';
import { TagService } from './tag.service';
import { TaxService } from './tax.service';
import { ThemeOptionService } from './theme-option.service';

const http = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
const lastUrl = (call: typeof http.get) => String(call.mock.lastCall?.[0]);

beforeEach(() => {
	for (const call of Object.values(http)) call.mockReset().mockReturnValue(of({}));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
});

describe('read services', () => {
	it.each<[string, () => unknown, string]>([
		['attachments', () => TestBed.inject(AttachmentService).getAttachments({ a: 1 }), '/media.json'],
		['coupons', () => TestBed.inject(CouponService).getCoupons({ a: 1 }), '/coupon.json'],
		['currencies', () => TestBed.inject(CurrencyService).getCurrencies({ a: 1 }), '/currency.json'],
		['ledger', () => TestBed.inject(CustomerLedgerService).getUserTransaction({ a: 1 }), '/wallet.json'],
		['order status', () => TestBed.inject(OrderStatusService).getOrderStatus({ a: 1 }), '/order-status.json'],
		['orders', () => TestBed.inject(OrderService).getOrders({ a: 1 }), '/order.json'],
		['pages', () => TestBed.inject(PageService).getPages({ a: 1 }), '/page.json'],
		['points', () => TestBed.inject(PointService).getUserTransaction({ a: 1 }), '/point.json'],
		['products', () => TestBed.inject(ProductService).getProducts({ a: 1 }), '/product.json'],
		['refunds', () => TestBed.inject(RefundService).getRefunds({ a: 1 }), '/refund.json'],
		['reviews', () => TestBed.inject(ReviewService).getReviews({ a: 1 }), '/review.json'],
		['taxes', () => TestBed.inject(TaxService).getTaxes({ a: 1 }), '/tax.json'],
	])('%s passes its parameters', (_name, call, path) => {
		call();
		expect(lastUrl(http.get)).toContain(path);
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { a: 1 } });
	});

	it('sends only the chosen period and category to the dashboard API', () => {
		const dashboard = TestBed.inject(DashboardService);
		dashboard.getRevenue({ period: 'last_month' });
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { period: 'last_month' } });
		dashboard.getOrders({ period: 'custom', from: '2026-01-01', to: '2026-02-01' });
		expect(http.get.mock.lastCall?.[1]).toEqual({
			params: { period: 'custom', from: '2026-01-01', to: '2026-02-01' },
		});
		dashboard.getStock('cat');
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { categoryId: 'cat' } });
		dashboard.getStock();
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: {} });
	});

	it('reads blog categories and tags from the blog API', async () => {
		const term = { id: 'b1', slug: 'guides', name: { en: 'Guides' }, description: {}, status: 'live' };
		http.get.mockReturnValue(of([term]));
		const categories = await firstValueFrom(TestBed.inject(CategoryService).getCategories({ type: 'post' }));
		expect(lastUrl(http.get)).toContain('/admin/blog/categories');
		expect(categories).toMatchObject({
			total: 1,
			data: [{ id: 'b1', name: 'Guides', type: 'post', status: true }],
		});
		const tags = await firstValueFrom(TestBed.inject(TagService).getTags());
		expect(lastUrl(http.get)).toContain('/admin/blog/tags');
		expect(tags).toMatchObject({ total: 1, data: [{ id: 'b1', name: 'Guides', type: 'post', status: '1' }] });
		http.get.mockReturnValue(of([{ ...term, name: {}, description: {}, status: 'draft' }]));
		const bare = await firstValueFrom(TestBed.inject(TagService).getTags());
		expect(bare.data[0]).toMatchObject({ name: 'guides', description: '', status: '0' });
	});

	it('reads and writes blog posts through the admin blog API', async () => {
		const blogs = TestBed.inject(BlogService);
		const row = {
			post: {
				id: 'blg_1',
				slug: 'real-banarasi',
				title: {},
				status: 'live',
				publishedAt: '2026-11-08T00:00:00.000Z',
			},
			cover: { id: 'm', url: 'https://cdn/x' },
			shareImage: null,
		};
		http.get.mockReturnValue(
			of({
				items: [row, { ...row, cover: null, post: { ...row.post, status: 'draft', title: { en: 'Real' } } }],
				total: 2,
			}),
		);
		const page = await firstValueFrom(blogs.getBlogs({ page: 2, paginate: 500, search: ' silk ' }));
		expect(lastUrl(http.get)).toContain('/admin/blog/posts');
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { page: '2', pageSize: '100', search: 'silk' } });
		expect(page.data.map((blog) => [blog.title, blog.status, blog.blog_thumbnail])).toEqual([
			['real-banarasi', '1', { original_url: 'https://cdn/x' }],
			['Real', '0', null],
		]);
		await firstValueFrom(blogs.getBlogs());
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { page: '1', pageSize: '20' } });
		blogs.getPost('blg 1');
		expect(lastUrl(http.get)).toContain('/admin/blog/posts/blg%201');
		blogs.savePost(null, {} as never);
		expect(lastUrl(http.post)).toMatch(/\/admin\/blog\/posts$/);
		blogs.savePost('blg_1', {} as never);
		expect(lastUrl(http.post)).toContain('/admin/blog/posts/blg_1');
		blogs.goLive('blg_1');
		expect(lastUrl(http.post)).toContain('/posts/blg_1/go-live');
		blogs.setStatus('blg_1', 'draft');
		expect(http.post.mock.lastCall?.[1]).toEqual({ status: 'draft' });
		blogs.deletePost('blg_1');
		expect(lastUrl(http.delete)).toContain('/admin/blog/posts/blg_1');
		blogs.getTerms('tags');
		expect(lastUrl(http.get)).toContain('/admin/blog/tags');
		blogs.saveTerm('categories', null, {} as never);
		expect(lastUrl(http.post)).toMatch(/\/admin\/blog\/categories$/);
		blogs.saveTerm('tags', 't 1', {} as never);
		expect(lastUrl(http.post)).toContain('/admin/blog/tags/t%201');
		blogs.deleteTerm('categories', 'c1');
		expect(lastUrl(http.delete)).toContain('/admin/blog/categories/c1');
	});

	it.each<[string, () => unknown, string]>([
		[
			'revenue',
			() => TestBed.inject(DashboardService).getRevenue({ period: 'last_month' }),
			'/admin/dashboard/revenue',
		],
		[
			'months',
			() => TestBed.inject(DashboardService).getMonthlyRevenue({ period: 'last_fy' }),
			'/admin/dashboard/revenue/monthly',
		],
		['sales by store', () => TestBed.inject(DashboardService).getSalesByStore(), '/admin/dashboard/sales-by-store'],
		[
			'orders',
			() => TestBed.inject(DashboardService).getOrders({ period: 'last_month' }),
			'/admin/dashboard/orders',
		],
		['recent orders', () => TestBed.inject(DashboardService).getRecentOrders(), '/admin/dashboard/orders/recent'],
		['customers', () => TestBed.inject(DashboardService).getCustomers(), '/admin/dashboard/customers'],
		['reviews', () => TestBed.inject(DashboardService).getReviews(), '/admin/dashboard/reviews'],
		[
			'top products',
			() => TestBed.inject(DashboardService).getTopProducts({ period: 'today' }),
			'/admin/dashboard/top-products',
		],
		['stock', () => TestBed.inject(DashboardService).getStock(), '/admin/dashboard/stock'],
		['cart', () => TestBed.inject(CartService).getCartItems(), '/cart.json'],
		['countries', () => TestBed.inject(CountryService).getCountries(), '/country.json'],
		['counts', () => TestBed.inject(DashboardService).getStatisticsCount(), '/count.json'],
		['chart', () => TestBed.inject(DashboardService).getRevenueChart(), '/chart.json'],
		['badges', () => TestBed.inject(NavService).getBadges(), '/badge.json'],
		['settings', () => TestBed.inject(SettingService).getSettingOption(), '/setting.json'],
		['backend settings', () => TestBed.inject(SettingService).getBackendSettingOption(), '/setting.json'],
		['states', () => TestBed.inject(StateService).getStates(), '/state.json'],
		['theme options', () => TestBed.inject(ThemeOptionService).getThemeOption(), '/theme-option.json'],
	])('%s reads its file', (_name, call, path) => {
		call();
		expect(lastUrl(http.get)).toContain(path);
	});

	it('wraps the shipping list with its total', async () => {
		http.get.mockReturnValue(of([{ id: 1 }]));
		await expect(firstValueFrom(TestBed.inject(ShippingService).getShippings())).resolves.toEqual({
			data: [{ id: 1 }],
			total: 1,
		});
	});

	it('creates the empty auth service', () => {
		expect(TestBed.inject(AuthService)).toBeInstanceOf(AuthService);
	});
});

describe('AddonTemplateService', () => {
	it('lists, saves and removes', () => {
		const service = TestBed.inject(AddonTemplateService);
		service.list();
		expect(lastUrl(http.get)).toMatch(/\/admin\/catalog\/addon-templates$/);
		const fall = { code: 'fall', label: { en: 'Fall' }, priceINR: 100, fields: [], sizeGuide: [] };
		service.save({ ...fall, expectedUpdatedAt: null });
		expect(http.post.mock.lastCall?.[1]).toMatchObject({ code: 'fall' });
		service.remove('fall pico');
		expect(lastUrl(http.delete)).toMatch(/addon-templates\/fall%20pico$/);
	});
});

describe('RedirectService', () => {
	it('lists, saves and removes by source path', () => {
		const service = TestBed.inject(RedirectService);
		service.list();
		expect(lastUrl(http.get)).toMatch(/\/admin\/catalog\/redirects$/);
		service.save({ sourcePath: '/a', statusCode: 301, targetPath: '/b', reason: 'x', expectedUpdatedAt: null });
		expect(http.post.mock.lastCall?.[1]).toMatchObject({ sourcePath: '/a' });
		service.remove('/a');
		expect(http.delete.mock.lastCall?.[1]).toEqual({ params: { sourcePath: '/a' } });
	});
});

describe('FaqService', () => {
	const service = () => TestBed.inject(FaqService);
	const row = {
		id: 'f1',
		question: { en: 'Q', bn: 'প্র' },
		answer: { en: 'A' },
		status: 'live',
		scope: 'global',
		categoryIds: [],
		productIds: [],
	};

	it('maps each row for the table', async () => {
		http.get.mockReturnValue(
			of({
				items: [
					{ ...row, updatedAt: '2027-01-01T04:30:00.000Z' },
					{ ...row, id: 'f0', question: { en: 'Q' }, answer: { en: 'A', bn: 'উ' }, status: 'draft' },
				],
				total: 2,
			}),
		);
		const page = await firstValueFrom(service().getFaqs({ page: 1 }));
		expect(page.total).toBe(2);
		// Its own id, never its place: the place moves when another question is added or deleted.
		expect(page.data[0]).toMatchObject({ id: 'f1', titleBn: 'প্র', descriptionBn: '', status: true });
		expect(page.data[1]).toMatchObject({ id: 'f0', titleBn: '', descriptionBn: 'উ', status: false });
		expect(page.data.map((one) => one.updatedAt)).toEqual(['2027-01-01T04:30:00.000Z', undefined]);
	});

	it('saves a full row', () => {
		service().save({
			id: 'f 1',
			updatedAt: '2027-01-01T04:30:00.000Z',
			title: 'Q',
			description: 'A',
			titleBn: 'প্র',
			descriptionBn: 'উ',
			status: true,
			scope: 'product' as never,
			categoryIds: ['c'],
			productIds: ['p'],
		});
		expect(lastUrl(http.post)).toMatch(/\/admin\/catalog\/faq\/f%201$/);
		expect(http.post.mock.lastCall?.[1]).toEqual({
			expectedUpdatedAt: '2027-01-01T04:30:00.000Z',
			question: { en: 'Q', bn: 'প্র' },
			answer: { en: 'A', bn: 'উ' },
			scope: 'product',
			categoryIds: ['c'],
			productIds: ['p'],
			status: 'live',
		});
	});

	it('names no copy for a saved question that has no time of its own', () => {
		service().save({ id: 'f1', title: 'Q', description: 'A', status: false });
		expect(http.post.mock.lastCall?.[1]).toMatchObject({ expectedUpdatedAt: null });
	});

	it('fills the defaults for a minimal row, a new question without a copy', () => {
		service().save({ title: 'Q', description: 'A', status: false });
		expect(lastUrl(http.post)).toMatch(/\/admin\/catalog\/faq$/);
		expect(http.post.mock.lastCall?.[1]).not.toHaveProperty('expectedUpdatedAt');
		expect(http.post.mock.lastCall?.[1]).toMatchObject({
			question: { en: 'Q', bn: undefined },
			scope: 'global',
			categoryIds: [],
			productIds: [],
			status: 'draft',
		});
	});

	it('removes by id', () => {
		service().remove('f 1');
		expect(lastUrl(http.delete)).toMatch(/\/faq\/f%201$/);
	});
});

describe('ProductService catalogue', () => {
	const service = () => TestBed.inject(ProductService);

	it('sends only the parameters it was given', () => {
		service().getCatalogProducts({});
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: {} });
		service().getCatalogProducts({ search: 'silk', page: 2, pageSize: 10 });
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { search: 'silk', page: '2', pageSize: '10' } });
		service().getCatalogProducts({ ids: ['p1', 'p2'] });
		expect(http.get.mock.lastCall?.[1]).toEqual({ params: { ids: 'p1,p2' } });
	});

	it('reads, saves and retires a product, escaping its id', () => {
		service().getCatalogProduct('red saree');
		expect(lastUrl(http.get)).toMatch(/\/products\/red%20saree$/);
		service().getReplacementTargets();
		expect(lastUrl(http.get)).toMatch(/\/products\/replacement-targets$/);
		service().saveCatalogProduct('red saree', { name: 'x' } as never);
		expect(lastUrl(http.post)).toMatch(/\/products\/red%20saree$/);
		service().discontinueCatalogProduct('red', '/collections');
		expect(lastUrl(http.post)).toMatch(/\/red\/discontinue$/);
		expect(http.post.mock.lastCall?.[1]).toEqual({ replacementPath: '/collections' });
	});
});

describe('NotificationService', () => {
	const setup = () => {
		const toastr = { success: vi.fn(), error: vi.fn() };
		const modal = { dismissAll: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: HttpClient, useValue: http },
				{ provide: ToastrService, useValue: toastr },
				{ provide: NgbModal, useValue: modal },
			],
		});
		TestBed.inject(NgZone);
		return { service: TestBed.inject(NotificationService), toastr, modal };
	};

	it('shows a success, closes modals and tells subscribers', () => {
		const { service, toastr, modal } = setup();
		const seen: unknown[] = [];
		service.alertSubject.subscribe((value) => seen.push(value));
		service.showSuccess('Saved');
		expect(toastr.success).toHaveBeenCalledWith('Saved');
		expect(modal.dismissAll).toHaveBeenCalledOnce();
		expect(seen).toEqual([{ type: 'success', message: 'Saved' }]);
	});

	it('shows an error', () => {
		const { service, toastr } = setup();
		service.showError('Failed');
		expect(toastr.error).toHaveBeenCalledWith('Failed');
	});

	it.each(['', '  ', undefined as unknown as string])('stays quiet for %j', (message) => {
		const { service, toastr } = setup();
		service.showSuccess(message);
		service.showError(message);
		expect(toastr.success).not.toHaveBeenCalled();
		expect(toastr.error).not.toHaveBeenCalled();
	});

	it('stays quiet when switched off', () => {
		const { service, toastr } = setup();
		service.notification = false;
		service.showSuccess('x');
		service.showError('x');
		expect(toastr.success).not.toHaveBeenCalled();
		expect(toastr.error).not.toHaveBeenCalled();
	});

	it('reads the notifications', () => {
		const { service } = setup();
		service.getNotifications({ a: 1 });
		expect(lastUrl(http.get)).toContain('/notification.json');
	});
});

describe('ErrorService', () => {
	const service = (platform = 'browser') => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_ID, useValue: platform }] });
		return TestBed.inject(ErrorService);
	};

	it('says when the browser is offline, and never touches navigator on the server', () => {
		vi.stubGlobal('navigator', { onLine: false });
		expect(service().getClientErrorMessage(new Error('x'))).toBe('No internet connection.');
		expect(service('server').getClientErrorMessage(new Error('x'))).toBe('Something went wrong. Please try again.');
		vi.unstubAllGlobals();
	});

	it('reads the API message, or the generic one', () => {
		const refusal = { error: { code: 'x', message: 'Readable' } };
		expect(service().getClientErrorMessage(refusal)).toBe('Readable');
		expect(service().getClientErrorMessage(new Error('x'))).toBe('Something went wrong. Please try again.');
	});

	it('reads a server error, or its own message', () => {
		expect(
			service().getServerErrorMessage({ error: { code: 'x', message: 'Readable' }, message: 'raw' } as never),
		).toBe('Readable');
		expect(service().getServerErrorMessage({ message: 'raw' } as never)).toBe('raw');
	});
});

describe('LoggingService', () => {
	it('logs an error as an error', () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		TestBed.inject(LoggingService).logError('boom');
		expect(logged).toHaveBeenCalledWith('LoggingService: boom');
		logged.mockRestore();
	});
});
