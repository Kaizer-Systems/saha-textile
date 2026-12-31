import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';

import { ExportPartsPopup, type PartsMaker } from './export-parts-popup';

import type { ExportFile, ExportFiles } from './export-files';
import type { ExportFormat } from '@saha-textile/contracts';

/** The pop-up of a list that came in several files, as the approved pictures draw it. */

const SEASONS = ['spring', 'summer', 'autumn', 'winter'];
const FILES: ExportFiles = {
	asked: 'You asked for the year.',
	together: 'Together the 4 files hold the year.',
	zipped: 'The 4 PDFs together hold the year.',
	files: SEASONS.map((season, at): ExportFile => ({
		request: { format: 'pdf', title: 'Book', fileName: season, columns: [], rows: [] },
		range: season,
		holds: `It holds ${season}.`,
		now: `Now part ${at + 1} of 4: ${season}.`,
		ready: `The ${at + 1} hold spring to ${season}.`,
		zip: `book-${at + 1}-of-4.zip`,
	})),
};
const FIRST = new Blob(['spring']);

function mount(
	{ excel = 1, turn = async () => undefined, zip = async () => true }: Partial<PartsMaker> = {},
	format: ExportFormat = 'pdf',
) {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			ExportPartsPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: { ...shippedWords('en', /^export_/), close: 'Close' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: NgbActiveModal, useValue: modal }],
	});
	const fixture = TestBed.createComponent(ExportPartsPopup);
	/** The files under way: each answer ends the one asked for longest. */
	const asked: ((made: Blob | null) => void)[] = [];
	const maker = {
		excel,
		turn: vi.fn<PartsMaker['turn']>(turn),
		make: vi.fn<PartsMaker['make']>(() => new Promise((resolve) => asked.push(resolve))),
		give: vi.fn<PartsMaker['give']>(),
		zip: vi.fn<PartsMaker['zip']>(zip),
	};
	fixture.componentInstance.start(FILES, format, FIRST, maker);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const words = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
	const button = (id: string) => root.querySelector<HTMLButtonElement>(`#export_parts_${id}`);
	const settle = async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
		fixture.detectChanges();
	};
	return {
		fixture,
		modal,
		maker,
		button,
		settle,
		text: (selector: string) => words(root.querySelector(selector)),
		/** The title, the lines below it, the note, and the buttons from top to bottom. */
		window: () => ({
			title: words(root.querySelector('h5')),
			lines: [...root.querySelectorAll('.text-content')].map(words),
			note: words(root.querySelector('.alert')),
			buttons: [...root.querySelectorAll('button')].map(words),
		}),
		icon: () => [...(root.querySelector('i')?.classList ?? [])].sort().join(' '),
		alert: () => root.querySelector('.alert')?.className.replace(' text-start', ''),
		bar: () => root.querySelector<HTMLElement>('.progress-bar')?.style.width,
		click: (id: string) => {
			button(id)?.click();
			fixture.detectChanges();
		},
		answer: async (made: string | null) => {
			await settle();
			asked.shift()?.(made === null ? null : new Blob([made]));
			await settle();
		},
		/** The seasons asked for, each as often as it was. */
		made: () => maker.make.mock.calls.map(([file]) => file.range),
		/** Every zip saved, with the files in it. */
		zips: () => maker.zip.mock.calls.map(([name, parts]) => [name, ...parts.map((part) => part.name)]),
	};
}

