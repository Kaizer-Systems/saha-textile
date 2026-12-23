import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { CalLegend, dimmed } from './cal-legend';

import type { LegendRow } from './calendar-model';

/** Section 14 (K A): the calendars' legend; each chip turns its kind of day on and off. */

function legend(rows: LegendRow[]) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CalLegend,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
	});
	const fixture = TestBed.createComponent(CalLegend);
	fixture.componentRef.setInput('rows', rows);
	fixture.detectChanges();
	return { fixture, legend: fixture.componentInstance, root: fixture.nativeElement as HTMLElement };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();

describe('the calendars’ legend (K A)', () => {
	it('puts a short legend on one row of chips, each with its swatch, the lock or the change mark', () => {
		const {
			root,
			fixture,
			legend: l,
		} = legend([
			{
				label: '',
				items: [
					{ kind: 'present', words: 'Present on time', swatch: 'background:#198754' },
					{ kind: 'locked', words: 'Locked month', swatch: 'locked' },
					{ kind: 'change', words: 'Change asked', swatch: 'change' },
				],
			},
		]);
		expect(root.querySelector('.cal-legend')).toBeNull();
		const chips = [...root.querySelectorAll<HTMLButtonElement>('.ins-chips .ins-chip')];
		expect(chips.map((c) => [text(c), c.getAttribute('data-cal-k'), c.getAttribute('aria-pressed')])).toEqual([
			['Present on time', 'present', 'true'],
			['Locked month', 'locked', 'true'],
			['? Change asked', 'change', 'true'],
		]);
		expect([
			!!chips[1]?.querySelector('.ri-lock-line'),
			(chips[0]?.querySelector('.cal-swatch') as HTMLElement).style.background,
		]).toEqual([true, 'rgb(25, 135, 84)']);
		chips[0]?.click();
		fixture.detectChanges();
		expect([l.hidden(), chips[0]?.getAttribute('aria-pressed')]).toEqual([['present'], 'false']);
		chips[0]?.click();
		expect(l.hidden()).toEqual([]);
		fixture.componentRef.setInput('cls', 'gap-1 mb-3');
		fixture.detectChanges();
		expect(root.querySelector('.ins-chips')?.classList.contains('gap-1')).toBe(true);
	});

	it('puts a long one in labelled rows, a second label inside a row', () => {
		const { root } = legend([
			{
				label: 'Worked',
				items: [
					{ kind: 'present', words: 'Present on time', swatch: 'background:#198754' },
					{ label: 'Not worked' },
					{ kind: 'absent', words: 'Absent', swatch: 'background:#dc3545' },
				],
			},
			{ label: 'Days', items: [{ kind: 'off', words: 'Weekly off', swatch: 'background:#e2e3e5' }] },
		]);
		expect([...root.querySelectorAll('.cal-legend > .ins-fbar-label')].map((n) => text(n))).toEqual([
			'Worked',
			'Days',
		]);
		expect(text(root.querySelector('.cal-legend .ins-chips .ins-fbar-label'))).toBe('Not worked');
		expect(root.querySelectorAll('.cal-legend .ins-chip').length).toBe(3);
		expect(legend([]).root.querySelector('.cal-legend')).not.toBeNull();
	});

	it('dims a part when any kind it shows is turned off', () => {
		expect([dimmed('present unmarked', ['unmarked']), dimmed('present', ['off']), dimmed('', ['off'])]).toEqual([
			true,
			false,
			false,
		]);
	});
});
