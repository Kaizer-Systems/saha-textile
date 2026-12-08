import { describe, expect, it } from 'vitest';

import {
	dropletGroups,
	dropletRings,
	dropletsLine,
	edgeChart,
	edgeFigures,
	hourSlots,
	laneEvent,
	laneHead,
	originBeats,
	pipelineRings,
	runningCount,
	shortCount,
} from './family-figures';

import type {
	Droplet,
	DropletFigure,
	EdgeHour,
	PipelineJob,
	PipelineRun,
} from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T04:30:00.000Z');
const drop = (id: number, name: string, region: string, over: Partial<Droplet> = {}): Droplet => ({
	id,
	name,
	status: 'active',
	region,
	size: 's-2vcpu-4gb',
	vcpus: 2,
	memoryMb: 4096,
	diskGb: 80,
	ipv4: null,
	tags: [],
	createdAt: '2026-11-25T04:30:00.000Z',
	...over,
});
const fig = (id: number, over: Partial<DropletFigure> = {}): DropletFigure => ({
	id,
	environment: 'production',
	cpu: 22,
	ram: 41,
	from: 'agent',
	alerts: 0,
	...over,
});

describe('DigitalOcean › Droplets on the honeycomb (R2 frame 9)', () => {
	it('names the droplets and regions in the line under the title', () => {
		expect(dropletsLine([drop(1, 'web-1', 'blr1'), drop(2, 'tools-1', 'sgp1')])).toBe(
			'DigitalOcean · 2 droplets · 2 regions',
		);
		expect(dropletsLine([drop(1, 'web-1', 'blr1')])).toBe('DigitalOcean · 1 droplet · 1 region');
	});

	it('groups by region and environment, colours by the chosen figure, and says where each came from', () => {
		const droplets = [
			drop(1, 'web-1', 'blr1'),
			drop(2, 'app-1', 'blr1'),
			drop(3, 'saha-textile-production-tools', 'sgp1'),
			drop(4, 'stg-1', 'blr1'),
		];
		const figures = [
			fig(1),
			fig(2, { cpu: 31, ram: 87, alerts: 1, from: 'monitoring' }),
			fig(3, { environment: null, cpu: null, ram: null, from: null }),
		];
		const cpu = dropletGroups(droplets, figures, 'cpu');
		expect(cpu.map((g) => g.name)).toEqual(['blr1', 'blr1 · production', 'sgp1']);
		expect(cpu[1]?.cells.map((c) => [c.label, c.value])).toEqual([
			['web-1', 22],
			['app-1', 31],
		]);
		expect(cpu[1]?.cells[0]?.title).toBe('web-1 · CPU 22% · memory 41% · alerts 0 · its agent');
		expect(cpu[1]?.cells[1]?.title).toContain('DigitalOcean monitoring');
		// The brand's own prefix is left out of a cell's short name.
		// Nothing measured it: no value, drawn as nothing read rather than idle (review R3 #10).
		expect(cpu[2]?.cells[0]).toMatchObject({ label: 'production', value: null });
		expect(cpu[2]?.cells[0]?.title).toBe(
			'saha-textile-production-tools · CPU — · memory — · alerts 0 · not measured yet',
		);
		// A droplet the API has no figures for yet: nothing measured, no group of its own.
		expect(cpu[0]?.cells[0]).toMatchObject({ label: 'stg-1', value: null });
		expect(dropletGroups(droplets, figures, 'memory')[1]?.cells.map((c) => c.value)).toEqual([41, 87]);
		expect(dropletGroups(droplets, figures, 'alerts')[1]?.cells.map((c) => c.value)).toEqual([4, 95]);
	});

	it('rings the three droplets using the most memory, amber from 80%, with size and age', () => {
		const droplets = [1, 2, 3, 4, 5].map((i) => drop(i, `d-${i}`, 'blr1'));
		droplets[4] = drop(5, 'd-5', 'blr1', { createdAt: '2026-12-08T00:00:00.000Z' });
		const rings = dropletRings(
			droplets,
			[fig(1, { ram: 41 }), fig(2, { ram: 87 }), fig(3, { ram: null }), fig(4, { ram: 30 }), fig(5, { ram: 63 })],
			NOW,
		);
		expect(rings).toEqual([
			{ id: 2, name: 'd-2', ram: 87, tone: 'a', sub: 's-2vcpu-4gb · 12 d' },
			{ id: 5, name: 'd-5', ram: 63, tone: 'c', sub: 's-2vcpu-4gb · 0 d' },
			{ id: 1, name: 'd-1', ram: 41, tone: 'c', sub: 's-2vcpu-4gb · 12 d' },
		]);
	});
});

