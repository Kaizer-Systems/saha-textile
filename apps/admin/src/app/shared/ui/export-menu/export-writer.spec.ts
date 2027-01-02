import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { EXPORT_PDF_CELLS_MAX, REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { ExportPartsPopup } from './export-parts-popup';
import { ExportWriter, type HandOver } from './export-writer';

import type { ExportFile } from './export-files';
import type { ExportSource } from './export-source';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** Writes a list as one file, or as several with the pop-up that gives the rest. */

const DAYS = ['2026-04-01', '2026-04-02', '2026-04-03'];
/** So many columns that a PDF takes 80 rows: each of the three days needs a file of its own. */
const COLUMNS = EXPORT_PDF_CELLS_MAX / 80;
const LONG: ExportSource = {
	fileName: 'day-book',
	title: 'Day book',
	header: Array.from({ length: COLUMNS }, (_, i) => `x${i}`),
	days: DAYS.flatMap((day) => Array(50).fill(day)),
	rows: DAYS.flatMap((day) => Array(50).fill([day, ...Array(COLUMNS - 1).fill(1)])),
};
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** An answer after which the next file may be asked for at once: the count begins anew in a hundredth of a millisecond. */
const AT_ONCE = { [REQUEST_LIMIT_HEADERS.endsIn]: '0.00001' };

interface Body {
	fileName: string;
	format: string;
	rows: Record<string, unknown>[];
}

function mount() {
	vi.mocked(saveBlob).mockClear();
	const notifier = { showError: vi.fn() };
	let end: (wish?: string) => void = () => undefined;
	const open = vi.fn((_popup: unknown, _options: Record<string, unknown>) => ({
		componentInstance: TestBed.createComponent(ExportPartsPopup).componentInstance,
		result: new Promise((resolve, reject) => (end = (wish) => (wish ? resolve(wish) : reject('closed')))),
	}));
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^export_|^import_problem_export_too_large$/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: NgbModal, useValue: { open } },
			{ provide: NgbActiveModal, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const http = TestBed.inject(HttpTestingController);
	return {
		writer: TestBed.inject(ExportWriter),
		http,
		notifier,
		open,
		end: (wish?: string) => end(wish),
		/** The pop-up as it stands open. */
		popup: () => open.mock.results[0]?.value.componentInstance as ExportPartsPopup,
		/** Answers the one request under way, with a file that holds its name or a refusal, and gives its body. */
		answer: async (status = 200, headers: Record<string, string> = AT_ONCE) => {
			await tick();
			const request = http.expectOne(`${runtimeConfig.apiUrl}/admin/exports`);
			const body = request.request.body as Body;
			if (status === 200) request.flush(new Blob([body.fileName]), { headers });
			else request.flush(new Blob(), { status, statusText: 'Refused', headers });
			await tick();
			return body;
		},
	};
}

describe('writing an export', () => {
	beforeEach(() => TestBed.resetTestingModule());
	const saved = () => vi.mocked(saveBlob).mock.calls.map(([name]) => name);

	it('saves a list that fits as one file and opens nothing', async () => {
		const { writer, answer, open } = mount();
		const done = writer.write({ ...LONG, rows: LONG.rows.slice(0, 50), days: LONG.days?.slice(0, 50) }, 'pdf');
		await answer();
		await done;
		expect([saved(), open.mock.calls.length]).toEqual([['day-book.pdf'], 0]);
	});

	it('saves the first of several at once, then opens the pop-up, which a click beside it does not close', async () => {
		const { writer, answer, open, popup } = mount();
		const done = writer.write(LONG, 'pdf');
		await answer();
		await done;
		expect(saved()).toEqual(['day-book-2026-04-01-part-1-of-3.pdf']);
		expect(open.mock.calls[0]?.[1]).toMatchObject({ centered: true, backdrop: 'static' });
		expect([popup().files().files.length, popup().format(), popup().excel()]).toEqual([3, 'pdf', 1]);
	});

	it('makes the parts the pop-up asks for, and says itself why one could not be made', async () => {
		const { writer, answer, popup, notifier, end } = mount();
		void writer.write(LONG, 'pdf');
		await answer();
		const next = async (status?: number) => {
			const done = popup().getNext(popup().next() as ExportFile);
			await answer(status);
			await done;
		};
		await next();
		await next(503);
		expect(notifier.showError).toHaveBeenCalledWith("The export didn't go through. Try again.");
		expect([popup().at(), saved()]).toEqual([
			1,
			['day-book-2026-04-01-part-1-of-3.pdf', 'day-book-2026-04-02-part-2-of-3.pdf'],
		]);
		end();
		await tick();
		expect(saved()).toHaveLength(2);
	});

	it('writes the whole list as Excel when the pop-up is closed with that wish, saved even where the PDF was opened', async () => {
		const { writer, answer, end, notifier } = mount();
		const opened = vi.fn<HandOver>();
		void writer.write(LONG, 'pdf', opened);
		await answer();
		expect(opened).toHaveBeenCalledWith('day-book-2026-04-01-part-1-of-3.pdf', expect.any(Blob));
		end('xlsx');
		expect(await answer()).toMatchObject({ fileName: 'day-book', format: 'xlsx' });
		expect([saved(), notifier.showError.mock.calls]).toEqual([['day-book.xlsx'], []]);
	});

	it('says from the pop-up too that a list without a period is made shorter by its filters', async () => {
		const { writer, answer, end, notifier } = mount();
		void writer.write({ ...LONG, narrowedBy: 'filters' }, 'pdf');
		await answer();
		end('xlsx');
		await answer(413);
		expect(notifier.showError).toHaveBeenCalledWith(
			`This list has ${LONG.rows.length.toLocaleString('en-IN')} rows, more than one file can take. Narrow the filters, then export again.`,
		);
	});

	it('opens no pop-up when the first part could not be made: the caller says why', async () => {
		const { writer, answer, open } = mount();
		const done = writer.write(LONG, 'pdf').catch((error: { status: number }) => error.status);
		await answer(503);
		expect([await done, open.mock.calls.length]).toEqual([503, 0]);
	});

	it('gives all parts in one zip, saved even where a PDF is opened; Esc closes the pop-up only when none is made', async () => {
		const { writer, answer, open, popup } = mount();
		const opened = vi.fn<HandOver>();
		void writer.write(LONG, 'pdf', opened);
		await answer();
		const mayClose = open.mock.calls[0]?.[1]['beforeDismiss'] as () => boolean;
		expect(mayClose()).toBe(true);
		const all = popup().getAll();
		expect(mayClose()).toBe(false);
		await answer();
		await answer();
		await all;
		expect(mayClose()).toBe(true);
		const [name, zip] = vi.mocked(saveBlob).mock.lastCall as [string, Blob];
		expect([name, zip.type, popup().zip()]).toEqual([
			'day-book-2026-04-01-to-2026-04-03-3-parts.zip',
			'application/zip',
			name,
		]);
		const text = await zip.text();
		for (const day of [1, 2, 3]) expect(text).toContain(`day-book-2026-04-0${day}-part-${day}-of-3.pdf`);
		expect([saved(), opened.mock.calls.length]).toEqual([[name], 1]);
	});

	it('says why no zip could be made, and saves none', async () => {
		const { writer, answer, popup, notifier } = mount();
		void writer.write(LONG, 'pdf');
		await answer();
		const data = Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(new Error('gone')) });
		popup().ready.set([{ name: 'gone.pdf', data }]);
		await popup().take();
		expect(notifier.showError).toHaveBeenCalledWith("The export didn't go through. Try again.");
		expect(saved()).toHaveLength(1);
	});

	it('names in how many Excel files a list of PDFs comes, and gives the first of them for that wish', async () => {
		const { writer, answer, open, popup, end } = mount();
		const rows = Array.from({ length: 20_001 }, (_, i) => [`Item ${i + 1}`]);
		void writer.write({ fileName: 'stock', title: 'Stock', header: ['Item'], rows }, 'pdf');
		await answer();
		expect(popup().excel()).toBe(2);
		end('xlsx');
		expect(await answer()).toMatchObject({ fileName: 'stock-rows-1-to-20000-part-1-of-2', format: 'xlsx' });
		const second = open.mock.results[1]?.value.componentInstance as ExportPartsPopup;
		// Beside Excel files no Excel is offered again.
		expect([second.format(), second.excel(), saved()]).toEqual([
			'xlsx',
			0,
			['stock-rows-1-to-20000-part-1-of-2.pdf', 'stock-rows-1-to-20000-part-1-of-2.xlsx'],
		]);
	});

	it('shows the list as it stood at Export in every part and in the Excel file, whatever is added meanwhile', async () => {
		const { writer, answer, popup, end } = mount();
		const live = LONG.rows.map((_, i) => [
			DAYS[Math.floor(i / 50)] ?? '',
			`Entry ${i + 1}`,
			...Array(COLUMNS - 2).fill(1),
		]);
		const atExport = live.map((row) => row[1]);
		const list = () => ({ ...LONG, rows: [...live], days: live.map((row) => String(row[0])) });
		void writer.write(list(), 'pdf');
		const parts = [await answer()];
		live.unshift(['2026-04-01', 'Added before', ...Array(COLUMNS - 2).fill(1)]);
		live.push(['2026-04-03', 'Added after', ...Array(COLUMNS - 2).fill(1)]);
		const all = popup().getAll();
		parts.push(await answer(), await answer());
		await all;
		const held = parts.map((part) => part.rows.map((row) => row['c1']));
		expect(held.map((rows) => rows.length)).toEqual([50, 50, 50]);
		expect(held.flat()).toEqual(atExport);
		end('xlsx');
		expect((await answer()).rows.map((row) => row['c1'])).toEqual(atExport);
	});

	const { limit, left, endsIn, retryAfter } = REQUEST_LIMIT_HEADERS;

	it('leaves half of the calls to others: it waits between the parts, by what each answer says is left', async () => {
		const { writer, http, answer, popup } = mount();
		void writer.write(LONG, 'pdf');
		// 8 of 10 are left for 0.3 seconds, 3 of them above the half.
		await answer(200, { [limit]: '10', [left]: '8', [endsIn]: '0.3' });
		const from = Date.now();
		const all = popup().getAll();
		await tick(20);
		http.expectNone(() => true);
		expect(popup().now()).toContain('Now part 2 of 3');
		await vi.waitFor(() => expect(http.match(() => true)).toHaveLength(1), { interval: 5 });
		expect(Date.now() - from).toBeGreaterThanOrEqual(50);
		popup().stop();
		void all;
	});

	it('a refusal for too many calls does not stop it: the same part is asked for again when the API says, without a word', async () => {
		const { writer, answer, popup, notifier, http } = mount();
		void writer.write(LONG, 'pdf');
		await answer();
		const all = popup().getAll();
		const second = await answer(429, { [retryAfter]: '0.1' });
		http.expectNone(() => true);
		expect([popup().making(), popup().now()]).toEqual([true, expect.stringContaining('Now part 2 of 3')]);
		await tick(120);
		expect((await answer()).fileName).toBe(second.fileName);
		await answer();
		await all;
		expect([saved().at(-1), notifier.showError.mock.calls]).toEqual([
			'day-book-2026-04-01-to-2026-04-03-3-parts.zip',
			[],
		]);
	});

	it('asks no more for a part that was refused so once the pop-up is closed', async () => {
		const { writer, answer, popup, notifier, http, end } = mount();
		void writer.write(LONG, 'pdf');
		await answer();
		const next = popup().getNext(popup().next() as ExportFile);
		await answer(429, { [retryAfter]: '0.05' });
		end();
		await next;
		http.expectNone(() => true);
		expect([saved(), notifier.showError.mock.calls]).toEqual([['day-book-2026-04-01-part-1-of-3.pdf'], []]);
	});
});
