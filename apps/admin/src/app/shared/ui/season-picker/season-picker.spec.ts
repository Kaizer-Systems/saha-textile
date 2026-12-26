import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbDate, type NgbDropdown } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { SeasonPicker } from './season-picker';

import type { GiftCardSeason } from '@saha-textile/contracts';

/** "First in the shop" (picture gd-season): the range calendar, Every year, Clear and Done. */

function render(value: GiftCardSeason | null = null) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SeasonPicker,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(SeasonPicker);
	fixture.componentRef.setInput('value', value);
	fixture.detectChanges();
	const picker = fixture.componentInstance;
	const emitted: (GiftCardSeason | null)[] = [];
	picker.changed.subscribe((season) => emitted.push(season));
	const dropdown = { close: vi.fn() } as unknown as NgbDropdown;
	return { fixture, picker, emitted, dropdown, el: fixture.nativeElement as HTMLElement };
}

const day = (year: number, month: number, date: number) => new NgbDate(year, month, date);

describe('the season picker', () => {
	it('shows the window kept, or asks for one', () => {
		expect(render().el.querySelector('#gd_season_anchor')?.textContent).toContain('gd_season_pick');
		const kept = render({ from: '2026-09-15', to: '2026-10-25', everyYear: true });
		expect(kept.picker.label()).toBe('gc_season_every_year');
		expect(kept.el.querySelector('#gd_season_anchor')?.textContent).toContain('gc_season_every_year');
	});

	it('opens on the window kept, else empty with Every year on', () => {
		const { picker } = render({ from: '2026-09-15', to: '2026-10-25', everyYear: false });
		picker.opened(false);
		expect(picker.fromDate()).toBeNull();
		picker.opened(true);
		expect(picker.fromDate()).toEqual(day(2026, 9, 15));
		expect(picker.toDate()).toEqual(day(2026, 10, 25));
		expect(picker.everyYear()).toBe(false);
		expect(picker.picking()).toBe('15 Sept 2026 → 25 Oct 2026');
		const empty = render().picker;
		empty.opened(true);
		expect(empty.fromDate()).toBeNull();
		expect(empty.everyYear()).toBe(true);
		expect(empty.picking()).toBe('');
	});

	it('picks the first day, then the last; a day before the first starts again', () => {
		const { picker } = render();
		picker.onDateSelection(day(2026, 9, 15));
		expect(picker.picking()).toBe('15 Sept 2026 → …');
		expect(picker.help()).toBe('gd_season_help_empty');
		picker.onDateSelection(day(2026, 9, 1));
		expect(picker.fromDate()).toEqual(day(2026, 9, 1));
		picker.onDateSelection(day(2026, 10, 25));
		expect(picker.toDate()).toEqual(day(2026, 10, 25));
		expect(picker.help()).toBe('gd_season_help');
		picker.onDateSelection(day(2026, 11, 1));
		expect(picker.fromDate()).toEqual(day(2026, 11, 1));
		expect(picker.toDate()).toBeNull();
	});

	it('shades the days between, and those under the pointer while picking', () => {
		const { picker } = render();
		expect(picker.isRange(day(2026, 9, 20))).toBe(false);
		picker.onDateSelection(day(2026, 9, 15));
		picker.hoveredDate.set(day(2026, 9, 25));
		expect(picker.isHovered(day(2026, 9, 20))).toBe(true);
		expect(picker.isHovered(day(2026, 9, 26))).toBe(false);
		expect(picker.isRange(day(2026, 9, 20))).toBe(true);
		expect(picker.isRange(day(2026, 9, 15))).toBe(true);
		picker.onDateSelection(day(2026, 10, 25));
		expect(picker.isHovered(day(2026, 9, 20))).toBe(false);
		expect(picker.isInside(day(2026, 10, 1))).toBe(true);
		expect(picker.isRange(day(2026, 10, 25))).toBe(true);
		expect(picker.isRange(day(2026, 11, 2))).toBe(false);
	});

	it('keeps a whole window with Every year on Done, ignores half of one, and clears', () => {
		const { picker, emitted, dropdown } = render();
		picker.onDateSelection(day(2026, 9, 15));
		picker.done(dropdown);
		expect(emitted).toEqual([]);
		picker.onDateSelection(day(2026, 10, 25));
		picker.everyYear.set(false);
		picker.done(dropdown);
		expect(emitted).toEqual([{ from: '2026-09-15', to: '2026-10-25', everyYear: false }]);
		picker.clear(dropdown);
		expect(emitted.at(-1)).toBeNull();
		expect(picker.fromDate()).toBeNull();
		expect(dropdown.close).toHaveBeenCalledTimes(3);
	});
});
