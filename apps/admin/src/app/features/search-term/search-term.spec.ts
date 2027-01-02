import { HttpErrorResponse } from '@angular/common/http';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refused as refusedWith } from '@core/accounts/cash-short.testing';
import { YouTubeGateway } from '@core/media/content-blocks.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { SearchTermService } from '@data-access/services/search-term.service';

import { StorefrontSetting } from '../storefront-setting/storefront-setting';
import { FormSearchTerm, splitSpellings } from './form-search-term/form-search-term';
import { SearchTermList, toRow } from './search-term';

const client = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
const list = signal<unknown>(undefined);
const detail = signal<unknown>(undefined);
const settings = signal<unknown>(undefined);
const categories = signal<unknown>({ data: [{ id: 'cat_1', name: 'Sarees' }] });

vi.mock('@data-access/queries/search-term.queries', () => ({
	injectSearchTermsQuery: (params: () => unknown) => (params(), { data: list }),
	injectSearchTermQuery: (id: () => unknown) => (id(), { data: detail }),
	injectStorefrontSettingsQuery: () => ({ data: settings, error: () => null }),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (params(), { data: categories }),
}));

/** Storefront settings as the API answers them, by tab. */
const shopSettings = (over: Record<string, unknown> = {}) => ({
	search: { showFirstCategoryIds: ['cat_1'] },
	youtube: { channelHandle: '@SahaTextile', displayCount: 8, railPlacements: ['product', 'home'] },
	share: { onProductPages: true, xHandle: 'SahaTextile', hashtags: true, apps: ['x', 'whatsapp', 'instagram'] },
	updatedAt: '2026-12-31T10:00:00.000Z',
	...over,
});
const LATER = '2027-01-02T10:00:00.000Z';

const youtube = {
	status: vi.fn(() =>
		of({ fetchedAt: '2026-11-10T18:30:00.000Z', lastAttemptAt: null, lastError: null, videos: 24, shorts: 12 }),
	),
	refresh: vi.fn(() => of(undefined)),
};

const translate = (key: string, params?: Record<string, unknown>) =>
	params ? `${key} ${JSON.stringify(params)}` : key;

function render<T>(type: Type<T>, service: Partial<Record<keyof SearchTermService, unknown>>) {
	const router = { navigateByUrl: vi.fn() };
	const toasts = { showError: vi.fn(), showSuccess: vi.fn(), showWarning: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { queryParamMap: new BehaviorSubject(convertToParamMap({})) } },
			{ provide: SearchTermService, useValue: service },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: toasts },
			{ provide: TranslocoService, useValue: { translate } },
			{ provide: YouTubeGateway, useValue: youtube },
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	TestBed.tick();
	return { page: fixture.componentInstance, fixture, router, toasts };
}

const term = {
	id: 'sterm_1',
	name: { en: 'Puja', bn: 'পুজো' },
	spellings: { en: ['pujo', 'pooja'], bn: ['পূজা'] },
	categoryIds: ['cat_1'],
	productIds: ['prd_1'],
	status: 'live' as const,
	revision: 3,
	updatedAt: '2026-11-08T10:00:00.000Z',
};

afterEach(() => {
	list.set(undefined);
	detail.set(undefined);
	settings.set(undefined);
	client.invalidateQueries.mockClear();
});

