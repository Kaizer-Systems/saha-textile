import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { NotFoundException } from '@nestjs/common';
import { OpsTimedJobRuns, OpsTimedJobs } from '@saha-textile/contracts';
import type { JobRun, TimedJobHistoryPort, TimedJobState } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { defineJob, type JobDefinition } from '../infra/cluster';
import { WORKER_TIMED_JOBS } from '../worker/timed-jobs';
import { OpsTimedJobsController } from './ops-timed-jobs.controller';
import { TIMED_JOB_WORDS } from './timed-job-words';
import { RUNS_SHOWN, TimedJobsService, whenWords } from './timed-jobs.service';

/** 10:05 in India. */
const NOW = new Date('2026-12-22T04:35:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MINUTE = 60_000;

const job = (name: string, given: Partial<JobDefinition> = {}): JobDefinition =>
	defineJob({ name, every: 60 * MINUTE, leaseMs: 60_000, run: async () => undefined, ...given } as JobDefinition);

const state = (of: string, given: Partial<TimedJobState> = {}): TimedJobState => ({
	job: of,
	ranBy: 'api-2:1:0a1b2c3d',
	startedAt: ago(24 * MINUTE),
	endedAt: ago(24 * MINUTE - 1_000),
	heldUntil: null,
	nextRunAt: new Date(NOW.getTime() + 36 * MINUTE),
	...given,
});
const run = (of: string, given: Partial<JobRun> = {}): JobRun => ({
	id: `${of}:t`,
	job: of,
	holder: 'api-2:1:0a1b2c3d',
	token: 't',
	startedAt: ago(24 * MINUTE),
	finishedAt: ago(24 * MINUTE - 1_000),
	ms: 1_000,
	outcome: 'done',
	detail: '',
	...given,
});

const PAYPAL = 'paypal-disputes';
/** The service over given jobs, states and kept runs (newest first). */
function serviceOver(
	definitions: JobDefinition[],
	states: TimedJobState[] = [],
	kept: JobRun[] = [],
	schedules: Array<{ scheduler: string; nextAt: Date }> = [],
) {
	const history: TimedJobHistoryPort = {
		// The database's clock is the test's moment.
		states: vi.fn(async (names) => ({ at: NOW, states: states.filter((one) => names.includes(one.job)) })),
		runs: vi.fn(async (name, limit, wrongOnly) =>
			kept.filter((one) => one.job === name && (!wrongOnly || one.outcome !== 'done')).slice(0, limit),
		),
		totals: vi.fn(async () => ({ runs: 336, failed: 2, cutShort: 1, usualMs: 1_100, longestMs: 10_200 })),
		failedSince: vi.fn(async () => 1),
	};
	const service = new TimedJobsService({ definitions: () => definitions } as never, history, {
		schedules: async () => schedules,
	});
	const one = async (name: string) => {
		const answer = OpsTimedJobs.parse(await service.list());
		return answer.jobs.find((found) => found.job === name);
	};
	return { service, history, one };
}

describe('the timed jobs’ words', () => {
	it('name every job the API registers and the worker runs', () => {
		const source = join(__dirname, '..');
		const defined = readdirSync(source, { recursive: true, encoding: 'utf8' })
			.filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
			.flatMap((file) => [
				...readFileSync(join(source, file), 'utf8').matchAll(/defineJob\(\{\s*name: '([a-z0-9-]+)'/g),
			])
			.map((match) => match[1] as string);
		expect(defined.length).toBeGreaterThanOrEqual(11);
		const all = [...defined, ...WORKER_TIMED_JOBS.map((one) => one.job)].sort();
		expect(Object.keys(TIMED_JOB_WORDS).sort()).toEqual(all);
	});

	it('say when a job runs', () => {
		expect([2_000, 90_000, 60_000, 15 * MINUTE, 60 * MINUTE, 500].map((every) => whenWords({ every }))).toEqual([
			'every 2 seconds',
			'every 90 seconds',
			'every minute',
			'every 15 minutes',
			'every hour',
			'every second',
		]);
		expect(whenWords({ pattern: '30 3 * * *' })).toBe('every day at 03:30');
		expect(whenWords({ pattern: '0 4 * * 1' })).toBe('every Monday at 04:00');
	});
});

describe('the timed jobs read', () => {
	it('lists the API’s jobs and the worker’s, those never run too, in the page’s order', async () => {
		const { service, history } = serviceOver([job('unknown-round'), job('gift-card-round'), job(PAYPAL)]);
		const answer = OpsTimedJobs.parse(await service.list());
		expect(answer.jobs.map((one) => one.job).slice(0, 3)).toEqual([
			PAYPAL,
			'gift-card-round',
			'worker-insights-refresh',
		]);
		expect(answer.jobs).toHaveLength(3 + WORKER_TIMED_JOBS.length);
		expect(answer.jobs[0]).toEqual({
			job: PAYPAL,
			title: 'PayPal disputes',
			about: 'Reads new disputes from PayPal and makes a draft entry for each',
			group: 'Shop and admin',
			runs: 'every hour, on whichever API copy is free first',
			quiet: false,
			state: 'never',
			startedAt: null,
			ms: null,
			by: null,
			said: '',
			cutShortBy: null,
			nextAt: null,
			late: false,
		});
		// A job without words yet keeps its name, last in the list.
		expect(answer.jobs.at(-1)).toMatchObject({ job: 'unknown-round', title: 'unknown-round', about: '' });
		expect(answer.jobs.find((one) => one.job === 'worker-media-gc')).toMatchObject({
			group: 'Photos, search and reports',
			runs: 'every day at 03:30, on whichever worker copy is free first',
		});
		expect(answer.failedLastDay).toBe(1);
		expect(history.failedSince).toHaveBeenCalledWith(ago(24 * 60 * MINUTE));
	});

	it('shows how the last run ended: failed, done with its words, or nothing to do', async () => {
		const said = 'PayPal refused someone@example.test';
		const failed = await serviceOver(
			[job(PAYPAL)],
			[state(PAYPAL)],
			[run(PAYPAL, { outcome: 'failed', detail: said, ms: 10_200 })],
		).one(PAYPAL);
		expect(failed).toMatchObject({ state: 'failed', by: 'api-2', ms: 10_200, late: false, cutShortBy: null });
		expect(failed?.said).toMatch(/^PayPal refused s\*\*\*@example\.test$/);
		expect(failed?.nextAt).toBe('2026-12-22T05:11:00.000Z');
		expect(
			await serviceOver([job(PAYPAL)], [state(PAYPAL)], [run(PAYPAL, { detail: '1 drafted' })]).one(PAYPAL),
		).toMatchObject({ state: 'done', said: '1 drafted' });
		expect(await serviceOver([job(PAYPAL)], [state(PAYPAL)], [run(PAYPAL)]).one(PAYPAL)).toMatchObject({
			state: 'nothing',
		});
	});

	it('shows a run going on, with the next one it will plan', async () => {
		const held = { startedAt: ago(1_000), endedAt: null, heldUntil: new Date(NOW.getTime() + 60_000) };
		const running = await serviceOver(
			[job(PAYPAL)],
			[state(PAYPAL, { ...held, nextRunAt: ago(10 * MINUTE) })],
			[run(PAYPAL)],
		).one(PAYPAL);
		expect(running).toMatchObject({ state: 'running', ms: null, late: false });
		expect(running?.nextAt).toBe(new Date(NOW.getTime() - 1_000 + 60 * MINUTE).toISOString());
		const nightly = job('sandbox-nightly-reset', {
			every: undefined,
			at: () => new Date('2026-12-22T21:30:00.000Z'),
		} as never);
		expect(
			await serviceOver([nightly], [state('sandbox-nightly-reset', held)]).one('sandbox-nightly-reset'),
		).toMatchObject({
			runs: 'every day at 03:00, on whichever API copy is free first',
			nextAt: '2026-12-22T21:30:00.000Z',
		});
		const unnamed = job('set-times', { every: undefined, at: () => NOW } as never);
		expect(await serviceOver([unnamed]).one('set-times')).toMatchObject({
			runs: 'at set times, on whichever API copy is free first',
		});
	});

	it('shows a run cut short: not run again yet, taken over, and the run after it', async () => {
		const lapsed = state(PAYPAL, { endedAt: null, heldUntil: ago(MINUTE), nextRunAt: ago(25 * MINUTE) });
		expect(await serviceOver([job(PAYPAL)], [lapsed]).one(PAYPAL)).toMatchObject({
			state: 'cut-short',
			by: 'api-2',
			ms: null,
			late: true,
		});
		// Giving the lease back failed after its row was written: the row says how it ended.
		expect(
			await serviceOver([job(PAYPAL)], [lapsed], [run(PAYPAL, { detail: 'done all the same' })]).one(PAYPAL),
		).toMatchObject({ state: 'done' });
		expect(
			await serviceOver([job(PAYPAL)], [state(PAYPAL)], [run(PAYPAL, { outcome: 'lost' })]).one(PAYPAL),
		).toMatchObject({ state: 'cut-short', cutShortBy: null });
		const again = await serviceOver(
			[job(PAYPAL)],
			[state(PAYPAL)],
			[
				run(PAYPAL, { holder: 'api-1:1:99999999', detail: 'sent 1' }),
				run(PAYPAL, { outcome: 'lost', startedAt: ago(30 * MINUTE), finishedAt: ago(25 * MINUTE), ms: null }),
			],
		).one(PAYPAL);
		expect(again).toMatchObject({ state: 'done', by: 'api-1', cutShortBy: 'api-2' });
	});

	it('reads a quiet job’s good run from its lease, and drops a cut-short run once later ones went well', async () => {
		const quiet = job('undo-send', { every: 2_000, record: 'work-only' });
		const lost = run('undo-send', { outcome: 'lost', startedAt: ago(26 * MINUTE), finishedAt: ago(25 * MINUTE) });
		expect(await serviceOver([quiet], [state('undo-send')], [lost]).one('undo-send')).toMatchObject({
			state: 'nothing',
			quiet: true,
			ms: 1_000,
			cutShortBy: 'api-2',
		});
		const later = state('undo-send', { startedAt: ago(1_000), endedAt: null, ranBy: null });
		expect(await serviceOver([quiet], [later], [lost]).one('undo-send')).toMatchObject({
			state: 'nothing',
			by: null,
			ms: null,
			cutShortBy: null,
		});
	});

	it('takes the worker’s next runs from its queue, and calls a job late two minutes after its time', async () => {
		const name = 'worker-search-outbox';
		const good = state(name, { ranBy: 'worker:worker-1:1:0a1b2c3d:9f8e7d6c', nextRunAt: null });
		const due = (nextAt: Date) => [{ scheduler: 'search-outbox', nextAt }];
		expect(await serviceOver([], [good], [], due(ago(2 * MINUTE))).one(name)).toMatchObject({
			state: 'done',
			by: 'worker-1',
			late: false,
		});
		expect(await serviceOver([], [good], [], due(ago(2 * MINUTE + 1))).one(name)).toMatchObject({ late: true });
		// The queue did not answer: no next run to show, and nothing called late.
		expect(await serviceOver([], [good]).one(name)).toMatchObject({ nextAt: null, late: false });
		expect(
			await serviceOver([], [state('worker-media-gc')], [run('worker-media-gc')]).one('worker-media-gc'),
		).toMatchObject({ state: 'done' });
		// Never run: its lease is due from the start of time, which is no date to show.
		const fresh = state('worker-safety-net', { startedAt: null, endedAt: null, nextRunAt: new Date(0) });
		expect(await serviceOver([], [fresh]).one('worker-safety-net')).toMatchObject({ state: 'never', nextAt: null });
	});

	it('answers one job with its totals, what went wrong and its latest runs; 404 for an unknown name', async () => {
		const kept = [run(PAYPAL, { detail: 'PayPal listed 1; 0 drafted' }), run(PAYPAL, { outcome: 'failed' })];
		const { service, history } = serviceOver([job(PAYPAL)], [state(PAYPAL)], kept);
		const controller = new OpsTimedJobsController(service);
		const answer = OpsTimedJobRuns.parse(await controller.one(PAYPAL));
		expect(answer).toMatchObject({ keptDays: 14, totals: { runs: 336, usualMs: 1_100 }, job: { job: PAYPAL } });
		expect(answer.latest.map((one) => one.outcome)).toEqual(['done', 'failed']);
		expect(answer.wrong).toEqual([
			{ startedAt: '2026-12-22T04:11:00.000Z', ms: 1_000, by: 'api-2', outcome: 'failed', said: '' },
		]);
		expect(history.runs).toHaveBeenCalledWith(PAYPAL, RUNS_SHOWN, true);
		expect(OpsTimedJobRuns.parse(await service.one('worker-zip-sweep')).job.title).toBe('Old photo downloads');
		const gone: unknown = await controller.one('nothing').catch((error: unknown) => error);
		expect(gone).toBeInstanceOf(NotFoundException);
		expect((gone as NotFoundException).getResponse()).toMatchObject({
			issues: [{ code: 'timed_job_not_found', message: 'No server here runs a timed job of that name.' }],
		});
		expect((await controller.list()).jobs.length).toBeGreaterThan(1);
	});
});
