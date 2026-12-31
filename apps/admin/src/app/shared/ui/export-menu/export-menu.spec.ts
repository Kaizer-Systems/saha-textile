import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { EXPORT_ROWS_MAX } from '@saha-textile/contracts/values';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { setDateLanguage } from '@core/i18n/date-language';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { ExportMenu } from './export-menu';
import { captured, exportColumns, exportRefusal, exportRequest, type ExportSource } from './export-source';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** Export ▾ (brief 25 EX1): CSV, Excel or PDF of what a screen shows, written by the API. */

const t = (key: string) => key;

const SOURCE: ExportSource = {
	fileName: 'Trial Balance_2026-11-25.csv',
	title: 'Trial balance as at 25 Nov 2026',
	header: ['Ledger', 'Debit', 'Credit', 'Lines', 'Posted on', 'Note', 'Empty'],
	rows: [
		['Cash', 1_500, null, 3, '2026-11-01', 'counter', null],
		['Sales', null, 2_000.5, 12, '2026-11-02', '', null],
	],
};

describe('a screen’s columns for export', () => {
	it('takes a given kind, finds money under a money heading, numbers, dates and text, and empty columns as text', () => {
		expect(exportColumns(SOURCE)).toEqual([
			{ key: 'c0', label: 'Ledger', kind: 'text' },
			{ key: 'c1', label: 'Debit', kind: 'money' },
			{ key: 'c2', label: 'Credit', kind: 'money' },
			{ key: 'c3', label: 'Lines', kind: 'number' },
			{ key: 'c4', label: 'Posted on', kind: 'date' },
			{ key: 'c5', label: 'Note', kind: 'text' },
			{ key: 'c6', label: 'Empty', kind: 'text' },
		]);
		expect(
			exportColumns({ ...SOURCE, kinds: { 3: 'money', 0: 'text' } })
				.map((c) => c.kind)
				.slice(0, 4),
		).toEqual(['text', 'money', 'money', 'money']);
		expect(
			exportColumns({
				...SOURCE,
				header: ['Mixed', 'Dated'],
				rows: [
					[1, '2026-11-01'],
					['two', '1 Nov'],
				],
			}).map((c) => c.kind),
		).toEqual(['text', 'text']);
	});
});

describe('the export request', () => {
	it('cleans the file name, drops a .csv on it, keys each row’s cells, and carries the filters and area', () => {
		const request = exportRequest(
			{ ...SOURCE, filters: [{ label: 'Location', value: 'Barasat' }], area: 'accounts' },
			'xlsx',
			t,
		);
		expect(request).toMatchObject({
			format: 'xlsx',
			title: 'Trial balance as at 25 Nov 2026',
			fileName: 'trial-balance-2026-11-25',
			filters: [{ label: 'Location', value: 'Barasat' }],
			area: 'accounts',
		});
		expect(request.rows[0]).toEqual({
			c0: 'Cash',
			c1: 1_500,
			c2: null,
			c3: 3,
			c4: '2026-11-01',
			c5: 'counter',
			c6: null,
		});
	});

	it('falls back to “export” for a name with nothing usable, keeps at most 80 letters, and starts with no filters', () => {
		const plain = exportRequest({ ...SOURCE, fileName: '—.csv', rows: [['only one']] }, 'pdf', t);
		expect([plain.fileName, plain.filters, plain.area]).toEqual(['export', [], 'other']);
		expect(plain.rows[0]).toEqual({ c0: 'only one', c1: null, c2: null, c3: null, c4: null, c5: null, c6: null });
		expect(exportRequest({ ...SOURCE, fileName: 'a'.repeat(120) }, 'csv', t).fileName).toHaveLength(80);
	});
});

