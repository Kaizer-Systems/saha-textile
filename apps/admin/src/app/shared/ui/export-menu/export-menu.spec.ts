import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { EXPORT_ROWS_MAX } from '@saha-textile/contracts/values';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { ExportMenu, captured, exportColumns, exportRefusal, exportRequest, type ExportSource } from './export-menu';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** Export ▾ (brief 25 EX1): CSV, Excel or PDF of what a screen shows, written by the API. */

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
		const plain = exportRequest({ ...SOURCE, fileName: '—.csv', rows: [['only one']] }, 'pdf');
		expect([plain.fileName, plain.filters, plain.area]).toEqual(['export', [], 'other']);
		expect(plain.rows[0]).toEqual({ c0: 'only one', c1: null, c2: null, c3: null, c4: null, c5: null, c6: null });
		expect(exportRequest({ ...SOURCE, fileName: 'a'.repeat(120) }, 'csv').fileName).toHaveLength(80);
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
	});
});

function mount(source: () => ExportSource | null | Promise<ExportSource | null>, inputs: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	vi.mocked(saveBlob).mockClear();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			ExportMenu,
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^export_problem_|^import_problem_export_too_large$/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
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
		expect(request.request.body).toEqual(exportRequest(SOURCE, 'xlsx'));
		const file = new Blob(['xlsx']);
		request.flush(file);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(saveBlob).toHaveBeenCalledWith('trial-balance-2026-11-25.xlsx', file);
		expect(menu.busy()).toBe(false);
		http.verify();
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
			// The API's own check of the rows answers with a sentence, never a code.
			throw { error: { issues: [{ code: 'rows', message: 'Too big: expected array to have <=20000 items' }] } };
		});
		await thrown.menu.run('csv');
		expect(thrown.notifier.showError).toHaveBeenLastCalledWith("The export didn't go through. Try again.");
		expect(thrown.menu.busy()).toBe(false);
	});

	it('says a list is too long for one file: over the rows one takes, or a request over the server’s size', async () => {
		const tooLong = 'Too many entries for one file; choose a shorter period.';
		const rows = Array.from({ length: EXPORT_ROWS_MAX + 1 }, () => ['Cash']);
		const long = mount(() => ({ ...SOURCE, header: ['Ledger'], rows }));
		await long.menu.run('csv');
		long.http.expectNone(exportsUrl);
		expect(long.notifier.showError).toHaveBeenLastCalledWith(tooLong);
		const { menu, http, notifier } = mount(() => SOURCE);
		const refused = menu.run('xlsx');
		await new Promise((resolve) => setTimeout(resolve, 0));
		http.expectOne(exportsUrl).flush(new Blob(), { status: 413, statusText: 'Payload Too Large' });
		await refused;
		expect(notifier.showError).toHaveBeenLastCalledWith(tooLong);
		expect(vi.mocked(saveBlob)).not.toHaveBeenCalled();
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
