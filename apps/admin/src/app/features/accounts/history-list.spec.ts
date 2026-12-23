import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { HistoryList } from './history-list';

/** B9-HIST: the voucher page's History list, shared by every document page. */

describe('the History list', () => {
	it('draws each step as the voucher page does: icon, what · when · who, then one line each, a rule between steps', () => {
		const fixture = TestBed.createComponent(HistoryList);
		fixture.componentRef.setInput('steps', [
			{
				icon: 'ri-check-line',
				what: 'Issued',
				when: '22 Dec 2026, 08:34',
				who: 'Owner',
				lines: ['Number: CN/1.'],
			},
			{ icon: 'ri-arrow-go-back-line', what: 'Cancelled', when: '23 Dec 2026, 09:00', who: 'the app', lines: [] },
		]);
		fixture.detectChanges();
		const items = [...(fixture.nativeElement as HTMLElement).querySelectorAll('ul.list-unstyled.small.mb-0 > li')];
		expect(items.map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Issued · 22 Dec 2026, 08:34 · Owner Number: CN/1.',
			'Cancelled · 23 Dec 2026, 09:00 · the app',
		]);
		expect(items.map((li) => [li.querySelector('i')?.className, li.classList.contains('border-bottom')])).toEqual([
			['ri-check-line', true],
			['ri-arrow-go-back-line', false],
		]);
		expect(items[0]?.querySelector('span.d-block')?.textContent).toBe('Number: CN/1.');
	});
});
