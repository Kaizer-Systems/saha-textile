import { describe, expect, it } from 'vitest';

import type { LayoutFile, LayoutFinding } from './layout.js';
import type { LayoutPlanAnswer } from './layout-screen.js';
import {
	MOVE_WATCH_LEAST_JOBS,
	MOVE_WATCH_LEAST_REQUESTS,
	tooFew,
	JOB_QUEUES_COUNTED,
	MOVE_WATCH_LINES,
	failuresHover,
	queueWords,
	acceptedLine,
	acceptedTitle,
	acceptedWarningsOf,
	dayMonth,
	layoutWatchSchema,
	watchVerdict,
	worseWords,
} from './layout-watch.js';

const VOL = 'mongo, redis and search on saha-textile-staging would sit on a server with no attached volume.';
const file = (servers: Record<string, string[]>): LayoutFile =>
	({
		version: 1,
		environment: 'staging',
		servers: Object.fromEntries(
			Object.entries(servers).map(([n, parts]) => [n, { region: 'blr1', size: 's-2vcpu-4gb', parts }]),
		),
	}) as LayoutFile;
const finding = (check: string, wording: string, level: 'stop' | 'warn' = 'warn', accepted = true): LayoutFinding =>
	({
		check,
		level,
		wording,
		why: '',
		accepted: accepted
			? {
					check,
					by: 'owner',
					date: '2026-12-07',
					reason: 'Staging keeps its data on the droplet until launch.',
					warning: wording,
				}
			: null,
	}) as LayoutFinding;
const answer = (findings: LayoutFinding[] | null, layout: LayoutFile | null): LayoutPlanAnswer =>
	({ layout, plan: findings ? { findings } : null }) as unknown as LayoutPlanAnswer;
