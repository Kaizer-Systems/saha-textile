import { readFileSync } from 'node:fs';

import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { GeoGateway } from '@core/geo/geo.gateway';
import { OfferSmsHoursGateway } from '@core/offer-sms-hours/offer-sms-hours.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { HoursPopup } from './hours-popup';
import { OfferSmsHoursSettings } from './offer-sms-hours';

import type { OfferSmsHoursPage, OfferSmsHoursRow, OfferSmsWhen, SmsSendingWindow } from '@saha-textile/contracts';

const file = (lang: string) => JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as never;
const langs = { en: file('en'), bn: file('bn') };

const WEEK = [1, 2, 3, 4, 5, 6, 7];
const all = (startMinute: number, endMinute: number, days = WEEK): SmsSendingWindow[] => [
	{ days, startMinute, endMinute },
];
const NINE_TO_NINE = all(540, 1260);

const row = (
	rule: Partial<OfferSmsHoursRow['rule']> & { key: string },
	more: Partial<OfferSmsHoursRow> = {},
): OfferSmsHoursRow => ({
	rule: {
		country: 'CO',
		from: '2026-12-24',
		to: null,
		windows: NINE_TO_NINE,
		allowed: NINE_TO_NINE,
		noPublicHolidays: false,
		uncertain: false,
		note: '',
		source: 'The whole source text',
		basis: 'law',
		ruleSince: null,
		sourceTitle: 'A source',
		sourceDate: null,
		sourceLink: 'https://example.test/rule',
		season: null,
		locked: false,
		dailyLimit: null,
		...rule,
	},
	sending: NINE_TO_NINE,
	state: 'in_force',
	canChange: true,
	acrossZones: null,
	zone: null,
	addedAt: '2026-12-24T03:00:00.000Z',
	addedByName: null,
	...more,
});

const page: OfferSmsHoursPage = {
	today: '2026-12-24',
	rows: [
		row({ key: 'VN-1', country: 'VN', dailyLimit: 3, sourceDate: '2020-08-14' }),
		row(
			{ key: 'US-1', country: 'US', noPublicHolidays: true, sourceDate: '2026-10-15' },
			{
				sending: all(540, 1140, [1, 2, 3, 4, 5, 6]),
				acrossZones: {
					from: '2026-12-24T19:00:00.000Z',
					to: '2026-12-25T00:00:00.000Z',
					zones: ['America/New_York', 'America/Adak'],
				},
			},
		),
		row(
			{ key: 'LK-2', country: 'LK', from: '2026-12-25', uncertain: true, note: 'The owner’s choice.' },
			{ state: 'later', sending: all(540, 1140), addedByName: 'Asha' },
		),
		row({ key: 'LK-1', country: 'LK', to: '2026-12-24' }, { sending: all(540, 1200) }),
		row(
			{ key: 'SA-R', country: 'SA', season: 'Ramadan', from: '2027-02-07', to: '2027-03-09' },
			{ state: 'later', sending: all(720, 1200) },
		),
		row({ key: 'CO-0', to: '2026-12-01', from: '2026-01-01' }, { state: 'ended' }),
		row(
			{ key: 'default-1', country: null, allowed: null, basis: 'owner', sourceTitle: null, sourceLink: null },
			{},
		),
		row(
			{ key: 'IN-1', country: 'IN', locked: true, basis: null, sourceTitle: null, sourceLink: null },
			{ canChange: false, zone: { name: 'Asia/Calcutta', offsetMinutes: 330 } },
		),
		row({ key: 'IN-2', country: 'IN', locked: true, from: '2026-12-25' }, { state: 'later', zone: null }),
	],
	holidays: [
		{ country: 'US', years: [{ year: 2027, dates: 15, expected: 0 }], missingYear: null },
		{ country: 'JO', years: [], missingYear: 2027 },
		{ country: 'EG', years: [], missingYear: 2027 },
		{ country: 'QA', years: [], missingYear: 2026 },
	],
};

