import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { describe, expect, it, vi } from 'vitest';

import { PeriodPicker } from '@shared/ui/period-picker/period-picker';

import { CalHeader } from './cal-header';

/**
 * Section 14 (K A): the calendars' shared header: Locations, Team, Find a person; the view, the dates and the season;
 * every part also a line in More when the row is short of room.
 */

function header(inputs: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CalHeader,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
	});
	// The theme's select2 and the admin's period picker are their own components; the header drives them.
	TestBed.overrideComponent(CalHeader, {
		remove: { imports: [Select2, PeriodPicker] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(CalHeader);
	fixture.componentRef.setInput('id', 'cal');
	for (const [key, value] of Object.entries({
		locations: [
			{ id: 'g', name: 'Gariahat store' },
			{ id: 's', name: 'Siliguri store' },
		],
		teams: ['Sales', 'Warehouse'],
		people: [{ id: 'rina', name: 'Rina Das', sub: 'Gariahat store · ST-002' }],
		seasons: [{ id: 'puja', name: 'Puja shopping 2026', from: '2026-09-23', to: '2026-10-21' }],
		label: 'October 2026',
		...inputs,
	}))
		fixture.componentRef.setInput(key, value);
	fixture.detectChanges();
	const h = fixture.componentInstance;
	const out = {
		picked: vi.fn(),
		team: vi.fn(),
		person: vi.fn(),
		view: vi.fn(),
		move: vi.fn(),
		season: vi.fn(),
		range: vi.fn(),
	};
	h.pickedChange.subscribe(out.picked);
	h.teamChange.subscribe(out.team);
	h.personChange.subscribe(out.person);
	h.viewChange.subscribe(out.view);
	h.move.subscribe(out.move);
	h.seasonChange.subscribe(out.season);
	h.rangeChange.subscribe(out.range);
	const find = <T extends HTMLElement = HTMLElement>(s: string) => fixture.nativeElement.querySelector(s) as T | null;
	return { fixture, h, out, find };
}

describe('the calendars’ shared header (K A)', () => {
	it('offers All and each store as chips; a store is added or taken off, All clears the choice', () => {
		const { h, out, find } = header({ picked: ['g'] });
		expect([find('#cal_place_all')?.className, find('#cal_place_g')?.className]).toEqual([
			'ins-chip',
			'ins-chip ins-chip-on',
		]);
		find<HTMLButtonElement>('#cal_place_s')?.click();
		find<HTMLButtonElement>('#cal_place_g')?.click();
		find<HTMLButtonElement>('#cal_place_all')?.click();
		expect(out.picked.mock.calls).toEqual([[['g', 's']], [[]], [[]]]);
		expect(h.placeEntries().map((e) => [e.id, e.active])).toEqual([
			['cal_more_all', false],
			['cal_more_place_g', true],
			['cal_more_place_s', false],
		]);
		h.placeEntries()[0]?.run();
		h.placeEntries()[2]?.run();
		expect(out.picked.mock.calls.slice(3)).toEqual([[[]], [['g', 's']]]);
	});

	it('shows a store manager’s one store on, never All, and its chip changes nothing', () => {
		const { h, out, find } = header({ locations: [{ id: 'g', name: 'Gariahat store' }] });
		expect([h.mayPick(), find('#cal_place_all'), find('#cal_place_g')?.className]).toEqual([
			false,
			null,
			'ins-chip ins-chip-on',
		]);
		find<HTMLButtonElement>('#cal_place_g')?.click();
		expect(out.picked).not.toHaveBeenCalled();
		expect(h.placeEntries().map((e) => [e.id, e.active])).toEqual([['cal_more_place_g', true]]);
	});

	it('picks a team, a person (cleared: none), a view, the dates and a season', () => {
		const { h, out, find, fixture } = header({ team: 'Sales', person: 'rina', season: 'puja', view: 'week' });
		const team = find<HTMLSelectElement>('#cal_team') as HTMLSelectElement;
		team.value = 'Warehouse';
		team.dispatchEvent(new Event('change'));
		expect(out.team).toHaveBeenCalledWith('Warehouse');
		expect(h.teamEntries().map((e) => [e.id, e.active])).toEqual([
			['cal_more_team_all', false],
			['cal_more_team_Sales', true],
			['cal_more_team_Warehouse', false],
		]);
		h.teamEntries()[0]?.run();
		h.teamEntries()[2]?.run();
		expect(out.team.mock.calls.slice(1)).toEqual([[''], ['Warehouse']]);
		expect([h.hasPerson(), h.personData()]).toEqual([
			true,
			[{ value: 'rina', label: 'Rina Das', data: { sub: 'Gariahat store · ST-002' } }],
		]);
		h.pickPerson({ value: 'rina' } as never);
		h.pickPerson({ value: null } as never);
		h.pickPerson({ value: undefined } as never);
		expect(out.person.mock.calls).toEqual([['rina'], [''], ['']]);
		fixture.componentRef.setInput('person', 'nobody');
		expect(h.hasPerson()).toBe(false);
		find<HTMLButtonElement>('#cal_view_month')?.click();
		h.viewEntries()[5]?.run();
		expect(out.view.mock.calls).toEqual([['month'], ['custom']]);
		expect(h.viewEntries().find((e) => e.active)?.id).toBe('cal_more_view_week');
		find<HTMLButtonElement>('#cal_earlier')?.click();
		find<HTMLButtonElement>('#cal_today')?.click();
		find<HTMLButtonElement>('#cal_later')?.click();
		expect(out.move.mock.calls).toEqual([[-1], [0], [1]]);
		const season = find<HTMLSelectElement>('#cal_season') as HTMLSelectElement;
		season.value = '';
		season.dispatchEvent(new Event('change'));
		h.seasonEntries()[0]?.run();
		h.seasonEntries()[1]?.run();
		expect(out.season.mock.calls).toEqual([[''], [''], ['puja']]);
		expect(h.seasonEntries().map((e) => e.active)).toEqual([false, true]);
		h.pickRange({ period: 'custom', from: '2026-11-16', to: '2026-12-13' });
		h.pickRange({ period: 'custom', from: '2026-11-16' });
		expect(out.range.mock.calls).toEqual([[{ from: '2026-11-16', to: '2026-12-13' }]]);
		expect(out.view.mock.calls.slice(2)).toEqual([['custom'], ['custom']]);
		expect(h.customWord()).toBe('');
	});

	it('names the days shown beside the buttons, and on a phone under them, unless the calendar below does', () => {
		const { find, fixture } = header();
		const shown = (id: string) => [find(id)?.textContent?.trim(), find(id)?.className];
		expect(shown('#cal_label')).toEqual(['October 2026', 'd-none d-sm-block ms-1 text-nowrap']);
		expect(shown('#cal_label_phone')).toEqual(['October 2026', 'd-block d-sm-none mb-2']);
		// On the one line only the parts that fit a phone are left: no heading before "Find a person" there.
		expect(find('#cal_person')?.previousElementSibling?.className).toBe('ins-fbar-label d-none d-sm-inline');
		fixture.componentRef.setInput('labelBelow', false);
		fixture.detectChanges();
		expect([find('#cal_label_phone'), find('#cal_label')?.textContent?.trim()]).toEqual([null, 'October 2026']);
	});
});