const STAGING = file({ 'saha-textile-staging': ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'] });
const THREE = file({ 'web-1': ['shop', 'admin'], 'app-1': ['api', 'worker'], 'db-1': ['mongo', 'redis', 'search'] });

describe('accepted warnings from the saved layout (round-7 brief part B)', () => {
	it('reads B-D1’s warning: its server, parts, words now, hover and how it ends', () => {
		const by = acceptedWarningsOf(answer([finding('data-volume', VOL)], STAGING));
		expect([...by.keys()]).toEqual(['saha-textile-staging']);
		const a = by.get('saha-textile-staging')?.[0];
		expect(a).toEqual({
			check: 'data-volume',
			warning: VOL,
			date: '2026-12-07',
			reason: 'Staging keeps its data on the droplet until launch.',
			by: 'owner',
			ends: 'on its own, once a volume is attached',
			parts: ['mongo', 'redis', 'search'],
			what: 'mongo, redis and search with no attached volume',
			server: 'saha-textile-staging',
		});
		if (!a) throw new Error('read');
		expect(acceptedTitle(a)).toBe('mongo, redis and search with no attached volume · accepted 7 Dec');
		expect(acceptedLine(a)).toBe(
			'Accepted in writing on 7 Dec: mongo, redis and search sit on the server’s own disk, with no attached volume. Reason: “Staging keeps its data on the droplet until launch.” It ends on its own once a volume is attached.',
		);
		expect(dayMonth('2026-01-31')).toBe('31 Jan');
	});

	it('draws a warning naming no server on each server running its part, and others in the plan’s words', () => {
		const region = 'api and worker on app-1 (blr1) and mongo on db-1 (sgp1) would be in different regions.';
		const by = acceptedWarningsOf(
			answer(
				[
					finding('copies-one', 'One copy of the API instead of two.'),
					finding('copies-one', 'One copy of the shop instead of two.'),
					finding('server-memory', 'app-1 has 4 GB; its parts used 4.5 GB at peak last week.'),
					finding('api-db-same-region', region),
					finding('console-with-shop', 'console runs on app-1 beside production’s api.'),
					finding('new-check', 'db-1 would sit apart.'),
					finding('data-volume', VOL, 'warn', false),
					finding('part-twice', 'shop is placed on web-1 and app-1.', 'stop'),
				],
				THREE,
			),
		);
		const app = by.get('app-1') ?? [];
		expect(app.map((a) => [a.check, a.parts.join(' ')])).toEqual([
			['copies-one', 'api'],
			['server-memory', 'api worker'],
			['api-db-same-region', 'api worker'],
			['console-with-shop', 'api'],
		]);
		expect(by.get('web-1')?.map((a) => a.what)).toEqual(['one copy of the shop instead of two']);
		const [region1, unknown] = by.get('db-1') ?? [];
		expect(region1?.parts).toEqual(['mongo']);
		expect(app[2]?.what).toBe('api and worker on app-1 (blr1) and mongo on db-1 (sgp1) in different regions');
		expect(app[2]?.ends).toBe('on its own, once they share a region');
		expect(app[3]?.ends).toBe('on its own, once the console runs apart from the shop');
		expect(app[1]?.ends).toBe('on its own, once its parts fit its memory');
		expect(app[0]?.ends).toBe('on its own, once there are two copies again');
		expect(acceptedLine({ ...(app[2] as never), reason: 'Cheaper' })).toBe(
			'Accepted in writing on 7 Dec: api and worker on app-1 (blr1) and mongo on db-1 (sgp1) are in different regions. Reason: “Cheaper.” It ends on its own once they share a region.',
		);
		expect(acceptedLine({ ...(app[1] as never), reason: 'Why not!' })).toContain(
			': app-1 has 4 GB; its parts used 4.5 GB at peak last week. Reason: “Why not!”',
		);
		expect(unknown).toMatchObject({
			ends: 'on its own, once the layout meets the guideline',
			what: 'db-1 sit apart',
			parts: ['mongo', 'redis', 'search'],
		});
		expect(acceptedLine(unknown as never)).toContain(': db-1 sit apart. Reason');
	});

	it('shows nothing without a plan, a layout, or an acceptance (the badge goes when the warning no longer applies)', () => {
		expect(acceptedWarningsOf(null).size).toBe(0);
		expect(acceptedWarningsOf(answer([finding('data-volume', VOL)], null)).size).toBe(0);
		expect(acceptedWarningsOf(answer([finding('data-volume', VOL, 'warn', false)], STAGING)).size).toBe(0);
		expect(acceptedWarningsOf(answer(null, STAGING)).size).toBe(0);
	});
});

describe('the 30-minute watch after a move (round-7 brief part C)', () => {
	it('judges a line worse at twice the hour before and over its floor, higher when it grew, else the same', () => {
		expect(MOVE_WATCH_LINES.map((l) => l.floor)).toEqual([0.01, 10, 0.05, 100]);
		// C-D2: 7 of 88 against 1 of 210 a half hour.
		expect(watchVerdict(7 / 88, 1 / 210, 0.05)).toBe('worse');
		// 41 waiting against 4 on average: grew, under 100.
		expect(watchVerdict(41, 4, 100)).toBe('higher');
		expect(watchVerdict(0.0004, 0.0005, 0.01)).toBe('same');
		expect(watchVerdict(3, 3, 10)).toBe('same');
		// Over its floor, but not yet twice the hour before.
		expect(watchVerdict(15, 10, 10)).toBe('higher');
		// No baseline: anything over the floor is worse.
		expect(watchVerdict(11, 0, 10)).toBe('worse');
		expect(watchVerdict(null, 3, 10)).toBe('none');
		expect(watchVerdict(3, null, 10)).toBe('none');
	});

	it('counts job failures only from queues that keep their finished jobs, and says which on hover', () => {
		expect(Object.keys(JOB_QUEUES_COUNTED)).toEqual(['saha-textile-media']);
		expect(queueWords('saha-textile-documents')).toBe('documents');
		expect(failuresHover(['saha-textile-media'], [])).toBe('Counted from media.');
		expect(failuresHover(['saha-textile-media'], ['saha-textile-documents'])).toBe(
			'Counted from media; documents left out: its finished jobs are not kept long enough to count.',
		);
		expect(failuresHover(['saha-textile-media'], ['saha-textile-documents', 'saha-textile-gift-cards'])).toBe(
			'Counted from media; documents and gift-cards left out: their finished jobs are not kept long enough to count.',
		);
		expect(failuresHover([], ['saha-textile-documents'])).toBe(
			'No queue keeps its finished jobs long enough to count failures against: documents.',
		);
		expect(failuresHover([], [])).toBeNull();
	});

	it('judges a share only with enough since the switch (owner, msg 68)', () => {
		expect([MOVE_WATCH_LEAST_REQUESTS, MOVE_WATCH_LEAST_JOBS]).toEqual([200, 20]);
		expect(tooFew(12, 20, 'finished jobs')).toBe(
			'Too few to judge: 12 finished jobs since the switch, at least 20 needed.',
		);
	});

	it('names the worse lines in one phrase, and reads a watch', () => {
		const line = (key: string, verdict: string) => ({ key, verdict }) as never;
		expect(worseWords([line('errors', 'same'), line('failures', 'worse')])).toBe('job failures up');
		expect(worseWords([line('waiting', 'worse'), line('errors', 'worse'), line('slow', 'worse')])).toBe(
			'errors, slow queries and jobs waiting up',
		);
		expect(worseWords([line('errors', 'higher')])).toBeNull();
		expect(
			layoutWatchSchema.parse({
				runId: 1,
				since: '2026-12-07T05:06:00Z',
				done: 12,
				left: 18,
				lines: [{ key: 'errors', name: 'Errors (5xx)', since: '0.04%', before: '0.05%', verdict: 'same' }],
				readAt: '2026-12-07T05:18:00Z',
				worse: null,
				putBackAt: null,
			}).lines[0],
		).toMatchObject({ hover: null, few: false });
		expect(
			layoutWatchSchema.parse({
				runId: 1,
				since: '2026-12-07T05:06:00Z',
				done: 12,
				left: 18,
				lines: [],
				readAt: '2026-12-07T05:18:00Z',
				worse: null,
				putBackAt: null,
			}).left,
		).toBe(18);
	});
});