describe('Search words list', () => {
	it('draws a word with its other names, spellings and counts', () => {
		expect(toRow(term, translate)).toEqual({
			id: 'sterm_1',
			name: 'Puja · পুজো',
			spellings: 'pujo, pooja, পূজা',
			finds: 'search_word_finds {"categories":1,"products":1}',
			status: '1',
			updated_at: '2026-11-08T10:00:00.000Z',
		});
		expect(toRow({ ...term, name: { bn: 'পুজো' }, status: 'draft' }, translate)).toMatchObject({
			name: 'পুজো',
			status: '0',
		});
	});

	it('fills the table, opens a word and deletes', () => {
		const service = { remove: vi.fn(() => of(undefined)) };
		const { page, router, toasts } = render(SearchTermList, service);
		list.set({ items: [term], total: 1 });
		TestBed.tick();
		expect(page.tableConfig()).toMatchObject({ total: 1, data: [{ id: 'sterm_1' }] });
		page.onTableChange({ page: 2 });
		page.onActionClicked({ actionToPerform: 'edit', data: { id: 'sterm_1' } } as never);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/search-term/edit/sterm_1');
		page.onActionClicked({ actionToPerform: 'delete', data: { id: 'sterm_1' } } as never);
		expect(toasts.showSuccess).toHaveBeenCalledWith('search_word_deleted');
		page.onActionClicked({ actionToPerform: 'deleteAll', data: ['sterm_1', 'sterm_2'] } as never);
		expect(service.remove).toHaveBeenCalledTimes(3);
		service.remove.mockReturnValueOnce(throwError(() => new Error('no')));
		page.delete({ id: 'x' } as never);
		expect(toasts.showError).toHaveBeenCalledWith('search_word_rejected');
		// A reason with words of its own is said by the notice of the failed call, not here a second time.
		toasts.showError.mockClear();
		service.remove.mockReturnValueOnce(throwError(() => refusedWith('search_word_not_found')));
		page.delete({ id: 'x' } as never);
		expect(toasts.showError).not.toHaveBeenCalled();
	});

	it('goes live in bulk, naming what each refused word lacks', () => {
		const service = {
			setStatus: vi.fn(() =>
				of({ updated: ['sterm_1'], refused: [{ id: 'sterm_2', gaps: [{ field: 'name', locale: 'bn' }] }] }),
			),
		};
		const { page, toasts } = render(SearchTermList, service);
		list.set({ items: [term, { ...term, id: 'sterm_2', name: { en: 'Bare' } }], total: 2 });
		TestBed.tick();
		page.onActionClicked({ actionToPerform: 'bulk_go_live', data: ['sterm_1', 'sterm_2'] } as never);
		expect(service.setStatus).toHaveBeenCalledWith(['sterm_1', 'sterm_2'], 'live');
		expect(toasts.showSuccess).toHaveBeenCalledWith('search_word_bulk_live {"count":1}');
		expect(toasts.showError).toHaveBeenCalledWith('Bare: বাংলা: search_word_gap_name');
		page.onActionClicked({ actionToPerform: 'bulk_take_down', data: ['sterm_1'] } as never);
		expect(service.setStatus).toHaveBeenLastCalledWith(['sterm_1'], 'draft');
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'sterm_1', status: 1 } } as never);
		expect(service.setStatus).toHaveBeenLastCalledWith(['sterm_1'], 'live');
		service.setStatus.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		page.onActionClicked({ actionToPerform: 'status', data: { id: 'sterm_1', status: 0 } } as never);
		expect(toasts.showError).toHaveBeenCalledWith('search_word_rejected');
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['search-terms'] });
	});
});

