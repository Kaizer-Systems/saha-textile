import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bellReads } from '@core/bell/bell-reads.testing';
import { ImportRuns } from '@core/file-imports/import-runs';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NavService } from '@data-access/services/nav.service';

import { Notification } from './notification';

import type { BellLine } from '@saha-textile/contracts';

/**
 * What is read in the bell (brief "Dropdowns, alerts and screen polish", the redraw approved on 22 Dec 2026): "Mark all
 * as read" takes the count to 0 and the bold off every line, opening a line reads that line, and a line whose number
 * rises is news again.
 */

const answers = vi.hoisted(() => ({
	worklist: undefined as unknown,
	storage: undefined as unknown,
	nightly: undefined as unknown,
	stock: undefined as unknown,
	pages: undefined as unknown,
	languages: undefined as unknown,
	notes: undefined as unknown,
}));
vi.mock('@core/file-imports/file-imports.gateway', async (original) => ({
	...(await original<object>()),
	injectImportsToTellQuery: () => ({ data: () => undefined }),
}));
vi.mock('@core/worklist/worklist.gateway', () => ({
	injectWorklistCountQuery: () => ({ data: () => answers.worklist }),
}));
vi.mock('@data-access/queries/notification.queries', () => ({
	injectNotificationsQuery: () => ({ data: () => answers.notes }),
}));
vi.mock('@data-access/queries/admin-languages.queries', () => ({
	injectLanguageRemindersQuery: () => ({ data: () => answers.languages }),
}));
vi.mock('@data-access/queries/media-library.queries', () => ({
	injectMediaStorageQuery: () => ({ data: () => answers.storage }),
	injectNightlyCheckQuery: () => ({ data: () => answers.nightly }),
}));
vi.mock('@data-access/queries/page-builder.queries', () => ({
	injectPageBuilderAlertsQuery: () => ({ data: () => answers.pages }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<object>()),
	injectStockAlertsQuery: () => ({ data: () => answers.stock }),
}));

const stock = (over: Record<string, unknown> = {}) => ({
	pendingApprovals: 0,
	decisions: [],
	lateOrders: [],
	billsNearCreditLimit: [],
	heldOverdue: 0,
	...over,
});
const late = { id: 'po_1', number: 'PO/1', supplierName: 'Shantipur', expectedBy: '2026-11-12' };
const note = (id: string, read_at?: string) => ({ id, read_at, data: { message: `Note ${id}` } });

beforeEach(() => {
	Object.assign(answers, {
		worklist: { count: 15 },
		storage: { percent: 91.4, onDemandBytes: 0 },
		nightly: { missingCount: 2 },
		stock: stock({ pendingApprovals: 3, lateOrders: [late] }),
		pages: {
			reviews: [
				{
					layoutId: 'lay_1',
					pageType: 'home',
					layoutName: 'Puja',
					byName: null,
					at: '2026-12-22T00:00:00.000Z',
				},
			],
			nightly: { layouts: [{ layoutId: 'lay_2', pageType: 'home', layoutName: 'Today', problems: 6 }] },
		},
		languages: { reminders: [{ code: 'hi', deletedAt: '2026-11-01T00:00:00.000Z', itemsWithText: 4 }] },
		notes: { data: [note('1'), note('2', '2026-12-01')] },
	});
});

function bell(read: BellLine[] = [], ready = true) {
	const { reads, provider } = bellReads(read);
	reads.ready.set(ready);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Notification,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([{ path: '**', children: [] }]),
			provider,
			{ provide: NavService, useValue: {} },
			{ provide: ImportRuns, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
			{ provide: StockGateway, useValue: { markSeen: vi.fn(() => of(undefined)) } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(() => Promise.resolve()) } },
		],
	});
	const fixture = TestBed.createComponent(Notification);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	return {
		fixture,
		root,
		reads,
		count: () => root.querySelector('.notification-box .badge')?.textContent?.trim() ?? null,
		bold: () => root.querySelectorAll('.notification-dropdown p.fw-bold').length,
		markAll: () => root.querySelector<HTMLButtonElement>('#bell_mark_all'),
	};
}

