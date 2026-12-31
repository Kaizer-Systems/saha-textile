import { BadRequestException, ConflictException } from '@nestjs/common';
import { type AuditLog, DateRulesSettings, DateRulesWrite, InventorySettings } from '@saha-textile/contracts';
import {
	DUE_DATES_V2,
	GST_LAW,
	LABOUR_LAW_V2,
	LAW_YEARS,
	LIMITS_V3,
	StaleRevisionError,
	STOCK_COUNT_DEFAULTS,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DateRulesSettingsController } from '../src/date-rules/date-rules.controller';
import { DateRulesSettingsService } from '../src/date-rules/date-rules-settings.service';

/** Settings › Date rules (Part 9, Q11 and Q12): the company's own numbers, and what the law and the books fix. */

/** 10:25 in the morning of 8 May 2026 in India. */
const NOW = new Date('2026-05-08T04:55:00.000Z');
const LAW: Record<string, unknown[]> = {
	'RS-GST': GST_LAW.entries,
	'RS-YEARS': LAW_YEARS.entries,
	'RS-LIMITS': LIMITS_V3.entries,
	'RS-LABOUR': LABOUR_LAW_V2.entries,
	'RS-STOCK': STOCK_COUNT_DEFAULTS.entries,
	'RS-DUE': DUE_DATES_V2.entries,
};

function setup(over: { law?: Record<string, unknown[]>; profile?: object | null; booksStart?: string | null } = {}) {
	let settings = DateRulesSettings.parse({});
	let stock = InventorySettings.parse({});
	const log: AuditLog[] = [];
	const context = { transaction: 'one' };
	const saved = vi.fn(async (next: DateRulesSettings, revision: number, _context?: unknown) => {
		if (revision !== settings.revision) throw new StaleRevisionError('setting', 'company.dateRules');
		return (settings = { ...next, revision: revision + 1 });
	});
	const roll = vi.fn(async (days: number | null, _context?: unknown) => {
		stock = InventorySettings.parse({ ...stock, yearEndCount: days === null ? {} : { rollDays: days } });
	});
	const append = vi.fn(async (entry: AuditLog, _context?: unknown) => void log.push(entry));
	const profile =
		over.profile === undefined ? { financialYearStartMonth: 4, booksStartOn: '2025-04-01' } : over.profile;
	const service = new DateRulesSettingsService(
		{ get: async () => settings, save: saved as never },
		{ get: async () => stock, setCountRollDays: roll as never },
		{ getProfile: async () => profile as never },
		{ booksStart: async () => ({ proposed: over.booksStart ?? null }) as never },
		{ ruleSetEntries: async (code: string) => ((over.law ?? LAW)[code] ?? []) as never },
		{ findById: async (id: string) => (id === 'adm_1' ? ({ displayName: 'Ananya Das' } as never) : null) },
		{ withTransaction: (work) => work(context) },
		{ append: append as never },
	);
	return { service, log, saved, roll, append, context };
}
const write = (over: Partial<DateRulesWrite> = {}): DateRulesWrite => {
	const { updatedAt: _at, updatedBy: _by, ...own } = DateRulesSettings.parse({});
	return DateRulesWrite.parse({ ...own, countRollDays: null, ...over });
};
const rowOf = async (service: DateRulesSettingsService, key: string) =>
	(await service.view(NOW)).rows.find((row) => row.key === key);

