import type { ContentBlock, PageSection, ScheduleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	layoutProblems,
	layoutStatus,
	liveEntry,
	nextSwitchAt,
	overlappingEntries,
	pageTypeRules,
	SECTION_COMMON_DEFAULTS,
	HOME_TEMPLATES,
	isHomeTemplate,
	templateSections,
	shopSections,
	nextContentChangeAt,
	sectionAllowed,
	showingNowOrLater,
	todaysHomePage,
	type LayoutCheckContext,
	type PageTypeRules,
	type TodaysHomeTitles,
} from '../src/page-builder/index';

const home = pageTypeRules('home') as PageTypeRules;
const both = { en: 'x', bn: 'y' };

/** A section with the contract's defaults (core reads contracts as types only). */
const sec = (fields: Record<string, unknown>): PageSection =>
	({ ...SECTION_COMMON_DEFAULTS, ...fields }) as unknown as PageSection;
const titled = (id: string, type: string, title: Record<string, string>, extra: object = {}) =>
	sec({ id, type, title, ...extra });

const context = (facts: Record<string, { ready: boolean; ratio: number | null }> = {}): LayoutCheckContext => ({
	rules: home,
	slot: 'main',
	shopLocales: ['en', 'bn'],
	picture: (id) => facts[id] ?? { ready: true, ratio: 3.38 },
});

const picture = (desktop: string, extra: object = {}) => ({
	images: { desktop, tablet: null, phone: null },
	localeImages: {},
	versions: {},
	containsText: false,
	heading: {},
	subheading: {},
	ctaLabel: {},
	spot: 'middle_start',
	ink: 'brand_dark',
	backing: 'none',
	link: null,
	alt: both,
	decorative: false,
	from: null,
	until: null,
	...extra,
});
const banner = (pictures: object[]) =>
	sec({
		id: 'hero',
		type: 'banner_arrangement',
		arrangement: 'hero_full',
		phoneSides: 'below_side_by_side',
		pieces: [{ name: 'main', pictures, slider: { seconds: 6, controls: 'bottom_center', after: 'loop' } }],
	});

describe('page types are registered (PG-4)', () => {
	it('knows Home and nothing it was not told about', () => {
		expect(home.kind).toBe('whole_page');
		expect(home.mainHeading).toBe('page_settings');
		expect(pageTypeRules('cart')).toBeNull();
		expect(sectionAllowed(home, 'main', 'product_row')).toBe(true);
		expect(sectionAllowed(home, 'aboveGrid', 'product_row')).toBe(false);
	});

	it('runs every check on a test-only page type with no store, API or screen of its own (PG-8)', () => {
		const testType: PageTypeRules = { ...home, key: 'pb_test', slots: { main: ['newsletter'] } };
		const problems = layoutProblems([titled('r', 'product_row', both), titled('n', 'newsletter', both)], {
			...context(),
			rules: testType,
		});
		expect(problems).toEqual([{ kind: 'not_allowed', sectionId: 'r', type: 'product_row' }]);
	});
});

describe('the schedule is data (FX-6)', () => {
	const entry = (revisionId: string, from: string, until: string | null = null): ScheduleEntry => ({
		revisionId,
		layoutId: 'l',
		from,
		until,
		by: null,
	});
	const schedule = [
		entry('today', '2026-11-01T00:00:00.000Z'),
		entry('winter', '2026-11-30T18:30:00.000Z', '2027-02-15T18:29:00.000Z'),
	];

	it('shows the later start, and hands back when it ends', () => {
		expect(liveEntry(schedule, new Date('2026-11-20T00:00:00Z'))?.revisionId).toBe('today');
		expect(liveEntry(schedule, new Date('2026-12-10T00:00:00Z'))?.revisionId).toBe('winter');
		expect(liveEntry(schedule, new Date('2027-02-16T00:00:00Z'))?.revisionId).toBe('today');
		expect(liveEntry(schedule, new Date('2026-10-01T00:00:00Z'))).toBeNull();
	});

	it('names what shows now or will later, and leaves out what is over or was replaced', () => {
		const names = (at: string, entries = schedule) =>
			showingNowOrLater(entries, new Date(at)).map((shown) => shown.revisionId);
		expect(names('2026-10-01T00:00:00Z')).toEqual(['today', 'winter']);
		// Today's comes back when winter ends.
		expect(names('2026-12-10T00:00:00Z')).toEqual(['winter', 'today']);
		expect(names('2027-03-01T00:00:00Z')).toEqual(['today']);
		const spring = [...schedule, entry('spring', '2027-02-01T00:00:00.000Z')];
		expect(names('2026-12-10T00:00:00Z', spring)).toEqual(['winter', 'spring']);
		expect(names('2027-03-01T00:00:00Z', spring)).toEqual(['spring']);
		expect(names('2026-12-10T00:00:00Z', [])).toEqual([]);
	});

	it('names the next moment the page may change, for the cache (FX-18)', () => {
		expect(nextSwitchAt(schedule, new Date('2026-11-20T00:00:00Z'))?.toISOString()).toBe(
			'2026-11-30T18:30:00.000Z',
		);
		expect(nextSwitchAt(schedule, new Date('2026-12-10T00:00:00Z'))?.toISOString()).toBe(
			'2027-02-15T18:30:00.000Z',
		);
		expect(nextSwitchAt(schedule, new Date('2027-03-01T00:00:00Z'))).toBeNull();
	});

	it('warns about switches that overlap', () => {
		const overlap = [...schedule, entry('sale', '2027-01-01T00:00:00.000Z', '2027-01-10T00:00:00.000Z')];
		expect(
			overlappingEntries(overlap)
				.map((e) => e.revisionId)
				.sort(),
		).toEqual(['sale', 'winter']);
		expect(overlappingEntries(schedule)).toEqual([]);
	});
});

