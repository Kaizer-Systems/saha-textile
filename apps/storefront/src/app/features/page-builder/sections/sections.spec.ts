import { CUSTOM_ELEMENTS_SCHEMA, PLATFORM_ID, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProductService } from '@data-access/services/product.service';

import { PbBanner } from './pb-banner';
import { PbBlogPosts } from './pb-blog-posts';
import { PbNewsletter } from './pb-newsletter';
import { PbPiece } from './pb-piece';
import { PbProductRow } from './pb-product-row';
import { PbPromos } from './pb-promos';
import { PbRecentlyViewed } from './pb-recently-viewed';
import { PbVideos } from './pb-videos';

const rails = { data: signal<unknown>(undefined), isPending: signal(true) };
const videos = signal<unknown>(undefined);
const asked = vi.hoisted(() => ({ placement: '' }));

vi.mock('@data-access/queries/blog.queries', () => ({
	injectBlogRow: (chosen: () => string[]) => ({ loading: signal(false), posts: () => chosen() }),
}));
vi.mock('@data-access/queries/product.queries', () => ({ injectHomeRailsQuery: () => rails }));
vi.mock('@data-access/queries/youtube.queries', () => ({
	injectVideoRailQuery: (placement: () => string) => {
		asked.placement = placement();
		return { data: videos };
	},
}));

const section = (over: Record<string, unknown> = {}) => ({
	look: { width: 'page' },
	pieces: [],
	...over,
});

const render = <T>(type: Type<T>, inputs: Record<string, unknown>, providers: unknown[] = []) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: providers as never[] });
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { fixture, part: fixture.componentInstance };
};

afterEach(() => {
	rails.data.set(undefined);
	rails.isPending.set(true);
	videos.set(undefined);
	localStorage.clear();
});