describe('Settings › Date rules: what is shown', () => {
	it('starts on the approved numbers, with the law’s where the company set none', async () => {
		const view = await setup().service.view(NOW);
		expect(view.settings).toMatchObject({
			horizonMonths: 12,
			claimBackDays: 90,
			staffBackDays: 7,
			youngestAge: null,
		});
		expect([view.countRollDays, view.law, view.yearEnd, view.updatedByName]).toEqual([
			null,
			{
				youngestAge: 14,
				adultAge: 18,
				countRollDays: 30,
				countWindow: { from: '2027-03-01', to: '2027-04-15' },
			},
			'2027-03-31',
			null,
		]);
	});

	it('gives the ages for work with the days the law set them for, and the company’s own', async () => {
		const law = { from: '2016-07-30', to: null };
		const { service } = setup();
		expect(await service.workingAges()).toEqual({
			youngest: [{ ...law, years: 14 }],
			adult: [{ ...law, years: 18 }],
			// The Code’s own age for the provident fund and the pension, from the day the Code is in force.
			pensionUntil: [{ from: '2025-11-21', to: null, years: 58 }],
			pensionPutOffUntil: [{ from: '2026-06-29', to: null, years: 60 }],
			own: null,
		});
		await service.save(write({ youngestAge: 18 }), 'adm_1', NOW);
		expect((await service.workingAges()).own).toBe(18);
		// An entry that carries no number says nothing.
		const bare = { key: 'youngest_working_age', from: '2030-01-01', to: null };
		expect((await setup({ law: { 'RS-LABOUR': [bare] } }).service.workingAges()).youngest).toEqual([]);
	});

	it('lists what nobody sets, the law’s rows in force today with their source', async () => {
		const { rows } = await setup().service.view(NOW);
		expect(rows.map(({ key, inForceOn, values }) => [key, inForceOn, values])).toEqual([
			['books_start', null, { day: '2025-04-01', eve: '2025-03-31' }],
			['gst_filed', null, {}],
			['year_finalised', null, {}],
			['months_ended', null, {}],
			['not_future', null, {}],
			['credit_deadlines', '2026-05-08', {}],
			['einvoice_window', '2026-05-08', {}],
			['working_age', '2026-05-08', { age: 14 }],
			['records_kept', '2026-05-08', { months: 72, from: '2019-04-01' }],
		]);
		expect(rows.find(({ key }) => key === 'credit_deadlines')?.source).toMatch(/s\.16\(4\).* · .*s\.34\(2\)/);
	});

	it('names the days of the e-invoice window once the company’s turnover brings it in', async () => {
		const yearTurnovers = [{ financialYear: '2025-26', businessINR: 2_000_000_000, professionINR: 0 }];
		const { service } = setup({ profile: { financialYearStartMonth: 4, booksStartOn: null, yearTurnovers } });
		expect((await rowOf(service, 'einvoice_window'))?.values).toEqual({ days: 30 });
	});

	it('takes the books’ own start where none is set, and says nothing where there is none', async () => {
		const proposed = setup({ profile: null, booksStart: '2025-07-01' }).service;
		expect((await rowOf(proposed, 'books_start'))?.values).toEqual({ day: '2025-07-01', eve: '2025-06-30' });
		expect((await rowOf(setup({ profile: null }).service, 'books_start'))?.values).toEqual({});
	});

	it('shows no law where no entry is in force', async () => {
		const view = await setup({ law: {} }).service.view(NOW);
		expect(view.law).toEqual({
			youngestAge: null,
			adultAge: null,
			countRollDays: null,
			countWindow: null,
		});
		expect(view.rows.filter(({ inForceOn, source }) => inForceOn || source)).toEqual([]);
		// The months are in force but no year's return can be dated: they are said without a first day.
		const { service } = setup({ law: { 'RS-GST': GST_LAW.entries } });
		expect((await rowOf(service, 'records_kept'))?.values).toEqual({ months: 72 });
	});
});

describe('Settings › Date rules: a save', () => {
	it('keeps the numbers, the count’s distance and the log of changes together', async () => {
		const { service, log, saved, roll, append, context } = setup();
		const { lateAfterDays } = write();
		const view = await service.save(
			write({ horizonMonths: 18, lateAfterDays: { ...lateAfterDays, money: 10 }, countRollDays: 45 }),
			'adm_1',
			NOW,
		);
		expect(view).toMatchObject({
			settings: { horizonMonths: 18, lateAfterDays: { money: 10, delivery: 2 }, revision: 1, updatedBy: 'adm_1' },
			countRollDays: 45,
			updatedByName: 'Ananya Das',
		});
		expect([saved.mock.lastCall?.[2], roll.mock.lastCall, append.mock.lastCall?.[1]]).toEqual([
			context,
			[45, context],
			context,
		]);
		expect(log).toHaveLength(1);
		expect(log[0]).toMatchObject({
			action: 'date_rules.settings.update',
			actorUserId: 'adm_1',
			diffs: [
				{ field: 'lateAfterDays.money', before: 7, after: 10 },
				{ field: 'horizonMonths', before: 12, after: 18 },
				{ field: 'countRollDays', before: null, after: 45 },
			],
		});
	});

	it('logs nothing and leaves the count’s distance alone when nothing changed', async () => {
		const { service, log, roll } = setup();
		await service.save(write(), 'adm_gone', NOW);
		expect([log, roll.mock.calls]).toEqual([[], []]);
		expect((await service.view(NOW)).updatedByName).toBeNull();
	});

	it('refuses a save over somebody else’s, and changes nothing then', async () => {
		const { service, log, roll } = setup();
		await service.save(write({ staffBackDays: 5 }), 'adm_1', NOW);
		await expect(service.save(write({ staffBackDays: 3, countRollDays: 10 }), 'adm_2', NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		expect([log.length, roll.mock.calls]).toEqual([1, []]);
	});

	it('refuses a youngest age below the law’s, and takes any where the law names none', async () => {
		const { service, saved } = setup();
		const refused = await service.save(write({ youngestAge: 13 }), 'adm_1', NOW).catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(BadRequestException);
		expect((refused as BadRequestException).getResponse()).toMatchObject({
			issues: [{ code: 'age_below_law', path: 'youngestAge', params: { age: 14 } }],
		});
		expect(saved).not.toHaveBeenCalled();
		expect((await service.save(write({ youngestAge: 14 }), 'adm_1', NOW)).settings.youngestAge).toBe(14);
		expect(
			(await setup({ law: {} }).service.save(write({ youngestAge: 13 }), null, NOW)).settings.youngestAge,
		).toBe(13);
	});

	it('is read and saved by the page’s two routes', async () => {
		const settings = { view: vi.fn(async () => 'read'), save: vi.fn(async () => 'saved') };
		const controller = new DateRulesSettingsController(settings as never);
		expect(await controller.get()).toBe('read');
		const body = write();
		expect(await controller.save(body, { userId: 'adm_1' } as never)).toBe('saved');
		expect(settings.save).toHaveBeenCalledWith(body, 'adm_1');
	});
});
