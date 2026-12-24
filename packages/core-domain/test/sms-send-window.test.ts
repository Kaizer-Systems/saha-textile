import type { CountryTimeZones } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { COUNTRY_TIME_ZONE_ADDITIONS, SmsSendWindow, SmsWindowRound } from '../src/consent/sms-send-window';
import { PROMOTIONAL_SMS_HOURS } from '../src/templates/promotional-hours';

const at = (iso: string) => new Date(iso);

const ROWS: Record<string, string[]> = {
	IN: ['Asia/Calcutta'],
	GB: ['Europe/London'],
	FR: ['Europe/Paris'],
	// Twelve hours apart: never inside the hours in both at once.
	ZZ: ['Etc/GMT', 'Etc/GMT-12'],
};

/** The country of a few numbers, as the phone data would tell it. */
const phones = {
	countryOf: (mobile: string) =>
		mobile.startsWith('+91')
			? 'IN'
			: mobile.startsWith('+44')
				? 'GB'
				: mobile.startsWith('+33')
					? 'FR'
					: mobile.startsWith('+999')
						? 'ZZ'
						: mobile.startsWith('+383')
							? 'XK'
							: null,
};

function zonesTable() {
	return {
		zonesOf: vi.fn(async (countries: readonly string[]) =>
			countries
				.filter((country) => ROWS[country])
				.map((country): CountryTimeZones => ({
					country,
					zones: ROWS[country] as string[],
					origin: 'tz',
					tzVersion: '2026b',
					source: 'test',
					refreshedAt: '2026-12-24T00:00:00.000Z',
				})),
		),
	};
}

/** France's holidays as entered: Christmas Day only. */
function holidayList() {
	return {
		holidaysOf: vi.fn(async (country: string) =>
			country === 'FR' ? [{ country, date: '2026-12-25', name: 'Noël', source: 'test', expected: false }] : [],
		),
	};
}

describe('one round of the offer SMS window', () => {
	it('finds a number’s country and zones, reading each country once', async () => {
		const zones = zonesTable();
		const holidays = holidayList();
		const round = new SmsWindowRound({ phones, zones, holidays }, PROMOTIONAL_SMS_HOURS);
		expect(await round.placeOf('+919876543210')).toEqual({ country: 'IN', timeZones: ['Asia/Calcutta'] });
		expect(await round.placeOf('+919800000000')).toEqual({ country: 'IN', timeZones: ['Asia/Calcutta'] });
		expect(zones.zonesOf).toHaveBeenCalledTimes(1);
		expect(holidays.holidaysOf).toHaveBeenCalledTimes(1);
		// A country with no zone row, and a number whose country cannot be told.
		expect(await round.placeOf('+38344123456')).toEqual({ country: 'XK', timeZones: [] });
		expect(await round.placeOf('+80012345678')).toEqual({ country: null, timeZones: [] });
	});

	it('batches each SMS for its own window: now when open, else the next opening, else dropped', async () => {
		const round = new SmsWindowRound(
			{ phones, zones: zonesTable(), holidays: holidayList() },
			PROMOTIONAL_SMS_HOURS,
		);
		const india = await round.placeOf('+919876543210');
		const uk = await round.placeOf('+447781123456');
		// 24 Dec, 22:00 India time = 16:30 London time.
		const publish = at('2026-12-24T16:30:00Z');
		expect(round.isOpen(uk, publish)).toBe(true);
		expect(round.batchFor(uk, publish)).toEqual({ dueAt: publish, skippedDays: [] });
		expect(round.batchFor(india, publish)).toEqual({ dueAt: at('2026-12-25T04:30:00Z'), skippedDays: [] });
		expect(round.batchFor(await round.placeOf('+38344123456'), publish)).toEqual({ drop: 'no_time_zone' });
		expect(round.batchFor(await round.placeOf('+99912345678'), publish)).toEqual({ drop: 'no_promotional_hours' });
		// The same place and moment is worked out once.
		expect(round.nextOpening(india, publish)).toBe(round.nextOpening(india, publish));
	});

	it('reads the country’s public holidays for an entry that allows nothing on them', async () => {
		const round = new SmsWindowRound(
			{ phones, zones: zonesTable(), holidays: holidayList() },
			PROMOTIONAL_SMS_HOURS,
		);
		const france = await round.placeOf('+33612345678');
		// Christmas Day is on France's list: nothing that day; Saturday 09:00 Paris.
		expect(round.isOpen(france, at('2026-12-25T12:00:00Z'))).toBe(false);
		expect(round.batchFor(france, at('2026-12-24T21:00:00Z'))).toEqual({
			dueAt: at('2026-12-26T08:00:00Z'),
			skippedDays: ['2026-12-25'],
		});
		// A place this round did not find reads no holidays.
		expect(round.isOpen({ country: 'FR', timeZones: ['Europe/Paris'] }, at('2026-12-28T12:00:00Z'))).toBe(true);
		expect(round.isOpen({ country: null, timeZones: ['Europe/Paris'] }, at('2026-12-28T12:00:00Z'))).toBe(true);
	});
});