describe('Go Live checks', () => {
	it('needs at least one shown section', () => {
		expect(layoutProblems([], context())).toEqual([{ kind: 'empty' }]);
		expect(layoutProblems([titled('n', 'newsletter', both, { hidden: true })], context())).toEqual([
			{ kind: 'empty' },
		]);
	});

	it('needs every word in every shop language, and only the languages a section shows in (SG-21)', () => {
		expect(layoutProblems([titled('r', 'product_row', { en: 'New' })], context())).toEqual([
			{ kind: 'words', sectionId: 'r', locale: 'bn', field: 'title' },
		]);
		const englishOnly = titled('r', 'product_row', { en: 'New' }, { languages: ['en'] });
		expect(layoutProblems([englishOnly], context())).toEqual([]);
	});

	it('asks for alt text unless decorative, and a heading written once in every language', () => {
		const problems = layoutProblems(
			[
				banner([
					picture('a', { alt: { en: 'Red' } }),
					picture('b', { alt: {}, decorative: true, heading: { en: 'Sale' } }),
				]),
			],
			context(),
		);
		expect(problems).toEqual([
			{ kind: 'words', sectionId: 'hero', piece: 'main', picture: 0, locale: 'bn', field: 'alt' },
			{ kind: 'words', sectionId: 'hero', piece: 'main', picture: 1, locale: 'bn', field: 'heading' },
		]);
	});

	it('waits for pictures still being made, and for a phone picture when Main carries words in its art', () => {
		const problems = layoutProblems(
			[banner([picture('a', { containsText: true }), picture('b')])],
			context({ b: { ready: false, ratio: 3.38 } }),
		);
		expect(problems).toEqual([
			{ kind: 'phone_picture', sectionId: 'hero', piece: 'main', picture: 0 },
			{ kind: 'picture_not_ready', sectionId: 'hero', piece: 'main', picture: 1, assetId: 'b' },
		]);
	});

	it('keeps one shape per piece within 5% (Q2 A), so slides never jump', () => {
		const facts = { a: { ready: true, ratio: 3.38 }, b: { ready: true, ratio: 3.3 }, c: { ready: true, ratio: 2 } };
		expect(layoutProblems([banner([picture('a'), picture('b'), picture('c')])], context(facts))).toEqual([
			{ kind: 'shape', sectionId: 'hero', piece: 'main', picture: 2, band: 'desktop' },
		]);
	});

	it('refuses two sections with one id', () => {
		const a = titled('n', 'newsletter', both);
		expect(layoutProblems([a, a], context())).toContainEqual({ kind: 'duplicate_id', sectionId: 'n' });
	});
});

