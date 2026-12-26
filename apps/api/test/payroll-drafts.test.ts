import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';
import { lastMonthDue, PAYROLL_DRAFT_SWEEP_MS, PayrollDraftsService } from '../src/payroll/payroll-drafts';

/** Brief 26 PE1: the month just ended drafted from 06:00 on the 1st, once its attendance is locked, and only once. */
const ist = (s: string) => new Date(`${s}+05:30`);

function build(
	options: { runs?: string[]; locked?: string[]; booksStartOn?: string | null; fails?: Record<string, Error> } = {},
) {
	const prepare = vi.fn(async (month: string) => {
		const error = options.fails?.[month];
		if (error) throw error;
		return {};
	});
	const service = new PayrollDraftsService(
		{ prepare } as never,
		{ months: async () => options.runs ?? [] },
		{ lockedMonths: async () => options.locked ?? ['2026-11'] },
		{
			getProfile: async () =>
				options.booksStartOn === undefined ? null : ({ booksStartOn: options.booksStartOn } as never),
		},
	);
	return { service, prepare };
}

describe('the last month a draft is due for (PE-D1)', () => {
	afterEach(() => void vi.unstubAllEnvs());

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'is the month just ended, from 06:00 on the 1st in India, and any later day, on a server in %s',
		(zone) => {
			vi.stubEnv('TZ', zone);
			expect(lastMonthDue(ist('2026-12-01T05:59:59'))).toBe('2026-10');
			expect(lastMonthDue(ist('2026-12-01T06:00:00'))).toBe('2026-11');
			// 00:30 to 05:30 on the 2nd in India is still the 1st in UTC.
			expect(lastMonthDue(ist('2026-12-02T01:00:00'))).toBe('2026-11');
			expect(lastMonthDue(ist('2026-12-31T23:59:59'))).toBe('2026-11');
			expect(lastMonthDue(ist('2027-01-01T05:00:00'))).toBe('2026-11');
			expect(lastMonthDue(ist('2027-01-01T07:00:00'))).toBe('2026-12');
			expect(lastMonthDue(ist('2028-02-29T07:00:00'))).toBe('2028-01');
			expect(lastMonthDue(ist('2028-03-01T07:00:00'))).toBe('2028-02');
		},
	);
});

describe('the drafts job (PE1)', () => {
	it('prepares the month once its attendance is locked, and nothing before 06:00, over a run, or before the lock', async () => {
		const made = build();
		expect(await made.service.makeDue(ist('2026-12-01T06:15:00'))).toEqual(['2026-11']);
		expect(made.prepare).toHaveBeenCalledWith('2026-11', ist('2026-12-01T06:15:00'));
		expect(await build().service.makeDue(ist('2026-12-01T05:00:00'))).toEqual([]);
		expect(await build({ runs: ['2026-11'] }).service.makeDue(ist('2026-12-03T06:00:00'))).toEqual([]);
		expect(await build({ locked: [] }).service.makeDue(ist('2026-12-03T06:00:00'))).toEqual([]);
	});

	it('drafts a month locked late, however late, the oldest first, and never one from before the books', async () => {
		const late = build({
			locked: ['2026-08', '2026-10', '2026-11', '2026-12', '2027-01'],
			runs: ['2026-11'],
			booksStartOn: '2026-10-01',
		});
		expect(await late.service.makeDue(ist('2027-01-05T09:00:00'))).toEqual(['2026-10', '2026-12']);
		expect(late.prepare.mock.calls.map(([month]) => month)).toEqual(['2026-10', '2026-12']);
		// No day set for the books: every locked month counts.
		const unset = build({ locked: ['2026-08'], booksStartOn: null });
		expect(await unset.service.makeDue(ist('2027-01-05T09:00:00'))).toEqual(['2026-08']);
	});

	it('logs a draft it could not make and goes on with the next month', async () => {
		const { service } = build({
			locked: ['2026-10', '2026-11'],
			fails: { '2026-10': new Error('payroll_state_rules_missing') },
		});
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		expect(await service.makeDue(ist('2026-12-01T06:15:00'))).toEqual(['2026-11']);
		expect(warn).toHaveBeenCalledWith('Draft for 2026-10 not made: payroll_state_rules_missing');
		warn.mockRestore();
	});
});

describe('the job’s schedule', () => {
	it('registers under the payroll-drafts lease every 15 minutes, and says which month it drafted', async () => {
		const { service } = build();
		const jobs = { register: vi.fn() };
		Object.assign(service, { jobs });
		service.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'payroll-drafts', every: PAYROLL_DRAFT_SWEEP_MS });
		const made = vi
			.spyOn(service, 'makeDue')
			.mockResolvedValueOnce(['2026-10', '2026-11'])
			.mockResolvedValueOnce([]);
		await expect(job.run({} as never)).resolves.toBe('drafted 2026-10, 2026-11');
		await expect(job.run({} as never)).resolves.toBeUndefined();
		expect(made).toHaveBeenCalledTimes(2);
		build().service.onModuleInit();
	});
});