const when = (more: Partial<OfferSmsWhen> = {}): OfferSmsWhen => ({
	country: 'US',
	day: '2026-12-24',
	ownHours: true,
	sending: all(540, 1140, [1, 2, 3, 4, 5, 6]),
	noPublicHolidays: true,
	dailyLimit: null,
	zones: {
		groups: [
			{ zones: ['America/New_York'], offsetMinutes: -300 },
			{ zones: ['America/Adak', 'Pacific/Honolulu'], offsetMinutes: -600 },
		],
		daylightSaving: true,
		setByHand: false,
	},
	stretches: [{ from: '2026-12-24T19:00:00.000Z', to: '2026-12-25T00:00:00.000Z' }],
	closed: null,
	nextClosed: { date: '2026-12-25', reason: 'holiday', holiday: { name: 'Christmas Day', expected: false } },
	nextOpening: null,
	holidays: { country: 'US', years: [{ year: 2027, dates: 15, expected: 0 }], missingYear: null },
	...more,
});
const KOSOVO = when({
	country: 'XK',
	ownHours: false,
	sending: NINE_TO_NINE,
	noPublicHolidays: false,
	zones: { groups: [{ zones: ['Europe/Belgrade'], offsetMinutes: 60 }], daylightSaving: true, setByHand: true },
	stretches: [{ from: '2026-12-24T08:00:00.000Z', to: '2026-12-24T20:00:00.000Z' }],
	nextClosed: null,
	holidays: null,
});

const country = (code: string) => ({ code, name: code });
/** San Marino is on Settings › Countries we don't offer. */
const COUNTRIES = {
	version: 'v1',
	countries: ['US', 'XK', 'IN'].map(country),
	notOffered: [country('SM')],
};

interface Options {
	page?: OfferSmsHoursPage | null;
	when?: (country: string, day: string) => OfferSmsWhen;
	permissions?: string[];
	setZone?: unknown;
	lang?: string;
}

