// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbConfig, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BooksCatchUpGateway } from '@core/accounts/books-catch-up.gateway';
import { speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PeriodsPage } from './periods';

import type { PeriodGrid, PeriodHeld } from '@saha-textile/contracts';

/**
 * Lock a month, read in the real sentences: what holds a month shut (a filed GST return, a closed year) stands under the
 * choices it takes away, and an earlier month still open is said without stopping the lock.
 */

const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2025, 3 + i, 1)).toISOString().slice(0, 7));
const held = (month: string, over: Partial<PeriodHeld> = {}): PeriodHeld => ({
	month,
	parts: [],
	returns: [],
	year: month < '2026-04' ? '2025-26' : '2026-27',
	yearStanding: month < '2026-04' ? 'closed' : 'open',
	...over,
});
const bothFiled = (one: string, three: string): Partial<PeriodHeld> => ({
	parts: ['sales', 'purchases'],
	returns: [
		{ returnType: 'GSTR-1', filedOn: one },
		{ returnType: 'GSTR-3B', filedOn: three },
	],
});
const MARCH = held('2026-03', bothFiled('2026-04-11', '2026-04-20'));
const OCTOBER = held('2026-10', bothFiled('2026-11-11', '2026-11-20'));

afterEach(() => {
	TestBed.inject(NgbModal).dismissAll();
	setDateLanguage('en');
});

