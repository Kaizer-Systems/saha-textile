/**
 * Run › Data › Schedules (brief "Timed jobs", approved 22 Dec 2026): every job the shop runs by the clock, with the
 * copy that ran it last, when, for how long and what came of it, and one job's runs of the last 14 days. Read from the
 * shop API's operations address of the environment the console is on; nothing here changes a job. Times are India's.
 */
import {
	type OpsTimedJobRunView,
	type OpsTimedJobView,
	type Tone,
	opsTimedJobRunsSchema,
	opsTimedJobsSchema,
} from '@saha-textile/release-console-contracts';

import { type ProductScreen, col, fact, note, row, stat, table, view } from './kit.js';

/** The list reads again every minute, as Job queues does. */
export const TIMED_JOBS_REFRESH_MS = 60_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const india = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'Asia/Kolkata',
	day: '2-digit',
	month: 'short',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});
/** `22 Dec` and `09:41`, in India. */
function indian(at: number): { day: string; time: string } {
	const part = Object.fromEntries(india.formatToParts(at).map(({ type, value }) => [type, value]));
	return { day: `${part['day']} ${part['month']?.slice(0, 3)}`, time: `${part['hour']}:${part['minute']}` };
}
const dated = (iso: string): string => {
	const { day, time } = indian(Date.parse(iso));
	return `${day} ${time}`;
};

/** `24 min`, `7 h`, `1 d`. */
const span = (ms: number): string =>
	ms < HOUR
		? `${Math.floor(ms / MINUTE)} min`
		: ms < DAY
			? `${Math.floor(ms / HOUR)} h`
			: `${Math.floor(ms / DAY)} d`;

/** `09:41 (24 min ago)`; a run of another day carries its date. */
function lastWords(iso: string | null, now: number): string {
	if (!iso) return '—';
	const at = Date.parse(iso);
	const { day, time } = indian(at);
	const past = Math.max(0, now - at);
	return `${day === indian(now).day ? '' : `${day} `}${time} (${past < MINUTE ? 'now' : `${span(past)} ago`})`;
}

function nextWords(job: OpsTimedJobView, now: number): string {
	if (!job.nextAt) return '—';
	const at = Date.parse(job.nextAt);
	const { day, time } = indian(at);
	const wait = job.late ? `${span(now - at)} late` : at < now ? 'now' : `in ${span(at - now)}`;
	return `${day === indian(now).day ? '' : `${day} `}${time} (${wait})`;
}

