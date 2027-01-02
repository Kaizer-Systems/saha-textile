import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoModule, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbConfig, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { RupeesPipe, ShortDatePipe, ShortDateTimePipe, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PluralPipe } from '@shared/pipes/language.pipes';

import { CountPage } from './count-page';
import { CountYearPopup } from './count-year-popup';

import type { StockCount, StockCountLine } from '@saha-textile/contracts';

/**
 * Finishing and posting a count with the real pop-ups and sentences: "None found for the rest" and the reason items stay
 * uncounted (SB-04), what the review line counts as a match (SB-30), and the year a count's differences go to (SB-05).
 */

const line = (sku: string, over: Partial<StockCountLine> = {}) =>
	({
		variantId: `v_${sku}`,
		productId: 'p1',
		sku,
		title: 'Tant saree',
		optionsLabel: '',
		imageUrl: null,
		soldBy: 'piece',
		atStart: 2,
		soldDuring: 0,
		expected: 2,
		counted: 2,
		difference: 0,
		valueINR: 0,
		note: null,
		recount: false,
		...over,
	}) as unknown as StockCountLine;
const NEAR = {
	year: '2025-26',
	newYear: '2026-27',
	yearEnd: '2026-03-31',
	days: 19,
	within: true,
	reasonForUncounted: true,
};
const totals = (skus: number, counted: number, differences: number) => ({
	skus,
	counted,
	differences,
	missingPieces: differences,
	missingTenths: 0,
	missingValueINR: null,
	foundPieces: 0,
	foundTenths: 0,
	foundValueINR: null,
	netPieces: -differences,
	netTenths: 0,
	netValueINR: null,
});
const count = (over: Partial<StockCount> = {}) =>
	({
		id: 'cnt_1',
		number: 'SC/26-27/000004',
		label: '',
		scope: { kind: 'all', categoryIds: [], variantIds: [] },
		locationId: 'loc_b',
		blind: false,
		counterIds: [],
		counterNames: [],
		status: 'counting',
		startedAt: '2026-04-19T06:00:00.000Z',
		lines: [line('TANT-1'), line('SILK-2', { counted: null, difference: null, expected: 0 }), line('LINEN-3')],
		totals: totals(3, 2, 0),
		uncountedReason: null,
		uncountedGiven: null,
		yearEnd: null,
		emptyLines: 1,
		nearYearEnd: NEAR,
		reversal: null,
		...over,
	}) as unknown as StockCount;
const review = (over: Partial<StockCount> = {}) =>
	count({
		status: 'review',
		emptyLines: undefined,
		lines: [line('TANT-1', { counted: 1, difference: -1 }), line('SILK-2'), line('LINEN-3')],
		totals: totals(3, 3, 1),
		...over,
	});

interface Options {
	lang?: 'en' | 'bn';
	permissions?: string[];
}
async function open(saved: StockCount, options: Options = {}) {
	const gateway = {
		count: () => of(saved),
		places: () => of([]),
		enterCounts: vi.fn(() => of(saved)),
		noneFoundForRest: vi.fn(() => of(count({ emptyLines: 0 }))),
		finishCount: vi.fn((_id: string, _body?: object) => of(review())),
		postCount: vi.fn((_id: string, _body?: object) => of(review({ status: 'posted' }))),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CountPage, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'cnt_1' }) } } },
			{ provide: StockGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { chip: () => of({ current: null }) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					administrator: () => false,
					permissions: signal(options.permissions ?? ['stock_count.post', 'stock.approve']),
					user: signal({ id: 'adm_1' }),
				},
			},
		],
	});
	TestBed.overrideComponent(CountPage, {
		set: {
			imports: [PluralPipe, RupeesPipe, ShortDatePipe, ShortDateTimePipe, StockQuantityPipe, TranslocoModule],
			schemas: [CUSTOM_ELEMENTS_SCHEMA],
		},
	});
	speak(options.lang ?? 'en');
	TestBed.inject(NgbConfig).animation = false;
	const fixture = TestBed.createComponent(CountPage);
	const page = fixture.nativeElement as HTMLElement;
	await vi.waitFor(() => (fixture.detectChanges(), expect(page.textContent).toContain('SC/26-27/000004')));
	const settle = async () => {
		await new Promise((done) => setTimeout(done, 0));
		fixture.detectChanges();
		TestBed.tick();
	};
	const press = async (from: ParentNode, id: string) => {
		from.querySelector<HTMLButtonElement>(`#${id}`)?.click();
		await settle();
	};
	return { c: fixture.componentInstance, page, gateway, notifier, settle, press };
}
const words = (from: ParentNode | null, query: string) =>
	from?.querySelector(query)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
