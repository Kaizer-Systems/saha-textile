import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { bellReads } from '@core/bell/bell-reads.testing';
import { ImportRuns } from '@core/file-imports/import-runs';
import { madeImport, shippedBarWords } from '@core/file-imports/made-import.testing';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NavService } from '@data-access/services/nav.service';

import { Notification } from './notification';

import type { BellLine, FileImportView } from '@saha-textile/contracts';

/** A file that is brought in, in the bell: what it waits for, or how it ended, leading to its page. */

const { told } = vi.hoisted(() => ({ told: { files: undefined as FileImportView[] | undefined } }));
const nothing = vi.hoisted(() => () => ({ data: () => undefined }));
vi.mock('@core/file-imports/file-imports.gateway', async (original) => ({
	...(await original<object>()),
	injectImportsToTellQuery: () => ({ data: () => told.files }),
}));
vi.mock('@core/worklist/worklist.gateway', () => ({ injectWorklistCountQuery: nothing }));
vi.mock('@data-access/queries/notification.queries', () => ({ injectNotificationsQuery: nothing }));
vi.mock('@data-access/queries/admin-languages.queries', () => ({ injectLanguageRemindersQuery: nothing }));
vi.mock('@data-access/queries/media-library.queries', () => ({
	injectMediaStorageQuery: nothing,
	injectNightlyCheckQuery: nothing,
}));
vi.mock('@data-access/queries/page-builder.queries', () => ({ injectPageBuilderAlertsQuery: nothing }));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<object>()),
	injectStockAlertsQuery: nothing,
}));

function bell(files: FileImportView[] | undefined, read: BellLine[] = []) {
	told.files = files;
	const { reads, provider } = bellReads(read);
	const runs = { open: vi.fn(async () => true), words: shippedBarWords() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Notification,
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^(import_|bp_)/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provider,
			{ provide: NavService, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
			{ provide: StockGateway, useValue: { markSeen: vi.fn() } },
			{ provide: ImportRuns, useValue: runs },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
		],
	});
	const fixture = TestBed.createComponent(Notification);
	fixture.detectChanges();
	const page = fixture.nativeElement as HTMLElement;
	const bold = () => [...page.querySelectorAll('p.fw-bold')].map((line) => line.parentElement?.id);
	return { fixture, page, widget: fixture.componentInstance, runs, reads, bold };
}

describe('files that are brought in, in the bell', () => {
	it('says each in a line of its own, counts it, and opens its page', () => {
		const waits = madeImport({ state: 'placing', open: 3 });
		const { page, widget, runs } = bell([waits, madeImport({ id: 'imp_2', state: 'brought_in', rows: 1_200 })]);
		const lines = [...page.querySelectorAll<HTMLElement>('[id^="import_bell_"]')];
		expect(lines.map(({ id, textContent }) => [id, textContent?.trim()])).toEqual([
			['import_bell_imp_1', 'Parcels on this bill: The file is read. 3 rows wait for your answer.'],
			['import_bell_imp_2', 'Parcels on this bill: 1,200 rows have come in'],
		]);
		expect([widget.unreadNotificationCount(), page.querySelector('.badge')?.textContent?.trim()]).toEqual([2, '2']);
		lines[0]?.click();
		expect(runs.open).toHaveBeenCalledExactlyOnceWith(waits);
	});

	it('is read once it is opened, or with every other line, until it says something else', () => {
		const waits = madeImport({ state: 'placing', run: 5, open: 3 });
		const done = madeImport({ id: 'imp_2', state: 'brought_in', run: 9, rows: 1_200 });
		const { fixture, page, widget, reads, bold } = bell([waits, done]);
		expect(bold()).toEqual(['import_bell_imp_1', 'import_bell_imp_2']);
		page.querySelector<HTMLElement>('#import_bell_imp_1')?.click();
		fixture.detectChanges();
		expect(reads.mark).toHaveBeenLastCalledWith([{ line: 'import-imp_1-5-open', count: 1 }]);
		expect([bold(), widget.unreadNotificationCount()]).toEqual([['import_bell_imp_2'], 1]);
		page.querySelector<HTMLElement>('#bell_mark_all')?.click();
		fixture.detectChanges();
		expect(reads.mark).toHaveBeenLastCalledWith([{ line: 'import-imp_2-9', count: 1 }]);
		expect([bold(), widget.unreadNotificationCount()]).toEqual([[], 0]);

		const read: BellLine[] = [{ line: 'import-imp_1-5-open', count: 1 }];
		expect(bell([{ ...waits, open: 1 }], read).bold()).toEqual([]);
		// Its last row is answered: it waits for "Match" now.
		expect(bell([{ ...waits, open: 0 }], read).bold()).toEqual(['import_bell_imp_1']);
	});

	it('has no line before they are read, nor when there is nothing to tell', () => {
		for (const files of [undefined, []]) {
			const { page, widget } = bell(files);
			expect([widget.unreadNotificationCount(), page.querySelector('.notification-dropdown')]).toEqual([0, null]);
		}
	});
});
