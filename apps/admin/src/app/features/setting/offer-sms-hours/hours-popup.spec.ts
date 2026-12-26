import { readFileSync } from 'node:fs';

import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { OFFER_SMS_HOURS_KEYS, OfferSmsHoursGateway } from '@core/offer-sms-hours/offer-sms-hours.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { pickRow } from '@shared/ui/time-box/time-box.testing';

import { DEFAULT_ROW, HoursPopup, typedDays, typedWindows } from './hours-popup';

import type {
	OfferSmsHoursDraft,
	OfferSmsHoursPage,
	OfferSmsHoursPreview,
	OfferSmsHoursRow,
	SmsSendingWindow,
} from '@saha-textile/contracts';

const en = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as never;
const WEEK = [1, 2, 3, 4, 5, 6, 7];
const all = (startMinute: number, endMinute: number, days = WEEK): SmsSendingWindow[] => [
	{ days, startMinute, endMinute },
];

const row = (rule: Partial<OfferSmsHoursRow['rule']>): OfferSmsHoursRow => ({
	rule: {
		key: 'CO-1',
		country: 'CO',
		from: '2026-12-24',
		to: null,
		windows: all(540, 1140),
		allowed: [...all(420, 1140, [1, 2, 3, 4, 5]), ...all(480, 900, [6])],
		noPublicHolidays: true,
		uncertain: false,
		note: '',
		source: 'The whole source text',
		basis: 'law',
		ruleSince: '2023-10-10',
		sourceTitle: 'Ley 2300 de 2023',
		sourceDate: '2023-07-10',
		sourceLink: 'https://example.test/ley',
		season: null,
		locked: false,
		dailyLimit: null,
		...rule,
	},
	sending: all(540, 1140),
	state: 'in_force',
	canChange: true,
	acrossZones: null,
	zone: null,
	addedAt: '2026-12-24T03:00:00.000Z',
	addedByName: null,
});
const DEFAULT = row({ key: 'default-1', country: null, allowed: null, basis: 'owner', windows: all(540, 1260) });
DEFAULT.sending = all(540, 1260);
const COLOMBIA = row({});
const page: OfferSmsHoursPage = { today: '2026-12-24', rows: [DEFAULT, COLOMBIA], holidays: [] };

const preview = (more: Partial<OfferSmsHoursPreview> = {}): OfferSmsHoursPreview => ({
	sending: [...all(540, 1140, [1, 2, 3, 4, 5]), ...all(540, 900, [6])],
	problems: [],
	zones: {
		groups: [{ zones: ['America/Bogota'], offsetMinutes: -300 }],
		daylightSaving: false,
		setByHand: false,
	},
	holidays: { country: 'CO', years: [{ year: 2027, dates: 19, expected: 0 }], missingYear: null },
	dailyLimit: null,
	ends: { key: 'CO-1', on: '2026-12-24' },
	replaces: false,
	...more,
});

const setup = async (
	changes: OfferSmsHoursRow | null,
	options: { preview?: OfferSmsHoursPreview; add?: unknown; page?: OfferSmsHoursPage } = {},
) => {
	const gateway = {
		preview: vi.fn((_draft: OfferSmsHoursDraft) => of(options.preview ?? preview())),
		add: vi.fn(() => (options.add ? throwError(() => options.add) : of(page))),
	};
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			HoursPopup,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(client),
			dayLimits('2026-12-24', { last: null }).provider,
			{ provide: OfferSmsHoursGateway, useValue: gateway },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(HoursPopup);
	const popup = fixture.componentInstance;
	popup.start(options.page ?? page, [{ value: 'CO', label: 'Colombia' }], changes);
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
	const type = async (selector: string, value: string, event = 'change') => {
		const input = el.querySelector(selector) as HTMLInputElement;
		input.value = value;
		input.dispatchEvent(new Event(event));
		await settle();
	};
	const pick = async (selector: string, day: string) => {
		pickDay(el.querySelector(selector), day);
		await settle();
	};
	const pickTime = async (selector: string, time: string) => {
		pickRow(el.querySelector(selector), time);
		await settle();
	};
	const click = async (selector: string) => {
		(el.querySelector(selector) as HTMLElement).click();
		await settle();
	};
	return { popup, el, text, type, pick, pickTime, click, settle, gateway, modal, notifier, client };
};

