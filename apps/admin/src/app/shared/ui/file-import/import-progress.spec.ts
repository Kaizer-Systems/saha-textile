import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { ImportRuns, type ImportRun } from '@core/file-imports/import-runs';
import { at, madeImport, shippedBarWords } from '@core/file-imports/made-import.testing';

import { ImportProgress } from './import-progress';

import type { FileImportView } from '@saha-textile/contracts';

const words = { en: shippedWords('en', /^(import_|fm_)/), bn: shippedWords('bn', /^(import_|fm_)/) };

function shown(file: FileImportView, run: Partial<ImportRun> | null = null) {
	TestBed.resetTestingModule();
	const standing = new Map(run ? [[file.id, { file, sent: null, paused: false, problem: null, ...run }]] : []);
	TestBed.configureTestingModule({
		imports: [
			ImportProgress,
			TranslocoTestingModule.forRoot({
				langs: words,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en', reRenderOnLangChange: true },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: ImportRuns, useValue: { runs: signal(standing), words: shippedBarWords() } }],
	});
	const fixture = TestBed.createComponent(ImportProgress);
	fixture.componentRef.setInput('file', file);
	fixture.detectChanges();
	const page = fixture.nativeElement as HTMLElement;
	const text = (part: Element | null) => part?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
	return {
		bars: [...page.querySelectorAll('[data-bar]')].map(
			(bar) =>
				`${text(bar)} ${bar.querySelector<HTMLElement>('.progress-bar')?.style.width}${bar.querySelector('.ri-check-line') ? ' ✓' : ''}`,
		),
		waits: text(page.querySelector('.fm-warn')),
	};
}

/** How far a file has come, as Replace photo shows its steps. */
describe('the bars of an import on the screen', () => {
	it('shows each step with its figures, as long as they say, with a tick where it is done', () => {
		const half = madeImport({ state: 'bringing', rows: 200, broughtInBy: 'adm_1', at: at(101) });
		expect(shown(half)).toEqual({
			bars: [
				'Sending the file 1000 bytes 100% ✓',
				'Reading and matching 200 rows read 100% ✓',
				'Bringing in 100 of 200 rows 50%',
				'Checking against the file 0%',
			],
			waits: null,
		});
		expect(shown(madeImport(), { sent: 250 }).bars[0]).toBe('Sending the file 250 bytes of 1000 bytes 25%');
	});

	it('says what it waits for: the line, the storage, room on the disk, or another try', () => {
		const since = '2027-01-02T04:00:00.000Z';
		const waiting = (what: 'storage' | 'room' | 'again', missingBytes: number | null = null) =>
			shown(
				madeImport({
					state: 'bringing',
					rows: 200,
					broughtInBy: 'adm_1',
					waiting: { for: what, since, missingBytes, again: since, times: 1 },
				}),
			).waits;
		expect(shown(madeImport(), { sent: 0, paused: true }).waits).toBe(
			'The connection is lost. The rest is sent as soon as it is back.',
		);
		expect(waiting('storage')).toMatch(
			/^Waiting for the storage since 2 Jan 2027, 9:30.am\. It goes on by itself\.$/,
		);
		expect(waiting('room', 6_000)).toBe(
			"Waiting for room on the database's disk: about 6000 bytes are missing. It goes on by itself.",
		);
		const again = /^Something went wrong at 2 Jan 2027, 9:30.am\. It tries again by itself\.$/;
		expect([waiting('again'), waiting('room')]).toEqual([
			expect.stringMatching(again),
			expect.stringMatching(again),
		]);
	});
});