describe("Today's home page", () => {
	const titles = Object.fromEntries(
		[
			'newArrivals',
			'recentlyViewed',
			'bestsellers',
			'featured',
			'onSale',
			'videos',
			'videosDescription',
			'blog',
			'blogDescription',
			'newsletter',
			'newsletterSubtitle',
		].map((key) => [key, { en: key, bn: `${key}-bn` }]),
	) as unknown as TodaysHomeTitles;
	const block = (
		position: ContentBlock['position'],
		slot: string,
		extra: Partial<ContentBlock> = {},
	): ContentBlock => ({
		id: `${position}-${slot}`,
		key: `home:-:${position}:${slot}`,
		ownerType: 'home',
		ownerId: null,
		position,
		slot,
		images: { desktop: `med_${slot}`, tablet: null, phone: `med_${slot}_p` },
		containsText: false,
		localeImages: {},
		imageVersions: {},
		heading: {},
		subheading: {},
		ctaLabel: {},
		link: null,
		alt: both,
		status: 'active',
		startsAt: null,
		endsAt: null,
		...extra,
	});

	it("makes the full-width hero's slides one slider in Main, promos with a soft backing, then today's rows", () => {
		const sections = todaysHomePage(
			[
				block('hero', 'main'),
				block('hero', 'slide_2'),
				block('hero', 'slide_3', { status: 'draft' }),
				block('promo_wide', 'item_1'),
			],
			'hero_full',
			titles,
		);
		expect(sections.map((s) => s.id)).toEqual([
			'hero',
			'promos',
			'new_arrivals',
			'recently_viewed',
			'bestsellers',
			'featured',
			'on_sale',
			'videos',
			'blog',
			'newsletter',
		]);
		const hero = sections[0];
		if (hero?.type !== 'banner_arrangement') throw new Error('hero first');
		expect(hero.pieces.map((p) => [p.name, p.pictures.length])).toEqual([['main', 2]]);
		expect(hero.pieces[0]?.pictures[0]).toMatchObject({
			ink: 'brand_dark',
			backing: 'none',
			images: { desktop: 'med_main' },
		});
		const promos = sections[1];
		if (promos?.type !== 'promo_banners') throw new Error('promos second');
		expect(promos.pieces[0]?.pictures[0]).toMatchObject({ ink: 'ink', backing: 'soft_light' });
		expect(layoutProblems(sections, context())).toEqual([]);
	});

	it('keeps the arrangement with Main first and its tiles as pieces; no live hero means no hero section', () => {
		const sections = todaysHomePage(
			[block('hero', 'left'), block('hero', 'main'), block('hero', 'right')],
			'hero_center_sides',
			titles,
		);
		const hero = sections[0];
		if (hero?.type !== 'banner_arrangement') throw new Error('hero first');
		expect(hero.arrangement).toBe('hero_center_sides');
		expect(hero.pieces.map((p) => p.name)).toEqual(['main', 'left', 'right']);
		expect(todaysHomePage([], 'hero_full', titles)[0]?.id).toBe('new_arrivals');
	});
});

describe('layout status for the layout cards (A1)', () => {
	const entry = (layoutId: string, from: string, until: string | null = null): ScheduleEntry => ({
		revisionId: `r_${layoutId}`,
		layoutId,
		from,
		until,
		by: null,
	});
	const schedule = [
		entry('today', '2026-11-01T00:00:00.000Z'),
		entry('winter', '2026-11-30T18:30:00.000Z', '2027-02-15T18:29:00.000Z'),
		entry('diwali', '2026-10-15T00:00:00.000Z', '2026-10-31T00:00:00.000Z'),
	];
	const now = new Date('2026-12-10T00:00:00Z');

	it('names the live one, the one that hands back later, the ended one and the never-scheduled one', () => {
		expect(layoutStatus('winter', schedule, now)).toEqual({
			status: 'live',
			from: '2026-11-30T18:30:00.000Z',
			until: '2027-02-15T18:29:00.000Z',
		});
		expect(layoutStatus('today', schedule, now).status).toBe('scheduled');
		expect(layoutStatus('diwali', schedule, now)).toEqual({
			status: 'ended',
			from: '2026-10-15T00:00:00.000Z',
			until: '2026-10-31T00:00:00.000Z',
		});
		expect(layoutStatus('new', schedule, now)).toEqual({ status: 'draft', from: null, until: null });
		expect(layoutStatus('winter', schedule, new Date('2026-11-20T00:00:00Z')).status).toBe('scheduled');
	});
});