describe('the days of an export', () => {
	const dated: ExportSource = {
		fileName: 'day-book',
		title: 'Day book',
		header: ['Date', 'Sent', 'Note', 'When', 'Amount'],
		rows: [
			['2026-05-01', '2026-05-02', 'see 2026-05-01', '2026-05-01 14:05', 5],
			['2026-05-02', 'Not sent yet', null, '2026-05-02 14:05', 6],
		],
		filters: [
			{ label: 'Period', period: { from: '2026-04-01', to: '2027-03-31' } },
			{ label: 'Month', date: '2026-05' },
			{ label: 'From', date: '2026-05-01' },
			{ label: 'Search', value: '2026-05' },
		],
	};
	const of = (source: ExportSource, format: 'csv' | 'xlsx' | 'pdf', lang: 'en' | 'bn' = 'en') => {
		setDateLanguage(lang);
		const words = shippedWords(lang, /^export_span/);
		const { filters, rows } = exportRequest(source, format, (key, params = {}) =>
			(words[key] as string).replace(/{{(\w+)}}/g, (_, name: string) => String(params[name])),
		);
		setDateLanguage('en');
		return { filters: filters?.map((f) => f.value), rows: rows.map((row) => Object.values(row)) };
	};

	it.each(['csv', 'xlsx'] as const)('stay data in a %s file, in every language', (format) => {
		for (const lang of ['en', 'bn'] as const)
			expect(of(dated, format, lang)).toEqual({
				filters: ['2026-04-01 – 2027-03-31', '2026-05', '2026-05-01', '2026-05'],
				rows: dated.rows,
			});
		const open = { ...dated, filters: [{ label: 'Period', period: { from: null, to: null } }] };
		expect(of(open, format).filters).toEqual(['— – —']);
	});

	it('are words on a PDF, in the reader’s language, and what a person typed stays as typed', () => {
		expect(of(dated, 'pdf')).toEqual({
			filters: ['1 April 2026 to 31 March 2027', 'May 2026', '1 May 2026', '2026-05'],
			rows: [
				['1 May 2026', '2 May 2026', 'see 2026-05-01', '2026-05-01 14:05', 5],
				['2 May 2026', 'Not sent yet', null, '2026-05-02 14:05', 6],
			],
		});
		expect(of(dated, 'pdf', 'bn')).toEqual({
			filters: ['1 এপ্রিল 2026 থেকে 31 মার্চ 2027', 'মে 2026', '1 মে 2026', '2026-05'],
			rows: [
				['1 মে 2026', '2 মে 2026', 'see 2026-05-01', '2026-05-01 14:05', 5],
				['2 মে 2026', 'Not sent yet', null, '2026-05-02 14:05', 6],
			],
		});
	});

	it.each([
		['2026-04-01', '2026-09-30', '1 April to 30 September 2026', '1 এপ্রিল থেকে 30 সেপ্টেম্বর 2026'],
		['2028-02-29', '2028-02-29', '29 February 2028', '29 ফেব্রুয়ারি 2028'],
		['2026-04-01', '', 'from 1 April 2026', '1 এপ্রিল 2026 থেকে'],
		['', '2026-04-01', 'up to 1 April 2026', '1 এপ্রিল 2026 পর্যন্ত'],
		[null, null, 'all dates', 'সব তারিখ'],
	])('write a period from %s to %s as “%s”', (from, to, english, bengali) => {
		const source = { ...dated, filters: [{ label: 'Period', period: { from, to } }] };
		expect(of(source, 'pdf').filters).toEqual([english]);
		expect(of(source, 'pdf', 'bn').filters).toEqual([bengali]);
	});
});

describe('a screen’s CSV code read as an export', () => {
	it('keeps what the CSV writer was given, or nothing when the code wrote nothing', () => {
		expect(
			captured('Ageing', 'accounts', (save) => save('ageing.csv', ['Party', 'Due'], [['Nadia Weavers', 500]])),
		).toEqual({
			fileName: 'ageing.csv',
			title: 'Ageing',
			header: ['Party', 'Due'],
			rows: [['Nadia Weavers', 500]],
			area: 'accounts',
		});
		expect(captured('Nothing', 'other', () => undefined)).toBeNull();
		expect(
			captured('Reorder', 'other', (save) => save('reorder.csv', ['SKU'], [['ST-1']]), { narrowedBy: 'filters' }),
		).toMatchObject({ title: 'Reorder', narrowedBy: 'filters' });
	});
});