describe('Search word form', () => {
	it('splits spellings on commas', () => {
		expect(splitSpellings(' pujo, , pooja ,durga puja ')).toEqual(['pujo', 'pooja', 'durga puja']);
		expect(splitSpellings(undefined)).toEqual([]);
	});

	it('loads a word in every language and saves one shared set of tags', () => {
		const service = { save: vi.fn(() => of({ id: 'sterm_1', shared: [] })) };
		const { page, fixture, router, toasts } = render(FormSearchTerm, service);
		fixture.componentRef.setInput('id', 'sterm_1');
		// Until the word is read nothing is saved over it.
		expect(page.opened.waiting()).toBe(true);
		page.submit();
		expect(service.save).not.toHaveBeenCalled();
		detail.set({ term, products: [{ id: 'prd_1', name: 'Laal Paar', image: null }] });
		TestBed.tick();
		expect(page.opened.waiting()).toBe(false);
		expect(page.form.value).toMatchObject({
			name: 'Puja',
			spellings: 'pujo, pooja',
			products: ['prd_1'],
			status: true,
		});
		expect(page.selectedCategories()).toEqual(['cat_1']);
		page.form.patchValue({ name: 'Puja festival' });
		detail.set({ term: { ...term }, products: [] });
		TestBed.tick();
		expect(page.form.value.name).toBe('Puja festival');
		page.form.patchValue({ name: 'Puja' });
		page.switchLanguage('bn');
		expect(page.form.value.name).toBe('পুজো');
		page.selectCategories(['cat_1', 'cat_2']);
		page.submit();
		expect(service.save).toHaveBeenCalledWith('sterm_1', {
			name: { en: 'Puja', bn: 'পুজো' },
			spellings: { en: ['pujo', 'pooja'], bn: ['পূজা'] },
			categoryIds: ['cat_1', 'cat_2'],
			productIds: ['prd_1'],
			status: 'live',
			revision: term.revision,
		});
		expect(toasts.showSuccess).toHaveBeenCalledWith('saved');
		expect(router.navigateByUrl).toHaveBeenCalledWith('/search-term');
	});

	it('needs an English name, and opens the language a refusal names', () => {
		const refusal = new HttpErrorResponse({
			status: 400,
			error: { error: { issues: [{ path: ['name', 'bn'], code: 'go_live_blocked' }] } },
		});
		const service = { save: vi.fn(() => throwError(() => refusal)) };
		const { page, toasts } = render(FormSearchTerm, service);
		page.submit();
		expect(service.save).not.toHaveBeenCalled();
		page.form.patchValue({ name: 'Puja' });
		page.submit();
		expect(toasts.showError).toHaveBeenCalled();
		expect(page.fields.locale()).toBe('bn');
		service.save.mockReturnValueOnce(throwError(() => new Error('offline')));
		page.switchLanguage('en');
		page.submit();
		expect(toasts.showError).toHaveBeenLastCalledWith('search_word_rejected');
		toasts.showError.mockClear();
		service.save.mockReturnValueOnce(throwError(() => refusedWith('picked_category_not_found')));
		page.submit();
		expect(toasts.showError).not.toHaveBeenCalled();
		page.openLanguageGap({ key: 'name', locale: 'bn' });
		expect(page.fields.locale()).toBe('bn');
	});
});