describe('the pop-up of an export in parts', () => {
	it('says that not all of it fitted, what the file just saved holds, and offers all, the next one or Excel', () => {
		const { window, alert, icon, button } = mount();
		expect(window()).toEqual({
			title: "The whole list didn't fit in one PDF",
			lines: ['You asked for the year.'],
			note: 'The file you just got is part 1 of 4. It holds spring.',
			buttons: [
				'Download all 4 PDFs (one zip file)',
				'Download the next part (summer)',
				'Download all of it as Excel',
				'Close',
			],
		});
		expect([alert(), icon()]).toEqual(['alert alert-warning', 'icon-box ri-error-warning-line text-warning wo-bg']);
		expect(button('all')?.disabled).toBe(false);
	});

	it('gives part after part, one at a time, and says at the last that the list is whole', async () => {
		const { click, button, answer, window, alert, icon, made, maker, zips } = mount();
		click('next');
		expect(['all', 'next', 'excel', 'close'].map((id) => button(id)?.disabled)).toEqual([true, true, true, false]);
		await answer('summer');
		expect(window().note).toBe('The file you just got is part 2 of 4. It holds summer.');
		for (const season of ['autumn', 'winter']) {
			click('next');
			await answer(season);
		}
		expect(made()).toEqual(['summer', 'autumn', 'winter']);
		expect(maker.give.mock.calls.map(([file, data]) => [file.range, data.size])).toEqual([
			['summer', 6],
			['autumn', 6],
			['winter', 6],
		]);
		expect(window()).toEqual({
			title: 'You now have the whole list',
			lines: ['Together the 4 files hold the year.'],
			note: 'The file you just got is the last part, 4 of 4. It holds winter.',
			buttons: ['Close'],
		});
		expect([alert(), icon(), zips()]).toEqual([
			'alert alert-success',
			'icon-box ri-checkbox-circle-line wo-bg',
			[],
		]);
	});

	it('stays at the part it has when the next one could not be made, to ask for it again', async () => {
		const { click, answer, window, button, made } = mount();
		click('next');
		await answer(null);
		expect(window().note).toBe('The file you just got is part 1 of 4. It holds spring.');
		expect(button('next')?.disabled).toBe(false);
		click('next');
		await answer('summer');
		expect([made(), window().note]).toEqual([
			['summer', 'summer'],
			'The file you just got is part 2 of 4. It holds summer.',
		]);
	});

	it('closes with a wish for Excel, or by itself; the wish names its files when there are several', () => {
		const { click, modal } = mount();
		click('excel');
		click('close');
		expect([modal.close.mock.calls, modal.dismiss.mock.calls]).toEqual([[['xlsx']], [[]]]);
		expect(mount({ excel: 3 }).text('#export_parts_excel')).toBe('Download all of it as Excel (3 files)');
	});

	it.each([
		['xlsx', 'one Excel file', 'Excel files'],
		['csv', 'one CSV file', 'CSV files'],
	] as const)('speaks of the files of a %s, and offers no other format beside them', (format, one, many) => {
		const { window, icon, click } = mount({ excel: 0 }, format);
		expect([window().title, window().buttons]).toEqual([
			`The whole list didn't fit in ${one}`,
			[`Download all 4 ${many} (one zip file)`, 'Download the next part (summer)', 'Close'],
		]);
		click('all');
		expect([window().title, icon()]).toEqual([`Making 4 ${many}`, 'icon-box ri-file-excel-line wo-bg']);
	});
});

