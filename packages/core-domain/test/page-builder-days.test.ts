import type { PageSection, ScheduleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { DATE_FIELDS, dateBounds, type DateFacts } from '../src/date-rules/index';
import {
	comingUp,
	layoutStatus,
	liveEntry,
	livePeriods,
	nextContentChangeAt,
	nextSwitchAt,
	overlappingEntries,
	SECTION_COMMON_DEFAULTS,
	showDayProblems,
	switchesWithin,
} from '../src/page-builder/index';

/** The days a page's layouts, sections and pictures show from and until (date rules, Part 9). */

const entry = (name: string, from: string, until: string | null = null): ScheduleEntry => ({
	revisionId: `rev_${name}`,
	layoutId: `lay_${name}`,
	from,
	until,
	by: null,
});

describe('an end at 11:59 pm lasts to midnight (ruling 9)', () => {
	const LAST_MINUTE = '2027-02-15T18:29:00.000Z';
	const HALF_A_MINUTE_LATER = new Date('2027-02-15T18:29:30.000Z');
	const MIDNIGHT = '2027-02-15T18:30:00.000Z';
	const everyday = entry('everyday', '2026-11-01T00:00:00.000Z');
	const winter = entry('winter', '2026-12-01T00:00:00.000Z', LAST_MINUTE);

	it('for a layout: what shows, the page’s next change, its warm-up, its status and its days on sale', () => {
		const schedule = [everyday, winter];
		expect(liveEntry(schedule, HALF_A_MINUTE_LATER)).toBe(winter);
		expect(liveEntry(schedule, new Date(MIDNIGHT))).toBe(everyday);
		expect(nextSwitchAt(schedule, HALF_A_MINUTE_LATER)?.toISOString()).toBe(MIDNIGHT);
		expect(switchesWithin(schedule, HALF_A_MINUTE_LATER).map((at) => at.toISOString())).toEqual([MIDNIGHT]);
		expect(layoutStatus('lay_winter', [winter], HALF_A_MINUTE_LATER).status).toBe('live');
		expect(layoutStatus('lay_winter', [winter], new Date(MIDNIGHT)).status).toBe('ended');
		expect(livePeriods(schedule, new Date(MIDNIGHT)).map(({ from, until }) => [from, until])).toEqual([
			[MIDNIGHT, null],
			[winter.from, MIDNIGHT],
			[everyday.from, winter.from],
		]);
		const listed = (now: Date) =>
			comingUp({ pageType: 'home', target: 'page', schedule }, [], now).map((row) => row.layoutId);
		expect(listed(HALF_A_MINUTE_LATER)).toEqual(['lay_winter']);
		expect(listed(new Date(MIDNIGHT))).toEqual([]);
	});

	it('for a layout that starts at midnight: the two don’t overlap', () => {
		const next = entry('spring', MIDNIGHT, '2027-03-15T18:29:00.000Z');
		expect(overlappingEntries([winter, next])).toEqual([]);
		expect(overlappingEntries([winter, { ...next, from: LAST_MINUTE }])).toHaveLength(2);
	});

	it('for a section and a picture: what shows changes at midnight', () => {
		const until = section('new', { until: LAST_MINUTE });
		expect(nextContentChangeAt([until], HALF_A_MINUTE_LATER)?.toISOString()).toBe(MIDNIGHT);
		const pictured = banner('hero', [{ from: MIDNIGHT, until: null }]);
		expect(nextContentChangeAt([pictured], HALF_A_MINUTE_LATER)?.toISOString()).toBe(MIDNIGHT);
		expect(nextContentChangeAt([until, pictured], new Date(MIDNIGHT))).toBeNull();
	});
});

const section = (id: string, more: object = {}) =>
	({ ...SECTION_COMMON_DEFAULTS, id, type: 'product_row', ...more }) as unknown as PageSection;
const banner = (id: string, pictures: { from: string | null; until: string | null }[], more: object = {}) =>
	section(id, { type: 'banner_arrangement', pieces: [{ name: 'main', pictures }], ...more });

describe('the days a layout shows its sections and pictures on, judged as it goes live', () => {
	/** 10 in the morning of 26 December 2026 in India; plans go 12 months ahead. */
	const NOW = new Date('2026-12-26T04:30:00.000Z');
	const GONE = '2026-12-01T04:30:00.000Z';
	const NEW_YEAR = '2026-12-31T18:30:00.000Z';
	const JANUARY_ENDS = '2027-01-31T18:29:00.000Z';
	const facts: DateFacts = {
		now: NOW.toISOString(),
		booksStartOn: '2025-04-01',
		yearStartMonth: 4,
		years: [],
		locks: [],
		filedGst: [],
		settings: {
			horizonMonths: 12,
			claimBackDays: 90,
			staffBackDays: 7,
			attendanceStaffBackDays: 7,
			attendanceManagerBackDays: 30,
		},
		accountant: true,
		mayPostWhenClosed: false,
		recordsKeptFrom: null,
	};
	const limits = {
		from: dateBounds(DATE_FIELDS['pageSection.from'], facts),
		to: dateBounds(DATE_FIELDS['pageSection.until'], facts),
	};
	const problems = (sections: PageSection[], live: PageSection[] = []) =>
		showDayProblems(sections, live, limits, NOW);

	it('takes no day, days ahead, and a start picked as “now” a little while ago', () => {
		expect(
			problems([
				section('always'),
				section('january', { from: NEW_YEAR, until: JANUARY_ENDS }),
				section('now', { from: '2026-12-26T04:00:00.000Z' }),
				banner('hero', [{ from: null, until: JANUARY_ENDS }]),
			]),
		).toEqual([]);
	});

	it('names the section or the picture, the end that fails and why', () => {
		const found = problems([
			section('ended', { until: GONE }),
			banner('hero', [
				{ from: null, until: null },
				{ from: JANUARY_ENDS, until: NEW_YEAR },
				{ from: '2099-01-01T00:00:00.000Z', until: null },
			]),
		]);
		expect(found).toMatchObject([
			{
				kind: 'show_days',
				sectionId: 'ended',
				type: 'product_row',
				field: 'until',
				day: { why: 'before_now', sent: GONE, today: '2026-12-26' },
			},
			{ sectionId: 'hero', piece: 'main', picture: 1, field: 'until', day: { why: 'before_start' } },
			{ sectionId: 'hero', piece: 'main', picture: 2, field: 'from', day: { why: 'beyond_horizon' } },
		]);
		expect(found[0]).not.toHaveProperty('picture');
	});

	it('leaves out what isn’t shown at all', () => {
		expect(problems([section('hidden', { hidden: true, until: GONE })])).toEqual([]);
	});

	it('keeps the days it was last live with, also when a picture moved; a day changed since is judged', () => {
		const live = [
			section('row', { from: GONE, until: GONE }),
			banner('hero', [
				{ from: GONE, until: null },
				{ from: null, until: GONE },
			]),
		];
		expect(problems(live, live)).toEqual([]);
		const moved = banner('hero', [
			{ from: null, until: GONE },
			{ from: GONE, until: null },
		]);
		expect(problems([moved], live)).toEqual([]);
		// Its start stays; the new end is judged.
		expect(problems([section('row', { from: GONE, until: '2026-12-02T04:30:00.000Z' })], live)).toMatchObject([
			{ field: 'until', day: { why: 'before_now' } },
		]);
		// The same days in another section are a new plan there.
		expect(problems([section('other', { until: GONE })], live)).toHaveLength(1);
	});
});
