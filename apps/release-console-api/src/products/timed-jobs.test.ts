import type { OpsTimedJobRunView, OpsTimedJobView, ProductTab } from '@saha-textile/release-console-contracts';
import { productTabSchema } from '@saha-textile/release-console-contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ProductCtx } from './kit.js';
import { cronScreen, saidWords, tookWords } from './timed-jobs.js';

/** 10:05 in India. */
const AT = '2026-12-22T04:35:00.000Z';
const minutes = (n: number) => new Date(Date.parse(AT) + n * 60_000).toISOString();

const job = (name: string, given: Partial<OpsTimedJobView> = {}): OpsTimedJobView => ({
	job: name,
	title: `The ${name} job`,
	about: `What ${name} does`,
	group: 'Shop and admin',
	runs: 'every hour, on whichever API copy is free first',
	quiet: false,
	state: 'done',
	startedAt: minutes(-24),
	ms: 1_400,
	by: 'api-1',
	said: '',
	cutShortBy: null,
	nextAt: minutes(36),
	late: false,
	...given,
});
const run = (given: Partial<OpsTimedJobRunView> = {}): OpsTimedJobRunView => ({
	startedAt: minutes(-24),
	ms: 1_100,
	by: 'api-1',
	outcome: 'done',
	said: 'PayPal listed 1; 0 drafted',
	...given,
});

const TOTALS = { runs: 336, failed: 2, cutShort: 1, usualMs: 1_100, longestMs: 10_200 };

/** The screen over these jobs; `one` changes the answer about a single job. */
function over(jobs: OpsTimedJobView[], one: Record<string, unknown> = {}, id: string | null = null) {
	const shopOps = vi.fn(async (_kind: string, name?: string) =>
		name
			? {
					at: AT,
					job: jobs.find((j) => j.job === name),
					keptDays: 14,
					totals: TOTALS,
					wrong: [],
					latest: [],
					...one,
				}
			: { at: AT, failedLastDay: 1, jobs },
	);
	const read = async (tab: 'list' | 'detail') => {
		const answer = productTabSchema.parse(await cronScreen.tabs[tab]?.({ id, shopOps } as unknown as ProductCtx));
		return answer as Extract<ProductTab, { type: 'view' }>;
	};
	return { read, shopOps };
}
const rowOf = async (given: Partial<OpsTimedJobView>) => {
	const { view } = await over([job('a', given)]).read('list');
	const row = view.tables.flatMap((t) => t.rows)[0];
	const cells: Record<string, unknown> = row?.cells ?? {};
	return { ...cells, result: cells['result'], tone: row?.tone, table: view.tables.find((t) => t.rows.length)?.title };
};

describe('Run › Data › Schedules: all jobs', () => {
	it('puts the jobs that need a look first, then the others under their headings', async () => {
		const { view } = await over([
			job('disputes', { state: 'failed', said: 'PayPal did not answer', ms: 10_200, by: 'api-2' }),
			job('cards', { cutShortBy: 'api-2' }),
			job('payments', { state: 'running', ms: null, startedAt: AT }),
			job('late', { late: true, nextAt: minutes(-24) }),
			job('photos', { group: 'Photos, search and reports', by: 'worker-1' }),
		]).read('list');
		expect(view.stats).toEqual([
			{ label: 'Timed jobs', value: '5', sub: '' },
			{ label: 'Failed', value: '1', sub: 'in the last 24 hours' },
			{ label: 'Late', value: '1', sub: 'not started on time' },
			{ label: 'Running now', value: '1', sub: '' },
		]);
		expect(view.tables.map((t) => [t.title, t.opens, t.rows.map((r) => [r.id, r.tone])])).toEqual([
			[
				'Needs a look',
				true,
				[
					['disputes', 'red'],
					['cards', 'amber'],
					['late', 'amber'],
				],
			],
			['Shop and admin', true, [['payments', 'cy']]],
			['Photos, search and reports', true, [['photos', null]]],
		]);
		expect(view.tables[0]?.rows[0]?.cells).toEqual({
			job: 'The disputes job',
			last: '09:41 (24 min ago)',
			took: '10.2 s',
			by: 'api-2',
			result: 'Failed: PayPal did not answer',
			next: '10:41 (in 36 min)',
		});
		expect(view.tables[0]?.empty).toBe('Every job ran on time and did its work.');
	});

	it('says how each last run ended', async () => {
		expect(await rowOf({ state: 'never', startedAt: null, ms: null, by: null, nextAt: null })).toMatchObject({
			last: '—',
			took: '—',
			by: '—',
			result: 'Not run yet',
			next: '—',
		});
		expect((await rowOf({ state: 'running' })).result).toBe('Running');
		expect((await rowOf({ state: 'nothing' })).result).toBe('Nothing to do');
		expect((await rowOf({ said: '2 delivered' })).result).toBe('2 delivered');
		expect((await rowOf({ said: '{"sent":2}' })).result).toBe('Done');
		expect((await rowOf({})).result).toBe('Done');
		expect(await rowOf({ state: 'failed' })).toMatchObject({ result: 'Failed', table: 'Needs a look' });
		expect((await rowOf({ said: 'x'.repeat(200) })).result).toHaveLength(80);
		expect(await rowOf({ cutShortBy: 'api-2' })).toMatchObject({
			result: 'Cut short on api-2, then done on api-1',
			tone: 'amber',
		});
		expect(await rowOf({ state: 'cut-short', by: null })).toMatchObject({
			result: 'Cut short on its copy, not run again yet',
			tone: 'amber',
		});
	});

	it('gives times in India, with the date on another day', async () => {
		expect(await rowOf({ startedAt: AT, nextAt: AT })).toMatchObject({
			last: '10:05 (now)',
			next: '10:05 (in 0 min)',
		});
		expect(await rowOf({ startedAt: minutes(-60 * 7), nextAt: minutes(60 * 16) })).toMatchObject({
			last: '03:05 (7 h ago)',
			next: '23 Dec 02:05 (in 16 h)',
		});
		expect(await rowOf({ startedAt: minutes(-60 * 30), nextAt: minutes(60 * 24 * 5) })).toMatchObject({
			last: '21 Dec 04:05 (1 d ago)',
			next: '27 Dec 10:05 (in 5 d)',
		});
		expect(await rowOf({ nextAt: minutes(-1) })).toMatchObject({ next: '10:04 (now)' });
		expect(await rowOf({ nextAt: minutes(-24), late: true })).toMatchObject({ next: '09:41 (24 min late)' });
	});
});

