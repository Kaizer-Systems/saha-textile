import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal, NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { NgxEditorModule } from 'ngx-editor';
import { of } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, pickRange, rangeSaid, saidBy } from '@core/date-rules/day-limits.testing';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { MediaGateway } from '@core/media/media.gateway';
import { namesKnown } from '@core/picks/pick-names.testing';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { ShopEventService } from '@data-access/services/shop-event.service';
import { PluralPipe } from '@shared/pipes/language.pipes';
import { DateBox } from '@shared/ui/date-box/date-box';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { FormEvent } from './form-event/form-event';
import en from '../../../../public/assets/i18n/en.json';

import type { ShopEvent } from '@saha-textile/contracts';

/** When a sale starts and ends (date rules, Part 9): both in one box, from now on; a launch only starts. */

vi.mock('@data-access/queries/category.queries', () => ({ injectCategoriesQuery: () => ({ data: () => undefined }) }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => [] }),
}));

const TODAY = '2026-12-26';
const sale = (over: Partial<ShopEvent> = {}) =>
	({
		id: 'evt_1',
		type: 'sale',
		name: 'Puja sale',
		status: 'scheduled',
		title: { en: 'Puja', bn: 'পুজো' },
		message: { en: '', bn: '' },
		startsAt: '2026-12-29T04:30:00.000Z',
		endsAt: '2027-01-10T18:29:00.000Z',
		linkHref: null,
		showCountdown: true,
		showPopup: false,
		popupImageSide: 'right',
		popupAssetIds: [],
		imageVersions: {},
		nowLiveDays: 3,
		launch: { categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] },
		sale: { categories: [], tags: [], products: [], includeSets: false },
		revision: 4,
		...over,
	}) as unknown as ShopEvent;

async function open(event: ShopEvent) {
	const events = {
		get: () => of(event),
		review: () => of({ problems: [], items: [], prices: [], recipients: 0 }),
		save: vi.fn((_id: string, _body: object) => of(event)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayLimits(TODAY, { first: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' }, last: null }).provider,
			{ provide: ActivatedRoute, useValue: { params: of({ id: 'evt_1' }) } },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: ShopEventService, useValue: events },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: MediaGateway, useValue: { get: (id: string) => of({ id }) } },
			{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn'] } },
		],
	});
	TestBed.overrideComponent(FormEvent, {
		set: {
			imports: [
				TranslocoTestingModule,
				ReactiveFormsModule,
				NgbNavModule,
				DateBox,
				FormFields,
				NgxEditorModule,
				PluralPipe,
				RangeBox,
			],
			schemas: [NO_ERRORS_SCHEMA],
			providers: [namesKnown()],
		},
	});
	const fixture = TestBed.createComponent(FormEvent);
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const at = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`#${id}`) as HTMLElement;
	const pick = async (from: string, to = '') => {
		pickRange(at('event_days'), from, to);
		await shown();
	};
	const openTab = async (name: string) => {
		(fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[ngbNavItem="${name}"] a`)?.click();
		await shown();
	};
	return { form: fixture.componentInstance, events, at, pick, shown, openTab };
}

it('a sale has its start and its end in one box, and sends them as they were saved', async () => {
	const { form, events, at } = await open(sale());
	expect(rangeSaid(at('event_days'))).toEqual({
		days: '29 Dec 2026 – 10 Jan 2027',
		times: ['10:00', '23:59'],
		why: undefined,
	});
	expect(at('starts_at')).toBeNull();
	expect(at('event_days').closest('app-form-fields')?.textContent?.replace(/\s+/g, ' ')).toMatch(
		/29 Dec 2026.+ – .*10 Jan 2027/,
	);
	form.submit();
	expect(events.save.mock.lastCall?.[1]).toMatchObject({
		startsAt: '2026-12-29T04:30:00.000Z',
		endsAt: '2027-01-10T18:29:00.000Z',
	});
});

it('a published sale isn’t sent with days that can’t be used, and shows the tab of its box', async () => {
	const { form, events, at, pick } = await open(sale());
	await pick('2026-12-24T10:00', '2027-01-10T23:59');
	expect(form.form.dirty).toBe(true);
	expect(rangeSaid(at('event_days')).why).toContain('Start 24 Dec 2026, 10:00 am has already passed.');
	form.submit();
	expect(events.save).not.toHaveBeenCalled();
	expect(form.active).toBe('general');
	await pick('2026-12-30T10:00', '2027-01-12T21:00');
	form.submit();
	expect(events.save.mock.lastCall?.[1]).toMatchObject({
		startsAt: '2026-12-30T04:30:00.000Z',
		endsAt: '2027-01-12T15:30:00.000Z',
	});
});

it('a draft holds any days', async () => {
	const { form, events, at } = await open(sale({ status: 'draft', startsAt: '2026-12-01T04:30:00.000Z' }));
	expect(rangeSaid(at('event_days')).why).toContain('Start 1 Dec 2026, 10:00 am has already passed.');
	form.submit();
	expect(events.save).toHaveBeenCalledTimes(1);
});

it('a sale that is running keeps its start: only its end moves', async () => {
	const { form, events, at, pick } = await open(sale({ status: 'live', startsAt: '2026-12-20T04:30:00.000Z' }));
	expect(rangeSaid(at('event_days'))).toEqual({
		days: '20 Dec 2026 – 10 Jan 2027',
		times: ['10:00', '23:59'],
		why: undefined,
	});
	expect(at('event_days_clear')).toBeNull();
	const shut = (id: string) => at(id).querySelector('[aria-haspopup="listbox"]')?.getAttribute('aria-disabled');
	expect([shut('event_days_from_time'), shut('event_days_to_time')]).toEqual(['true', null]);
	await pick('2026-12-20T10:00', '2027-01-05T23:59');
	form.submit();
	expect(events.save.mock.lastCall?.[1]).toMatchObject({ endsAt: '2027-01-05T18:29:00.000Z' });
});

it('a sale that is over opens nothing, and a launch has its start alone', async () => {
	const over = await open(sale({ status: 'ended', startsAt: '2026-12-01T04:30:00.000Z' } as Partial<ShopEvent>));
	expect(over.at('event_days').getAttribute('aria-disabled')).toBe('true');

	const launch = await open(sale({ type: 'launch', endsAt: null }));
	expect(launch.at('event_days')).toBeNull();
	expect(saidBy(launch.at('starts_at'))).toEqual({ day: 'Tue, 29 Dec 2026 · 10:00 am', why: undefined });
	pickDay(launch.at('starts_at'), '2026-12-24T10:00');
	await launch.shown();
	launch.form.submit();
	expect(launch.events.save).not.toHaveBeenCalled();
});

it('the message can be typed on an event still to come; one that is over closes it, and its toolbar', async () => {
	const closed = async (status: string) => {
		const { at, openTab } = await open(sale({ status } as Partial<ShopEvent>));
		await openTab('message');
		return {
			text: at('message').querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'false',
			toolbar: at('message').querySelector('[role="toolbar"]')?.getAttribute('aria-disabled') === 'true',
		};
	};
	expect(await closed('scheduled')).toEqual({ text: false, toolbar: false });
	expect(await closed('ended')).toEqual({ text: true, toolbar: true });
});