describe('the typed hours of a week', () => {
	it('holds each day’s stretches, two of them with a break between, and midnight as 00:00', () => {
		const taiwan = [...all(810, 1260), ...all(540, 750)];
		const days = typedDays(taiwan);
		expect(days[0]).toEqual({
			day: 1,
			on: true,
			spans: [
				{ from: '09:00', to: '12:30' },
				{ from: '13:30', to: '21:00' },
			],
		});
		expect(typedWindows(days)).toEqual([...all(540, 750), ...all(810, 1260)]);
		const bangladesh = typedDays(all(480, 1440, [1]));
		expect(bangladesh[0]?.spans).toEqual([{ from: '08:00', to: '00:00' }]);
		expect(bangladesh[1]).toEqual({ day: 2, on: false, spans: [{ from: '', to: '' }] });
		expect(typedWindows(bangladesh)).toEqual(all(480, 1440, [1]));
	});

	it('is not whole with a start or an end missing, an end before its start, or a start inside the stretch before', () => {
		const monday = (...spans: [string, string][]) =>
			typedWindows([{ day: 1, on: true, spans: spans.map(([from, to]) => ({ from, to })) }]);
		expect(monday(['', '12:00'])).toBeNull();
		expect(monday(['09:00', ''])).toBeNull();
		expect(monday(['12:00', '09:00'])).toBeNull();
		expect(monday(['09:00', '12:00'], ['11:00', '15:00'])).toBeNull();
		expect(monday(['09:00', '12:00'], ['13:00', '15:00'])).toHaveLength(2);
	});
});