const popup = () => document.querySelector<HTMLElement>('ngb-modal-window');
const inPopup = (query: string) => popup()?.querySelector<HTMLElement>(query) as HTMLElement;
const type = (query: string, text: string) => {
	const box = inPopup(query) as HTMLTextAreaElement;
	box.value = text;
	box.dispatchEvent(new Event('input'));
};

afterEach(() => {
	TestBed.inject(NgbModal).dismissAll();
	setDateLanguage('en');
});

describe('None found for the rest (SB-04)', () => {
	it('asks with the number, counts them as nought in one save, and then says who did and when', async () => {
		const { page, gateway, notifier, press, settle, c } = await open(count());
		await press(page, 'count_none_found');
		expect(words(popup(), '.modal-body, .modal-content')).toContain(
			'The one item with nothing in the books that is not counted yet is counted as nought, in your name.',
		);
		const yes = [...(popup()?.querySelectorAll('button') ?? [])].find((button) =>
			button.textContent?.includes('Count them as nought'),
		);
		yes?.click();
		await settle();
		expect(gateway.noneFoundForRest).toHaveBeenCalledExactlyOnceWith('cnt_1');
		expect(notifier.showSuccess).toHaveBeenCalledWith('Counted as nought.');
		expect(page.querySelector('#count_none_found')).toBeNull();

		const zeroLinesConfirmed = { by: 'adm_2', byName: 'Raju', at: '2026-04-19T07:30:00.000Z', lines: 12 };
		c.count.set(count({ zeroLinesConfirmed } as Partial<StockCount>));
		await settle();
		expect(words(page, '#count_none_found_note')).toMatch(
			/^None found for the rest: 12 items · Raju · 19 Apr 2026/,
		);
	});

	it('does nothing when the question is closed, or while a typed figure could not be saved', async () => {
		const { page, gateway, press, settle, c } = await open(count());
		await press(page, 'count_none_found');
		TestBed.inject(NgbModal).dismissAll();
		await settle();
		expect(gateway.noneFoundForRest).not.toHaveBeenCalled();

		gateway.enterCounts.mockReturnValue(throwError(() => new Error('down')));
		c.step(c.count()?.lines[1] as StockCountLine, 1);
		await c.noneFound();
		await c.finish();
		expect([popup(), gateway.finishCount.mock.calls.length]).toEqual([null, 0]);
		// What was typed is still there to be saved again.
		expect(c.pending()).toHaveLength(1);
	});
});

describe('finishing with items left uncounted (SB-04)', () => {
	it('needs the reason on a year-end count, and keeps the pop-up open on a refusal', async () => {
		const { page, gateway, notifier, press, settle } = await open(count());
		await press(page, 'count_finish');
		expect(words(popup(), '#reason_popup_title')).toBe('Finish with 1 item not counted?');
		expect(words(popup(), '.alert-warning')).toBe(
			'1 item is not counted. Finished like this, its stock stays as the books have it.',
		);
		expect(words(popup(), '.modal-body')).toContain('A year-end count needs a reason.');
		const go = () => inPopup('.modal-footer .btn-theme') as HTMLButtonElement;
		expect(go().disabled).toBe(true);
		type('textarea', 'Top shelf sealed');
		await settle();
		gateway.finishCount.mockReturnValueOnce(throwError(() => new Error('down')));
		go().click();
		await settle();
		expect([popup() !== null, notifier.showSuccess.mock.calls.length]).toEqual([true, 0]);
		go().click();
		await settle();
		expect(gateway.finishCount).toHaveBeenLastCalledWith('cnt_1', { reason: 'Top shelf sealed' });
		expect([popup(), notifier.showSuccess.mock.calls.length]).toEqual([null, 1]);
	});

	it('may be left empty on any other count, in Bengali too', async () => {
		const lines = [line('TANT-1'), line('SILK-2', { counted: null }), line('LINEN-3', { counted: null })];
		const { page, gateway, press, settle } = await open(count({ nearYearEnd: null, lines }), { lang: 'bn' });
		await press(page, 'count_finish');
		expect(words(popup(), '#reason_popup_title')).toBe('2টি আইটেম না গুনেই শেষ করবেন?');
		expect(words(popup(), '.modal-body')).toContain('চাইলে খালি রাখতে পারেন।');
		expect(popup()?.querySelector('.required-dot')).toBeNull();
		inPopup('.modal-footer .btn-theme').click();
		await settle();
		expect(gateway.finishCount).toHaveBeenCalledExactlyOnceWith('cnt_1', {});
	});

	it('goes on counting when the question is closed', async () => {
		const { c, gateway, notifier, settle } = await open(count());
		const finishing = c.finish();
		await settle();
		expect(words(popup(), '#reason_popup_title')).toBe('Finish with 1 item not counted?');
		TestBed.inject(NgbModal).dismissAll();
		await finishing;
		expect([gateway.finishCount.mock.calls.length, notifier.showSuccess.mock.calls.length]).toEqual([0, 0]);
	});

	it('asks nothing when every line is counted', async () => {
		const { page, gateway, press } = await open(count({ lines: [line('TANT-1')], totals: totals(1, 1, 0) }));
		await press(page, 'count_finish');
		expect(popup()).toBeNull();
		expect(gateway.finishCount).toHaveBeenCalledExactlyOnceWith('cnt_1');
	});
});