describe('Run › Data › Schedules: one job', () => {
	it('shows its totals, what it does, what went wrong and its latest runs, with a picker of every job', async () => {
		const jobs = [job('cards'), job('disputes', { state: 'failed' })];
		const lost = run({ outcome: 'lost', ms: null, by: 'api-2', said: 'api-2 stopped part-way' });
		const failed = run({ outcome: 'failed', said: '' });
		const { read, shopOps } = over(jobs, { wrong: [failed, lost], latest: [run()] });
		const { view, picker } = await read('detail');
		// No job named: the first that needs a look.
		expect(shopOps).toHaveBeenLastCalledWith('timed-jobs', 'disputes');
		expect(picker).toEqual({
			label: 'Job',
			value: 'disputes',
			options: [
				{ value: 'cards', label: 'The cards job' },
				{ value: 'disputes', label: 'The disputes job' },
			],
		});
		expect(view.head).toEqual({ name: 'The disputes job', status: 'last run failed', tone: 'red' });
		expect(view.stats.map((s) => [s.label, s.value, s.sub])).toEqual([
			['Runs', '336', 'in 14 days'],
			['Failed', '2', ''],
			['Cut short', '1', ''],
			['Usual time', '1.1 s', 'longest 10.2 s'],
		]);
		expect(view.facts.map(([label, value]) => [label, value])).toEqual([
			['What it does', 'What disputes does'],
			['Runs', 'every hour, on whichever API copy is free first'],
			['Next run', '10:41 (in 36 min)'],
			['Kept for', '14 days'],
			['Name in the code', 'disputes'],
		]);
		expect(view.tables[0]?.rows.map((r) => [Object.values(r.cells), r.tone])).toEqual([
			[['22 Dec 09:41', '1.1 s', 'api-1', 'Failed', '—'], 'red'],
			[['22 Dec 09:41', '—', 'api-2', 'Cut short', 'api-2 stopped part-way'], 'amber'],
		]);
		expect(view.tables[1]?.rows[0]).toMatchObject({ id: '', tone: null, cells: { result: 'Done' } });
		expect(view.notes[0]?.text).toBe('3 runs went wrong in 14 days; the newest 2 are listed.');
	});

	it('says what a quiet job keeps, and how each job stands', async () => {
		const standing = async (given: Partial<OpsTimedJobView>, one = {}) =>
			(
				await over(
					[job('a', given)],
					{ totals: { ...TOTALS, failed: 0, cutShort: 0, longestMs: null }, ...one },
					'a',
				).read('detail')
			).view;
		const quiet = await standing({ quiet: true });
		expect(quiet.stats[0]?.sub).toBe('kept, in 14 days');
		expect(quiet.stats[3]?.sub).toBe('');
		expect(quiet.facts[3]?.[1]).toBe('14 days; a run that found nothing to do is not kept');
		expect(quiet.notes).toEqual([]);
		expect(quiet.head?.status).toBe('last run went well');
		expect((await standing({ state: 'cut-short' })).head?.status).toBe('last run cut short');
		expect((await standing({ late: true })).head?.status).toBe('late');
		expect((await standing({ state: 'running' })).head?.status).toBe('running');
		expect((await standing({ state: 'never' })).head?.status).toBe('not run yet');
	});

	it('opens the first job when none needs a look, and says when the shop runs none', async () => {
		const { read, shopOps } = over([job('a'), job('b')]);
		await read('detail');
		expect(shopOps).toHaveBeenLastCalledWith('timed-jobs', 'a');
		expect((await over([]).read('detail')).view.notes[0]?.text).toBe('The shop runs no timed jobs.');
	});
});

describe('its words', () => {
	it('say how long a run took', () => {
		expect([null, 20, 100, 2_000, 9_960, 10_200, 12_040, 48_000, 59_700, 125_000].map(tookWords)).toEqual([
			'—',
			'under 0.1 s',
			'0.1 s',
			'2.0 s',
			'10 s',
			'10.2 s',
			'12 s',
			'48 s',
			'1 min 0 s',
			'2 min 5 s',
		]);
	});

	it('read a run’s data as words, and leave its own words alone', () => {
		expect(saidWords('')).toBe('—');
		expect(saidWords('issued 0, sent 1')).toBe('issued 0, sent 1');
		expect(
			saidWords('{"sent":1,"insightSetId":"set-9","live":true,"held":false,"posters":{"copied":2},"last":null}'),
		).toBe('sent 1, insight set id set 9, live yes, held no, posters {"copied":2}');
		expect(saidWords('{"skipped":"not_configured"}')).toBe('skipped not configured');
		expect(saidWords('3')).toBe('3');
		expect(saidWords('null')).toBe('null');
		expect(saidWords('[1,2]')).toBe('[1,2]');
		expect(saidWords('{}')).toBe('—');
		expect(saidWords('{"cut at its longest kept')).toBe('{"cut at its longest kept');
	});
});
