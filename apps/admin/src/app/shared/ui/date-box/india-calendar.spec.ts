// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbCalendar, NgbCalendarGregorian, NgbDate, NgbDatepicker } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dayLimits } from '@core/date-rules/day-limits.testing';
import { SeasonPicker } from '@shared/ui/season-picker/season-picker';

import { IndiaCalendar } from './india-calendar';

/** India's today in every calendar, on a computer whose zone is still on the day before. */

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const at = (moment: string) => vi.useFakeTimers({ now: new Date(moment), toFake: ['Date'] });

describe('India’s calendar', () => {
	it.each([
		['the last minute of a year', '2026-12-31T18:29:59.999Z', [2026, 12, 31]],
		['the first moment of the next', '2026-12-31T18:30:00.000Z', [2027, 1, 1]],
		['the first of a financial year', '2027-03-31T18:30:00.000Z', [2027, 4, 1]],
		['a leap day', '2028-02-28T18:30:00.000Z', [2028, 2, 29]],
	])('has India’s day for its today: %s', (_, moment, [year, month, day]) => {
		at(moment);
		expect(new IndiaCalendar().getToday()).toEqual(new NgbDate(year as number, month as number, day as number));
	});

	it('opens a calendar that holds no day yet on India’s month', () => {
		at('2026-12-31T18:31:00.000Z');
		// What the library reads off the clock of a computer in London, or of a server kept in UTC.
		vi.spyOn(NgbCalendarGregorian.prototype, 'getToday').mockReturnValue(new NgbDate(2026, 12, 31));
		TestBed.configureTestingModule({
			imports: [
				SeasonPicker,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				dayLimits('2027-01-01', { last: null }).provider,
				{ provide: NgbCalendar, useClass: IndiaCalendar },
			],
		});
		const fixture = TestBed.createComponent(SeasonPicker);
		fixture.detectChanges();
		(fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('#gd_season_anchor')?.click();
		fixture.detectChanges();
		const drawn = fixture.debugElement.query(By.directive(NgbDatepicker)).componentInstance as NgbDatepicker;
		expect(drawn.state.firstDate).toEqual(new NgbDate(2027, 1, 1));
	});
});
