import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { saveBlob } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { ExportWriter, type HandOver } from './export-writer';

import type { ExportFile } from './export-files';
import type { ExportSource } from './export-source';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: vi.fn(),
}));

/** Writes a list as one file, or as several with the pop-up that gives the rest. */

const DAYS = ['2026-04-01', '2026-04-02', '2026-04-03'];
/** 50 columns: a PDF takes 80 rows, so each of the three days needs a file of its own. */
const LONG: ExportSource = {
	fileName: 'day-book',
	title: 'Day book',
	header: Array.from({ length: 50 }, (_, i) => `x${i}`),
	days: DAYS.flatMap((day) => Array(50).fill(day)),
	rows: DAYS.flatMap((day) => Array(50).fill([day, ...Array(49).fill(1)])),
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount() {
	vi.mocked(saveBlob).mockClear();
	const notifier = { showError: vi.fn() };
	let end: (wish?: string) => void = () => undefined;
	let give: (file: ExportFile) => Promise<boolean> = async () => false;
	const start = vi.fn((_files: unknown, _format: string, get: typeof give) => void (give = get));
	const open = vi.fn((_popup: unknown, _options: Record<string, unknown>) => ({
		componentInstance: { start },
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
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const http = TestBed.inject(HttpTestingController);
	return {
		writer: TestBed.inject(ExportWriter),
		http,
		notifier,
		open,
		start,
		end: (wish?: string) => end(wish),
		give: (file: ExportFile) => give(file),
		/** Answers the one request under way, with a file or a refusal, and gives its body. */
		answer: async (status = 200) => {
			await tick();
			const request = http.expectOne(`${runtimeConfig.apiUrl}/admin/exports`);
			if (status === 200) request.flush(new Blob(['made']));
			else request.flush(new Blob(), { status, statusText: 'Refused' });
			await tick();
			return request.request.body as { fileName: string; format: string };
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
		const { writer, answer, open, start } = mount();
		const done = writer.write(LONG, 'pdf');
		await answer();
		await done;
		expect(saved()).toEqual(['day-book-2026-04-01-part-1-of-3.pdf']);
		expect(open.mock.calls[0]?.[1]).toMatchObject({ centered: true, backdrop: 'static' });
		expect(start.mock.calls[0]?.slice(0, 2)).toMatchObject([{ files: { length: 3 } }, 'pdf']);
	});

	it('makes the parts the pop-up asks for, and says itself why one could not be made', async () => {
		const { writer, answer, start, give, notifier, end } = mount();
		void writer.write(LONG, 'pdf');
		await answer();
		const { files } = start.mock.calls[0]?.[0] as { files: ExportFile[] };
		const second = give(files[1] as ExportFile);
		await answer();
		expect(await second).toBe(true);
		const third = give(files[2] as ExportFile);
		await answer(503);
		expect(await third).toBe(false);
		expect(notifier.showError).toHaveBeenCalledWith("The export didn't go through. Try again.");
		expect(saved()).toEqual(['day-book-2026-04-01-part-1-of-3.pdf', 'day-book-2026-04-02-part-2-of-3.pdf']);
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
});