describe('all parts at once', () => {
	it('makes those that are not there yet, one after another, and saves all in one zip', async () => {
		const { click, answer, settle, window, bar, icon, alert, text, made, maker, zips, button } = mount();
		click('all');
		expect(window()).toEqual({
			title: 'Making 4 PDFs',
			lines: [
				'Now part 2 of 4: summer.',
				'Keep this window open. When all are made, they are saved as one zip file.',
			],
			note: undefined,
			buttons: ['Stop'],
		});
		await settle();
		expect([bar(), icon(), made()]).toEqual(['25%', 'icon-box ri-file-pdf-line wo-bg', ['summer']]);
		await answer('summer');
		expect([text('#export_parts_now'), bar(), made()]).toEqual([
			'Now part 3 of 4: autumn.',
			'50%',
			['summer', 'autumn'],
		]);
		await answer('autumn');
		await answer('winter');
		expect(window()).toEqual({
			title: 'You now have the whole list',
			lines: ['The 4 PDFs together hold the year.'],
			note: 'They are in one zip file: book-4-of-4.zip',
			buttons: ['Close'],
		});
		expect([alert(), zips(), button('stop')]).toEqual([
			'alert alert-success',
			[['book-4-of-4.zip', 'spring.pdf', 'summer.pdf', 'autumn.pdf', 'winter.pdf']],
			null,
		]);
		// The first one is the very file the person got; none is given by itself again.
		expect(maker.zip.mock.calls[0]?.[1][0]?.data).toBe(FIRST);
		expect(maker.give).not.toHaveBeenCalled();
	});

	it('takes a part got by itself into the zip too, without making it again', async () => {
		const { click, answer, settle, made, zips } = mount();
		click('next');
		await answer('summer');
		click('all');
		await settle();
		await answer('autumn');
		await answer('winter');
		expect([made(), zips()[0]?.length]).toEqual([['summer', 'autumn', 'winter'], 5]);
	});

	it('stopped, says what is ready, gives those, and goes on from there with the one that was under way', async () => {
		const { click, answer, settle, window, alert, made, zips } = mount();
		click('all');
		await answer('summer');
		await settle();
		click('stop');
		const stopped = {
			title: 'Stopped: 2 of 4 PDFs are ready',
			lines: ['You asked for the year.'],
			note: 'The 2 hold spring to summer.',
			buttons: ['Go on with part 3 of 4', 'Download the 2 that are ready (one zip file)', 'Close'],
		};
		expect([window(), alert()]).toEqual([stopped, 'alert alert-warning']);
		// The one under way comes all the same. The window keeps what it said, and nothing more is asked for.
		await answer('autumn');
		expect([window(), made()]).toEqual([stopped, ['summer', 'autumn']]);
		click('take');
		await settle();
		expect([window(), zips()]).toEqual([stopped, [['book-2-of-4.zip', 'spring.pdf', 'summer.pdf']]]);
		click('go_on');
		await settle();
		expect([window().lines[0], made()]).toEqual(['Now part 4 of 4: winter.', ['summer', 'autumn', 'winter']]);
		await answer('winter');
		expect([window().title, zips()[1]?.length]).toEqual(['You now have the whole list', 5]);
	});

	it('gone on while the one under way is still being made, makes each part once and one zip', async () => {
		const { click, answer, made, zips } = mount();
		click('all');
		await answer('summer');
		click('stop');
		click('go_on');
		await answer('autumn');
		await answer('winter');
		expect([made(), zips()]).toEqual([
			['summer', 'autumn', 'winter'],
			[['book-4-of-4.zip', 'spring.pdf', 'summer.pdf', 'autumn.pdf', 'winter.pdf']],
		]);
	});

	it('stopped before more than the first was made, is back where it began', async () => {
		const { click, window } = mount();
		const before = window();
		click('all');
		click('stop');
		expect(window()).toEqual(before);
	});

	it('stops by itself at a part that could not be made, and asks for that one again', async () => {
		const { click, answer, settle, window, made } = mount();
		click('all');
		await answer('summer');
		await answer(null);
		expect([window().title, window().buttons[0]]).toEqual([
			'Stopped: 2 of 4 PDFs are ready',
			'Go on with part 3 of 4',
		]);
		click('go_on');
		await settle();
		expect(made()).toEqual(['summer', 'autumn', 'autumn']);
	});

	it('keeps all files when their zip could not be made, to ask for it again', async () => {
		const { click, answer, settle, window, maker } = mount({ zip: async () => false });
		click('all');
		for (const season of ['summer', 'autumn', 'winter']) await answer(season);
		expect(window()).toEqual({
			title: 'Stopped: 4 of 4 PDFs are ready',
			lines: ['You asked for the year.'],
			note: 'The 4 hold spring to winter.',
			buttons: ['Download the 4 that are ready (one zip file)', 'Close'],
		});
		click('take');
		await settle();
		expect(maker.zip).toHaveBeenCalledTimes(2);
	});

	it('shows the last part while the zip is put together', async () => {
		const { click, answer, text, bar } = mount({ zip: () => new Promise(() => undefined) });
		click('all');
		for (const season of ['summer', 'autumn', 'winter']) await answer(season);
		expect([text('#export_parts_now'), bar()]).toEqual(['Now part 4 of 4: winter.', '100%']);
	});

	it('makes nothing more once the pop-up is gone', async () => {
		const { fixture, click, answer, settle, made, zips } = mount();
		click('all');
		await settle();
		fixture.destroy();
		await answer('summer');
		expect([made(), zips()]).toEqual([['summer'], []]);
	});

	it('waits for its turn before each part of a series, saying which one comes, and not before the next one alone', async () => {
		const turns: (() => void)[] = [];
		const { click, answer, settle, window, made, zips } = mount({
			turn: () => new Promise((resolve) => turns.push(resolve)),
		});
		click('next');
		await answer('summer');
		expect([made(), turns.length]).toEqual([['summer'], 0]);
		click('all');
		await settle();
		// The part it has needs no turn; the one after it has to wait.
		expect([window().lines[0], made(), turns.length]).toEqual(['Now part 3 of 4: autumn.', ['summer'], 1]);
		turns[0]?.();
		await answer('autumn');
		expect([window().lines[0], made(), turns.length]).toEqual([
			'Now part 4 of 4: winter.',
			['summer', 'autumn'],
			2,
		]);
		turns[1]?.();
		await answer('winter');
		expect(zips()).toHaveLength(1);
	});

	it('stopped while it waits, asks for nothing more until the person goes on', async () => {
		const turns: (() => void)[] = [];
		const { click, answer, settle, window, made, maker } = mount({
			turn: () => new Promise((resolve) => turns.push(resolve)),
		});
		click('all');
		turns[0]?.();
		await answer('summer');
		click('stop');
		expect(window().title).toBe('Stopped: 2 of 4 PDFs are ready');
		turns[1]?.();
		await settle();
		expect([made(), maker.turn.mock.calls.length]).toEqual([['summer'], 2]);
		click('go_on');
		turns[2]?.();
		await settle();
		expect(made()).toEqual(['summer', 'autumn']);
	});

	it('keeps a day on one line', () => {
		const { fixture } = mount();
		const holds = 'It holds every entry from 1 April 2026 to 14 September 2026, and nothing after that day.';
		fixture.componentInstance.files.update((all) => ({
			...all,
			files: all.files.map((file) => ({ ...file, holds, range: '9 September 2026 to 14 January 2027' })),
		}));
		fixture.detectChanges();
		const days = (id: string) =>
			[...(fixture.nativeElement as HTMLElement).querySelectorAll(`#export_parts_${id} .text-nowrap`)].map(
				(day) => day.textContent,
			);
		expect(days('holds')).toEqual(['1 April 2026', '14 September 2026']);
		expect(days('next')).toEqual(['9 September 2026', '14 January 2027']);
		// The button lays its children out side by side: its words are one of them.
		expect((fixture.nativeElement as HTMLElement).querySelector('#export_parts_next')?.childElementCount).toBe(1);
	});

	it('says nothing before it is told of any files', () => {
		const { fixture } = mount();
		fixture.componentInstance.files.set({ files: [], asked: '', together: '', zipped: '' });
		expect(fixture.componentInstance.now()).toBeUndefined();
	});
});