describe('what the review says (SB-30, SB-04, SB-05)', () => {
	it('calls a match only what was counted, and says what was not', async () => {
		const whole = await open(review());
		expect(words(whole.page, '#count_review_line')).toMatch(/2 match.*1 differ/);
		const part = await open(review({ totals: totals(10, 6, 2), uncountedReason: null }));
		expect(words(part.page, '#count_review_line')).toBe('6 of 10 SKUs counted · 4 not counted. 4 match. 2 differ.');
		expect(part.page.querySelector('#count_uncounted_note')).toBeNull();
	});

	it('shows why items were left uncounted, with who said so; an older count has only the reason', async () => {
		const uncountedGiven = { by: 'adm_2', byName: 'Raju', at: '2026-04-19T07:30:00.000Z', lines: 4 };
		const over = { totals: totals(10, 6, 2), uncountedReason: 'Top shelf sealed' };
		const named = await open(review({ ...over, uncountedGiven }));
		expect(words(named.page, '#count_uncounted_note')).toMatch(
			/^Finished with 4 items not counted: “Top shelf sealed” · Raju · 19 Apr 2026/,
		);
		const older = await open(review({ ...over, totals: totals(10, 9, 2) }));
		expect(words(older.page, '#count_uncounted_note')).toBe('Finished with 1 item not counted: “Top shelf sealed”');
	});

	it('says after posting which year the differences went to', async () => {
		const went = {
			year: '2025-26',
			yearEnd: '2026-03-31',
			newYear: '2026-27',
			differencesTo: 'closing_year' as const,
			reason: '',
			by: 'adm_1',
			byName: 'Mita',
			at: '2026-04-20T07:30:00.000Z',
			mayPostLocked: false,
		};
		const said = async (over: object, status: StockCount['status'] = 'posted') =>
			words((await open(review({ status, yearEnd: { ...went, ...over } }))).page, '#count_year_note');
		expect(await said({})).toMatch(
			/^Differences booked to 2025-26 as at 31 Mar 2026 \(year-end adjustment\) · Mita · 20 Apr 2026/,
		);
		expect(await said({ differencesTo: 'new_year', reason: 'March return filed' })).toMatch(
			/^Differences booked to 2026-27 “March return filed” · Mita · /,
		);
		// Posted before the new year's name and the person's were kept.
		expect(await said({ differencesTo: 'new_year', newYear: '', byName: '' })).toMatch(
			/^Differences booked to the new year · 20 Apr 2026/,
		);
		expect(await said({}, 'review')).toBeNull();
	});
});

