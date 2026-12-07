import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { CalendarTiles, dayTiles, isCalendar, todayInIndia } from './calendar-tiles';
import { ProductViewPart } from './product-parts';
import { type KitBlock } from '../kit/blocks';
import { Viewport } from '../kit/viewport';

import type { ProductTable, ProductView } from '@saha-textile/release-console-contracts';

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** December 2026 as the API's month table writes it: the 1st a Tuesday, a freeze and releases in the cells. */
function month(title = 'Releases and freezes · 2026-12'): ProductTable {
	const weeks: string[][] = [];
	for (let i = 0; i < 1 + 31; i += 7)
		weeks.push(WEEK.map((_, k) => (i + k >= 1 && i + k - 1 < 31 ? String(i + k) : '')));
	(weeks[0] as string[])[3] = '3 ⛔ freeze · Production ✓ 2 releases · Staging';
	return {
		title,
		columns: WEEK.map((d) => ({ key: d, label: d, mono: false })),
		rows: weeks.map((w, i) => ({
			id: String(i),
			name: `week ${i + 1}`,
			cells: Object.fromEntries(w.map((c, k) => [WEEK[k] as string, c])),
			tone: null,
		})),
		empty: 'No days.',
		opens: false,
	} as unknown as ProductTable;
}
const FREEZES = {
	title: 'Freezes',
	columns: [{ key: 'from', label: 'From', mono: true }],
	rows: [],
	empty: 'No freezes. Add one for each sale event.',
	opens: false,
} as unknown as ProductTable;

describe('the release calendar’s day tiles (frame d-36)', () => {
	it('knows the month’s table, and today in India', () => {
		expect(isCalendar(month())).toBe(true);
		expect(isCalendar(FREEZES)).toBe(false);
		expect(todayInIndia(new Date('2026-12-02T19:00:00Z'))).toBe('2026-12-03');
		expect(todayInIndia()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('draws blanks before the 1st, a tile a day with its words, and today lit', () => {
		const tiles = dayTiles(month(), '2026-12-03');
		expect(tiles).toHaveLength(35);
		expect(tiles[0]).toMatchObject({ key: '0-Mon', text: '', today: false });
		expect(tiles[0]?.style).toContain('background:transparent');
		expect(tiles[1]).toMatchObject({ text: '1', today: false });
		expect(tiles[1]?.style).toContain('background:rgba(255,255,255,.025)');
		expect(tiles[3]).toMatchObject({ text: '3 ⛔ freeze · Production ✓ 2 releases · Staging', today: true });
		expect(tiles[3]?.style).toContain('border:1px solid var(--c)');
		expect(tiles.filter((t) => t.today)).toHaveLength(1);
		// Another month, or a title with no month: nothing lit.
		expect(dayTiles(month(), '2027-01-03').some((t) => t.today)).toBe(false);
		expect(dayTiles(month('Releases and freezes'), '2026-12-03').some((t) => t.today)).toBe(false);
		const holes = { ...month(), rows: [{ id: 'x', name: 'w', cells: {}, tone: null }] } as unknown as ProductTable;
		expect(dayTiles(holes, '2026-12-03').every((t) => t.text === '')).toBe(true);
	});

	it('renders the card: weekday labels, the tiles, and the "today" chip', () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(CalendarTiles);
		fixture.componentRef.setInput('table', month());
		fixture.componentRef.setInput('today', '2026-12-03');
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('.ch')?.textContent).toContain('Releases and freezes · 2026-12 · 5');
		expect([...el.querySelectorAll('.lbl')].map((l) => l.textContent?.trim())).toEqual(WEEK);
		expect(el.querySelectorAll('.chipg.c')).toHaveLength(1);
		expect(el.querySelector('.chipg.c')?.textContent?.trim()).toBe('today');
	});
});

describe('a product view with the month on a desktop', () => {
	function part(view: Partial<ProductView>, phone = false, buttons = [{ t: 'Add a freeze', primary: true }]) {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(ProductViewPart);
		TestBed.inject(Viewport).phone.set(phone);
		fixture.componentRef.setInput('view', { stats: [], notes: [], facts: [], tables: [], head: null, ...view });
		fixture.componentRef.setInput('buttons', buttons);
		fixture.detectChanges();
		const p = (
			fixture.componentInstance as unknown as {
				parts: () => { lead: KitBlock[]; calendar: ProductTable | null; rest: KitBlock[] };
			}
		).parts;
		return { fixture, p };
	}
	const titles = (blocks: KitBlock[]) => blocks.map((b) => (b.k === 'card' ? b.title : b.k));

	it('draws the tiles in the month card’s place; its buttons go to the next card', () => {
		const notes = [{ text: 'Quietest hours are suggested once there is traffic to measure.', tone: 'muted' }];
		const { fixture, p } = part({ notes, tables: [month(), FREEZES] } as Partial<ProductView>);
		expect(titles(p().lead)).toEqual(['banner']);
		expect(p().calendar?.title).toBe('Releases and freezes · 2026-12');
		expect(p().rest).toMatchObject([{ k: 'card', title: 'Freezes · 0', buttons: [{ t: 'Add a freeze' }] }]);
		expect((fixture.nativeElement as HTMLElement).querySelector('rc-calendar-tiles')).toBeTruthy();
		// Drawn again (the screen's size changes back and forth): the buttons are not doubled.
		TestBed.inject(Viewport).phone.set(true);
		fixture.detectChanges();
		TestBed.inject(Viewport).phone.set(false);
		fixture.detectChanges();
		expect((p().rest[0] as Extract<KitBlock, { k: 'card' }>).buttons).toHaveLength(1);
	});

	it('keeps the buttons in a card of their own with no card after the month, and none without buttons', () => {
		expect(part({ tables: [month()] } as Partial<ProductView>).p().rest).toEqual([
			{ k: 'card', title: '', buttons: [{ t: 'Add a freeze', primary: true }] },
		]);
		const bare = part({ tables: [month(), FREEZES] } as Partial<ProductView>, false, []).p();
		expect(titles(bare.rest)).toEqual(['Freezes · 0']);
		expect((bare.rest[0] as Extract<KitBlock, { k: 'card' }>).buttons).toBeUndefined();
	});

	it('leaves the phone’s list and every other view as the kit draws them', () => {
		const phone = part({ tables: [month(), FREEZES] } as Partial<ProductView>, true).p();
		expect(phone.calendar).toBeNull();
		expect(titles(phone.lead)).toEqual(['Releases and freezes · 2026-12 · 5', 'Freezes · 0']);
		const other = part({ tables: [FREEZES] } as Partial<ProductView>);
		expect(other.p()).toMatchObject({ calendar: null, rest: [] });
		expect((other.fixture.nativeElement as HTMLElement).querySelector('rc-calendar-tiles')).toBeNull();
	});
});