const setup = async (options: Options = {}) => {
	const gateway = {
		page: vi.fn(() => (options.page === null ? throwError(() => new Error('down')) : of(options.page ?? page))),
		when: vi.fn((country: string, day: string) => of(options.when?.(country, day) ?? when())),
		setZone: vi.fn(() => (options.setZone ? throwError(() => options.setZone) : of(KOSOVO.zones))),
	};
	const popup = { start: vi.fn() };
	const modal = { open: vi.fn(() => ({ componentInstance: popup })) };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const lang = options.lang ?? 'en';
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OfferSmsHoursSettings,
			TranslocoTestingModule.forRoot({
				langs,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang, reRenderOnLangChange: true },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			dayLimits('2026-12-24', { last: null }).provider,
			{ provide: OfferSmsHoursGateway, useValue: gateway },
			{
				provide: GeoGateway,
				useValue: { countries: () => of(COUNTRIES) },
			},
			{ provide: NgbModal, useValue: modal },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['setting.index', 'setting.edit']) },
			},
		],
	});
	const fixture = TestBed.createComponent(OfferSmsHoursSettings);
	const settle = async () => {
		for (let turn = 0; turn < 4; turn += 1) {
			fixture.detectChanges();
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const text = (selector: string) => (el.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
	return { view: fixture.componentInstance, fixture, settle, el, text, gateway, modal, popup, notifier };
};

describe('Settings › Offer SMS hours', () => {
	it('lists India, the default, then every country by name; its own rows by date, ended ones hidden', async () => {
		const { el, text, view, fixture } = await setup();
		const keys = () => [...el.querySelectorAll('tr[data-row]')].map((one) => one.getAttribute('data-row'));
		const shown = ['IN-1', 'IN-2', 'default-1', 'SA-R', 'LK-1', 'LK-2', 'US-1', 'VN-1'];
		expect(keys()).toEqual(shown);
		expect(text('[data-row="US-1"]')).toContain('Law · All zones at once: 14:00–19:00 Eastern Time');
		expect(text('[data-row="US-1"]')).toContain('Mon–Sat, not on public holidays');
		expect(text('[data-row="VN-1"]')).toContain('at most 3 a number in 24 hours');
		expect(text('[data-row="VN-1"]')).toContain('14 Aug 2020');
		expect(text('[data-row="LK-2"]')).toContain('Uncertain');
		expect(text('[data-row="LK-2"]')).toContain('undated page');
		expect(text('[data-row="SA-R"]')).toContain('Saudi Arabia · Ramadan');
		expect(text('[data-row="SA-R"]')).toContain('For these dates only');
		expect(text('[data-row="IN-1"]')).toContain('Asia/Kolkata · UTC+05:30');
		// The default rests on no country's rules, and its source is plain text.
		expect(text('[data-row="default-1"]')).toContain('Your default · Each number’s country and its time zones');
		expect(text('[data-row="default-1"]')).toContain('—');
		expect(el.querySelector('[data-row="default-1"] a[target]')).toBeNull();
		expect(el.querySelector('[data-row="US-1"] a[target]')?.getAttribute('href')).toBe('https://example.test/rule');
		expect(text('#sms_hours_count')).toBe(
			'5 countries have hours of their own. · 1 marked Uncertain waits for your answer.',
		);
		expect(view.defaultHours()).toBe('09:00–21:00');

		expect(text('#sms_hours_ended')).toBe('Show ended rows (1)');
		(el.querySelector('#sms_hours_ended') as HTMLElement).click();
		fixture.detectChanges();
		expect(keys()).toEqual(['IN-1', 'IN-2', 'default-1', 'CO-0', ...shown.slice(3)]);
		expect(text('#sms_hours_ended')).toBe('Hide ended rows (1)');
	});

	it('says which countries have no public holiday list, by year', async () => {
		const { el } = await setup();
		const alerts = [...el.querySelectorAll('.alert-warning')].map((one) => one.textContent?.trim());
		expect(alerts).toEqual([
			'No public holiday list for 2026 yet: Qatar. Until it is entered, offer SMS go there on public holidays too.',
			'No public holiday list for 2027 yet: Egypt, Jordan. Until it is entered, offer SMS go there on public holidays too.',
		]);
	});

	it('opens new hours, a change of a row and a country’s history', async () => {
		const { el, fixture, modal, popup, view } = await setup();
		(el.querySelector('#add_hours_btn') as HTMLElement).click();
		expect(modal.open).toHaveBeenLastCalledWith(HoursPopup, expect.objectContaining({ size: 'lg' }));
		expect(popup.start).toHaveBeenLastCalledWith(page, view.countryOptions(), null);
		// No SMS goes to a country we don't offer, so hours are set for none.
		expect(view.countryOptions().map(({ value }) => value)).toEqual(['IN', 'XK', 'US']);
		(el.querySelector('#sms_hours_change_US-1') as HTMLElement).click();
		expect(popup.start).toHaveBeenLastCalledWith(page, expect.anything(), page.rows[1]);
		(el.querySelector('#sms_hours_history_LK-2') as HTMLElement).click();
		expect(view.history()).toEqual({ country: 'LK', name: 'Sri Lanka' });
		expect(view.historyRows().map((one) => one.row.rule.key)).toEqual(['LK-1', 'LK-2']);
		// The dialog itself: when, what, why and who.
		const dialog = view.historyTpl()?.createEmbeddedView({ $implicit: { dismiss: vi.fn() } });
		dialog?.detectChanges();
		const words = (dialog?.rootNodes as HTMLElement[])
			.map((one) => one.textContent)
			.join(' ')
			.replace(/\s+/g, ' ');
		expect(words).toContain('Offer SMS hours: Sri Lanka');
		expect(words).toContain('The owner’s choice.');
		expect(words).toContain('Added 24 Dec 2026 by Asha');
		expect(words).toContain('Added 24 Dec 2026 with the researched hours');
		dialog?.destroy();
		(el.querySelector('#sms_hours_history_default-1') as HTMLElement).click();
		expect(view.history()).toEqual({ country: null, name: 'Every other country' });
		fixture.detectChanges();
	});

	it('locks India for anyone but the Administrator role, and offers no change without Change Settings', async () => {
		const { el } = await setup({ permissions: ['setting.index'] });
		expect(el.querySelector('#add_hours_btn')).toBeNull();
		expect(el.querySelector('[id^="sms_hours_change_"]')).toBeNull();
		expect(el.querySelector('[data-row="IN-1"] .ri-lock-line')?.getAttribute('title')).toBe(
			'Set by law. Only the Administrator role adds a new dated row for India.',
		);
	});

	it('says when offer SMS go to a country on a day, on each of its clocks and in India', async () => {
		const { el, text, view, gateway, settle } = await setup();
		expect(gateway.when).toHaveBeenLastCalledWith('US', '2026-12-24');
		const box = text('#sms_hours_check');
		expect(box).toContain(
			'United States: Mon–Sat 09:00–19:00, not on public holidays, in every zone at once (3 zone names, 2 different times that day).',
		);
		expect(box).toContain('Eastern Time: New YorkUTC−05:0014:00 – 19:00');
		expect(box).toContain('India timeUTC+05:3000:30 – 05:30 (25 Dec)');
		expect(box).toContain('Friday 25 Dec: none (Christmas Day, a public holiday).');
		expect(box).toContain('Dates on its public holiday list: 15 in 2027.');
		expect(el.querySelector('#sms_hours_zone')).toBeNull();

		const day = el.querySelector('#sms_hours_day') as HTMLInputElement;
		expect(saidBy(day).day).toBe('Thu, 24 Dec 2026');
		// Only a pick counts: any day before or after, and never what is written into the page.
		writeInto(day, '0202-07-05');
		await settle();
		expect(view.day()).toBe('2026-12-24');
		pickDay(day, '2027-07-05');
		await settle();
		expect(gateway.when).toHaveBeenLastCalledWith('US', '2027-07-05');
		expect(saidBy(day)).toEqual({ day: 'Mon, 5 Jul 2027', why: undefined });
	});

	it('says why a day has none, a limit a number, and a country on the default', async () => {
		const answers: Record<string, OfferSmsWhen> = {
			US: when({
				stretches: [],
				closed: { date: '2026-12-25', reason: 'weekday', holiday: null },
				nextOpening: '2026-12-26T19:00:00.000Z',
				nextClosed: null,
				zones: { ...when().zones, daylightSaving: false },
				holidays: { country: 'US', years: [], missingYear: 2026 },
			}),
			IN: when({
				country: 'IN',
				ownHours: false,
				dailyLimit: 3,
				sending: NINE_TO_NINE,
				noPublicHolidays: false,
				zones: { ...KOSOVO.zones, setByHand: false, daylightSaving: false },
				nextClosed: null,
				holidays: null,
			}),
			LK: when({ country: 'LK', sending: [] }),
			AQ: when({ country: 'AQ', zones: { groups: [], daylightSaving: false, setByHand: false } }),
		};
		const { text, view, settle } = await setup({ when: (country) => answers[country] as OfferSmsWhen });
		const box = () => text('#sms_hours_check');
		expect(box()).toContain(
			'Friday 25 Dec: none (not a day we send there). The next go from 00:30, 27 Dec, India time.',
		);
		expect(box()).toContain('Its public holidays are not listed yet, so SMS go on them too.');
		expect(box()).toContain('none');
		view.checked.set('IN');
		await settle();
		expect(box()).toContain('India: Every day 09:00–21:00, in its own time. It has no hours of its own');
		expect(box()).toContain('A number gets at most 3 offer SMS in any 24 hours.');
		view.checked.set('LK');
		await settle();
		expect(box()).toContain('Sri Lanka: no hours are in force that day, so no offer SMS go there.');
		view.checked.set('AQ');
		await settle();
		expect(box()).toContain('Antarctica has no time zone yet, so no offer SMS go there.');
	});

	it('sets the zone of a country the standard table has none for', async () => {
		const { el, view, text, gateway, notifier, settle } = await setup({ when: () => KOSOVO });
		expect(view.zoneByHand()).toBe('Europe/Belgrade');
		expect(el.querySelector('#sms_hours_zone')).not.toBeNull();
		expect(text('#sms_hours_check')).toContain('so its zone is set here');
		expect(view.zoneOptions.find((one) => one.value === 'Asia/Calcutta')?.label).toBe('Asia/Kolkata');
		view.setZone('');
		view.setZone('Europe/Belgrade');
		expect(gateway.setZone).not.toHaveBeenCalled();
		view.checked.set('XK');
		view.setZone('Europe/Skopje');
		await settle();
		expect(gateway.setZone).toHaveBeenCalledWith({ country: 'XK', zone: 'Europe/Skopje' });
		expect(notifier.showSuccess).toHaveBeenCalled();
	});

	it('says why a zone was refused, and shows an empty one while none is set', async () => {
		const refusal = new HttpErrorResponse({
			status: 422,
			error: { error: { issues: [{ code: 'zone_unknown' }] } },
		});
		const none = { ...KOSOVO, zones: { groups: [], daylightSaving: false, setByHand: true } };
		const { view, notifier, settle } = await setup({ when: () => none, setZone: refusal });
		expect(view.zoneByHand()).toBe('');
		view.setZone('Europe/Skopje');
		await settle();
		expect(notifier.showError).toHaveBeenCalledWith('There is no time zone by that name.');
	});

	it('shows an empty table, and opens nothing, while the hours cannot be read', async () => {
		const { el, view, modal } = await setup({ page: null });
		expect(el.querySelector('tr[data-row]')).toBeNull();
		expect(view.day()).toBe('');
		expect(view.historyRows()).toEqual([]);
		expect(view.defaultHours()).toBe('');
		view.openHours(null);
		expect(modal.open).not.toHaveBeenCalled();
	});

	it('is written in Bengali too', async () => {
		const { text } = await setup({ lang: 'bn' });
		expect(text('[data-row="US-1"]')).toContain('মার্কিন যুক্তরাষ্ট্র');
		expect(text('#sms_hours_count')).toMatch(/[ঀ-৿]/);
	});
});
