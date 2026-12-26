import { BadRequestException, ConflictException, ForbiddenException, type HttpException } from '@nestjs/common';
import { IntlTimeZoneData } from '@saha-textile/adapters-geo';
import {
	type AuditLog,
	type CountryHoliday,
	type CountryTimeZones,
	OfferSmsHoursPage,
	OfferSmsHoursPreview,
	type OfferSmsHoursWrite,
	OfferSmsWhen,
	OfferSmsZones,
} from '@saha-textile/contracts';
import {
	COUNTRY_HOLIDAYS,
	COUNTRY_TIME_ZONE_ADDITIONS,
	PROMOTIONAL_SMS_HOURS,
	type SmsHoursPlan,
	StaleRevisionError,
	type StoredSmsHours,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOfferSmsHoursController } from '../src/events/admin-offer-sms-hours.controller';
import { OfferSmsHoursService } from '../src/events/offer-sms-hours.service';
import { dateRulesOver } from './date-rules-memory';

/** 11:30 in India on 24 December 2026. */
const NOW = new Date('2026-12-24T06:00:00.000Z');
const LOADED = '2026-12-24T00:00:00.000Z';
const ADMINISTRATOR = 'adm_owner';
const MANAGER = 'adm_manager';

/** The three collections in memory, with the data a start-up loads. */
function setup() {
	const rows: StoredSmsHours[] = PROMOTIONAL_SMS_HOURS.map((rule) => ({
		rule: { ...rule },
		addedAt: LOADED,
		addedBy: null,
	}));
	const table = new Map<string, CountryTimeZones>();
	const row = (country: string, zones: string[], origin: 'tz' | 'added', source: string): CountryTimeZones => ({
		country,
		zones,
		origin,
		tzVersion: origin === 'tz' ? '2026b' : null,
		source,
		refreshedAt: LOADED,
	});
	for (const one of new IntlTimeZoneData().countryZones().countries)
		table.set(one.country, row(one.country, one.zones, 'tz', 'ICU'));
	for (const one of COUNTRY_TIME_ZONE_ADDITIONS)
		table.set(one.country, row(one.country, one.zones, 'added', one.source));
	const zones = {
		zonesOf: vi.fn(async (countries: readonly string[]) => countries.flatMap((one) => table.get(one) ?? [])),
		setAdded: vi.fn(async (next: { country: string; zones: string[]; source: string }) => {
			if (table.get(next.country)?.origin === 'tz') return false;
			table.set(next.country, row(next.country, next.zones, 'added', next.source));
			return true;
		}),
	};
	const holidays: { list: CountryHoliday[] } = { list: [...COUNTRY_HOLIDAYS] };
	const holidayRepo = {
		holidaysOf: vi.fn(async (country: string) => holidays.list.filter((one) => one.country === country)),
		holidaysIn: vi.fn(async (countries: readonly string[]) =>
			holidays.list.filter((one) => countries.includes(one.country)),
		),
	};
	const hours = {
		list: vi.fn(async () => rows.map((one) => one.rule)),
		stored: vi.fn(async () => [...rows]),
		save: vi.fn(async (plan: SmsHoursPlan, by: string, now: string) => {
			const removed = rows.findIndex((one) => one.rule.key === plan.removes);
			if (removed >= 0) rows.splice(removed, 1);
			for (const end of plan.ends) {
				const one = rows.find((stored) => stored.rule.key === end.key) as StoredSmsHours;
				one.rule = { ...one.rule, to: end.to };
			}
			rows.push({ rule: plan.rule, addedAt: now, addedBy: by });
		}),
	};
	const audit = { entries: [] as AuditLog[], contexts: [] as unknown[] };
	const append = vi.fn(async (entry: AuditLog, context?: unknown) => {
		audit.entries.push(entry);
		audit.contexts.push(context);
	});
	const context = { transaction: true };
	const transactions = { withTransaction: vi.fn(async (work: (one: unknown) => Promise<unknown>) => work(context)) };
	const admins = {
		findById: vi.fn(async (id: string) => (id === ADMINISTRATOR ? { id, displayName: 'Moulik' } : null)),
	};
	const access = { isAdministrator: vi.fn(async (id: string | null | undefined) => id === ADMINISTRATOR) };
	const service = new OfferSmsHoursService(
		hours as never,
		zones as never,
		holidayRepo as never,
		{ append } as never,
		transactions as never,
		dateRulesOver(),
		admins as never,
		access,
	);
	return { rows, table, holidays, hours, zones, audit, context, service, holidayRepo, transactions };
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const write = (patch: Partial<OfferSmsHoursWrite> = {}): OfferSmsHoursWrite => ({
	country: 'NP',
	from: '2027-01-04',
	to: null,
	windows: [{ days: [1, 2, 3, 4, 5, 7], startMinute: 480, endMinute: 1200 }],
	noPublicHolidays: false,
	changes: null,
	basis: 'regulation',
	source: 'Nepal Telecommunications Authority, 1 Jan 2027',
	link: 'https://www.nta.gov.np/rules',
	...patch,
});

/** The stable code a refusal carries for the screen's own words. */
async function refusalOf(work: Promise<unknown>): Promise<{ error: HttpException; code: string }> {
	const error = await work.then(
		() => {
			throw new Error('was not refused');
		},
		(caught: unknown) => caught as HttpException,
	);
	const body = error.getResponse() as { issues: { code: string }[] };
	return { error, code: body.issues[0]?.code as string };
}

describe('Settings › Offer SMS hours: the page', () => {
	it('lists every dated row with what it sends, where it stands and who may change it', async () => {
		const h = setup();
		const page = OfferSmsHoursPage.parse(await h.service.page(MANAGER, NOW));
		expect(page.today).toBe('2026-12-24');
		const row = (key: string) => page.rows.find((one) => one.rule.key === key);
		// India: 09:00–21:00 to the end of 24 December, 10:00–21:00 from the 25th; only an Administrator changes it.
		expect(row('IN-2018-07-19')).toMatchObject({
			state: 'in_force',
			canChange: false,
			sending: [{ days: EVERY_DAY, startMinute: 540, endMinute: 1260 }],
			zone: { offsetMinutes: 330 },
			acrossZones: null,
			addedByName: null,
		});
		expect(row('IN-2026-12-25')).toMatchObject({
			state: 'later',
			canChange: false,
			sending: [{ days: EVERY_DAY, startMinute: 600, endMinute: 1260 }],
		});
		// The default is for every other country: no zone of its own.
		expect(row('default-2026-12-24')).toMatchObject({ canChange: true, zone: null, acrossZones: null });
		// The USA's zones, Hawaii to New York, are all inside the hours from 14:00 to 19:00 New York time.
		expect(page.rows.find((one) => one.rule.country === 'US')).toMatchObject({
			zone: null,
			acrossZones: { from: '2026-12-24T19:00:00.000Z', to: '2026-12-25T00:00:00.000Z' },
		});
		// The holiday lists of the eight countries that skip public holidays.
		expect(page.holidays.map((one) => one.country).sort()).toEqual([
			'BR',
			'CO',
			'EG',
			'FR',
			'JO',
			'QA',
			'US',
			'ZA',
		]);
		expect(page.holidays.every((one) => one.missingYear === null)).toBe(true);
	});

	it('shows an Administrator that India can be changed, and an ended row as it was on its last day', async () => {
		const h = setup();
		const page = await h.service.page(ADMINISTRATOR, new Date('2026-12-26T06:00:00.000Z'));
		const old = page.rows.find((one) => one.rule.key === 'IN-2018-07-19');
		expect(old).toMatchObject({
			state: 'ended',
			canChange: true,
			sending: [{ days: EVERY_DAY, startMinute: 540, endMinute: 1260 }],
		});
	});

	it('leaves the zone out for a country the table does not know, and shows nobody as Administrator without access', async () => {
		const h = setup();
		h.table.delete('NP');
		await h.service.add(write(), ADMINISTRATOR, NOW);
		// A row somebody added whose account is gone has no name.
		(h.rows.at(-1) as StoredSmsHours).addedBy = 'adm_gone';
		const bare = new OfferSmsHoursService(
			h.hours as never,
			h.zones as never,
			h.holidayRepo as never,
			{ append: vi.fn() },
			h.transactions as never,
			dateRulesOver(),
		);
		const page = await bare.page(ADMINISTRATOR, NOW);
		expect(page.rows.find((one) => one.rule.country === 'NP')).toMatchObject({ zone: null, addedByName: null });
		expect(page.rows.find((one) => one.rule.key === 'IN-2018-07-19')?.canChange).toBe(false);
	});
});

describe('Settings › Offer SMS hours: when offer SMS go to a country', () => {
	it('answers in each of its zones for one day, and says how far its holiday list reaches', async () => {
		const h = setup();
		const when = OfferSmsWhen.parse(await h.service.when('US', '2026-12-24', NOW));
		expect(when.stretches).toEqual([{ from: '2026-12-24T19:00:00.000Z', to: '2026-12-25T00:00:00.000Z' }]);
		expect(when.zones).toMatchObject({ daylightSaving: true, setByHand: false });
		expect(when.zones.groups[0]?.offsetMinutes).toBe(-300);
		expect(when.holidays).toMatchObject({ country: 'US', missingYear: null });
		// Christmas Day is a public holiday there.
		expect(when.nextClosed).toMatchObject({ date: '2026-12-25', reason: 'holiday' });
		// A day in a year without a list: the answer says so, because SMS would go on that year's holidays.
		expect((await h.service.when('US', '2028-01-03', NOW)).holidays).toMatchObject({ missingYear: 2028 });
	});

	it('answers for a country on the default, one with no zone at all, and Kosovo, whose zone is set by hand', async () => {
		const h = setup();
		const nepal = await h.service.when('NP', '2026-12-24', NOW);
		expect(nepal).toMatchObject({ ownHours: false, holidays: null, closed: null });
		h.table.delete('NP');
		expect(await h.service.when('NP', '2026-12-24', NOW)).toMatchObject({
			zones: { groups: [], daylightSaving: false, setByHand: true },
			closed: { reason: 'no_zone' },
		});
		const kosovo = await h.service.when('XK', '2026-12-24');
		expect(kosovo.zones).toEqual({
			groups: [{ zones: ['Europe/Belgrade'], offsetMinutes: 60 }],
			daylightSaving: true,
			setByHand: true,
		});
	});

	it('works both out for now when no moment is given', async () => {
		const h = setup();
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		try {
			expect((await h.service.page(MANAGER)).today).toBe('2026-12-24');
			expect((await h.service.preview(write(), MANAGER)).problems).toEqual([]);
			await h.service.add(write(), MANAGER);
			expect(h.rows.at(-1)?.addedAt).toBe(NOW.toISOString());
			expect((await h.service.setZone({ country: 'XK', zone: 'Europe/Paris' }, MANAGER)).groups).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('Settings › Offer SMS hours: new hours', () => {
	it('shows what they would send before anything is saved', async () => {
		const h = setup();
		const preview = OfferSmsHoursPreview.parse(
			await h.service.preview({ ...write(), country: 'CO', noPublicHolidays: true, changes: null }, MANAGER, NOW),
		);
		// 08:00–20:00 cut to the default of 09:00–21:00; the row in force ends the day before.
		expect(preview).toMatchObject({
			sending: [{ days: [1, 2, 3, 4, 5, 7], startMinute: 540, endMinute: 1200 }],
			problems: [],
			ends: { key: expect.stringMatching(/^CO-/), on: '2027-01-03' },
			replaces: false,
			dailyLimit: null,
			holidays: { country: 'CO' },
			zones: { setByHand: false },
		});
		expect(h.hours.save).not.toHaveBeenCalled();
		// The default has no zone and no holidays; India is refused to anyone but an Administrator.
		expect(await h.service.preview({ ...write(), country: null }, MANAGER, NOW)).toMatchObject({
			zones: null,
			holidays: null,
		});
		const india = { ...write(), country: 'IN' };
		expect((await h.service.preview(india, MANAGER, NOW)).problems).toEqual(['administrator_only']);
		expect((await h.service.preview(india, ADMINISTRATOR, NOW)).problems).toEqual([]);
		// A row that has not started yet is replaced, not ended.
		expect(
			await h.service.preview({ ...india, from: '2027-01-05', changes: 'IN-2026-12-25' }, ADMINISTRATOR, NOW),
		).toMatchObject({ replaces: true });
	});

	it('judges their days by the date rules, on the day in India, before a save as at one', async () => {
		const h = setup();
		const problems = async (patch: Partial<OfferSmsHoursWrite>, now = NOW) =>
			(await h.service.preview(write({ country: 'CO', ...patch }), MANAGER, now)).problems;
		expect(await problems({ from: '2026-12-23' })).toEqual(['starts_in_past']);
		// 00:10 on the 25th in India, still the 24th in UTC.
		const night = new Date('2026-12-24T18:40:00.000Z');
		expect(await problems({ from: '2026-12-24' }, night)).toContain('starts_in_past');
		expect(await problems({ from: '2026-12-25' }, night)).toEqual([]);
		// The first hours of a country are as old as its law, and may be known years ahead.
		expect(await problems({ country: 'ES', from: '2023-10-10' })).toEqual([]);
		expect(await problems({ country: 'ES', from: '2031-01-01' })).toEqual([]);
	});

	it('saves them as a new dated row and one line of the Audit trail, in one transaction', async () => {
		const h = setup();
		const page = await h.service.add(write({ country: 'CO' }), ADMINISTRATOR, NOW);
		const added = page.rows.find((one) => one.rule.key === 'CO-2027-01-04');
		expect(added).toMatchObject({ state: 'later', addedByName: 'Moulik', rule: { basis: 'regulation' } });
		const before = page.rows.find((one) => one.rule.country === 'CO' && one.rule.from < '2027-01-04');
		expect(before).toMatchObject({ state: 'in_force', rule: { to: '2027-01-03' } });
		expect(h.hours.save).toHaveBeenCalledWith(expect.anything(), ADMINISTRATOR, NOW.toISOString(), h.context);
		expect(h.audit.contexts).toEqual([h.context]);
		expect(h.audit.entries).toEqual([
			expect.objectContaining({
				actorUserId: ADMINISTRATOR,
				action: 'offer_sms_hours.added',
				entityType: 'offer_sms_hours',
				entityId: 'CO-2027-01-04',
				diffs: [
					{ field: 'country', after: 'CO' },
					{
						field: 'hours',
						before: 'Mon Tue Wed Thu Fri 09:00-19:00, Sat 09:00-15:00',
						after: expect.stringMatching(/^Mon .* \d\d:\d\d-\d\d:\d\d$/),
					},
					{ field: 'from', after: '2027-01-04' },
					{ field: 'to', after: null },
					{ field: 'noPublicHolidays', before: true, after: write().noPublicHolidays },
				],
				metadata: expect.objectContaining({
					ends: [{ key: before?.rule.key, was: null, to: '2027-01-03' }],
					source: write().source,
				}),
			}),
		]);
	});

	it('has no row before it to name when the country and the default had none', async () => {
		const h = setup();
		h.rows.splice(0);
		await h.service.add(write({ country: null }), ADMINISTRATOR, NOW);
		expect(h.audit.entries[0]?.diffs).toContainEqual({ field: 'country', after: 'default' });
		expect(h.audit.entries[0]?.diffs[1]).toMatchObject({ field: 'hours', before: null });
	});

	it('refuses India to anyone but an Administrator, a start already taken or past, and nothing is written', async () => {
		const h = setup();
		const india = await refusalOf(h.service.add(write({ country: 'IN' }), MANAGER, NOW));
		expect(india).toMatchObject({ code: 'administrator_only' });
		expect(india.error).toBeInstanceOf(ForbiddenException);
		const past = await refusalOf(h.service.add(write({ country: 'CO', from: '2026-12-01' }), MANAGER, NOW));
		expect(past.code).toBe('starts_in_past');
		expect(past.error).toBeInstanceOf(BadRequestException);
		const over = await refusalOf(h.service.add(write({ to: '2026-12-23' }), MANAGER, NOW));
		expect(over.code).toBe('ended_already');
		const backwards = await refusalOf(h.service.add(write({ to: '2027-01-03' }), MANAGER, NOW));
		expect(backwards.code).toBe('ends_before_start');
		const gone = await refusalOf(h.service.add(write({ changes: 'NP-2020-01-01' }), MANAGER, NOW));
		expect(gone.code).toBe('row_gone');
		expect(gone.error).toBeInstanceOf(ConflictException);
		expect(h.hours.save).not.toHaveBeenCalled();
		expect(h.audit.entries).toEqual([]);
	});

	it('says someone else changed the hours first when two people save at once, and hides no other failure', async () => {
		const h = setup();
		h.hours.save.mockRejectedValueOnce(new StaleRevisionError('offer SMS hours', 'NP-2026-12-25'));
		const stale = await refusalOf(h.service.add(write(), MANAGER, NOW));
		expect(stale).toMatchObject({ code: 'row_gone' });
		expect(stale.error).toBeInstanceOf(ConflictException);
		h.hours.save.mockRejectedValueOnce(new Error('database down'));
		await expect(h.service.add(write(), MANAGER, NOW)).rejects.toThrow('database down');
	});
});

describe('Settings › Offer SMS hours: the zone of a country the table has none for', () => {
	it('sets it, keeps it in the Audit trail and answers with the new clock', async () => {
		const h = setup();
		const zones = OfferSmsZones.parse(
			await h.service.setZone({ country: 'XK', zone: 'Europe/London' }, MANAGER, NOW),
		);
		expect(zones).toEqual({
			groups: [{ zones: ['Europe/London'], offsetMinutes: 0 }],
			daylightSaving: true,
			setByHand: true,
		});
		expect(h.audit.entries[0]).toMatchObject({
			action: 'offer_sms_hours.zone_set',
			entityId: 'XK',
			diffs: [
				{ field: 'country', after: 'XK' },
				{ field: 'timeZone', before: 'Europe/Belgrade', after: 'Europe/London' },
			],
		});
		// A country with no row at all gets its first one.
		h.table.delete('NP');
		await h.service.setZone({ country: 'NP', zone: 'Asia/Kathmandu' }, MANAGER, NOW);
		expect(h.audit.entries[1]?.diffs[1]).toEqual({ field: 'timeZone', before: null, after: 'Asia/Kathmandu' });
	});

	it('refuses a name that is no zone, and a country whose zones come from the table', async () => {
		const h = setup();
		const unknown = await refusalOf(h.service.setZone({ country: 'XK', zone: 'Mars/Olympus' }, MANAGER, NOW));
		expect(unknown.code).toBe('zone_unknown');
		expect(unknown.error).toBeInstanceOf(BadRequestException);
		const table = await refusalOf(h.service.setZone({ country: 'US', zone: 'Asia/Kolkata' }, MANAGER, NOW));
		expect(table.code).toBe('zone_from_table');
		expect(table.error).toBeInstanceOf(ConflictException);
		expect(h.audit.entries).toEqual([]);
	});
});

describe('the routes of Settings › Offer SMS hours', () => {
	it('hand the page, the check, the preview and the changes to the service with who asked', async () => {
		const service = {
			page: vi.fn(async () => 'page'),
			when: vi.fn(async () => 'when'),
			preview: vi.fn(async () => 'preview'),
			add: vi.fn(async () => 'added'),
			setZone: vi.fn(async () => 'zones'),
		};
		const controller = new AdminOfferSmsHoursController(service as never);
		const principal = { userId: MANAGER } as never;
		expect(await controller.page(principal)).toBe('page');
		expect(await controller.when({ country: 'US', day: '2026-12-24' })).toBe('when');
		expect(await controller.preview(write(), principal)).toBe('preview');
		expect(await controller.add(write(), principal)).toBe('added');
		expect(await controller.setZone({ country: 'XK', zone: 'Europe/Paris' }, principal)).toBe('zones');
		expect(service.page).toHaveBeenCalledWith(MANAGER);
		expect(service.when).toHaveBeenCalledWith('US', '2026-12-24');
		expect(service.preview).toHaveBeenCalledWith(write(), MANAGER);
		expect(service.add).toHaveBeenCalledWith(write(), MANAGER);
		expect(service.setZone).toHaveBeenCalledWith({ country: 'XK', zone: 'Europe/Paris' }, MANAGER);
	});
});
