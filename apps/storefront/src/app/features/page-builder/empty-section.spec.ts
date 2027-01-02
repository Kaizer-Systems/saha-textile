import { resolve } from 'node:path';

import { CUSTOM_ELEMENTS_SCHEMA, Component, input, signal } from '@angular/core';
import { DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlogService } from '@data-access/services/blog.service';
import { ProductService } from '@data-access/services/product.service';

import { PageLayout } from './page-layout';
import { PbBlogPosts } from './sections/pb-blog-posts';
import { PbNewsletter } from './sections/pb-newsletter';
import { PbProductRow } from './sections/pb-product-row';
import { PbRecentlyViewed } from './sections/pb-recently-viewed';
import { PbVideos } from './sections/pb-videos';

import type { ResolvedPageSectionView } from './page-builder.types';

const rails = { data: signal<unknown>(undefined), isPending: signal(false) };
const videos = signal<unknown>(undefined);

vi.mock('@data-access/queries/product.queries', () => ({ injectHomeRailsQuery: () => rails }));
vi.mock('@data-access/queries/youtube.queries', () => ({ injectVideoRailQuery: () => ({ data: videos }) }));

/**
 * The brief: "a product row or blog section with nothing in it: Not drawn" (FX-12). Its frame carries the space above
 * and below, so the shop's one rule for the frame is read from the stylesheet itself and asked of every section kind.
 */
const css = compile(resolve(__dirname, '../../../scss/components/_render-near-screen.scss')).css;
const sheet = document.createElement('style');
sheet.textContent = css;
document.head.append(sheet);

const SPACE = ['padding-top', 'padding-bottom', 'margin-top', 'margin-bottom'];
const rules = [...(sheet.sheet as CSSStyleSheet).cssRules].filter(
	(rule): rule is CSSStyleRule =>
		'selectorText' in rule &&
		SPACE.every((side) => /^0(px)?$/.test((rule as CSSStyleRule).style.getPropertyValue(side))),
);
const drawn = (frame: Element) => !rules.some((rule) => frame.matches(rule.selectorText));

/** The page around the layout: the rule names the layout's own element. */
@Component({ selector: 'app-page', imports: [PageLayout], template: '<app-page-layout [sections]="sections()" />' })
class Page {
	readonly sections = input.required<ResolvedPageSectionView[]>();
}

const section = (type: string, over: Record<string, unknown> = {}) =>
	({
		id: type,
		type,
		title: 'Its title',
		description: null,
		subtitle: null,
		source: null,
		sourceIds: [],
		cards: 8,
		leaveOutSoldOut: false,
		pieces: [],
		products: [],
		screens: { phone: true, tablet: true, computer: true },
		look: { spaceAbove: 'xl', spaceBelow: 'm', width: 'page', align: 'start', background: 'none' },
		...over,
	}) as unknown as ResolvedPageSectionView;

const card = {
	id: 'p1',
	slug: 'p1',
	title: 'Saree',
	path: '/product/p1',
	price: { kind: 'single', sellingINR: 900, mrpINR: 1000, percentOff: 10 },
	badges: [],
	sku: 'P1',
	image: null,
	inStock: true,
	madeToOrder: false,
};

describe('a Page Builder section with nothing in it', () => {
	let posts: unknown[];
	let answered: boolean;
	const kinds = [PbProductRow, PbVideos, PbBlogPosts, PbRecentlyViewed, PbNewsletter];

	/** The page of these sections, each one's code arrived; `asked` leaves them waiting for the screen to come near. */
	const page = async (sections: ResolvedPageSectionView[], arrived = true) => {
		TestBed.resetTestingModule();
		const client = new QueryClient();
		TestBed.configureTestingModule({
			deferBlockBehavior: DeferBlockBehavior.Manual,
			providers: [
				provideTanStackQuery(client),
				{ provide: BlogService, useValue: { getBlogs: () => (answered ? of({ data: posts }) : NEVER) } },
				{
					provide: ProductService,
					useValue: { cardsFor: (slugs: string[]) => of(slugs.map((slug) => ({ slug }))) },
				},
			],
		});
		TestBed.overrideComponent(PageLayout, { set: { imports: kinds, schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
		for (const kind of kinds) {
			TestBed.overrideComponent(kind, { set: { imports: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
		}
		const fixture = TestBed.createComponent(Page);
		fixture.componentRef.setInput('sections', sections);
		fixture.detectChanges();
		if (arrived) for (const block of await fixture.getDeferBlocks()) await block.render(DeferBlockState.Complete);
		// The posts are asked for by the section itself: their answer is on the page before it is looked at.
		if (answered) await vi.waitFor(() => expect(client.isFetching()).toBe(0));
		await new Promise((next) => setTimeout(next));
		fixture.detectChanges();
		const host: HTMLElement = fixture.nativeElement;
		document.body.replaceChildren(host);
		return [...host.querySelectorAll('section')].map(drawn);
	};

	beforeEach(() => {
		posts = [];
		answered = true;
		rails.data.set(undefined);
		rails.isPending.set(false);
		videos.set(undefined);
		localStorage.clear();
	});
	afterEach(() => document.body.replaceChildren());

	const rows = [
		['a row of products I choose', section('product_row', { source: 'picked' })],
		['a row by category', section('product_row', { source: 'category' })],
		['a row by tag', section('product_row', { source: 'tag' })],
		['a shared row', section('product_row', { source: 'bestsellers' })],
		['the videos', section('youtube_videos')],
		['the blog posts', section('blog_posts')],
		['the blog posts, none of the chosen ones live', section('blog_posts', { sourceIds: ['gone'] })],
	] as const;

	it.each(rows)('%s: neither the section nor its space is drawn, first on the page or lower down', async (_, row) => {
		expect(await page([row])).toEqual([false]);
		expect(await page([section('newsletter'), { ...row, id: 'second' }])).toEqual([true, false]);
	});

	it('what the shopper viewed: no space before the first product is opened, its space after', async () => {
		const viewed = [section('newsletter'), section('recently_viewed')];
		expect(await page(viewed)).toEqual([true, false]);
		localStorage.setItem('st_recent', JSON.stringify([{ slug: 'red-saree', at: 1 }]));
		expect(await page(viewed)).toEqual([true, true]);
	});

	it('keeps the space of every section with something in it', async () => {
		posts = [{ id: 'b1' }];
		videos.set([{ videoId: 'v1' }]);
		rails.data.set({ bestsellers: [{ slug: 'p1' }] });
		const filled = [
			section('product_row', { source: 'picked', products: [card] }),
			section('product_row', { id: 'shared', source: 'bestsellers' }),
			section('youtube_videos'),
			section('blog_posts'),
			section('blog_posts', { id: 'chosen', sourceIds: ['b1'] }),
			section('newsletter'),
		];
		expect(await page(filled)).toEqual(filled.map(() => true));
	});

	it('holds the place of a section still on its way: its code, the shared rows or the posts', async () => {
		answered = false;
		rails.isPending.set(true);
		const waiting = [
			section('newsletter'),
			section('product_row', { source: 'on_sale' }),
			section('blog_posts'),
			section('youtube_videos'),
		];
		expect(await page(waiting, false)).toEqual([true, true, true, true]);
		expect((await page(waiting)).slice(0, 3)).toEqual([true, true, true]);
	});
});
