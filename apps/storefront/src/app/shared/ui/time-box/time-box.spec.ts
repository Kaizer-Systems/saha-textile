import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { describe, expect, it } from 'vitest';

import { nextQuarter, QUARTERS, timeWords } from './quarter-hours';
import { TimeBox } from './time-box';

/** The shop's time of day (date rules, 26 Dec 2026): picked from the theme's list, never typed. */
@Component({
	selector: 'app-time-box-host',
	imports: [TimeBox],
	template: `
		<span id="label">Time</span>
		<app-time-box
			labelId="label"
			[first]="first()"
			[(value)]="time"
		/>
	`,
})
class Host {
	readonly time = signal('08:00');
	readonly first = signal('');
}

const render = async () => {
	TestBed.configureTestingModule({
		imports: [Host, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
	});
	const fixture = TestBed.createComponent(Host);
	const settle = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await settle();
	const list = fixture.debugElement.query(By.directive(Select2)).componentInstance as Select2;
	const labels = () => (list.data() as { label: string }[]).map(({ label }) => label);
	return { page: fixture.componentInstance, list, labels, settle, root: fixture.nativeElement as HTMLElement };
};

describe('the shop’s time box', () => {
	it('lists the whole day in quarter hours, and shows the time chosen', async () => {
		const { labels, root } = await render();
		expect(labels()).toHaveLength(96);
		expect([labels()[0], labels()[33], labels()[95]]).toEqual(['12:00 am', '8:15 am', '11:45 pm']);
		expect(root.querySelector('.select2-selection')?.textContent).toContain('8:00 am');
	});

	it('begins today’s list at the next time still to come', async () => {
		const { page, labels, settle } = await render();
		page.first.set('14:15');
		await settle();
		expect([labels()[0], labels().length]).toEqual(['2:15 pm', 39]);
	});

	it('takes a time of its own list only', async () => {
		const { page, list, settle } = await render();
		page.first.set('14:15');
		await settle();
		const send = (value: unknown) => list.update.emit({ value } as never);
		for (const value of ['14:07', '08:00', '25:00', null]) send(value);
		expect(page.time()).toBe('08:00');
		send('18:30');
		expect(page.time()).toBe('18:30');
	});
});

describe('the quarter hours', () => {
	it('writes a time of day as the shop does', () => {
		expect([timeWords('00:15'), timeWords('12:00'), timeWords('23:45')]).toEqual([
			'12:15 am',
			'12:00 pm',
			'11:45 pm',
		]);
		expect(QUARTERS).toHaveLength(96);
	});

	it('finds the next one still to come in India, past midnight too', () => {
		const at = (moment: string) => Object.values(nextQuarter(Date.parse(moment))).join(' ');
		expect(at('2026-12-26T14:07:00+05:30')).toBe('2026-12-26 14:15');
		// One that begins at this very moment has come.
		expect(at('2026-12-26T14:15:00+05:30')).toBe('2026-12-26 14:30');
		expect(at('2026-12-26T23:50:00+05:30')).toBe('2026-12-27 00:00');
		expect(at('2026-12-31T23:59:59+05:30')).toBe('2027-01-01 00:00');
	});
});