describe('reading the bell', () => {
	it('marks every line read at once: no count, no bold, and the lines stay', () => {
		const { fixture, root, reads, count, bold, markAll } = bell();
		// Worklist, storage, missing pictures, two stock lines, a review, a check, a language and one unread note.
		expect([count(), bold()]).toEqual(['9', 9]);
		const closes = vi.spyOn(fixture.componentInstance, 'clickHeaderOnMobile');
		markAll()?.click();
		fixture.detectChanges();
		expect(reads.mark).toHaveBeenCalledOnce();
		expect(reads.mark.mock.lastCall?.[0]).toEqual(
			expect.arrayContaining([
				{ line: 'worklist', count: 15 },
				{ line: 'storage', count: 91 },
				{ line: 'missing-pictures', count: 2 },
				{ line: 'stock-approvals', count: 3 },
				{ line: 'page-check-lay_2', count: 6 },
				{ line: 'note-1', count: 1 },
			]),
		);
		expect([count(), bold(), markAll()]).toEqual([null, 0, null]);
		// Every line is still listed, and the press does not close the panel on a phone.
		expect(root.querySelectorAll('.notification-dropdown p')).toHaveLength(10);
		expect(closes).not.toHaveBeenCalled();
	});

	it('says the count beside the word in the panel’s head, not in the theme’s faded ornament', () => {
		const { fixture, root, markAll } = bell();
		const head = () => root.querySelector('.notification-dropdown > li') as HTMLElement;
		expect(head().querySelector('.badge')?.textContent?.trim()).toBe('9');
		// `.onhover-show-div li:first-child span` is 50 px, in the corner and nearly unseen.
		expect(head().querySelector('span')).toBeNull();
		// The theme's `btn` is 27 px wide at each side whatever else it wears, and fell under the word.
		expect(markAll()?.classList.contains('btn')).toBe(false);
		markAll()?.click();
		fixture.detectChanges();
		expect(head().querySelector('.badge')).toBeNull();
	});

	it('reads a line when it is opened, once, and leaves the others', () => {
		const { fixture, root, reads, count } = bell();
		const open = (selector: string) => {
			(root.querySelector(selector) as HTMLAnchorElement).click();
			fixture.detectChanges();
		};
		for (const selector of [
			'#worklist_bell',
			'#storage_alert_bell',
			'#missing_pictures_bell',
			'#stock_bell_late-po_1',
			'[data-page-review]',
			'[data-page-check]',
			'#language_reminder_hi',
		])
			open(selector);
		expect(reads.mark.mock.calls.map(([lines]) => lines[0]?.line)).toEqual([
			'worklist',
			'storage',
			'missing-pictures',
			'stock-late-po_1',
			expect.stringMatching(/^page-review-lay_1-/),
			'page-check-lay_2',
			'language-hi',
		]);
		expect(count()).toBe('2');
		open('#worklist_bell');
		expect(reads.mark).toHaveBeenCalledTimes(7);
	});

	it('counts a read line again only when its number rises', () => {
		answers.notes = undefined;
		const read = bell([
			{ line: 'worklist', count: 14 },
			{ line: 'stock-approvals', count: 3 },
		]);
		expect(read.root.querySelector('#worklist_bell p')?.classList).toContain('fw-bold');
		expect(read.root.querySelector('#stock_bell_approvals p')?.classList).not.toContain('fw-bold');
	});

	it('keeps a fallen number, so the next rise is news, and leaves alone what was not read yet or never counts', () => {
		answers.stock = stock();
		answers.pages = { reviews: [], nightly: null };
		answers.nightly = undefined;
		answers.storage = { percent: 40 };
		const { reads } = bell([
			{ line: 'worklist', count: 20 },
			{ line: 'storage', count: 91 },
			{ line: 'missing-pictures', count: 5 },
			{ line: 'stock-approvals', count: 3 },
			{ line: 'stock-unpaid-bills', count: 2 },
			{ line: 'stock-held-overdue', count: 1 },
			{ line: 'page-check-lay_2', count: 6 },
			{ line: 'stock-late-po_9', count: 1 },
		]);
		expect(reads.mark).toHaveBeenCalledExactlyOnceWith([
			{ line: 'worklist', count: 15 },
			{ line: 'storage', count: 0 },
			{ line: 'stock-approvals', count: 0 },
			{ line: 'stock-unpaid-bills', count: 0 },
			{ line: 'stock-held-overdue', count: 0 },
			{ line: 'page-check-lay_2', count: 0 },
		]);
	});

	it('says nothing about numbers whose answer has not come, and keeps a check that says the same', () => {
		Object.assign(answers, { worklist: undefined, storage: undefined, stock: undefined });
		const { reads } = bell([
			{ line: 'worklist', count: 20 },
			{ line: 'storage', count: 91 },
			{ line: 'stock-approvals', count: 3 },
			{ line: 'page-check-lay_2', count: 6 },
		]);
		expect(reads.mark).not.toHaveBeenCalled();
		answers.pages = undefined;
		expect(bell([{ line: 'page-check-lay_2', count: 6 }]).reads.mark).not.toHaveBeenCalled();
	});

	it('shows no count until what was read is known', () => {
		const { count, markAll } = bell([], false);
		expect([count(), markAll()]).toEqual([null, null]);
	});
});
