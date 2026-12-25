import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { AuditList } from './audit-list';
import { Viewport } from '../kit/viewport';

import type { AuditEntry } from '@saha-textile/release-console-contracts';

const ASHA = { id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: null };
const entry = (minute: number, who: AuditEntry['who'], over: Partial<AuditEntry> = {}): AuditEntry => ({
	at: new Date(2026, 11, 25, 8, minute).toISOString(),
	projectId: null,
	action: 'unlock',
	detail: 'Signed in with the PIN',
	who,
	...over,
});
const ENTRIES = [
	entry(41, ASHA, { projectId: 'shop', action: 'deploy', detail: 'Staging deploy approved' }),
	entry(25, { id: null, name: '', photo: null }, { action: 'alert', detail: 'An agent went quiet' }),
	entry(10, null, { action: 'pin-set', detail: 'The console PIN was set' }),
];

function draw(entries: AuditEntry[] | undefined, more: Record<string, unknown> = {}, phone = false) {
	TestBed.resetTestingModule();
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(AuditList);
	fixture.componentRef.setInput('entries', entries);
	for (const [name, value] of Object.entries(more)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const words = (e: Element) => (e.textContent as string).replace(/\s+/g, ' ').trim();
	return {
		fixture,
		el,
		rows: () => [...el.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map(words)),
		list: () => [...el.querySelectorAll('.plist .li')].map(words),
		more: () => [...el.querySelectorAll<HTMLElement>('[role="button"]')].find((b) => /^\+/.test(words(b))),
	};
}
const nameOf = (id: string | null) => (id === 'shop' ? 'Shop' : 'Console');

describe('who did what', () => {
	it('is a table with a Who column on a computer: people with their picture, the console, and older rows', () => {
		const t = draw(ENTRIES, { projectName: nameOf });
		expect([...t.el.querySelectorAll('th')].map((h) => h.textContent)).toEqual([
			'When',
			'Who',
			'Project',
			'Action',
			'Detail',
		]);
		expect(t.rows().map((r) => r.slice(1))).toEqual([
			['Asha Roy', 'Shop', 'deploy', 'Staging deploy approved'],
			['the console', 'Console', 'alert', 'An agent went quiet'],
			['before accounts', 'Console', 'pin-set', 'The console PIN was set'],
		]);
		expect(t.el.querySelectorAll('rc-picture')).toHaveLength(1);
	});

	it('leaves the project out inside one, and says when there is nothing or it is still being read', () => {
		const t = draw(ENTRIES, { title: 'Shop · who did what, newest first' });
		expect(t.rows()[0]?.slice(1)).toEqual(['Asha Roy', 'deploy', 'Staging deploy approved']);
		expect(t.el.textContent).toContain('Shop · who did what, newest first');
		expect(draw([]).rows()).toEqual([['Nothing has happened yet.']]);
		expect(draw(undefined, { projectName: nameOf }).rows()).toEqual([['Reading the audit…']]);
		expect(draw([], {}, true).list()).toEqual(['Nothing has happened yet.']);
	});

	it('is a list with each person’s picture on a phone', () => {
		const t = draw(ENTRIES, { projectName: nameOf }, true);
		expect(t.list()[0]).toMatch(/^Staging deploy approved .* · Asha Roy · Shop · deploy›$/);
		expect(t.list()[2]).toMatch(/· before accounts · Console · pin-set›$/);
		expect(t.el.querySelectorAll('rc-picture')).toHaveLength(1);
		expect(t.el.querySelectorAll('.bx')).toHaveLength(2);
		expect(t.more()).toBeUndefined();
	});

	it('shows the first ten and the rest on request, on a computer and a phone', () => {
		const many = Array.from({ length: 13 }, (_, i) => entry(i, ASHA));
		for (const phone of [false, true])
			for (const open of [
				(e: HTMLElement) => e.click(),
				(e: HTMLElement) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })),
			]) {
				const t = draw(many, {}, phone);
				const drawn = () => (phone ? t.list() : t.rows()).length;
				expect(drawn()).toBe(10);
				expect(t.more()?.textContent?.trim()).toBe('+ 3 more');
				open(t.more() as HTMLElement);
				t.fixture.detectChanges();
				expect(drawn()).toBe(13);
				expect(t.more()).toBeUndefined();
			}
	});
});
