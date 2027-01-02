// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BooksImportGateway } from '@core/accounts/books-import.gateway';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { dayLimits, pickRange, refusedDay } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList } from '@shared/ui/select/select.testing';

import { BooksExportPage, EXPORT_FORMATS, yearToDate } from './books-export-page';

import type { DateBoundsView } from '@saha-textile/contracts';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** Export the books (accounts brief W4). */

/** Today in India by the API's clock, which the page opens on. */
const TODAY = '2026-11-24';
const YEAR_SO_FAR = { from: '2026-04-01', to: TODAY };

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount(exportFile: ReturnType<typeof vi.fn>, lang: 'en' | 'bn' = 'en', limits: Partial<DateBoundsView> = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			BooksExportPage,
			TranslocoTestingModule.forRoot({
				langs: { [lang]: shippedWords(lang, /^((import|report)_problem|date)_/) },
				translocoConfig: { availableLangs: [lang], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits(TODAY, limits).provider,
			{ provide: BooksImportGateway, useValue: { export: exportFile } },
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([{ id: 'l1', name: 'Barasat', active: true }])) },
			},
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(BooksExportPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier };
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const enter = (control: HTMLElement | null, value: string) => {
	const box = control as HTMLInputElement;
	if (isList(box)) return choose(box, value);
	box.value = value;
	box.dispatchEvent(new Event('input'));
};
describe('this year so far', () => {
	it('runs from 1 April of the year in India to today', () => {
		expect([...EXPORT_FORMATS]).toEqual(['tally_xml', 'trial_balance_csv', 'ledger_lines_csv', 'edit_log_csv']);
		expect(yearToDate(TODAY)).toEqual(YEAR_SO_FAR);
		expect(yearToDate('2027-02-10')).toEqual({ from: '2026-04-01', to: '2027-02-10' });
		expect(yearToDate('2027-04-01')).toEqual({ from: '2027-04-01', to: '2027-04-01' });
	});
});

describe('exporting the books (W4)', () => {
	it('makes a Tally file for the year so far, at every location, and saves it as XML', async () => {
		const exportFile = vi.fn(() => of({ fileName: 'books.xml', text: '<ENVELOPE/>' }));
		const { fixture, page, notifier } = mount(exportFile);
		await settle(fixture);
		(el(fixture, '#export_make') as HTMLButtonElement).click();
		await settle(fixture);
		expect(exportFile).toHaveBeenCalledWith({ format: 'tally_xml', ...YEAR_SO_FAR });
		const [name, blob] = vi.mocked(saveBlob).mock.lastCall as [string, Blob];
		expect([name, blob.type]).toEqual(['books.xml', 'application/xml;charset=utf-8']);
		expect(await blob.text()).toBe('<ENVELOPE/>');
		expect(notifier.showSuccess).toHaveBeenCalledWith('export_made');
		expect(page.busy()).toBe(false);
	});

	it('makes another format for the days and location picked, saved as CSV', async () => {
		const exportFile = vi.fn(() => of({ fileName: 'trial-balance.csv', text: 'Ledger,Dr,Cr' }));
		const { fixture } = mount(exportFile);
		await settle(fixture);
		(el(fixture, '#exp_trial_balance_csv') as HTMLInputElement).dispatchEvent(new Event('change'));
		pickRange(el(fixture, '#exp_days'), '2026-10-01', '2026-10-31');
		enter(el(fixture, '#exp_loc'), 'l1');
		(el(fixture, '#export_make') as HTMLButtonElement).click();
		await settle(fixture);
		expect(exportFile).toHaveBeenCalledWith({
			format: 'trial_balance_csv',
			from: '2026-10-01',
			to: '2026-10-31',
			locationId: 'l1',
		});
		expect((vi.mocked(saveBlob).mock.lastCall?.[1] as Blob).type).toBe('text/csv;charset=utf-8');
	});

	it('needs both days, and says why an export was refused', async () => {
		const exportFile = vi.fn(() => throwError(() => refusedStep('export_too_large')));
		const { fixture, page, notifier } = mount(exportFile);
		// The days that work are not read yet.
		expect((el(fixture, '#export_make') as HTMLButtonElement).disabled).toBe(true);
		await settle(fixture);
		expect((el(fixture, '#export_make') as HTMLButtonElement).disabled).toBe(false);
		await page.make();
		expect(notifier.showError).toHaveBeenCalledWith('Too many entries for one file; choose a shorter period.');
		expect(page.busy()).toBe(false);
	});

	it('opens on the books’ first day when they began inside the year', async () => {
		const exportFile = vi.fn(() => of({ fileName: 'books.xml', text: '' }));
		const { fixture, page } = mount(exportFile, 'en', { first: { on: '2026-06-30', why: 'before_books' } });
		await settle(fixture);
		await page.make();
		expect(exportFile).toHaveBeenCalledWith({ format: 'tally_xml', from: '2026-06-30', to: TODAY });
	});

	it('says why a day was refused', async () => {
		const refused = refusedDay('booksView.asAt', '2026-11-25', 'after_today', { boundary: TODAY, last: TODAY });
		const { fixture, page, notifier } = mount(vi.fn(() => throwError(() => refused)));
		await settle(fixture);
		await page.make();
		const [said] = notifier.showError.mock.lastCall as [string];
		expect(said).toMatch(/24 Nov 2026/);
		expect(said).not.toMatch(/date_|went through/);
	});

	it.each([
		['en', 'The period ends before it starts.', "That didn't go through. Try again."],
		['bn', 'সময়টা শুরুর আগেই শেষ হচ্ছে।', 'হলো না। আবার চেষ্টা করুন।'],
	] as const)(
		'says a period the wrong way round, and an export with no answer, in %s',
		async (lang, backwards, failed) => {
			for (const [error, words] of [
				[refusedStep('report_period_backwards'), backwards],
				[{ status: 0 }, failed],
			] as const) {
				const { page, notifier } = mount(
					vi.fn(() => throwError(() => error)),
					lang,
				);
				await page.make();
				expect(notifier.showError).toHaveBeenCalledWith(words);
			}
		},
	);
});