const hour = (hoursAgo: number, over: Partial<EdgeHour> = {}): EdgeHour => ({
	t: Math.floor(NOW / 3_600_000) * 3600 - hoursAgo * 3600,
	requests: 1000,
	cached: 500,
	threats: 2,
	errors: 0,
	...over,
});

describe('Cloudflare › Analytics, live (R2 frame 10)', () => {
	it('writes counts as the picture does', () => {
		expect(shortCount(412)).toEqual({ n: '412', unit: '' });
		expect(shortCount(1300)).toEqual({ n: '1.3', unit: 'k' });
		expect(shortCount(412_400)).toEqual({ n: '412', unit: 'k' });
		expect(shortCount(2_150_000)).toEqual({ n: '2.2', unit: 'M' });
	});

	it('lays the hours out to the last full hour, an hour with no traffic empty', () => {
		const slots = hourSlots([hour(0), hour(2)], NOW, 3);
		expect(slots.map((h) => h?.requests ?? null)).toEqual([1000, null, 1000]);
	});

	it('counts the last 24 hours for the figures, and says when nothing was served', () => {
		const hours = [hour(30, { requests: 9_000_000 }), hour(1), hour(0, { threats: 1300, cached: 700 })];
		expect(edgeFigures(hours, NOW)).toEqual({
			requests: { n: '2', unit: 'k' },
			cached: '60',
			threats: { n: '1.3', unit: 'k' },
		});
		expect(edgeFigures([], NOW).cached).toBe('—');
	});

	it('draws 48 hours of requests and cached requests, its top above the busiest hour', () => {
		const c = edgeChart([hour(0, { requests: 200, cached: 50 })], NOW);
		expect(c.requests).toHaveLength(48);
		expect(c.requests.at(-1)).toBe(200);
		expect(c.cached.at(-1)).toBe(50);
		expect(c.max).toBeCloseTo(220);
		expect(edgeChart([], NOW).max).toBeCloseTo(1.1);
	});

	it("beats the origin's health per hour from the edge's 5xx share", () => {
		const beats = originBeats(
			[hour(3, { errors: 60 }), hour(2, { errors: 10 }), hour(1, { errors: 9 }), hour(0, { requests: 0 })],
			NOW,
		);
		expect(beats).toHaveLength(60);
		expect(beats.slice(-5)).toEqual(['none', 'failed', 'slow', 'ok', 'none']);
	});
});

const run = (over: Partial<PipelineRun> = {}): PipelineRun => ({
	id: 1,
	name: 'CI',
	branch: 'main',
	event: 'pull_request',
	status: 'completed',
	conclusion: 'success',
	pullRequest: null,
	startedAt: '2026-12-07T04:00:00.000Z',
	updatedAt: '2026-12-07T04:06:00.000Z',
	url: 'https://github.com/o/r/actions/runs/1',
	...over,
});
const job = (over: Partial<PipelineJob> = {}): PipelineJob => ({
	name: 'Lint and types',
	status: 'completed',
	conclusion: 'success',
	startedAt: '2026-12-07T04:00:00.000Z',
	completedAt: '2026-12-07T04:02:00.000Z',
	steps: 5,
	stepsDone: 5,
	...over,
});

