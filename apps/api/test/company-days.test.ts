import { CompanyProfile, type CompanyProfileWrite, type PartnerDeed } from '@saha-textile/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { CompanyDateRecords } from '../src/date-rules/records-company';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** The days of Settings › Company, as a script sends them past the page (date rules, Part 9). */

const TODAY = '2026-12-26';
beforeEach(() => {
	// 10 in the morning in India.
	vi.useFakeTimers({ now: new Date(`${TODAY}T04:30:00.000Z`), toFake: ['Date'] });
});
afterEach(() => {
	vi.useRealTimers();
});

const partner = (id: string, profitSharePercent: number) => ({ id, name: id, pan: 'ABCDE1234F', profitSharePercent });
const director = (id: string, since: string) => ({ id, name: id, din: '01234567', since });
const FIRM = {
	kind: 'partnership',
	booksStartOn: '2026-04-01',
	deedFrom: '2026-04-01',
	partners: [partner('ptn_a', 60), partner('ptn_b', 40)],
} as const;
const COMPANY = {
	kind: 'private_limited',
	cin: 'U17291WB2020PTC123456',
	booksStartOn: '2026-04-01',
	directors: [director('dir_a', '2020-06-01'), director('dir_b', '2020-06-01')],
	shareholders: [{ id: 'shr_a', name: 'A', shares: 100 }],
	authorisedCapitalINR: 100_000,
	paidUpCapitalINR: 1000,
} as const;

function setup(saved: Record<string, unknown> | null, posted: { kind: string; first: string }[] = []) {
	let profile = saved && CompanyProfile.parse({ ...saved, updatedAt: '2026-12-01T00:00:00.000Z' });
	const save = vi.fn(async (next: CompanyProfile) => void (profile = next));
	const service = new CompanyService(
		{ getProfile: async () => profile, saveProfile: save } as never,
		{ get: async () => null, save: async () => undefined, nameHome: async () => undefined },
		{ booksSetUp: async () => false, ruleSetEntries: async () => [], installedRuleSet: async () => null },
		{ append: async (row) => row },
		{ postedDays: async () => posted.map((row) => ({ ...row, sourceType: null, last: row.first })) },
		null,
		null,
		null,
		{ isAdministrator: async (userId) => userId === 'usr_super' },
		dateRulesOver(),
	);
	const write = (over: Record<string, unknown>, by = 'usr_m') =>
		service.saveProfile(CompanyProfile.parse({ ...saved, ...over }) as CompanyProfileWrite, by, true, null);
	return { service, write, save };
}

describe('the day the books start', () => {
	it('may lie some months ahead for a company being set up, but not further than plans go', async () => {
		const { write, save } = setup({ ...FIRM, booksStartOn: null });
		expect(await refusedDay(write({ booksStartOn: '2099-04-01' }))).toEqual({
			code: 'date_beyond_horizon',
			path: 'profile.booksStartOn',
			field: 'company.booksStartOn',
			sent: '2099-04-01',
			first: undefined,
			last: '2027-12-26',
		});
		expect(save).not.toHaveBeenCalled();
		expect(await refusedDay(write({ booksStartOn: '2027-04-01' }))).toBe('taken');
	});

	it('is judged alike when it is confirmed by itself, and one that stands is confirmed whatever the plans say', async () => {
		const { service } = setup({ ...FIRM, booksStartOn: '2028-04-01' });
		const confirm = (day: string) =>
			refusedDay(service.confirmBooksStart(day, 'usr_super', true, '2026-12-01T00:00:00.000Z'));
		expect(await confirm('2028-05-01')).toMatchObject({ code: 'date_beyond_horizon', path: 'booksStartOn' });
		expect(await confirm('2028-04-01')).toBe('taken');
	});

	it('never lies after the first entry, and moves earlier only by an Administrator, as before', async () => {
		const { write } = setup(FIRM, [{ kind: 'document', first: '2026-04-05' }]);
		await expect(write({ booksStartOn: '2026-04-06' })).rejects.toMatchObject({
			response: { message: 'books_start_after_first_entry' },
		});
		await expect(write({ booksStartOn: '2026-03-01' })).rejects.toMatchObject({
			response: { message: 'books_start_earlier_super_admin' },
		});
		expect(await refusedDay(write({ booksStartOn: '2026-03-01' }, 'usr_super'))).toBe('taken');
	});
});

describe('a partners’ deed', () => {
	const kept = (to: string): PartnerDeed => ({
		from: '2026-04-01',
		to,
		interestBasis: 'daily',
		lossYearCharges: false,
		partners: [],
	});

	it('is in force from today or an earlier day', async () => {
		const { write, save } = setup(FIRM);
		expect(await refusedDay(write({ deedFrom: '2026-12-27' }))).toEqual({
			code: 'date_after_today',
			path: 'profile.deedFrom',
			field: 'company.deedFrom',
			sent: '2026-12-27',
			first: undefined,
			last: TODAY,
		});
		expect(save).not.toHaveBeenCalled();
		expect(await refusedDay(write({ deedFrom: '1998-04-01' }))).toBe('taken');
	});

	it('is followed by a new one at once, but not by one still to come', async () => {
		const { write } = setup(FIRM);
		expect(await refusedDay(write({ deedFrom: '2027-04-01', earlierDeeds: [kept('2027-03-31')] }))).toMatchObject({
			code: 'date_after_today',
			first: '2026-04-02',
			last: TODAY,
		});
		expect(await refusedDay(write({ deedFrom: TODAY, earlierDeeds: [kept('2026-12-25')] }))).toBe('taken');
	});
});

describe('a director’s first day', () => {
	it('is today or earlier; one saved long ago with a later day is left alone', async () => {
		const saved = { ...COMPANY, directors: [director('dir_a', '2030-01-01'), COMPANY.directors[1]] };
		const { write } = setup(saved);
		const third = (since: string) => write({ directors: [...saved.directors, director('dir_c', since)] });
		expect(await refusedDay(third('2027-01-01'))).toEqual({
			code: 'date_after_today',
			path: 'profile.directors.2.since',
			field: 'company.directorSince',
			sent: '2027-01-01',
			first: undefined,
			last: TODAY,
		});
		expect(await refusedDay(third(TODAY))).toBe('taken');
	});
});

it('gives its limits to whoever may open the company’s settings', async () => {
	const { readers } = new CompanyDateRecords();
	// The day a detail changed on is asked only of who may change that record.
	const ofARecord: Record<string, string[]> = {
		'company.detailsFrom': ['company.edit'],
		'location.detailsFrom': ['location.edit'],
		'business.detailsFrom': ['business.edit', 'supplier.edit'],
		'employee.detailsFrom': ['payroll.edit'],
	};
	for (const [field, reader] of Object.entries(readers)) {
		expect(reader.ask).toEqual(ofARecord[field] ?? ['setting.index', 'company.edit']);
		expect(await reader.read({})).toEqual({});
	}
});
