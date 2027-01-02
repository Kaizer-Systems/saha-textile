// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { type CompanyNamesOverTime, CompanyProfile } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refusedByCode } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CompanyProfileSettings } from './company-profile';

/** The names over time under the present ones, as drawn in picture 11 of "When a detail changes" (approved 31 Dec 2026). */
const NEXT = {
	...{ id: 'next', names: ['Saha Textile Limited'], from: '2027-04-01', to: null, next: true },
	...{ by: 'Anita Sen', at: '2026-12-31T10:40:00.000Z' },
};
const EARLIER = {
	...{ id: 'old', names: ['Saha Textile Traders Private Limited', 'Saha Textile'], from: '2024-04-02' },
	...{ to: '2025-08-14', next: false, by: 'Anita Sen', at: '2025-08-15T05:50:00.000Z' },
};
const FIRST = { ...EARLIER, id: 'first', names: ['Saha Textile Traders'], from: null, to: '2024-04-01', by: null };
const profile = (updatedAt: string | null = '2026-12-31T10:40:00.000Z') =>
	CompanyProfile.parse({
		...{ kind: 'proprietorship', legalName: 'Saha Textile Private Limited', tradeName: 'Saha Textile' },
		...{ booksStartOn: '2026-04-01', proprietor: { name: 'Meera Dey', pan: 'DBYPS6736R' }, updatedAt },
	});

async function opened(
	listed: CompanyNamesOverTime,
	{
		permissions = ['setting.index', 'company.edit'],
		refused,
		company = profile(),
	}: { permissions?: string[]; refused?: unknown; company?: CompanyProfile } = {},
) {
	let saved = company;
	const gateway = {
		profile: vi.fn(() => of(saved)),
		names: vi.fn(() => of(listed)),
		booksStart: () => of({ booksStartOn: '2026-04-01', confirmedAt: null, proposed: null, basis: 'set' }),
		// The page's last part is read again with it: without an answer it tries for seconds, and "Saved" waits for it.
		turnover: () =>
			of({
				...{ financialYear: '2025-26', readIn: '2026-27', record: null, years: [], rows: [], earlier: [] },
				...{ eInvoice: null, updatedAt: null },
			}),
		saveProfile: vi.fn(() => of(saved)),
		undoNames: vi.fn(() => {
			if (refused) return throwError(() => refused);
			saved = profile('2026-12-31T11:00:00.000Z');
			return of(saved);
		}),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const opens = { charts: [], taxRules: [], reports: [], locked: 0, booksSetUp: true };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CompanyProfileSettings,
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /./) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			dayLimits('2026-12-31').provider,
			{ provide: CompanyGateway, useValue: gateway },
			{ provide: AccountsTemplatesGateway, useValue: { opens: () => of(opens) } },
			{ provide: LocationsGateway, useValue: { chip: () => NEVER } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions), administrator: signal(false) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(CompanyProfileSettings);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const rows = () =>
		[...el.querySelectorAll('#co_names tbody tr')].map((row) =>
			[...row.querySelectorAll('td')].map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim()),
		);
	return { page: fixture.componentInstance, el, rows, settle, gateway, notifier };
}

describe('the company’s names over time', () => {
	it('stand under the present ones: the next on top, each earlier one with its days and who ended it', async () => {
		const { el, rows } = await opened({ since: '2025-08-15', rows: [NEXT, EARLIER, FIRST] });
		expect(el.querySelector('#co_legal')?.parentElement?.textContent).toContain('Since 15 Aug 2025');
		expect(el.textContent).toContain('The names and the PAN are typed only here.');
		// Truly empty: on a phone's card its label then goes too.
		expect(el.querySelector('#co_names tbody td:nth-child(3)')?.matches(':empty')).toBe(true);
		expect(rows()).toEqual([
			['Saha Textile LimitedNext name', '1 Apr 2027', '', 'Anita Sen 31 Dec 2026, 4:10 pm', ''],
			[
				...['Saha Textile Traders Private Limited · Saha Textile', '2 Apr 2024', '14 Aug 2025'],
				...['Anita Sen 15 Aug 2025, 11:20 am', ''],
			],
			['Saha Textile Traders', '', '1 Apr 2024', '15 Aug 2025, 11:20 am', ''],
		]);
		// Only the one that hasn't begun can be taken back.
		expect(el.querySelectorAll('#co_names a[title="Undo"]')).toHaveLength(1);
	});

	it('are not there for a company whose names never changed, and nobody without the right takes one back', async () => {
		const plain = await opened({ since: null, rows: [] });
		expect(plain.el.querySelector('#co_names')).toBeNull();
		expect(plain.el.textContent).not.toContain('Since');
		const reader = await opened({ since: null, rows: [NEXT] }, { permissions: ['setting.index'] });
		expect(reader.el.querySelector('#co_names a')).toBeNull();
		await reader.page.undoNames('next');
		expect(reader.gateway.undoNames).not.toHaveBeenCalled();
	});

	it('takes back the next name over the copy read, and keeps what is typed', async () => {
		const { page, el, settle, gateway, notifier } = await opened({ since: null, rows: [NEXT] });
		page.set('tan', 'CALS12345A');
		(el.querySelector('#co_names a') as HTMLElement).click();
		await page.undoNames('next');
		// Said once the page has read the company again.
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('Saved'));
		await settle();
		expect(gateway.undoNames).toHaveBeenCalledExactlyOnceWith('next', '2026-12-31T10:40:00.000Z');
		expect(gateway.names).toHaveBeenCalledTimes(2);
		expect(page.form()?.tan).toBe('CALS12345A');
		// What is typed is saved over the copy the undo left.
		await page.save();
		expect(gateway.saveProfile).toHaveBeenCalledWith(
			expect.objectContaining({ tan: 'CALS12345A' }),
			'2026-12-31T11:00:00.000Z',
			null,
		);
	});

	it('says why one could not be taken back', async () => {
		const refused = refusedByCode('detail_has_begun');
		const { page, notifier } = await opened({ since: null, rows: [NEXT] }, { refused });
		await page.undoNames('next');
		expect(notifier.showError).toHaveBeenCalledWith(expect.stringContaining('already in use'));
		expect(page.saving()).toBe(false);
	});

	it('asks without a copy where the company was never saved', async () => {
		const { page, gateway } = await opened({ since: null, rows: [] }, { company: profile(null) });
		await page.undoNames('next');
		expect(gateway.undoNames).toHaveBeenCalledExactlyOnceWith('next', null);
	});
});