describe('GitHub › Pipelines, live (R2 frame 11)', () => {
	it('marks each job of the lane as the picture does, with its time or progress', () => {
		expect(laneEvent(job(), NOW)).toEqual({
			mark: '✓',
			markTone: 'tg',
			dot: 'xdot',
			pulse: false,
			text: 'Lint and types · 2 min',
		});
		expect(laneEvent(job({ status: 'in_progress', conclusion: null, stepsDone: 3 }), NOW)).toMatchObject({
			mark: '◐',
			markTone: 'tc',
			dot: 'xdot xpulse',
			pulse: true,
			text: 'Lint and types · 60%',
		});
		expect(laneEvent(job({ status: 'queued', conclusion: null, steps: 0, stepsDone: 0 }), NOW)).toMatchObject({
			markTone: 'tm',
			dot: 'xdot m',
			text: 'Lint and types · waiting',
		});
		expect(laneEvent(job({ conclusion: 'failure', completedAt: null }), NOW)).toMatchObject({
			mark: '✗',
			dot: 'xdot r',
			text: 'Lint and types · 30 min',
		});
		expect(laneEvent(job({ conclusion: 'timed_out', startedAt: null }), NOW).text).toBe('Lint and types');
		expect(laneEvent(job({ conclusion: 'skipped' }), NOW)).toMatchObject({
			mark: '–',
			text: 'Lint and types · skipped',
		});
		expect(laneEvent(job({ conclusion: null }), NOW).text).toBe('Lint and types · done');
		// A job that has started but lists no steps yet.
		expect(laneEvent(job({ status: 'in_progress', steps: 0, stepsDone: 0 }), NOW).text).toBe('Lint and types · 0%');
	});

	it('heads the lane with its pull request (or branch), its time and its meter', () => {
		const going = run({ status: 'in_progress', conclusion: null, pullRequest: 412 });
		expect(
			laneHead({ run: going, jobs: [job(), job({ status: 'in_progress', steps: 10, stepsDone: 6 })] }, NOW),
		).toEqual({ title: 'CI · pull request 412', took: '30 min', meter: 60 });
		expect(laneHead({ run: going, jobs: [job(), job({ status: 'queued' })] }, NOW).meter).toBe(50);
		expect(laneHead({ run: going, jobs: [] }, NOW).meter).toBe(0);
		expect(laneHead({ run: run(), jobs: [job()] }, NOW)).toEqual({ title: 'CI · main', took: '6 min', meter: 100 });
	});

	it('rings each branch by its pass rate, the default branch first, and the run going now as a live ring', () => {
		const runs = [
			run({ id: 1, branch: 'dev', conclusion: 'failure' }),
			run({ id: 2, branch: 'dev' }),
			run({ id: 3, branch: 'dev' }),
			run({ id: 4, branch: 'main' }),
			run({ id: 5, branch: 'feature', conclusion: 'failure' }),
			run({ id: 6, branch: 'feature', conclusion: 'failure' }),
			run({ id: 7, branch: 'feature' }),
			run({ id: 8, branch: 'quiet', conclusion: 'cancelled' }),
		];
		const view = { runs, lane: { run: runs[0] as PipelineRun, jobs: [] }, defaultBranch: 'main' };
		expect(pipelineRings(view, NOW)).toEqual([
			{ key: 'branch:main', name: 'main', pct: 100, tone: 'g', label: 'PASS', sub: '1 run · all green' },
			{ key: 'branch:dev', name: 'dev', pct: 67, tone: 'a', label: 'PASS', sub: '1 of 3 failed' },
			{ key: 'branch:feature', name: 'feature', pct: 33, tone: 'r', label: 'PASS', sub: '2 of 3 failed' },
		]);
		expect(runningCount(view)).toBe(0);

		const live = run({ id: 9, branch: 'dev', status: 'in_progress', conclusion: null, pullRequest: 412 });
		const going = {
			runs: [live, ...runs],
			lane: { run: live, jobs: [job({ status: 'in_progress', stepsDone: 3 })] },
			defaultBranch: null,
		};
		const rings = pipelineRings(going, NOW);
		expect(rings.map((r) => r.name)).toEqual(['dev', 'main', '#412']);
		expect(rings[2]).toMatchObject({ pct: 60, tone: 'c', label: 'LIVE', sub: 'running' });
		expect(runningCount(going)).toBe(1);
		const queued = run({ id: 10, status: 'queued', conclusion: null });
		expect(pipelineRings({ runs: [queued], lane: { run: queued, jobs: [] }, defaultBranch: 'main' }, NOW)).toEqual([
			{ key: 'run:10', name: 'CI', pct: 0, tone: 'c', label: 'LIVE', sub: 'queued' },
		]);
		expect(pipelineRings({ runs: [], lane: null, defaultBranch: null }, NOW)).toEqual([]);
	});
});