/** The screen on 26 December 2026, with the pop-up opened on a month by its link in the grid. */
async function lockAMonth(month: string, grid: Partial<PeriodGrid>, lang: 'en' | 'bn' = 'en') {
	const lock = vi.fn(() => of({}));
	const answer = { months, locks: [], filings: [], gstr3bToFile: [], gstr3bToTakeBack: [], reopened: [], ...grid };
	TestBed.configureTestingModule({
		imports: [PeriodsPage, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			dayRules('2026-12-26').provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: LedgerGateway,
				useValue: { periods: () => of(answer), periodChecks: () => of([]), lock },
			},
			{ provide: CompanyGateway, useValue: { registrations: () => of([]) } },
			{ provide: BooksCatchUpGateway, useValue: { summary: () => NEVER, run: () => NEVER } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['accounts.lock']), administrator: signal(true) },
			},
		],
	});
	speak(lang);
	TestBed.inject(NgbConfig).animation = false;
	const fixture = TestBed.createComponent(PeriodsPage);
	const page = fixture.componentInstance;
	page.year.set(month < '2026-04' ? 'last' : 'this');
	fixture.detectChanges();
	await vi.waitFor(() => expect(page.months()).toHaveLength(12));
	fixture.detectChanges();
	const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('tbody td:first-child a')];
	links.find((link) => link.textContent?.trim() === page.monthWords(month))?.click();
	settle(fixture);
	return { fixture, page, lock };
}
const settle = (fixture: ComponentFixture<unknown>) => {
	fixture.detectChanges();
	TestBed.tick();
};
const popup = () => document.querySelector('ngb-modal-window') as HTMLElement;
const words = (id: string) => popup().querySelector(`#${id}`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
/** The three choices of Lock for, in their order: staff only, everyone, reopen. */
const choices = () => [...popup().querySelectorAll<HTMLInputElement>('input[name="lock_state"]')];
const choicesSaid = () =>
	choices().map((box) => [
		box.disabled ? 'shut' : 'free',
		box.checked,
		box.closest('label')?.classList.contains('text-muted'),
	]);
const HELD = [
	['shut', false, true],
	['free', true, false],
	['shut', false, true],
];
const pick = (fixture: ComponentFixture<unknown>, box: HTMLInputElement | null | undefined, on = true) => {
	if (!box) throw new Error('nothing to pick');
	box.checked = on;
	box.dispatchEvent(new Event('change'));
	settle(fixture);
};
const partBox = (name: string) =>
	[...popup().querySelectorAll('label')].find((label) => label.textContent?.trim() === name)?.querySelector('input');
/** Choose parts, with these ticked. */
const chooseParts = (fixture: ComponentFixture<unknown>, ...names: string[]) => {
	pick(fixture, popup().querySelectorAll<HTMLInputElement>('input[name="lock_parts"]')[1]);
	for (const name of names) pick(fixture, partBox(name));
};

describe('a month whose GST return is filed', () => {
	it('stays locked with its year closed, as drawn, in both languages', async () => {
		await lockAMonth('2026-03', { held: [MARCH] });
		expect(words('lock_held')).toBe(
			'March 2026 is GST-filed (GSTR-1 on 11 Apr, GSTR-3B on 20 Apr 2026) and 2025-26 is closed. It stays locked: nobody can reopen it, the super admin included. A correction goes into an open month and is reported in the next return.',
		);
		expect(choicesSaid()).toEqual(HELD);
		TestBed.inject(NgbModal).dismissAll();
		TestBed.resetTestingModule();
		await lockAMonth('2026-03', { held: [MARCH] }, 'bn');
		const said = words('lock_held') ?? '';
		expect(said).toContain(
			'GST ফাইল হয়েছে (11 এপ্রিল তারিখে GSTR-1, 20 এপ্রিল 2026 তারিখে GSTR-3B) আর 2025-26 বন্ধ।',
		);
		expect(said).not.toContain('{{');
	});

	it('names the parts it shuts while the year runs, and leaves the others to be reopened', async () => {
		const { fixture, page, lock } = await lockAMonth('2026-10', { held: [OCTOBER], booksStartMonth: '2026-10' });
		expect(words('lock_held')).toBe(
			'October 2026 is GST-filed (GSTR-1 on 11 Nov, GSTR-3B on 20 Nov 2026). It stays locked for sales and purchases: nobody can reopen it, the super admin included. A correction goes into an open month and is reported in the next return. The other parts can still be reopened: pick them under Choose parts.',
		);
		expect(choicesSaid()).toEqual(HELD);

		chooseParts(fixture, 'Cash');
		expect(words('lock_held')).toBeNull();
		expect(choices().every((box) => !box.disabled)).toBe(true);
		pick(fixture, choices()[2]);
		expect(page.giving()).toBe('open');
		page.reason.set('Till recount');
		await page.lock();
		expect(lock).toHaveBeenCalledWith({
			months: ['2026-10'],
			parts: ['cash'],
			state: 'open',
			reason: 'Till recount',
		});
	});

	it('joins the held parts as Bengali does', async () => {
		await lockAMonth('2026-10', { held: [OCTOBER], booksStartMonth: '2026-10' }, 'bn');
		expect(words('lock_held')).toContain('মাসটা এগুলোর জন্য লক থাকবে: বিক্রি এবং কেনাকাটা।');
	});

	it('gives the month Everyone when a held part joins the ones being reopened', async () => {
		const { fixture, page } = await lockAMonth('2026-10', { held: [OCTOBER], booksStartMonth: '2026-10' });
		chooseParts(fixture, 'Cash');
		pick(fixture, choices()[2]);
		chooseParts(fixture, 'Sales');
		expect(page.giving()).toBe('locked');
		expect(choicesSaid()).toEqual(HELD);
		pick(fixture, partBox('Cash'), false);
		expect(words('lock_held')).toContain('It stays locked for sales: nobody can reopen it');
		expect(words('lock_held')).not.toContain('The other parts');
	});

	it('says the year of each filing day where they differ, and is marked in the list of months', async () => {
		const both = held('2026-10', bothFiled('2026-12-31', '2027-01-20'));
		const { page } = await lockAMonth('2026-10', { held: [both] });
		expect(words('lock_held')).toContain('(GSTR-1 on 31 Dec 2026, GSTR-3B on 20 Jan 2027)');
		expect([page.monthNote('2026-10'), page.monthNote('2026-09')]).toEqual([{ text: 'GST-filed' }, null]);
	});
});

describe('a month of a year that is closed', () => {
	it('says to reopen the year first, or that a finalised one never changes', async () => {
		await lockAMonth('2026-02', { held: [held('2026-02')] });
		expect(words('lock_held')).toBe(
			'February 2026 is in 2025-26, which is closed. Reopen the year first (Accounts › Close the year).',
		);
		expect(choicesSaid()).toEqual(HELD);
		TestBed.inject(NgbModal).dismissAll();
		TestBed.resetTestingModule();
		await lockAMonth('2026-03', { held: [{ ...MARCH, yearStanding: 'finalised' }] });
		expect(words('lock_held')).toContain('March 2026 is in 2025-26, which is finalised.');
	});
});

describe('an earlier month still open', () => {
	it('is named, the oldest of them, and stops nothing', async () => {
		const { fixture, page, lock } = await lockAMonth('2026-11', { held: [OCTOBER], booksStartMonth: '2026-09' });
		// September with every part open, and October with the parts its returns don't shut.
		expect(words('lock_earlier')).toBe(
			'2 months before this one are still open, the oldest September 2026. Lock the oldest first; this one can be locked all the same.',
		);
		chooseParts(fixture, 'Sales');
		expect(words('lock_earlier')).toBe(
			'September 2026 is still open. Lock the oldest month first; this one can be locked all the same.',
		);
		page.reason.set('Month closed');
		await page.lock();
		expect(lock).toHaveBeenCalledWith(expect.objectContaining({ months: ['2026-11'], state: 'locked' }));
	});

	it('is not said of a month closed for staff, of a closed year, or while a month is reopened', async () => {
		const { fixture } = await lockAMonth('2026-10', {
			held: months.slice(0, 12).map((month) => held(month)),
			locks: septemberClosed(),
		});
		// The books' start isn't set: counted from the first month shown, April to August being open.
		expect(words('lock_earlier')).toContain('5 months before this one are still open, the oldest April 2026.');
		pick(fixture, choices()[2]);
		expect(words('lock_earlier')).toBeNull();
	});

	it('says nothing when every earlier month is shut', async () => {
		await lockAMonth('2026-10', { booksStartMonth: '2026-09', locks: septemberClosed() });
		expect([words('lock_earlier'), words('lock_held')]).toEqual([null, null]);
	});
});

/** September 2026, every part closed for staff. */
function septemberClosed(): PeriodGrid['locks'] {
	return (['sales', 'purchases', 'stock', 'cash', 'bank', 'payroll', 'money', 'journal'] as const).map((part) => ({
		month: '2026-09',
		part,
		state: 'closed_for_staff',
		reason: 'Month end',
		by: 'adm_ca',
		at: '2026-10-05T05:00:00.000Z',
		reopenedOn: null,
	}));
}
