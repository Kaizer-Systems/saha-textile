import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, Subject, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { FileImportsGateway } from '@core/file-imports/file-imports.gateway';
import { ImportRuns } from '@core/file-imports/import-runs';
import { madeImport, madeRow } from '@core/file-imports/made-import.testing';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';

import { ImportRows } from './import-rows';

import type {
	FileImportAnswer,
	FileImportRow,
	FileImportRows,
	FileImportRowsShown,
	FileImportView,
} from '@saha-textile/contracts';

const mark = (code: string, said: string) => ({ code, said, made: null, stops: false });
const by = (amountINR: number, who: string | null = 'adm_2') => ({
	says: { amountINR },
	by: who,
	at: '2027-01-02T04:00:00.000Z',
});
/** An amount nobody can read, one that was typed since, and one that was only rounded. */
const ROWS: readonly FileImportRow[] = [
	madeRow({
		row: 7,
		number: 8,
		values: { tracking: 'T7', paise: null },
		marks: [mark('amount_unreadable', 'n/a')],
		needs: true,
	}),
	madeRow({
		row: 9,
		number: 1_234,
		values: { paise: null },
		marks: [mark('tracking_missing', ''), mark('amount_unreadable', '12 50')],
		needs: true,
		answer: by(-96.5),
	}),
	madeRow({
		row: 11,
		number: 12,
		values: { tracking: 'T11', paise: 2_500 },
		found: [mark('amount_rounded', '24.999')],
	}),
];
const placing = (over: Partial<FileImportView> = {}) =>
	madeImport({ state: 'placing', run: 5, rows: 200, open: 1, listed: 3, ...over });

/** What the API says to an answer that was made from an older copy of its row. */
const CHANGED = throwError(() => ({
	error: { error: { message: 'x', issues: [{ code: 'import_changed', message: 'x y' }] } },
}));