/** `10.2 s`, `48 s`, `2 min 5 s`; under a tenth of a second says so. */
export function tookWords(ms: number | null): string {
	if (ms === null) return '—';
	if (ms < 100) return 'under 0.1 s';
	const seconds = ms / 1000;
	if (seconds < 20) return `${seconds < 9.95 ? seconds.toFixed(1) : Math.round(seconds * 10) / 10} s`;
	const whole = Math.round(seconds);
	return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

const plain = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const valueWords = (value: unknown): string =>
	typeof value === 'string'
		? value.replace(/[_-]+/g, ' ')
		: typeof value === 'boolean'
			? value
				? 'yes'
				: 'no'
			: typeof value === 'object'
				? JSON.stringify(value)
				: String(value);

/** What a run answered as data (`{"sent":1,"held":0}`), or undefined when it said words. */
function dataOf(said: string): unknown {
	try {
		return JSON.parse(said) as unknown;
	} catch {
		// Words, or data cut at its longest kept length.
		return undefined;
	}
}

/** What a run said, readable: `sent 1, held 0` for data, its own words otherwise. */
export function saidWords(said: string): string {
	if (!said) return '—';
	const data = dataOf(said);
	if (data === undefined) return said;
	if (typeof data !== 'object' || data === null || Array.isArray(data)) return valueWords(data);
	const pairs = Object.entries(data).filter(([, value]) => value !== null);
	return pairs.map(([key, value]) => `${plain(key)} ${valueWords(value)}`).join(', ') || '—';
}

const SHORT = 80;
const short = (words: string) => (words.length > SHORT ? `${words.slice(0, SHORT - 1)}…` : words);

function resultWords(job: OpsTimedJobView): string {
	const by = job.by ?? 'its copy';
	if (job.state === 'never') return 'Not run yet';
	if (job.state === 'running') return 'Running';
	if (job.state === 'cut-short') return `Cut short on ${by}, not run again yet`;
	if (job.state === 'failed') return short(job.said ? `Failed: ${job.said}` : 'Failed');
	if (job.cutShortBy) return `Cut short on ${job.cutShortBy}, then done on ${by}`;
	if (job.state === 'nothing') return 'Nothing to do';
	// A figure or a record of what was done is on the job's own page; the list says it went well.
	return job.said && dataOf(job.said) === undefined ? short(job.said) : 'Done';
}

const troubled = (job: OpsTimedJobView): Tone =>
	job.state === 'failed' ? 'red' : job.state === 'cut-short' || job.cutShortBy || job.late ? 'amber' : null;

const LIST = [
	col('job', 'Job'),
	col('last', 'Last run', true),
	col('took', 'Took', true),
	col('by', 'Ran on', true),
	col('result', 'Result'),
	col('next', 'Next run', true),
];

const listRow = (job: OpsTimedJobView, now: number) =>
	row(
		job.job,
		job.title,
		{
			job: job.title,
			last: lastWords(job.startedAt, now),
			took: tookWords(job.ms),
			by: job.by ?? '—',
			result: resultWords(job),
			next: nextWords(job, now),
		},
		troubled(job) ?? (job.state === 'running' ? 'cy' : null),
	);

const OUTCOMES: Record<OpsTimedJobRunView['outcome'], { words: string; tone: Tone }> = {
	done: { words: 'Done', tone: null },
	failed: { words: 'Failed', tone: 'red' },
	lost: { words: 'Cut short', tone: 'amber' },
};

const RUNS = [
	col('at', 'Started', true),
	col('took', 'Took', true),
	col('by', 'Ran on', true),
	col('result', 'Result'),
	col('said', 'What it said'),
];

const runRow = (run: OpsTimedJobRunView) =>
	row(
		'',
		dated(run.startedAt),
		{
			at: dated(run.startedAt),
			took: tookWords(run.ms),
			by: run.by,
			result: OUTCOMES[run.outcome].words,
			said: saidWords(run.said),
		},
		OUTCOMES[run.outcome].tone,
	);

/** How the job's last run ended, as its card's chip says it. */
function standing(job: OpsTimedJobView): { status: string; tone: Tone } {
	if (job.state === 'failed') return { status: 'last run failed', tone: 'red' };
	if (job.state === 'cut-short') return { status: 'last run cut short', tone: 'amber' };
	if (job.late) return { status: 'late', tone: 'amber' };
	if (job.state === 'running') return { status: 'running', tone: 'cy' };
	if (job.state === 'never') return { status: 'not run yet', tone: 'muted' };
	return { status: 'last run went well', tone: 'ok' };
}

export const cronScreen: ProductScreen = {
	vendor: 'shop',
	byEnvironment: true,
	refreshMs: TIMED_JOBS_REFRESH_MS,
	tabs: {
		list: async (ctx) => {
			const all = opsTimedJobsSchema.parse(await ctx.shopOps('timed-jobs'));
			const now = Date.parse(all.at);
			const rows = (jobs: OpsTimedJobView[]) => jobs.map((job) => listRow(job, now));
			const well = all.jobs.filter((job) => !troubled(job));
			return view({
				stats: [
					stat('Timed jobs', all.jobs.length),
					stat('Failed', all.failedLastDay, 'in the last 24 hours'),
					stat('Late', all.jobs.filter((job) => job.late).length, 'not started on time'),
					stat('Running now', all.jobs.filter((job) => job.state === 'running').length),
				],
				tables: [
					table(
						'Needs a look',
						LIST,
						rows(all.jobs.filter(troubled)),
						'Every job ran on time and did its work.',
						true,
					),
					...[...new Set(all.jobs.map((job) => job.group))].map((group) =>
						table(
							group,
							LIST,
							rows(well.filter((job) => job.group === group)),
							'All of these need a look: they are listed above.',
							true,
						),
					),
				],
			});
		},
		detail: async (ctx) => {
			const all = opsTimedJobsSchema.parse(await ctx.shopOps('timed-jobs')).jobs;
			const chosen = all.find((job) => job.job === ctx.id) ?? all.find(troubled) ?? all[0];
			if (!chosen) return view({ notes: [note('The shop runs no timed jobs.', 'muted')] });
			const one = opsTimedJobRunsSchema.parse(await ctx.shopOps('timed-jobs', chosen.job));
			const { job, totals } = one;
			const days = `${one.keptDays} days`;
			const wrong = totals.failed + totals.cutShort;
			return view(
				{
					head: { name: job.title, ...standing(job) },
					stats: [
						stat('Runs', totals.runs, job.quiet ? `kept, in ${days}` : `in ${days}`),
						stat('Failed', totals.failed),
						stat('Cut short', totals.cutShort),
						stat(
							'Usual time',
							tookWords(totals.usualMs),
							totals.longestMs === null ? '' : `longest ${tookWords(totals.longestMs)}`,
						),
					],
					facts: [
						fact('What it does', job.about),
						fact('Runs', job.runs),
						fact('Next run', nextWords(job, Date.parse(one.at))),
						fact('Kept for', job.quiet ? `${days}; a run that found nothing to do is not kept` : days),
						fact('Name in the code', job.job),
					],
					tables: [
						table('Went wrong', RUNS, one.wrong.map(runRow), `Nothing went wrong in the last ${days}.`),
						table('Latest runs', RUNS, one.latest.map(runRow), 'No run is kept yet.'),
					],
					notes:
						wrong > one.wrong.length
							? [note(`${wrong} runs went wrong in ${days}; the newest ${one.wrong.length} are listed.`)]
							: [],
				},
				{
					label: 'Job',
					value: job.job,
					options: all.map(({ job: value, title: label }) => ({ value, label })),
				},
			);
		},
	},
};
