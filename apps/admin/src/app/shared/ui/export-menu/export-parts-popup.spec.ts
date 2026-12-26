import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';

import { ExportPartsPopup } from './export-parts-popup';

import type { ExportFile, ExportFiles } from './export-files';

/** The pop-up of a list that came in several files, as the approved picture draws it. */

const file = (holds: string, range: string) => ({ holds, range }) as ExportFile;
const FILES: ExportFiles = {
	asked: 'You asked for the year.',
	together: 'Together the 3 files hold the year.',
	files: [file('It holds spring.', 'spring'), file('It holds summer.', 'summer'), file('It holds winter.', 'winter')],
};

function mount(get = vi.fn(async (_: ExportFile) => true), format: 'pdf' | 'xlsx' = 'pdf') {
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
	fixture.componentInstance.start(FILES, format, get);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const text = (selector: string) => root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	const button = (id: string) => root.querySelector<HTMLButtonElement>(`#export_parts_${id}`);
	return {
		modal,
		get,
		text,
		button,
		alert: () => root.querySelector('.alert')?.className.replace(' text-start', ''),
		settle: async () => {
			await fixture.whenStable();
			fixture.detectChanges();
		},
		click: (id: string) => {
			button(id)?.click();
			fixture.detectChanges();
		},
	};
}

describe('the pop-up of an export in parts', () => {
	it('says that not all of it fitted, what the file just saved holds, and what comes next', () => {
		const { text, button, alert } = mount();
		expect([text('h5'), text('.text-content'), text('.alert'), alert()]).toEqual([
			"The whole list didn't fit in one PDF",
			'You asked for the year.',
			'The file you just got is part 1 of 3. It holds spring.',
			'alert alert-warning',
		]);
		expect([text('#export_parts_next'), text('#export_parts_excel'), text('#export_parts_close')]).toEqual([
			'Download the next part (summer)',
			'Download all of it as Excel',
			'Close',
		]);
		expect(button('next')?.disabled).toBe(false);
	});

	it('gives part after part, one at a time, and says at the last that the list is whole', async () => {
		let made: (ok: boolean) => void = () => undefined;
		const get = vi.fn((_: ExportFile) => new Promise<boolean>((resolve) => (made = resolve)));
		const { click, button, settle, text, alert } = mount(get);
		click('next');
		expect([button('next')?.disabled, button('excel')?.disabled, button('close')?.disabled]).toEqual([
			true,
			true,
			false,
		]);
		made(true);
		await settle();
		expect(text('.alert')).toBe('The file you just got is part 2 of 3. It holds summer.');
		click('next');
		made(true);
		await settle();
		expect(get.mock.calls.map(([part]) => part.range)).toEqual(['summer', 'winter']);
		expect([text('h5'), text('.text-content'), text('.alert'), alert()]).toEqual([
			'You now have the whole list',
			'Together the 3 files hold the year.',
			'The file you just got is the last part, 3 of 3. It holds winter.',
			'alert alert-success',
		]);
		expect([button('next'), button('excel'), text('#export_parts_close')]).toEqual([null, null, 'Close']);
	});

	it('stays at the part it has when the next one could not be made, to ask for it again', async () => {
		const { click, settle, text, button } = mount(vi.fn(async (_: ExportFile) => false));
		click('next');
		await settle();
		expect(text('.alert')).toBe('The file you just got is part 1 of 3. It holds spring.');
		expect([text('#export_parts_next'), button('next')?.disabled]).toEqual([
			'Download the next part (summer)',
			false,
		]);
	});

	it('closes with a wish for Excel, or by itself, and offers Excel only beside a PDF', () => {
		const { click, modal } = mount();
		click('excel');
		click('close');
		expect([modal.close.mock.calls, modal.dismiss.mock.calls]).toEqual([[['xlsx']], [[]]]);
		TestBed.resetTestingModule();
		const { button, text } = mount(undefined, 'xlsx');
		expect([button('excel'), text('h5')]).toEqual([null, "The whole list didn't fit in one Excel file"]);
	});

	it('gives nothing before it is told what to give', async () => {
		TestBed.configureTestingModule({
			imports: [ExportPartsPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [{ provide: NgbActiveModal, useValue: {} }],
		});
		const popup = TestBed.createComponent(ExportPartsPopup).componentInstance;
		await popup.getNext(FILES.files[1] as ExportFile);
		expect([popup.at(), popup.busy()]).toEqual([0, false]);
	});
});
