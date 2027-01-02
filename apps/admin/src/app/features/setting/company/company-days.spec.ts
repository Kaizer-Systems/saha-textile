import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { CompanyProfile } from '@saha-textile/contracts';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CompanyProfileSettings } from './company-profile';
import en from '../../../../../public/assets/i18n/en.json';

import type { BooksStartState, DateBoundsView } from '@saha-textile/contracts';

/** The days of Settings › Company (date rules, Part 9): picked, each within what limits it, or nothing is saved. */

const TODAY = '2026-12-26';
const partner = (id: string, profitSharePercent: number) => ({ id, name: id, pan: 'ABCDE1234F', profitSharePercent });
const FIRM = {
	kind: 'partnership',
	booksStartOn: '2026-04-01',
	deedFrom: '2026-04-01',
	partners: [partner('ptn_a', 60), partner('ptn_b', 40)],
};
const COMPANY = {
	kind: 'private_limited',
	cin: 'U17291WB2020PTC123456',
	booksStartOn: '2026-04-01',
	directors: ['dir_a', 'dir_b'].map((id) => ({ id, name: id, din: '01234567', since: '2020-06-01' })),
};
const STARTED: BooksStartState = {
	booksStartOn: '2026-04-01',
	confirmedAt: '2026-04-02T10:00:00.000Z',
	proposed: '2026-04-01',
	basis: 'set',
	earliestEntryOn: '2026-04-05',
	openingBalancesOn: null,
};