describe('the offer SMS window', () => {
	it('reads the hours for each round, and answers the provider’s last check for one number', async () => {
		const hours = { list: vi.fn(async () => [...PROMOTIONAL_SMS_HOURS]) };
		const window = new SmsSendWindow({ phones, zones: zonesTable(), holidays: holidayList() }, hours);
		expect((await window.round()).rules).toHaveLength(PROMOTIONAL_SMS_HOURS.length);
		expect(await window.openFor('+919876543210', at('2026-12-24T06:30:00Z'))).toBe(true);
		expect(await window.openFor('+919876543210', at('2026-12-24T16:30:00Z'))).toBe(false);
		expect(await window.openFor('+447781123456', at('2026-12-24T16:30:00Z'))).toBe(true);
		expect(await window.openFor('+80012345678', at('2026-12-24T16:30:00Z'))).toBe(false);
		expect(hours.list).toHaveBeenCalledTimes(5);
	});

	it('adds a zone for the countries the tz data has no row for, each with its source', () => {
		expect(COUNTRY_TIME_ZONE_ADDITIONS.map((row) => [row.country, row.zones])).toEqual([
			['XK', ['Europe/Belgrade']],
			['AC', ['Atlantic/St_Helena']],
			['TA', ['Atlantic/St_Helena']],
		]);
		expect(COUNTRY_TIME_ZONE_ADDITIONS.every((row) => row.source.includes('IANA'))).toBe(true);
	});

	it('says how many promotional SMS a number of a country may get in 24 hours, by the hours in force that day', async () => {
		const round = new SmsWindowRound(
			{ zones: zonesTable(), holidays: holidayList(), phones, hours: { list: vi.fn() } } as never,
			PROMOTIONAL_SMS_HOURS,
		);
		const when = at('2026-12-25T06:00:00.000Z');
		// Vietnam and Bangladesh: three; India and a country on the default: no such limit.
		expect(round.dailyLimit({ country: 'VN', timeZones: ['Asia/Ho_Chi_Minh'] }, when)).toBe(3);
		expect(round.dailyLimit({ country: 'BD', timeZones: ['Asia/Dhaka'] }, when)).toBe(3);
		expect(round.dailyLimit({ country: 'IN', timeZones: ['Asia/Kolkata'] }, when)).toBeNull();
		// No zone, a zone this copy does not know, or no hours at all: nothing to count by.
		expect(round.dailyLimit({ country: 'VN', timeZones: [] }, when)).toBeNull();
		expect(round.dailyLimit({ country: 'VN', timeZones: ['Mars/Olympus'] }, when)).toBeNull();
		const bare = new SmsWindowRound({} as never, []);
		expect(bare.dailyLimit({ country: 'VN', timeZones: ['Asia/Ho_Chi_Minh'] }, when)).toBeNull();
	});
});