describe('Offer SMS hours: add or change', () => {
	it('opens a row from tomorrow with its hours, and says what we would send and which row ends', async () => {
		const { popup, text, el, gateway } = await setup(COLOMBIA);
		expect(text('#sms_hours_popup_title')).toBe('Change hours from a date: Colombia');
		expect(popup.from()).toBe('2026-12-25');
		expect(popup.to()).toBe('');
		expect(gateway.preview).toHaveBeenLastCalledWith({
			country: 'CO',
			from: '2026-12-25',
			to: null,
			windows: [...all(420, 1140, [1, 2, 3, 4, 5]), ...all(480, 900, [6])],
			noPublicHolidays: true,
			changes: 'CO-1',
		});
		expect(text('.alert-info')).toBe(
			'We send: Mon–Fri 09:00–19:00, Sat 09:00–15:00, not on public holidays. Inside both your default (09:00–21:00) and its rules. The row before it ends on 24 Dec 2026.',
		);
		expect(el.textContent).toContain('America/Bogota (UTC−05:00, no daylight saving)');
		expect(text('label[for="h_holidays"]')).toBe(
			'Not on Colombia’s public holidays (dates on its list: 19 in 2027)',
		);
		expect(popup.sendOn(6)).toBe('09:00–15:00');
		expect(popup.sendOn(7)).toBe('');
		expect(popup.ready()).toBe(true);
	});

	it('saves the row with what it rests on, puts the new page in place and closes', async () => {
		const { popup, click, type, pick, gateway, modal, notifier, client } = await setup(COLOMBIA);
		client.setQueryData(OFFER_SMS_HOURS_KEYS.when('CO', '2026-12-24'), { old: true });
		await pick('#h_from', '2027-01-10');
		await pick('#h_to', '2027-01-20');
		await type('#h_source', ' A decree ', 'input');
		await type('#h_link', 'decree.test', 'input');
		expect(popup.linkWrong()).toBe(true);
		expect(popup.ready()).toBe(false);
		await type('#h_link', ' ', 'input');
		popup.basis.set('regulation');
		await click('#h_holidays');
		await click('#h_save');
		expect(gateway.add).toHaveBeenCalledWith({
			country: 'CO',
			from: '2027-01-10',
			to: '2027-01-20',
			windows: [...all(420, 1140, [1, 2, 3, 4, 5]), ...all(480, 900, [6])],
			noPublicHolidays: false,
			changes: 'CO-1',
			basis: 'regulation',
			source: 'A decree',
			link: null,
		});
		expect(client.getQueryData(OFFER_SMS_HOURS_KEYS.page)).toBe(page);
		expect(client.getQueryState(OFFER_SMS_HOURS_KEYS.when('CO', '2026-12-24'))?.isInvalidated).toBe(true);
		expect(notifier.showSuccess).toHaveBeenCalled();
		// A success message dismisses every open pop-up, so this one is closed before it.
		expect(modal.close.mock.invocationCallOrder[0]).toBeLessThan(
			notifier.showSuccess.mock.invocationCallOrder[0] ?? 0,
		);
	});

	it('says why a save was refused and stays open', async () => {
		const refusal = new HttpErrorResponse({ status: 409, error: { error: { issues: [{ code: 'row_gone' }] } } });
		const { click, el, modal } = await setup(COLOMBIA, { add: refusal });
		await click('#h_save');
		expect(el.querySelector('.alert-warning')?.textContent).toContain('Someone else changed these hours first.');
		expect(modal.close).not.toHaveBeenCalled();
	});

	it('adds hours for a country picked there, from today, one day at a time, with a break', async () => {
		const { popup, text, type, pickTime, click, el, settle, gateway } = await setup(null, {
			preview: preview({ holidays: { country: 'CO', years: [], missingYear: 2026 }, ends: null, dailyLimit: 3 }),
		});
		expect(text('#sms_hours_popup_title')).toBe('Add hours for a country');
		expect(popup.from()).toBe('2026-12-24');
		expect(popup.name()).toBe('');
		expect(popup.note()).toBe('');
		expect(gateway.preview).not.toHaveBeenCalled();
		expect(el.querySelector('.alert-info')).toBeNull();
		popup.save();
		expect(gateway.add).not.toHaveBeenCalled();
		popup.country.set('CO');
		await click('#h_on_1');
		expect(text('.invalid-feedback')).toContain('Each day that sends needs a start and a later end');
		await pickTime('#h_from_1_0', '09:00');
		await pickTime('#h_to_1_0', '12:00');
		await click('#h_break_1');
		expect(popup.timesWrong()).toBe(true);
		await pickTime('#h_from_1_1', '13:00');
		await pickTime('#h_to_1_1', '18:00');
		expect(popup.draft()?.windows).toEqual([...all(540, 720, [1]), ...all(780, 1080, [1])]);
		await click('#h_break_1');
		await settle();
		expect(popup.draft()?.windows).toEqual(all(540, 720, [1]));
		expect(text('label[for="h_holidays"]')).toBe(
			'Not on Colombia’s public holidays (none are listed yet, so SMS would go on them)',
		);
		expect(text('.alert-info')).toContain('A number gets at most 3 offer SMS in any 24 hours.');
		// Nothing is saved without a source.
		expect(popup.ready()).toBe(false);
		await type('#h_source', 'A decree', 'input');
		expect(popup.ready()).toBe(true);
	});

	it('says each problem in its own words and does not save', async () => {
		const { popup, el, text } = await setup(row({ from: '2027-02-01', noPublicHolidays: false }), {
			preview: preview({
				sending: [],
				problems: ['no_hours_left', 'same_start'],
				replaces: true,
				holidays: null,
			}),
		});
		// A row that has not started yet keeps its own day.
		expect(popup.from()).toBe('2027-02-01');
		expect([...el.querySelectorAll('.alert-warning')].map((one) => one.textContent?.trim())).toEqual([
			'None of these hours are inside your default, so nothing would be sent.',
			'A row of this country already starts on that day. Pick another day, or change that row.',
		]);
		expect(text('label[for="h_holidays"]')).toBe('Not on Colombia’s public holidays');
		expect(popup.note()).toContain('It takes the place of the row that has not started yet.');
		expect(popup.ready()).toBe(false);
	});

	it('changes the default, which rests on the shop’s own decision and skips no holidays', async () => {
		const { popup, el, text, click, gateway } = await setup(DEFAULT, {
			preview: preview({ sending: all(540, 1260), zones: null, holidays: null }),
		});
		expect(popup.country()).toBe(DEFAULT_ROW);
		expect(popup.name()).toBe('Every other country');
		expect(popup.basisOptions()).toEqual([expect.objectContaining({ value: 'owner', label: 'Your default' })]);
		expect(el.querySelector('#h_holidays')).toBeNull();
		expect(text('.alert-info')).toContain('For every country without hours of its own');
		await click('#h_save');
		expect(gateway.add).toHaveBeenCalledWith(
			expect.objectContaining({ country: null, basis: 'owner', source: 'Ley 2300 de 2023' }),
		);
	});

	it('opens India’s row as it was written', async () => {
		const india = await setup(
			row({ key: 'IN-1', country: 'IN', locked: true, basis: null, sourceTitle: null, sourceLink: null }),
		);
		expect(india.popup.basis()).toBe('law');
		expect(india.popup.source()).toBe('The whole source text');
		expect(india.popup.link()).toBe('');
		expect(india.text('.alert-info')).toContain('Used as written: these hours are set by law.');
	});

	it('opens a season as it was written, and names no default on a day without one', async () => {
		const season = await setup(row({ season: 'Ramadan', from: '2027-02-07', to: '2027-03-09' }), {
			page: { ...page, rows: [row({ key: 'default-0', country: null, to: '2026-12-31' })] },
		});
		expect(season.popup.to()).toBe('2027-03-09');
		expect(season.text('.alert-info')).not.toContain('Inside both your default');
	});

	it('names the default in force today for a rule that took effect before the first default', async () => {
		const { popup, el, click, pickTime, pick, text, gateway } = await setup(null, {
			page: { ...page, rows: [DEFAULT] },
		});
		popup.country.set('CO');
		await click('#h_on_1');
		await pickTime('#h_from_1_0', '09:00');
		await pickTime('#h_to_1_0', '12:00');
		// The country has no hours of its own yet, so its first ones may be as old as its law.
		await pick('#h_from', '2023-10-10');
		expect(saidBy(el.querySelector('#h_from'))).toEqual({ day: 'Tue, 10 Oct 2023', why: undefined });
		expect(gateway.preview).toHaveBeenLastCalledWith(
			expect.objectContaining({ country: 'CO', from: '2023-10-10' }),
		);
		expect(text('.alert-info')).toContain('Inside both your default (09:00–21:00) and its rules.');
	});

	it('takes picked days only: hours in force change from today on, and end after they start', async () => {
		const { popup, el, pick, settle, gateway } = await setup(COLOMBIA);
		const [from, to] = ['#h_from', '#h_to'].map((one) => el.querySelector(one) as HTMLInputElement);
		expect([from?.type, from?.readOnly, to?.type, to?.readOnly]).toEqual(['text', true, 'text', true]);
		writeInto(from as HTMLInputElement, '2020-01-01');
		await settle();
		expect(popup.from()).toBe('2026-12-25');
		gateway.preview.mockClear();
		await pick('#h_from', '2026-12-23');
		expect(saidBy(from).why).toContain('In force from 23 Dec 2026 has already passed.');
		expect([popup.draft(), popup.ready()]).toEqual([null, false]);
		await pick('#h_from', '2027-01-10');
		await pick('#h_to', '2027-01-09');
		expect(saidBy(to).why).toContain('Until 9 Jan 2027 is not after the start (10 Jan 2027).');
		expect([popup.draft(), popup.ready()]).toEqual([null, false]);
		await pick('#h_to', '2027-01-10');
		expect(popup.draft()).toMatchObject({ from: '2027-01-10', to: '2027-01-10' });
		expect(gateway.preview.mock.calls.every(([draft]) => draft.from >= '2026-12-24')).toBe(true);
	});

	it('a row that has not started yet is not in force: the country’s first hours may still start earlier', async () => {
		const later = row({ key: 'CO-2', from: '2027-02-01' });
		const { popup, el, pick } = await setup(later, { page: { ...page, rows: [DEFAULT, later] } });
		await pick('#h_from', '2026-12-01');
		expect(saidBy(el.querySelector('#h_from')).why).toBeUndefined();
		expect(popup.draft()).toMatchObject({ from: '2026-12-01', changes: 'CO-2' });
	});
});