describe('Page Builder sections', () => {
	it('banner: Main first, the sides after it, sized for the arrangement', () => {
		const main = { name: 'main', pictures: [] };
		const side = (name: string) => ({ name, pictures: [] });
		const { part, fixture } = render(PbBanner, {
			section: section({ arrangement: 'hero_main_side', pieces: [side('right'), main], phoneSides: 'main_only' }),
		});
		expect(part.container()).toBe('container-fluid-lg');
		expect(part.main()).toBe(main);
		expect(part.sides()).toEqual([side('right')]);
		expect(part.mainColumn()).toBe('col-xl-9');
		expect(part.mainSizes()).toBe('(min-width: 1200px) 75vw, 100vw');
		expect(part.sidesColumn()).toBe('col-xl-3 d-none d-md-block');
		expect(part.sideColumn()).toBe('col-12');

		fixture.componentRef.setInput(
			'section',
			section({ arrangement: 'hero_two_sides', pieces: [side('top'), side('bottom')], look: { width: 'full' } }),
		);
		expect(part.main()).toBeNull();
		expect(part.mainColumn()).toBe('col-xl-8');
		expect(part.mainSizes()).toBe('(min-width: 1200px) 66vw, 100vw');
		expect(part.sidesColumn()).toBe('col-xl-4');
		expect(part.sideColumn()).toBe('col-6 col-xl-12');
		expect(part.container()).toBe('container-fluid px-0');
	});

	it('product row: the chosen row’s cards, up to the section’s count, while the rows load', () => {
		const { part, fixture } = render(PbProductRow, { section: section({ source: 'on_sale', cards: 2 }) });
		expect(part.loading()).toBe(true);
		expect(part.products()).toEqual([]);
		rails.isPending.set(false);
		rails.data.set({ newArrivals: [1, 2, 3], bestsellers: [4], featured: [5], sale: [6, 7, 8] });
		expect(part.loading()).toBe(false);
		expect(part.products()).toEqual([6, 7]);

		fixture.componentRef.setInput('section', section({ source: 'new_arrivals' }));
		expect(part.products()).toEqual([1, 2, 3]);
		fixture.componentRef.setInput('section', section({ source: 'trending' }));
		expect(part.products()).toEqual([]);
		fixture.componentRef.setInput('section', section({}));
		expect(part.products()).toEqual([]);
		rails.data.set({ newArrivals: [1] });
		fixture.componentRef.setInput('section', section({ source: 'bestsellers' }));
		expect(part.products()).toEqual([]);
		expect(part.container()).toBe('container-fluid-lg');
	});

	it('product row: leaves sold-out products out of the four shared rows when its switch says so', () => {
		const sale = [
			{ slug: 'gone', stock_status: 'out_of_stock' },
			{ slug: 'here', stock_status: 'in_stock' },
			{ slug: 'sold', stock_status: 'out_of_stock' },
			{ slug: 'left', stock_status: 'in_stock' },
			{ slug: 'more', stock_status: 'in_stock' },
		];
		rails.isPending.set(false);
		rails.data.set({ newArrivals: sale, bestsellers: sale, featured: sale, sale: sale.slice(0, 3) });
		const { part, fixture } = render(PbProductRow, {
			section: section({ source: 'new_arrivals', cards: 2, leaveOutSoldOut: true }),
		});
		const slugs = () => part.products().map((product) => product.slug);
		for (const source of ['new_arrivals', 'bestsellers', 'featured']) {
			fixture.componentRef.setInput('section', section({ source, cards: 2, leaveOutSoldOut: true }));
			expect(slugs()).toEqual(['here', 'left']);
		}
		// Nothing is fetched to fill it up: the row is shorter than its number of cards.
		fixture.componentRef.setInput('section', section({ source: 'on_sale', cards: 4, leaveOutSoldOut: true }));
		expect(slugs()).toEqual(['here']);
		fixture.componentRef.setInput('section', section({ source: 'on_sale', cards: 4, leaveOutSoldOut: false }));
		expect(slugs()).toEqual(['gone', 'here', 'sold']);
		rails.data.set({ sale: [sale[0]] });
		fixture.componentRef.setInput('section', section({ source: 'on_sale', cards: 4, leaveOutSoldOut: true }));
		expect(slugs()).toEqual([]);
	});

	describe('product row by category, by tag or of picked products', () => {
		const card = (id: string) => ({
			id,
			slug: id,
			title: `Saree ${id}`,
			path: `/product/${id}`,
			price: { kind: 'single', sellingINR: 900, mrpINR: 1000, percentOff: 10 },
			badges: ['sale'],
			sku: id.toUpperCase(),
			image: null,
			inStock: true,
			madeToOrder: false,
		});
		const products = [card('p3'), card('p1'), card('p2')];

		it('shows the cards that came with the page, in their order, as the home rows’ products, and waits for nothing', () => {
			const { part, fixture } = render(PbProductRow, {
				section: section({ source: 'picked', products, cards: 2 }),
			});
			// The home rows are still being asked for: this row has all it needs.
			expect(part.loading()).toBe(false);
			expect(part.products().map((product) => product.slug)).toEqual(['p3', 'p1']);
			expect(part.products()[0]).toMatchObject({
				name: 'Saree p3',
				price: 1000,
				sale_price: 900,
				is_sale_enable: 1,
				stock_status: 'in_stock',
			});
			rails.isPending.set(false);
			rails.data.set({ newArrivals: [1], bestsellers: [2], featured: [3], sale: [4] });
			for (const source of ['category', 'tag', 'picked']) {
				fixture.componentRef.setInput('section', section({ source, products, cards: null }));
				expect(part.products().map((product) => product.slug)).toEqual(['p3', 'p1', 'p2']);
			}
			// The four shared rows stay with the home rows, whatever their section carries.
			fixture.componentRef.setInput('section', section({ source: 'featured', products }));
			expect(part.products()).toEqual([3]);
		});

		it('is not drawn with nothing in it, nor from an older answer that has no cards', () => {
			TestBed.resetTestingModule();
			TestBed.overrideComponent(PbProductRow, { set: { imports: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
			const fixture = TestBed.createComponent(PbProductRow);
			const drawn = (over: Record<string, unknown>) => {
				fixture.componentRef.setInput('section', section({ source: 'category', title: 'Silk', ...over }));
				fixture.detectChanges();
				return fixture.nativeElement.querySelectorAll('app-theme-product').length;
			};
			expect(drawn({ products })).toBe(1);
			expect(drawn({ products: [] })).toBe(0);
			expect(drawn({})).toBe(0);
			// A shared row holds its place while the home rows are on their way.
			expect(drawn({ source: 'on_sale' })).toBe(1);
		});
	});

	describe('recently viewed', () => {
		const products = (
			cardsFor = vi.fn((slugs: string[]) => of(slugs.map((slug) => ({ slug })))),
			platform = 'browser',
		) =>
			[
				{ provide: ProductService, useValue: { cardsFor } },
				{ provide: PLATFORM_ID, useValue: platform },
			] as unknown[];

		it('fills in the cards the shopper viewed, after the page has painted', () => {
			localStorage.setItem('st_recent', JSON.stringify([{ slug: 'red-saree', at: 1 }]));
			const { part } = render(PbRecentlyViewed, { section: section({ look: { width: 'narrow' } }) }, products());
			TestBed.tick();
			expect(part.products()).toEqual([{ slug: 'red-saree' }]);
			expect(part.container()).toBe('container');
		});

		it('asks for nothing when nothing was viewed, or on the server', () => {
			const cardsFor = vi.fn(() => of([]));
			render(PbRecentlyViewed, { section: section() }, products(cardsFor));
			TestBed.tick();
			localStorage.setItem('st_recent', JSON.stringify([{ slug: 'red-saree', at: 1 }]));
			render(PbRecentlyViewed, { section: section() }, products(cardsFor, 'server'));
			TestBed.tick();
			expect(cardsFor).not.toHaveBeenCalled();
		});
	});

	it('videos: the home rail’s videos, none until they arrive', () => {
		const { part } = render(PbVideos, { section: section() });
		expect(asked.placement).toBe('home');
		expect(part.videos()).toEqual([]);
		videos.set([{ videoId: 'v1' }]);
		expect(part.videos()).toEqual([{ videoId: 'v1' }]);
		expect(part.container()).toBe('container-fluid-lg');
	});

	it('newsletter: the section’s words over the strip’s picture', () => {
		const { part, fixture } = render(PbNewsletter, { section: section({ title: 'Join', subtitle: 'News' }) });
		expect(part.data()).toEqual({
			title: 'Join',
			sub_title: 'News',
			image_url: 'assets/images/data/newsletter.jpg',
			status: true,
		});
		fixture.componentRef.setInput('section', section());
		expect(part.data()).toMatchObject({ title: '', sub_title: '' });
	});

	it('newsletter: a published strip names its revision and section; a preview’s draft names none', () => {
		const { part, fixture } = render(PbNewsletter, { section: section({ id: 'news', title: 'Join' }) });
		expect(part.writtenIn()).toBeNull();
		fixture.componentRef.setInput('revisionId', 'rev_1');
		expect(part.writtenIn()).toEqual({ revisionId: 'rev_1', sectionId: 'news' });
	});

	it('blog posts and promos: their container, and promos’ early picture switch', () => {
		const blog = render(PbBlogPosts, { section: section({ sourceIds: ['b2'] }) }).part;
		expect(blog.container()).toBe('container-fluid-lg');
		// Whether it has anything to draw is asked of the posts this section chose.
		expect(blog.row.posts()).toEqual(['b2']);
		expect(blog.slider).toBeTruthy();
		const promos = render(PbPromos, { section: section({ look: { width: 'full' } }), early: true }).part;
		expect(promos.container()).toBe('container-fluid px-0');
		expect(promos.early()).toBe(true);
	});

	it('piece: one picture place with its sizes and early flag', () => {
		const piece = { name: 'main', pictures: [] };
		const { part } = render(PbPiece, { piece });
		expect(part.piece()).toBe(piece);
		expect(part.early()).toBe(false);
		expect(part.sizes()).toBe('100vw');
	});
});