describe('which year the differences go to (SB-05)', () => {
	it('offers the closing year within the distance, and the new year with a reason', async () => {
		const { page, gateway, notifier, press, settle } = await open(review());
		await press(page, 'count_post');
		expect(words(popup(), '#count_year_title')).toBe('Approve and post the count?');
		expect(words(popup(), '.modal-body p')).toBe(
			'Counted on 19 Apr 2026, 19 days after the year ended on 31 Mar 2026. Where do its differences go?',
		);
		expect(words(popup(), 'label[for="count_year_closing_year"]')).toMatch(
			/^Book them to 2025-26 as at 31 Mar 2026 .*adjustment\.$/,
		);
		expect(words(popup(), 'label[for="count_year_new_year"]')).toMatch(/^Book them to 2026-27 .*Needs a reason\.$/);
		const go = () => inPopup('#count_year_confirm') as HTMLButtonElement;
		expect([go().disabled, popup()?.querySelector('#count_year_reason')]).toEqual([false, null]);

		inPopup('#count_year_new_year').dispatchEvent(new Event('change'));
		await settle();
		expect(go().disabled).toBe(true);
		type('#count_year_reason', 'March return filed');
		await settle();
		gateway.postCount.mockReturnValueOnce(throwError(() => new Error('down')));
		go().click();
		await settle();
		expect(words(popup(), '[role="alert"]')).not.toBeNull();
		go().click();
		await settle();
		expect(gateway.postCount).toHaveBeenLastCalledWith('cnt_1', {
			differencesTo: 'new_year',
			yearEndReason: 'March return filed',
		});
		expect([popup(), notifier.showSuccess.mock.calls.length]).toEqual([null, 1]);
	});

	it('beyond the distance offers the new year, and sends it for approval for who may not approve', async () => {
		const near = { ...NEAR, days: 76, within: false, reasonForUncounted: false };
		const { page, gateway, press, settle } = await open(review({ nearYearEnd: near }), {
			lang: 'bn',
			permissions: ['stock_count.post'],
		});
		await press(page, 'count_post');
		expect(words(popup(), '#count_year_title')).toBe('গণনা অনুমোদনের জন্য পাঠাবেন?');
		expect((inPopup('#count_year_new_year') as HTMLInputElement).checked).toBe(true);
		inPopup('#count_year_confirm').click();
		await settle();
		expect(gateway.postCount).toHaveBeenCalledExactlyOnceWith('cnt_1', { differencesTo: 'new_year' });
	});

	it('posts nothing before it knows the count, or without the reason it needs', async () => {
		const act = vi.fn();
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [{ provide: NgbActiveModal, useValue: { close: vi.fn() } }],
		});
		const asked = TestBed.runInInjectionContext(() => new CountYearPopup());
		await asked.confirm();
		asked.start({ near: NEAR, countedOn: '2026-04-19T06:00:00.000Z', approves: true, act });
		asked.to.set('new_year');
		await asked.confirm();
		expect(act).not.toHaveBeenCalled();
	});

	it('posts nothing when it is closed', async () => {
		const { page, gateway, press, settle } = await open(review());
		await press(page, 'count_post');
		inPopup('.modal-footer .btn-outline').click();
		await settle();
		expect([popup(), gateway.postCount.mock.calls.length]).toEqual([null, 0]);
	});

	it('is not asked before a year end, near none, without a difference, or once it waits for approval', async () => {
		const never = [
			review({ nearYearEnd: { ...NEAR, days: 0 } }),
			review({ nearYearEnd: null }),
			review({ totals: totals(3, 3, 0) }),
			review({ status: 'awaiting_approval' }),
		];
		for (const saved of never) {
			const { page, gateway, press } = await open(saved);
			await press(page, 'count_post');
			expect(popup()).toBeNull();
			expect(gateway.postCount).toHaveBeenCalledExactlyOnceWith('cnt_1', {});
		}
	});

	it('asks for the reason a year-end count was finished without, then for the year, and sends both', async () => {
		const { page, gateway, press, settle } = await open(review({ totals: totals(3, 2, 1) }));
		await press(page, 'count_post');
		expect(words(popup(), '#reason_popup_title')).toBe('Finish with 1 item not counted?');
		TestBed.inject(NgbModal).dismissAll();
		await settle();
		expect([popup(), gateway.postCount.mock.calls.length]).toEqual([null, 0]);

		await press(page, 'count_post');
		type('textarea', 'Top shelf sealed');
		await settle();
		inPopup('.modal-footer .btn-theme').click();
		await settle();
		inPopup('#count_year_confirm').click();
		await settle();
		expect(gateway.postCount).toHaveBeenCalledExactlyOnceWith('cnt_1', {
			reason: 'Top shelf sealed',
			differencesTo: 'closing_year',
		});
	});
});