describe('what the shop draws (shop layout)', () => {
	const image = (id: string) =>
		({ id, url: `https://cdn/${id}` }) as unknown as import('@saha-textile/contracts').ResolvedImage;
	const context = (locale = 'bn', now = '2026-12-10T00:00:00Z') => ({
		locale,
		now: new Date(now),
		image: (assetId: string) => (assetId === 'gone' ? null : image(assetId)),
	});
	const sections = [
		banner([
			picture('a', { heading: { en: 'Sale', bn: 'সেল' }, link: { href: '/offer', external: false } }),
			picture('gone'),
			picture('later', { from: '2027-01-01T00:00:00.000Z' }),
			picture('art', {
				containsText: true,
				heading: { en: 'Ignored' },
				localeImages: { bn: { desktop: 'art_bn', tablet: null, phone: null } },
			}),
		]),
		titled('hidden', 'newsletter', both, { hidden: true }),
		titled('en_only', 'newsletter', both, { languages: ['en'] }),
		titled('ended', 'newsletter', both, { until: '2026-12-01T00:00:00.000Z' }),
		titled(
			'row',
			'product_row',
			{ en: 'New' },
			{ source: 'on_sale', sourceIds: [], cards: 12, leaveOutSoldOut: false },
		),
		sec({
			id: 'empty_banner',
			type: 'promo_banners',
			pieces: [
				{
					name: 'item_1',
					pictures: [picture('gone')],
					slider: { seconds: 6, controls: 'bottom_center', after: 'loop' },
				},
			],
		}),
	];

	it('leaves out what is hidden, for another language, ended, or a banner with nothing to show (FX-12)', () => {
		expect(shopSections(sections, context()).map((section) => section.id)).toEqual(['hero', 'row']);
		expect(shopSections(sections, context('en')).map((section) => section.id)).toEqual(['hero', 'en_only', 'row']);
	});

	it('draws words in the page language with English behind, art per language, and pictures that show now', () => {
		const [hero, row] = shopSections(sections, context());
		const pictures = hero?.pieces[0]?.pictures ?? [];
		expect(pictures.map((p) => [p.key, p.slot, p.heading])).toEqual([
			['hero:main:0', 'main_0', 'সেল'],
			['hero:main:3', 'main_3', null],
		]);
		expect(pictures[1]?.images.desktop).toEqual(image('art_bn'));
		expect(pictures[0]).toMatchObject({ position: 'hero', alt: 'y', ink: 'brand_dark', link: { href: '/offer' } });
		expect(row).toMatchObject({
			type: 'product_row',
			title: 'New',
			source: 'on_sale',
			cards: 12,
			leaveOutSoldOut: false,
		});
	});

	it('names no tag of a row by tag: tags are for staff only', () => {
		const byTag = titled('tagged', 'product_row', both, {
			source: 'tag',
			sourceIds: ['tag_puja'],
			cards: 12,
			leaveOutSoldOut: true,
		});
		expect(shopSections([byTag], context())[0]).toMatchObject({ source: 'tag', sourceIds: [], products: [] });
	});

	it('names the next moment a section or picture starts or ends, for the cache', () => {
		expect(nextContentChangeAt(sections, new Date('2026-11-20T00:00:00Z'))?.toISOString()).toBe(
			'2026-12-01T00:00:00.000Z',
		);
		expect(nextContentChangeAt(sections, new Date('2026-12-10T00:00:00Z'))?.toISOString()).toBe(
			'2027-01-01T00:00:00.000Z',
		);
	});
});

describe("Home's templates (Q9 A)", () => {
	const both2 = { en: 'x', bn: 'y' };
	const block = (position: ContentBlock['position'], slot: string): ContentBlock => ({
		id: `${position}-${slot}`,
		key: `home:-:${position}:${slot}`,
		ownerType: 'home',
		ownerId: null,
		position,
		slot,
		images: { desktop: `med_${slot}`, tablet: null, phone: null },
		containsText: false,
		localeImages: {},
		imageVersions: {},
		heading: {},
		subheading: {},
		ctaLabel: {},
		link: null,
		alt: both2,
		status: 'active',
		startsAt: null,
		endsAt: null,
	});
	const banners = [block('hero', 'main'), block('hero', 'slide_2'), block('promo_wide', 'item_1')];

	it('offers today’s page and the four arrangements, each a whole page', () => {
		expect(HOME_TEMPLATES.map((template) => template.key)).toEqual([
			'today',
			'full_width_slides',
			'main_side_tile',
			'main_two_stacked',
			'centre_side_tiles',
		]);
		expect(isHomeTemplate('main_side_tile')).toBe(true);
		expect(isHomeTemplate('rome_page')).toBe(false);
	});

	it('starts an arrangement with empty pieces, or with today’s pictures in the pieces of the same name', () => {
		const empty = templateSections('centre_side_tiles', { banners, heroLayout: 'hero_full', bringPictures: false });
		const hero = empty[0];
		if (hero?.type !== 'banner_arrangement') throw new Error('hero first');
		expect(hero.arrangement).toBe('hero_center_sides');
		expect(hero.pieces.map((p) => [p.name, p.pictures.length])).toEqual([
			['main', 0],
			['left', 0],
			['right', 0],
		]);
		const promos = empty[1];
		if (promos?.type !== 'promo_banners') throw new Error('promos second');
		expect(promos.pieces.map((p) => p.name)).toEqual(['item_1', 'item_2']);

		const filled = templateSections('main_side_tile', { banners, heroLayout: 'hero_full', bringPictures: true });
		const main = filled[0];
		if (main?.type !== 'banner_arrangement') throw new Error('hero first');
		// Only `main` matches by name: the full-width slides are not this arrangement's pieces.
		expect(main.pieces.map((p) => [p.name, p.pictures.length])).toEqual([
			['main', 1],
			['side', 0],
		]);
		const today = templateSections('today', { banners, heroLayout: 'hero_full', bringPictures: false });
		const todayHero = today[0];
		if (todayHero?.type !== 'banner_arrangement') throw new Error('hero first');
		expect(todayHero.pieces[0]?.pictures).toHaveLength(2);
	});
});