function mount(
	source: () => ExportSource | null | Promise<ExportSource | null>,
	inputs: Record<string, unknown> = {},
	lang: 'en' | 'bn' = 'en',
) {
	TestBed.resetTestingModule();
	vi.mocked(saveBlob).mockClear();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			ExportMenu,
			TranslocoTestingModule.forRoot({
				langs: {
					[lang]: shippedWords(lang, /^export_(?!as_|menu$)|^import_problem_export_too_large$/),
				},
				translocoConfig: { availableLangs: [lang], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(ExportMenu);
	fixture.componentRef.setInput('source', source);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { fixture, menu: fixture.componentInstance, notifier, http: TestBed.inject(HttpTestingController) };
}

const exportsUrl = `${runtimeConfig.apiUrl}/admin/exports`;

describe('the Export menu', () => {
	it('offers CSV, Excel and PDF with each format’s own id, and the formats a screen asks for', () => {
		const { fixture } = mount(() => SOURCE);
		const toggle = fixture.nativeElement.querySelector('[ngbDropdownToggle]') as HTMLButtonElement;
		expect([toggle.textContent?.trim(), toggle.disabled]).toEqual(['export_menu', false]);
		expect(
			[...fixture.nativeElement.querySelectorAll('[ngbDropdownItem]')].map((b) => [
				(b as HTMLElement).id,
				b.textContent?.trim(),
			]),
		).toEqual([
			['export_menu_csv', 'export_as_csv'],
			['export_menu_xlsx', 'export_as_xlsx'],
			['export_menu_pdf', 'export_as_pdf'],
		]);
		const statement = mount(() => SOURCE, { id: 'tb_export', formats: ['csv', 'xlsx'], disabled: true });
		expect(
			(statement.fixture.nativeElement.querySelector('[ngbDropdownToggle]') as HTMLButtonElement).disabled,
		).toBe(true);
		expect(statement.fixture.nativeElement.querySelector('[ngbDropdownItem]')?.id).toBe('tb_export_csv');
		expect(statement.fixture.nativeElement.querySelectorAll('[ngbDropdownItem]')).toHaveLength(2);
		const plain = toggle;
		expect([plain.title, plain.getAttribute('aria-label'), plain.hasAttribute('data-icon-only')]).toEqual([
			'',
			null,
			false,
		]);
	});

	it('shows the icon alone in a short toolbar, named on hover (K2 A)', () => {
		const { fixture } = mount(() => SOURCE, { iconOnly: true });
		const toggle = fixture.nativeElement.querySelector('[ngbDropdownToggle]') as HTMLButtonElement;
		expect([
			toggle.textContent?.trim(),
			toggle.title,
			toggle.getAttribute('aria-label'),
			toggle.hasAttribute('data-icon-only'),
			toggle.classList.contains('px-3'),
		]).toEqual(['', 'export_menu', 'export_menu', true, true]);
	});

	it('asks the API for the file in the format picked and saves it under the cleaned name', async () => {
		const { fixture, menu, http } = mount(async () => SOURCE);
		(fixture.nativeElement.querySelector('#export_menu_xlsx') as HTMLButtonElement).click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(menu.busy()).toBe(true);
		const request = http.expectOne((req) => req.method === 'POST' && req.url === exportsUrl);
		expect(request.request.responseType).toBe('blob');
		expect(request.request.body).toEqual(exportRequest(SOURCE, 'xlsx', t));
		const file = new Blob(['xlsx']);
		request.flush(file);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(saveBlob).toHaveBeenCalledWith('trial-balance-2026-11-25.xlsx', file);
		expect(menu.busy()).toBe(false);
		http.verify();
	});

	it('writes the period of a PDF in the words the admin ships with', async () => {
		const period = { from: '2026-04-01', to: '2027-03-31' };
		const { menu, http } = mount(() => ({ ...SOURCE, filters: [{ label: 'Period', period }] }));
		const done = menu.run('pdf');
		await new Promise((resolve) => setTimeout(resolve, 0));
		const request = http.expectOne(exportsUrl);
		expect(request.request.body.filters).toEqual([{ label: 'Period', value: '1 April 2026 to 31 March 2027' }]);
		request.flush(new Blob(['pdf']));
		await done;
	});

	it('asks for nothing when the screen has nothing to export yet', async () => {
		const { menu, http } = mount(() => null);
		await menu.run('csv');
		http.expectNone(exportsUrl);
		expect([vi.mocked(saveBlob).mock.calls.length, menu.busy()]).toEqual([0, false]);
	});

	it('names a refusal and says when the export simply failed', async () => {
		const { menu, http, notifier } = mount(() => SOURCE);
		const refused = menu.run('pdf');
		await new Promise((resolve) => setTimeout(resolve, 0));
		http.expectOne(exportsUrl).flush(new Blob(), { status: 400, statusText: 'Bad Request' });
		await refused;
		expect(notifier.showError).toHaveBeenLastCalledWith("The export didn't go through. Try again.");
		const thrown = mount(() => {
			throw { status: 0 };
		});
		await thrown.menu.run('csv');
		expect(thrown.notifier.showError).toHaveBeenLastCalledWith("The export didn't go through. Try again.");
		expect(thrown.menu.busy()).toBe(false);
	});

	it.each([
		['en', 'Too many entries for one file; choose a shorter period.'],
		['bn', 'একটি ফাইলের জন্য বেশি এন্ট্রি; ছোট সময়কাল বাছুন।'],
	] as const)(
		'says a paper that is never cut is too long for one file, and a list the server refuses for its size, in %s',
		async (lang, tooLong) => {
			const rows = Array.from({ length: EXPORT_ROWS_MAX + 1 }, () => ['Cash']);
			const long = mount(() => ({ ...SOURCE, header: ['Ledger'], rows, whole: true }), {}, lang);
			await long.menu.run('csv');
			long.http.expectNone(exportsUrl);
			expect(long.notifier.showError).toHaveBeenLastCalledWith(tooLong);
			// A request over the server's size names no reason; the API's own count of the rows names this one.
			for (const [status, body] of [
				[413, {}],
				[400, { error: { issues: [{ path: 'rows', message: 'export_too_large' }] } }],
			] as const) {
				const { menu, http, notifier } = mount(() => SOURCE, {}, lang);
				const refused = menu.run('xlsx');
				await new Promise((resolve) => setTimeout(resolve, 0));
				http.expectOne(exportsUrl).error(body as never, { status, statusText: 'Refused' });
				await refused;
				expect(notifier.showError).toHaveBeenLastCalledWith(tooLong);
				expect(vi.mocked(saveBlob)).not.toHaveBeenCalled();
			}
		},
	);

	it.each([
		['en', 'This list has 20,001 rows, more than one file can take. Narrow the filters, then export again.'],
		['bn', 'এই তালিকায় 20,001টি সারি, একটি ফাইলে এত ধরে না। ফিল্টার দিয়ে তালিকাটি ছোট করে আবার এক্সপোর্ট করুন।'],
	] as const)('tells the reader of a list without a period to narrow its filters, in %s', async (lang, words) => {
		// It comes in two files; the server refuses the first of them for its size.
		const rows = Array.from({ length: EXPORT_ROWS_MAX + 1 }, () => ['ST-1']);
		const { menu, http, notifier } = mount(
			() => ({ ...SOURCE, header: ['SKU'], rows, narrowedBy: 'filters' }),
			{},
			lang,
		);
		const refused = menu.run('csv');
		await new Promise((resolve) => setTimeout(resolve, 0));
		const request = http.expectOne(exportsUrl);
		expect(request.request.body.rows).toHaveLength(EXPORT_ROWS_MAX);
		request.error({} as never, { status: 413, statusText: 'Refused' });
		await refused;
		expect(notifier.showError).toHaveBeenLastCalledWith(words);
	});

	it('says the same when the server refuses the size, and any other refusal of such a list in its own words', async () => {
		const { menu, http, notifier } = mount(() => ({ ...SOURCE, narrowedBy: 'filters' }));
		for (const [status, words] of [
			[413, 'This list has 2 rows, more than one file can take. Narrow the filters, then export again.'],
			[500, "The export didn't go through. Try again."],
		] as const) {
			const refused = menu.run('xlsx');
			await new Promise((resolve) => setTimeout(resolve, 0));
			http.expectOne(exportsUrl).error({} as never, { status, statusText: 'Refused' });
			await refused;
			expect(notifier.showError).toHaveBeenLastCalledWith(words);
		}
	});

	it.each([
		[
			413,
			{ code: 'export_pdf_too_large', params: { rows: 333 } },
			'This list is too long for a PDF, which takes about 333 of its rows. CSV and Excel take them all.',
		],
		[
			503,
			{ code: 'document_too_large' },
			"The PDF couldn't be made: it needs more memory than the server has. Download the list as CSV or Excel.",
		],
		[
			503,
			{ code: 'document_too_slow' },
			'The PDF took too long to make. Try again, or download the list as CSV or Excel.',
		],
	])('says why there is no PDF, and that CSV and Excel take the list (%i %o)', (status, issue, words) => {
		// The answer as the interceptor hands it on: the file's body read back into the refusal it was.
		const body = {
			error: { code: 'refused', message: 'Validation failed', issues: [{ message: 'In English', ...issue }] },
		};
		mount(() => SOURCE);
		expect(exportRefusal(new HttpErrorResponse({ status, error: body }), TestBed.inject(TranslocoService))).toBe(
			words,
		);
	});
});
