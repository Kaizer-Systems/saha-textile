import { type ComponentFixture, TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhenBox } from './when-box';
import { Viewport } from '../kit/viewport';

const TODAY = '2026-12-26';

/** The field on a page, its picks kept as a page would keep them. */
async function make(inputs: Record<string, unknown> = {}, phone = false) {
	TestBed.resetTestingModule();
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(WhenBox);
	const picks: string[][] = [];
	for (const [name, value] of Object.entries({ boxId: 'when', label: 'Days', today: TODAY, ...inputs }))
		fixture.componentRef.setInput(name, value);
	fixture.componentInstance.picked.subscribe((days) => {
		picks.push(days);
		fixture.componentRef.setInput('picks', days);
	});
	document.body.append(fixture.nativeElement);
	await settle(fixture);
	return { fixture, picks, page: fixture.nativeElement as HTMLElement };
}
async function settle(fixture: ComponentFixture<unknown>) {
	for (let turn = 0; turn < 3; turn++) {
		fixture.detectChanges();
		await fixture.whenStable();
		await new Promise((resolve) => setTimeout(resolve));
	}
}
const field = (page: HTMLElement) => page.querySelector<HTMLTextAreaElement>('#when') as HTMLTextAreaElement;
const calendar = (page: HTMLElement) => page.querySelector('rc-calendar');
const cell = (page: HTMLElement, day: string) => page.querySelector<HTMLElement>(`[data-day="${day}"]`) as HTMLElement;
const time = (page: HTMLElement, id: string) => page.querySelector<HTMLElement>(`[id="when-${id}"]`) as HTMLElement;
const set = (page: HTMLElement) =>
	[...page.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Set') as HTMLButtonElement;
const press = (el: HTMLElement, key: string) =>
	el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('the console’s date field', () => {
	beforeEach(() => {
		// jsdom has no top layer: a popover counts as hidden there, and nothing in it takes the focus, until it is shown.
		HTMLElement.prototype.showPopover = function () {
			this.removeAttribute('popover');
		};
	});
	afterEach(() => document.body.replaceChildren());

	it('takes a day by a pick alone: what is written into the page changes nothing', async () => {
		const { fixture, picks, page } = await make({ first: TODAY });
		const box = field(page);
		expect(box.readOnly).toBe(true);
		expect(box.placeholder).toBe('pick a day');
		// The page's HTML changed by hand, as with the browser's tools.
		box.readOnly = false;
		box.value = '2020-01-01';
		for (const kind of ['input', 'change', 'blur']) box.dispatchEvent(new Event(kind, { bubbles: true }));
		await settle(fixture);
		expect(picks).toEqual([]);
		expect(fixture.componentInstance.picks()).toEqual([]);

		box.click();
		await settle(fixture);
		expect(page.textContent).toContain('Pick a day · from Sat, 26 Dec 2026');
		// A day before the first one can't be picked, with its cell opened by hand either: it says why instead.
		const shut = cell(page, '2026-12-25');
		expect(shut.getAttribute('aria-disabled')).toBe('true');
		shut.removeAttribute('aria-disabled');
		shut.click();
		await settle(fixture);
		expect(picks).toEqual([]);
		expect(page.textContent).toContain('Fri, 25 Dec 2026: Not before Sat, 26 Dec 2026.');
		cell(page, '2026-12-31').click();
		await settle(fixture);
		expect(picks).toEqual([['2026-12-31']]);
		expect(box.value).toBe('Thu, 31 Dec 2026');
		expect(calendar(page)).toBeNull();
		expect(document.activeElement).toBe(box);
		page.querySelector<HTMLButtonElement>('[aria-label="Clear Days"]')?.click();
		expect(picks.at(-1)).toEqual([]);
	});

	it('takes a first and a last day in one calendar, and starts again at an earlier one', async () => {
		const { fixture, picks, page } = await make({ kind: 'days', required: true });
		field(page).click();
		await settle(fixture);
		expect(page.querySelectorAll('[role="grid"]')).toHaveLength(2);
		expect(page.textContent).toContain('Pick the first day, then the last');
		cell(page, '2026-12-28').click();
		await settle(fixture);
		expect(page.textContent).toContain('From Mon, 28 Dec 2026: now the last day');
		cell(page, '2026-12-27').click();
		await settle(fixture);
		expect(picks).toEqual([]);
		cell(page, '2027-01-02').click();
		await settle(fixture);
		expect(picks).toEqual([['2026-12-27', '2027-01-02']]);
		expect(field(page).value).toBe('Sun, 27 Dec 2026 to Sat, 2 Jan 2027');
		// A needed field has no way to be cleared.
		expect(page.querySelector('[aria-label="Clear Days"]')).toBeNull();
		field(page).click();
		await settle(fixture);
		expect(page.querySelectorAll('.d.mid')).toHaveLength(5);
		expect(page.querySelectorAll('[aria-selected="true"]')).toHaveLength(2);
	});

	it('takes a start and an end with their times, and only once Set is pressed', async () => {
		const { fixture, picks, page } = await make({ kind: 'times', first: TODAY });
		field(page).click();
		await settle(fixture);
		expect(page.querySelectorAll('[role="grid"]')).toHaveLength(1);
		expect(set(page).disabled).toBe(true);
		expect(page.textContent).toContain('Pick the first and the last day.');
		cell(page, '2026-12-28').click();
		await settle(fixture);
		cell(page, '2026-12-28').click();
		await settle(fixture);
		expect(page.textContent).toContain('Mon, 28 Dec 2026, 00:00 to Mon, 28 Dec 2026, 24:00, India time');
		time(page, 'from-18:00').click();
		time(page, 'to-09:00').click();
		await settle(fixture);
		expect(page.textContent).toContain('The end is not after the start.');
		expect(set(page).disabled).toBe(true);
		time(page, 'to-18:15').click();
		await settle(fixture);
		expect(picks).toEqual([]);
		set(page).click();
		await settle(fixture);
		expect(picks).toEqual([['2026-12-28T18:00', '2026-12-28T18:15']]);
		expect(field(page).value).toBe('Mon, 28 Dec 2026, 18:00 to Mon, 28 Dec 2026, 18:15');
		// Opened again it stands where it was left.
		field(page).click();
		await settle(fixture);
		expect(time(page, 'from-18:00').getAttribute('aria-selected')).toBe('true');
		expect(time(page, 'to-18:15').getAttribute('aria-selected')).toBe('true');
	});

	it('keeps a range open at its end only where that has a meaning', async () => {
		const open = await make({ kind: 'days', openEnd: true, last: TODAY });
		field(open.page).click();
		await settle(open.fixture);
		expect(open.page.textContent).toContain('up to Sat, 26 Dec 2026');
		cell(open.page, '2026-12-02').click();
		await settle(open.fixture);
		expect(open.page.textContent).toContain('or close to leave it open');
		document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		await settle(open.fixture);
		expect(open.picks).toEqual([['2026-12-02']]);
		expect(field(open.page).value).toBe('from Wed, 2 Dec 2026');
		expect(open.page.querySelector('.err')).toBeNull();

		const both = await make({ kind: 'days' });
		field(both.page).click();
		await settle(both.fixture);
		cell(both.page, '2026-12-28').click();
		document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		await settle(both.fixture);
		expect(both.picks).toEqual([]);
	});

	it('says why what it holds can’t be sent, by the limits as they are now', async () => {
		const { fixture, page } = await make({ picks: ['2026-12-25'], first: TODAY });
		expect(page.querySelector('.err')?.textContent).toBe('Not before Sat, 26 Dec 2026.');
		expect(field(page).getAttribute('aria-invalid')).toBe('true');
		fixture.componentRef.setInput('kind', 'days');
		await settle(fixture);
		expect(page.querySelector('.err')?.textContent).toBe('Pick the last day too.');
	});

	it('opens and closes from the keyboard, alone, and gives the focus back', async () => {
		const { fixture, page } = await make();
		const beyond = vi.fn();
		document.addEventListener('keydown', beyond);
		press(field(page), 'a');
		await settle(fixture);
		expect(calendar(page)).toBeNull();
		press(field(page), 'ArrowDown');
		await settle(fixture);
		expect(document.activeElement).toBe(cell(page, TODAY));
		beyond.mockClear();
		press(document.activeElement as HTMLElement, 'Escape');
		await settle(fixture);
		expect(calendar(page)).toBeNull();
		expect(document.activeElement).toBe(field(page));
		// The dialog a form stands in listens on the document: it heard nothing.
		expect(beyond).not.toHaveBeenCalled();
		press(field(page), 'Escape');
		expect(beyond).toHaveBeenCalledOnce();
		document.removeEventListener('keydown', beyond);
	});

	it('stays open while its own panel is pressed, and closes on a press beside it', async () => {
		const { fixture, page } = await make();
		const pressOn = async (on: Element) => {
			for (const kind of ['pointerdown', 'mousedown']) on.dispatchEvent(new MouseEvent(kind, { bubbles: true }));
			await settle(fixture);
		};
		field(page).click();
		await settle(fixture);
		await pressOn(calendar(page) as Element);
		expect(calendar(page)).not.toBeNull();
		await pressOn(document.body);
		expect(calendar(page)).toBeNull();
	});

	it('offers nothing until the console’s API has said what day it is', async () => {
		const { fixture, page } = await make({ today: null });
		field(page).click();
		await settle(fixture);
		expect(page.textContent).toContain('Reading today’s date from the console…');
		expect(calendar(page)).toBeNull();
		fixture.componentRef.setInput('today', TODAY);
		await settle(fixture);
		expect(calendar(page)).not.toBeNull();
	});

	it('is the kit’s sheet on a phone, one month at a time', async () => {
		const { fixture, page } = await make({ kind: 'days', picks: ['2026-12-28', '2027-01-02'] }, true);
		// A whole range stands on two lines there.
		expect(field(page).rows).toBe(2);
		expect(field(page).value).toBe('Mon, 28 Dec 2026\nto Sat, 2 Jan 2027');
		const button = page.querySelector<HTMLButtonElement>('[aria-label="Open the calendar: Days"]');
		button?.click();
		await settle(fixture);
		expect(page.querySelector('rc-k-dialog .xsheet')).not.toBeNull();
		expect(page.querySelectorAll('[role="grid"]')).toHaveLength(1);
		page.querySelector<HTMLElement>('.xov')?.click();
		await settle(fixture);
		expect(calendar(page)).toBeNull();
		button?.click();
		await settle(fixture);
		button?.click();
		await settle(fixture);
		expect(calendar(page)).toBeNull();
	});
});