describe('Storefront settings', () => {
	const open = () => {
		const saveStorefrontSettings = vi.fn(() => of(shopSettings({ updatedAt: LATER })) as unknown);
		const { page, toasts } = render(StorefrontSetting, { saveStorefrontSettings });
		settings.set(shopSettings());
		TestBed.tick();
		return { page, toasts, save: saveStorefrontSettings };
	};
	/** The API's refusal of a field, and the code it gives where it has one. */
	const refusal = (path: string, code?: string) =>
		new HttpErrorResponse({ status: 400, error: { error: { message: 'no', issues: [{ path, code }] } } });

	it('fills every tab from one reading, and saves them in one', () => {
		const { page, toasts, save } = open();
		expect([page.showFirst(), page.saved()]).toEqual([['cat_1'], ['cat_1']]);
		expect(page.categories()).toEqual([{ id: 'cat_1', name: 'Sarees' }]);
		expect([page.channelHandle(), page.displayCount(), page.onHome()]).toEqual(['@SahaTextile', 8, true]);
		expect(page.status()?.videos).toBe(24);
		expect([page.shareOnProducts(), page.xHandle(), page.hashtags()]).toEqual([true, 'SahaTextile', true]);
		// In the share menu's own order.
		expect(page.listedApps()).toEqual(['whatsapp', 'instagram', 'x']);

		page.selectShowFirst(['cat_1', 'cat_2']);
		page.channelHandle.set(' @Other ');
		page.displayCount.set(40);
		page.onHome.set(false);
		page.toggleApp('facebook', true);
		page.toggleApp('instagram', false);
		page.xHandle.set(' @Another ');
		page.hashtags.set(false);
		page.submit();
		expect(save).toHaveBeenCalledExactlyOnceWith({
			search: { showFirstCategoryIds: ['cat_1', 'cat_2'] },
			youtube: { channelHandle: '@Other', displayCount: 24, railPlacements: ['product'] },
			share: { onProductPages: true, xHandle: '@Another', hashtags: false, apps: ['whatsapp', 'facebook', 'x'] },
			expectedUpdatedAt: '2026-12-31T10:00:00.000Z',
		});
		expect(toasts.showSuccess).toHaveBeenCalledExactlyOnceWith('storefront_settings_saved');
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['storefront-settings'] });

		// The next save names the copy this one made.
		page.onHome.set(true);
		page.displayCount.set(0);
		page.submit();
		expect(save).toHaveBeenLastCalledWith(
			expect.objectContaining({
				youtube: { channelHandle: '@Other', displayCount: 1, railPlacements: ['home', 'product'] },
				expectedUpdatedAt: LATER,
			}),
		);
	});

	it('sends nothing before the page is read, nor a second time while it saves', () => {
		const answer = new Subject<unknown>();
		const saveStorefrontSettings = vi.fn(() => answer);
		const { page } = render(StorefrontSetting, { saveStorefrontSettings });
		expect(page.opened.waiting()).toBe(true);
		page.submit();
		expect(saveStorefrontSettings).not.toHaveBeenCalled();
		settings.set(shopSettings());
		TestBed.tick();
		page.submit();
		page.submit();
		expect([page.saving(), saveStorefrontSettings.mock.calls.length]).toEqual([true, 1]);
		answer.next(shopSettings({ updatedAt: LATER }));
		expect(page.saving()).toBe(false);
	});

	it('keeps what was typed when somebody else saved first, and never names their copy', () => {
		const { page, toasts, save } = open();
		page.xHandle.set('Typed');
		// The page is read again while it is open: somebody else took the hashtags off.
		settings.set(shopSettings({ share: { ...shopSettings().share, hashtags: false }, updatedAt: LATER }));
		TestBed.tick();
		expect([page.xHandle(), page.hashtags()]).toEqual(['Typed', true]);
		const older = { path: ['expectedUpdatedAt'], code: 'stale_revision', message: 'Someone else saved this first' };
		save.mockReturnValueOnce(
			throwError(() => new HttpErrorResponse({ status: 409, error: { error: { issues: [older] } } })),
		);
		page.submit();
		expect(save).toHaveBeenLastCalledWith(
			expect.objectContaining({ expectedUpdatedAt: '2026-12-31T10:00:00.000Z' }),
		);
		// The one notice for a failed call has said "Someone else saved this first": nothing is said twice.
		expect([toasts.showError, toasts.showSuccess].map((said) => said.mock.calls)).toEqual([[], []]);
		expect([page.saving(), page.xHandle()]).toEqual([false, 'Typed']);
	});

	it.each([
		['youtube.channelHandle', 'youtube_settings_rejected'],
		['share.xHandle', 'share_settings_rejected'],
		['search.showFirstCategoryIds', 'storefront_settings_rejected'],
	])('says which tab was refused: %s', (path, said) => {
		const { page, toasts, save } = open();
		save.mockReturnValueOnce(throwError(() => refusal(path)));
		page.submit();
		expect(toasts.showError).toHaveBeenCalledExactlyOnceWith(said);
		save.mockReturnValueOnce(throwError(() => new Error('no')));
		page.submit();
		expect(toasts.showError).toHaveBeenLastCalledWith('storefront_settings_rejected');
		expect(toasts.showSuccess).not.toHaveBeenCalled();
	});

	it('refreshes now, then reads the status again; and says when it could not start', () => {
		vi.useFakeTimers();
		const { page, toasts } = render(StorefrontSetting, {});
		youtube.status.mockClear();
		page.refreshNow();
		expect(page.refreshing()).toBe(true);
		expect(toasts.showSuccess).toHaveBeenCalledWith('youtube_refresh_started');
		vi.advanceTimersByTime(15_000);
		expect(page.refreshing()).toBe(false);
		expect(youtube.status).toHaveBeenCalledOnce();
		youtube.refresh.mockReturnValueOnce(throwError(() => new Error('no')) as never);
		page.refreshNow();
		expect(page.refreshing()).toBe(false);
		expect(toasts.showError).toHaveBeenCalledWith('youtube_refresh_failed');
		vi.useRealTimers();
	});
});