function setup(file = placing(), answerRows?: (page: number, show: FileImportRowsShown) => Observable<FileImportRows>) {
	const gateway = {
		rows: vi.fn(
			(_id: string, page: number, show: FileImportRowsShown) =>
				answerRows?.(page, show) ??
				of({ rows: [...ROWS], total: 3, listed: 3, needed: 2, names: { adm_2: 'Head Office' } }),
		),
		answer: vi.fn((_id: string, _row: number, _given: FileImportAnswer): Observable<FileImportView> =>
			of(placing({ open: 0 })),
		),
	};
	const runs = { take: vi.fn(), lookAt: vi.fn(async (_id: string) => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ImportRows,
			TranslocoTestingModule.forRoot({
				langs: { en: { all: 'All', ...shippedWords('en', /^(import_|bp_|file_import_|accounts_)/) } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: FileImportsGateway, useValue: gateway },
			{ provide: ImportRuns, useValue: runs },
		],
	}).overrideComponent(ImportRows, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ImportRows);
	fixture.componentRef.setInput('file', file);
	const page = fixture.nativeElement as HTMLElement;
	const draw = async () => {
		await fixture.whenStable();
		fixture.detectChanges();
	};
	const row = (at: number) => page.querySelector(`[data-row="${at}"]`) as HTMLElement;
	const text = (part: Element | null) => part?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
	return {
		fixture,
		rows: fixture.componentInstance,
		gateway,
		runs,
		page,
		draw,
		row,
		text,
		chips: () => [...page.querySelectorAll('[data-show]')].map(text),
		box: (at: number) => row(at).querySelector('input') as HTMLInputElement,
		side: (at: number) => row(at).querySelector('select') as HTMLSelectElement,
		type: (at: number, typed: string) => {
			const box = row(at).querySelector('input') as HTMLInputElement;
			box.value = typed;
			box.dispatchEvent(new Event('input'));
		},
	};
}

describe('the rows of a file that somebody should look at', () => {
	it('shows what the file says, what is wrong with it and how the row comes in, those to be answered with a box', async () => {
		const made = setup();
		made.fixture.detectChanges();
		// Before they are read: the counts of the import itself, and no table.
		expect(made.chips()).toEqual(['All (3)', 'To answer (1)', 'Only marked (2)']);
		expect(made.page.querySelector('table')).toBeNull();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		expect(made.chips()).toEqual(['All (3)', 'To answer (1)', 'Answered (1)', 'Only marked (1)']);
		expect(made.text(made.page.querySelector('.fm-warn'))).toBe(
			'One row still has to be answered before the import can go on.',
		);
		// Each mark stands on a line of its own.
		const cells = (at: number) =>
			[...made.row(at).querySelectorAll('td')].map((cell) => {
				const lines = [...cell.querySelectorAll(':scope > div:not(.d-flex)')];
				return lines.length ? lines.map(made.text).join(' | ') : made.text(cell);
			});
		expect(cells(7).slice(0, 4)).toEqual(['8', 'T7', 'n/a', "The amount can't be read"]);
		expect(made.box(7)).not.toBeNull();
		expect(cells(9).slice(0, 4)).toEqual([
			'1,234',
			'—',
			'— | 12 50',
			"No tracking number in the file | The amount can't be read",
		]);
		expect(cells(9)[4]).toMatch(/^−₹96\.50 Head Office typed it, 2 Jan 2027, 9:30.am$/);
		expect(cells(11).slice(2)).toEqual(['24.999', 'More than two decimals: rounded', '₹25']);
		expect([made.box(9), made.box(11)]).toEqual([null, null]);
	});

	it('says how many are still to be answered, and that all are', async () => {
		const many = setup(placing({ open: 1_500, listed: 1_600 }));
		many.fixture.detectChanges();
		expect(many.text(many.page.querySelector('.fm-warn'))).toContain('1,500 rows have to be answered');
		const none = setup(placing({ open: 0 }));
		await vi.waitFor(() => {
			none.fixture.detectChanges();
			expect(none.rows.list.isSuccess()).toBe(true);
		});
		await none.draw();
		expect(none.page.textContent).toContain('Every row that needed an answer has one');
		// Nothing needed one: nothing is said.
		const marked = setup(placing({ open: 0 }), () =>
			of({ rows: [madeRow()], total: 1, listed: 1, needed: 0, names: {} }),
		);
		await vi.waitFor(() => {
			marked.fixture.detectChanges();
			expect(marked.rows.list.isSuccess()).toBe(true);
		});
		await marked.draw();
		expect(marked.page.textContent).not.toContain('Every row that needed');
	});

	it('shows one kind of them, 50 at a time', async () => {
		const made = setup(placing({ open: 60, listed: 130 }), (page, show) =>
			of({
				rows: [madeRow({ row: page })],
				total: show === 'open' ? 60 : 130,
				listed: 130,
				needed: 60,
				names: {},
			}),
		);
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		(made.page.querySelector('[data-show="open"]') as HTMLButtonElement).click();
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.gateway.rows).toHaveBeenLastCalledWith('imp_1', 1, 'open'));
		expect(made.page.querySelector('app-pagination')).not.toBeNull();
		made.rows.look('open', 2);
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.gateway.rows).toHaveBeenLastCalledWith('imp_1', 2, 'open'));
		// The button that is pressed stays, also when its last row was answered.
		made.fixture.componentRef.setInput('file', placing({ open: 0, listed: 130 }));
		expect(made.rows.chips().map(({ show }) => show)).toEqual(['all', 'open', 'answered', 'marked']);
		made.rows.look('all');
		expect(made.rows.chips().map(({ show }) => show)).toEqual(['all', 'answered', 'marked']);
	});

	it('saves what is typed once the box and its choice are left, and reads the rows again', async () => {
		const made = setup();
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		made.type(7, '₹1,250.505');
		await made.draw();
		expect(made.box(7).value).toBe('1250.50');
		// From the box to the choice beside it: nothing is saved yet.
		made.box(7).dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: made.side(7) }));
		expect(made.gateway.answer).not.toHaveBeenCalled();
		made.side(7).value = 'back';
		made.side(7).dispatchEvent(new Event('change'));
		const answer = new Subject<FileImportView>();
		made.gateway.answer.mockReturnValueOnce(answer);
		made.side(7).dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		await made.draw();
		expect(made.gateway.answer).toHaveBeenCalledExactlyOnceWith('imp_1', 7, {
			says: { amountINR: -1_250.5 },
			expectedUpdatedAt: null,
		});
		expect([made.box(7).disabled, made.side(7).disabled]).toEqual([true, true]);
		// Pressed again while it is on its way: one save.
		await made.rows.save(ROWS[0] as FileImportRow);
		expect(made.gateway.answer).toHaveBeenCalledOnce();
		const read = made.gateway.rows.mock.calls.length;
		const answered = placing({ open: 0, choices: 1 });
		answer.next(answered);
		answer.complete();
		await vi.waitFor(() => expect(made.rows.saving().size).toBe(0));
		expect(made.runs.take).toHaveBeenCalledWith(answered);
		expect(made.gateway.rows.mock.calls.length).toBe(read + 1);
		expect(made.rows.typed().size).toBe(0);
	});

	it('puts another row right as well: its pencil opens the box with the amount that stands there', async () => {
		const made = setup();
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		(made.row(9).querySelector('a') as HTMLElement).click();
		await made.draw();
		await made.draw();
		expect([made.box(9).value, made.side(9).value]).toEqual(['96.5', 'back']);
		// Left as it was, or emptied: nothing is saved, and the box closes.
		made.box(9).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await made.draw();
		expect(made.box(9)).toBeNull();
		made.rows.edit(ROWS[2] as FileImportRow);
		made.rows.type(ROWS[2] as FileImportRow, { amount: ' ' });
		await made.rows.save(ROWS[2] as FileImportRow);
		// A row without an amount opens empty; one nobody typed in isn't saved.
		made.rows.edit(ROWS[0] as FileImportRow);
		expect(made.rows.typedOf(ROWS[0] as FileImportRow)).toEqual({ amount: '', back: false, saw: null });
		await made.rows.save(ROWS[0] as FileImportRow);
		await made.rows.save(ROWS[0] as FileImportRow);
		expect([made.gateway.answer.mock.calls.length, made.rows.typed().size]).toEqual([0, 0]);
	});

	it('keeps what was typed when it is refused, and says why', async () => {
		const made = setup();
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		made.gateway.answer.mockReturnValueOnce(
			throwError(() => ({
				error: { error: { message: 'x', issues: [{ code: 'import_not_now', message: 'x y' }] } },
			})),
		);
		made.type(7, '96');
		made.box(7).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await vi.waitFor(() => expect(made.rows.problems().size).toBe(1));
		await made.draw();
		expect(made.text(made.row(7).querySelector('.text-danger'))).toBe(
			'That can’t be done at this step of the import. Reload the page to see where it stands.',
		);
		expect([made.box(7).value, made.box(7).disabled]).toEqual(['96', false]);
		made.box(7).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await vi.waitFor(() => expect(made.rows.saving().size).toBe(0));
		expect(made.rows.problems().size).toBe(0);
	});

	it('never saves over an answer somebody gave meanwhile, shows it beside what was typed, and takes a second press', async () => {
		let rows = [...ROWS];
		const made = setup(placing(), () =>
			of({ rows, total: 3, listed: 3, needed: 2, names: { adm_2: 'Head Office', adm_3: 'Mita Das' } }),
		);
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		made.rows.edit(ROWS[1] as FileImportRow);
		await made.draw();
		// The box alone, as long as nothing was refused.
		expect(made.row(9).querySelector('small.text-muted')).toBeNull();
		made.type(9, '70');
		made.type(7, '96');
		// Mita answers both rows before this person leaves the boxes; the page is read again in between.
		const mitas = { ...by(12.5, 'adm_3'), at: '2027-01-02T04:05:00.000Z' };
		rows = ROWS.map((row) => (row.needs ? { ...row, answer: mitas } : row));
		await made.rows.list.refetch();
		await made.draw();
		made.gateway.answer.mockImplementation((_id, row, { expectedUpdatedAt }) =>
			expectedUpdatedAt === mitas.at ? of(placing({ open: 0, choices: row })) : CHANGED,
		);
		for (const [row, saw] of [
			[7, null],
			[9, ROWS[1]?.answer?.at],
		] as const) {
			made.box(row).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			await vi.waitFor(() => expect(made.rows.problems().has(row)).toBe(true));
			await made.draw();
			expect(made.gateway.answer).toHaveBeenLastCalledWith('imp_1', row, {
				says: { amountINR: row === 7 ? 96 : -70 },
				expectedUpdatedAt: saw,
			});
			expect(made.box(row).value).toBe(row === 7 ? '96' : '70');
			const cell = made.text(made.row(row).querySelectorAll('td')[4] ?? null);
			expect(cell).toMatch(/₹12\.50 Mita Das typed it, .* Somebody changed this import first\. Look at it again/);
			// The pencil belongs to a row without a box.
			expect(made.row(row).querySelector('a')).toBeNull();
			made.box(row).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			await vi.waitFor(() => expect(made.rows.typed().has(row)).toBe(false));
			expect(made.rows.problems().has(row)).toBe(false);
		}
		expect(made.runs.lookAt).toHaveBeenCalledTimes(2);
		expect(made.gateway.answer).toHaveBeenCalledTimes(4);
	});

	it('shows all rows, where the row is, when somebody’s answer has taken it out of the list that is shown', async () => {
		const many = (from: number, count: number) =>
			Array.from({ length: count }, (_, at) => madeRow({ row: from + at, number: from + at + 1, needs: true }));
		const whole = [...many(101, 50), { ...(ROWS[0] as FileImportRow), row: 400, answer: by(5, 'adm_3') }];
		let gone = false;
		const made = setup(placing(), (page, show) => {
			const rows = show === 'open' ? [] : gone ? [] : whole.slice((page - 1) * 50, page * 50);
			return of({ rows, total: 51, listed: 51, needed: 51, names: {} });
		});
		const row = { ...(ROWS[0] as FileImportRow), row: 400 };
		made.rows.look('open');
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		made.gateway.answer.mockImplementation(() => CHANGED);
		made.rows.type(row, { amount: '96' });
		await made.rows.save(row);
		expect([made.rows.show(), made.rows.page()]).toEqual(['all', 2]);
		await vi.waitFor(async () => {
			await made.draw();
			expect(made.row(400)).not.toBeNull();
		});
		expect(made.box(400).value).toBe('96');
		expect(made.text(made.row(400).querySelector('.text-danger'))).toContain('Somebody changed this import first.');
		// An import that isn't there any more, and a server that is away: what was typed stays as it was.
		const typed = made.rows.typed().get(400);
		gone = true;
		await made.rows.save(row);
		made.runs.lookAt.mockRejectedValueOnce(new Error('down'));
		await made.rows.save(row);
		expect(made.rows.typed().get(400)).toEqual(typed);
		expect(made.rows.problems().has(400)).toBe(true);
	});

	it('only shows them once the file is being brought in', async () => {
		const made = setup(placing({ state: 'bringing' }));
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		await made.draw();
		expect(made.page.querySelector('input, [title], .fm-warn')).toBeNull();
		expect(made.text(made.row(7).querySelectorAll('td')[4] ?? null)).toBe('—');
	});

	it('has a word for a mark it doesn’t know, and for a list that can’t be read', async () => {
		const made = setup();
		expect(made.rows.wrong(mark('something_new', 'x'))).toBe('Problem');
		const away = setup(placing(), () => throwError(() => new Error('down')));
		away.fixture.detectChanges();
		await vi.waitFor(() => expect(away.rows.list.isError()).toBe(true));
		await away.draw();
		expect(away.text(away.page.querySelector('.alert-danger'))).toBe("That didn't go through. Try again.");
	});

	it('exports the rows of the button that is pressed, all pages of them', async () => {
		const extra = madeRow({ row: 12, number: 13, marks: [mark('amount_rounded', '1.005')], answer: by(1, null) });
		const made = setup(placing(), (page) =>
			of({
				rows: page === 1 ? [...ROWS] : [extra],
				total: 4,
				listed: 4,
				needed: 2,
				names: page === 1 ? { adm_2: 'Head Office' } : {},
			}),
		);
		made.fixture.detectChanges();
		await vi.waitFor(() => expect(made.rows.list.isSuccess()).toBe(true));
		made.rows.look('marked');
		const source = await made.rows.exportSource();
		expect(source).toMatchObject({
			fileName: 'nov_2027-01-02',
			title: 'Parcels on this bill · nov.csv',
			filters: [{ label: 'Rows to look at', value: 'Only marked' }],
			header: ['Row', 'Tracking number', 'The file says', "What's wrong", 'Comes in as', 'Answered'],
			kinds: { 4: 'money' },
		});
		const when = expect.stringMatching(/^Head Office, 2 Jan 2027, 9:30.am$/);
		expect(source?.rows).toEqual([
			[8, 'T7', 'n/a', "The amount can't be read", null, ''],
			[1_234, '', '; 12 50', "No tracking number in the file; The amount can't be read", -96.5, when],
			[12, 'T11', '24.999', 'More than two decimals: rounded', 25, ''],
			[13, 'T1', '1.005', 'More than two decimals: rounded', 1, expect.stringMatching(/^—, 2 Jan 2027/)],
		]);
		expect(made.gateway.rows.mock.calls.filter(([, , show]) => show === 'marked').map(([, page]) => page)).toEqual(
			expect.arrayContaining([1, 2]),
		);
		const none = setup(placing(), () => of({ rows: [], total: 0, listed: 0, needed: 0, names: {} }));
		expect(await none.rows.exportSource()).toBeNull();
	});
});