async function open(
	saved: Record<string, unknown>,
	how: { administrator?: boolean; limits?: Partial<DateBoundsView>; error?: unknown; reading?: boolean } = {},
) {
	const profile = CompanyProfile.parse({ ...saved, updatedAt: '2026-12-01T00:00:00.000Z' });
	const save = vi.fn((_write: unknown) => (how.error ? throwError(() => how.error) : of(profile)));
	const gateway = {
		profile: () => (how.reading ? NEVER : of(profile)),
		names: () => of({ since: null, rows: [] }),
		booksStart: () => of(STARTED),
		turnover: () =>
			of({
				financialYear: '2025-26',
				readIn: '2026-27',
				record: null,
				years: [],
				rows: [],
				earlier: [],
				updatedAt: null,
			}),
		saveProfile: save,
	};
	const opens = { charts: [], taxRules: [], reports: [], locked: 0, booksSetUp: true };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const rights = { permissions: signal(['company.edit']), administrator: signal(!!how.administrator) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CompanyProfileSettings,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			dayLimits(TODAY, how.limits).provider,
			{ provide: CompanyGateway, useValue: gateway },
			{ provide: AccountsTemplatesGateway, useValue: { opens: () => of(opens) } },
			{ provide: LocationsGateway, useValue: { chip: () => NEVER } },
			{ provide: AuthStore, useValue: rights },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(CompanyProfileSettings);
	const page = fixture.componentInstance;
	const shown = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	await shown();
	const at = <T extends HTMLElement>(selector: string) =>
		(fixture.nativeElement as HTMLElement).querySelector(selector) as T;
	const pick = async (selector: string, day: string) => {
		pickDay(at(selector), day);
		await shown();
	};
	const saveOff = () => at<HTMLButtonElement>('#co_save').disabled;
	return { page, save, notifier, at, pick, saveOff, shown };
}

it('shows the saved days, and one written into the page changes nothing', async () => {
	const { page, save, at, shown } = await open(FIRM);
	for (const id of ['#co_books_start', '#co_deed_from']) {
		const box = at<HTMLInputElement>(id);
		expect([box.type, box.readOnly, saidBy(box)]).toEqual([
			'text',
			true,
			{ day: 'Wed, 1 Apr 2026', why: undefined },
		]);
		writeInto(box, '2099-01-01');
	}
	await shown();
	await page.save();
	expect(save.mock.lastCall?.[0]).toMatchObject({ booksStartOn: '2026-04-01', deedFrom: '2026-04-01' });
});

it('knows no director’s saved day before the company is read, and each one’s after', async () => {
	expect((await open(COMPANY, { reading: true })).page.savedSince().size).toBe(0);
	expect([...(await open(COMPANY)).page.savedSince()]).toEqual([
		['dir_a', '2020-06-01'],
		['dir_b', '2020-06-01'],
	]);
});

it('starts the books no later than their first entry, and earlier only for an Administrator', async () => {
	const ahead = { limits: { last: { on: '2027-12-26', why: 'beyond_horizon' as const } } };
	const { page, save, at, pick, saveOff } = await open(FIRM, ahead);
	await pick('#co_books_start', '2026-04-06');
	expect(saidBy(at('#co_books_start')).why).toContain(
		'Books start on 6 Apr 2026 is after the first entry in the books (5 Apr 2026).',
	);
	expect(saveOff()).toBe(true);
	await page.save();
	expect(save).not.toHaveBeenCalled();
	await pick('#co_books_start', '2026-03-01');
	expect(saidBy(at('#co_books_start')).why).toContain('only an administrator can move earlier (1 Apr 2026)');
	const administrator = await open(FIRM, { ...ahead, administrator: true });
	await administrator.pick('#co_books_start', '2026-03-01');
	expect(saidBy(administrator.at('#co_books_start')).why).toBeUndefined();
	expect(administrator.saveOff()).toBe(false);
	await administrator.pick('#co_books_start', '');
	expect(administrator.page.form()?.booksStartOn).toBeNull();
});

it('has a deed in force from today at the latest, and a new one from the day after it at the earliest', async () => {
	const { page, at, pick, saveOff } = await open(FIRM);
	const start = () => at<HTMLButtonElement>('#co_new_deed_start');
	await pick('#co_deed_from', '2027-01-01');
	expect(saidBy(at('#co_deed_from')).why).toContain('Deed in force from 1 Jan 2027 is after today.');
	expect(saveOff()).toBe(true);
	await pick('#co_deed_from', '2026-04-01');
	await pick('#co_new_deed_on', '2026-04-01');
	expect(saidBy(at('#co_new_deed_on')).why).toContain('the day after the deed in force began (2 Apr 2026)');
	expect(start().disabled).toBe(true);
	await pick('#co_new_deed_on', TODAY);
	expect(start().disabled).toBe(false);
	start().click();
	expect(page.form()).toMatchObject({ deedFrom: TODAY, earlierDeeds: [{ from: '2026-04-01', to: '2026-12-25' }] });
});

it('asks for the first day of each director, today at the latest', async () => {
	const { page, save, at, pick, saveOff, shown } = await open(COMPANY);
	expect(saidBy(at('#co_since_dir_a')).day).toBe('Mon, 1 Jun 2020');
	page.addDirector();
	const third = page.form()?.directors[2]?.id as string;
	// Until the box has filled itself the page says what is missing.
	expect(page.problems()).toContain('director_since_needed');
	await shown();
	page.patchDirector(third, { name: 'Third', din: '01234568' });
	expect(page.problems()).toEqual([]);
	await pick(`#co_since_${third}`, '2027-01-01');
	expect(saidBy(at(`#co_since_${third}`)).why).toContain('Director since 1 Jan 2027 is after today.');
	expect(saveOff()).toBe(true);
	await pick(`#co_since_${third}`, '2026-07-01');
	await page.save();
	expect(save.mock.lastCall?.[0]).toMatchObject({ directors: [{}, {}, { since: '2026-07-01' }] });
	// Another kind has no directors: one still without a day isn't sent.
	page.patchDirector(third, { since: '' });
	page.form.update(
		(form) =>
			form && {
				...form,
				kind: 'proprietorship',
				proprietor: { name: 'A', pan: 'ABCPS1234D', openingCapitalINR: 0 },
			},
	);
	await shown();
	await page.save();
	expect((save.mock.lastCall?.[0] as CompanyProfile).directors).toHaveLength(2);
});

it('says the API’s refusal of a day in its own words', async () => {
	const error = refusedDay('company.deedFrom', '2026-12-27', 'after_today', { last: TODAY, today: TODAY });
	const { page, notifier } = await open(FIRM, { error });
	await page.save();
	expect(notifier.showError).toHaveBeenCalledWith(
		expect.stringContaining('Deed in force from 27 Dec 2026 is after today.'),
	);
});
