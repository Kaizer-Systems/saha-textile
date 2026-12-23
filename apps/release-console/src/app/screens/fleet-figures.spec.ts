import { describe, expect, it } from 'vitest';

import {
	RANGES,
	alertBeats,
	alertFigure,
	containerFigure,
	containerLoad,
	fleetEvents,
	hexLabel,
	macCard,
	orbSvg,
	requestFigures,
	thin,
	versusHour,
} from './fleet-figures';

import type { Alert, DockerSnapshot, MacSnapshot, RequestsView } from '@saha-textile/release-console-contracts';

const alert = (over: Partial<Alert> = {}): Alert => ({
	id: 1,
	rule: 'container-down',
	subject: 'api',
	level: 'amber',
	title: 'api stopped',
	detail: '',
	firedAt: '2026-12-05T10:00:00.000Z',
	resolvedAt: null,
	...over,
});

describe('Fleet Command’s figures', () => {
	it('compares the last minute with the hour', () => {
		expect(versusHour([10])).toBeNull();
		expect(versusHour([0, 0, 5])).toBeNull();
		expect(versusHour([10, 10, 12])).toEqual({ text: '▲ 20% vs last hour', up: true });
		expect(versusHour([10, 10, 8])).toEqual({ text: '▼ 20% vs last hour', up: false });
	});

	it('reads requests, p95 and errors from the edge’s minutes, and says so when there are none', () => {
		const view = {
			series: [
				[0, 200, 0, 600],
				[1, 210, 0.004, 720],
			],
		} as unknown as RequestsView;
		const [rate, p95, errors] = requestFigures(view);
		expect([rate?.value, rate?.sub, rate?.subTone]).toEqual(['12.0', '▲ 20% vs last hour', 'g']);
		expect([p95?.value, p95?.unit, p95?.subTone]).toEqual(['210', 'ms', 'a']);
		expect([errors?.value, errors?.tone]).toEqual(['0.40', 'g']);
		const falling = requestFigures({
			series: [
				[0, null, 0.02, 600],
				[1, 100, 0.008, 300],
			],
		} as unknown as RequestsView);
		expect([falling[0]?.subTone, falling[1]?.subTone, falling[2]?.tone]).toEqual(['a', 'm', 'a']);
		expect(requestFigures({ series: [[0, 1, 0.02, 60]] } as unknown as RequestsView)[2]?.tone).toBe('r');
		expect(
			requestFigures({
				series: [
					[0, 200, 0, 600],
					[1, 100, 0, 600],
				],
			} as unknown as RequestsView)[1]?.subTone,
		).toBe('g');
		const none = requestFigures(null);
		expect(none.map((f) => [f.value, f.unit, f.sub])).toEqual([
			['—', '', 'no requests read yet'],
			['—', '', 'no requests read yet'],
			['—', '', 'budget 1%'],
		]);
	});

	it('counts containers up and their warnings, and the open alerts', () => {
		const docker = {
			reachable: true,
			containers: [
				{ state: 'running', status: 'Up (healthy)' },
				{ state: 'running', status: 'Up (unhealthy)' },
				{ state: 'exited', status: 'Exited' },
			],
		} as unknown as DockerSnapshot;
		expect(containerFigure(docker)).toMatchObject({
			value: '2',
			unit: '/ 3 up',
			sub: '2 warnings',
			tone: 'a',
			beats: true,
		});
		// Containers that could not be read are not "all healthy".
		expect(containerFigure({ ...docker, reachable: false })).toMatchObject({
			value: '—',
			sub: 'not answering',
			tone: 'm',
		});
		expect(
			containerFigure({
				reachable: true,
				containers: [{ state: 'running', status: 'Up' }],
			} as unknown as DockerSnapshot).sub,
		).toBe('1 warning'.replace('1 warning', 'all healthy'));
		expect(containerFigure(null)).toMatchObject({ value: '0', unit: '/ 0 up', tone: 'c' });
		expect(
			containerFigure({
				reachable: true,
				containers: [{ state: 'exited', status: 'Exited' }],
			} as unknown as DockerSnapshot).sub,
		).toBe('1 warning');
		expect(alertFigure([])).toMatchObject({ value: '0', sub: 'nothing open', tone: 'g', subTone: 'g' });
		expect(alertFigure([alert()])).toMatchObject({ value: '1', sub: 'api stopped', tone: 'a', subTone: 'a' });
		expect(alertFigure([alert({ level: 'red' })])).toMatchObject({ tone: 'r', subTone: 'r' });
	});

	it('colours a container by CPU over its cores or memory against its limit, an unread figure as nothing', () => {
		const s = { cpuPercent: 150, memoryBytes: 50, memoryLimitBytes: 200 };
		expect(containerLoad(s, 'cpu', 2)).toBe(75);
		expect(containerLoad({ ...s, cpuPercent: 900 }, 'cpu', 2)).toBe(100);
		expect(containerLoad({ ...s, cpuPercent: null }, 'cpu', null)).toBe(0);
		expect(containerLoad(s, 'memory', 2)).toBe(25);
		expect(containerLoad({ ...s, memoryLimitBytes: null }, 'memory', 2)).toBe(0);
		expect(containerLoad({ ...s, memoryBytes: null }, 'memory', 2)).toBe(0);
	});

	it('draws this Mac as a server card', () => {
		const mac = {
			cpu: { used: 23.4 },
			memory: { used: 6, total: 8 },
			disk: { used: 40, total: 100 },
		} as unknown as MacSnapshot;
		expect(macCard(mac)).toEqual({
			ram: 75,
			disk: 40,
			cpu: 23,
			sub: 'RAM 75% · disk 40% · CPU 23%',
			trouble: null,
		});
		expect(macCard({ ...mac, cpu: null, disk: null } as unknown as MacSnapshot).sub).toBe(
			'RAM 75% · disk 0% · CPU 0%',
		);
		expect(macCard(null).ram).toBe(0);
	});

	it('names a container on its hexagon by its service, keeping a copy’s number', () => {
		expect(hexLabel('saha-textile-api')).toBe('api');
		expect(hexLabel('saha-textile-fy2526-audit-mongo')).toBe('mongo');
		expect(hexLabel('saha-textile-release-console-api-1')).toBe('api-1');
		expect(hexLabel('saha-textile-meilisearch-instance')).toBe('instance');
	});
});

describe('Fleet Command’s ranges, Restarts view and longer checks', () => {
	it('thins a long line for drawing, compares over the chosen range, and names the ranges', () => {
		expect(thin([1, 2, 3], 5)).toEqual([1, 2, 3]);
		expect(thin([1, 3, 5, 7], 2)).toEqual([2, 6]);
		expect(thin(Array.from({ length: 500 }, () => 1))).toHaveLength(120);
		expect(versusHour([10, 10, 12], '24 h')?.text).toBe('▲ 20% vs last 24 h');
		expect(RANGES.map((r) => [r.key, r.minutes])).toEqual([
			['15m', 15],
			['1h', 60],
			['24h', 1440],
			['7d', 10080],
		]);
		const view = {
			series: [
				[0, 200, 0, 600],
				[1, 210, 0, 720],
			],
		} as unknown as RequestsView;
		expect(requestFigures(view, '7 days')[0]?.sub).toBe('▲ 20% vs last 7 days');
	});

	it('colours a cell hot when Docker restarted it, cool when it never did', () => {
		const s = { cpuPercent: 1, memoryBytes: 1, memoryLimitBytes: 10 };
		expect(containerLoad(s, 'restarts', 2, 1)).toBe(95);
		expect(containerLoad(s, 'restarts', 2)).toBe(4);
	});

	it('draws any number of checks over any span', () => {
		const now = Date.parse('2026-12-05T11:00:00.000Z');
		const beats = alertBeats([], [now - 1000], now, undefined, 30, 30 * 60_000);
		expect(beats).toHaveLength(30);
		expect(beats.at(-1)).toBe('ok');
		expect(beats.at(0)).toBe('none');
	});
});

describe('Fleet Command’s checks, orb and events', () => {
	const now = Date.parse('2026-12-05T11:00:00.000Z');
	const at = (min: number) => now - min * 60_000;

	it('lights only the slices the console was checking, amber or red where an alert was open', () => {
		const readings = [at(59), at(30), at(10), at(1)];
		const beats = alertBeats(
			[alert({ firedAt: new Date(at(12)).toISOString(), resolvedAt: new Date(at(8)).toISOString() })],
			readings,
			now,
		);
		expect(beats).toHaveLength(40);
		expect(beats.filter((b) => b === 'none').length).toBe(36);
		expect(beats.filter((b) => b === 'slow')).toHaveLength(1);
		expect(beats.at(-1)).toBe('ok');
		const red = alertBeats([alert({ level: 'red', firedAt: new Date(at(2)).toISOString() })], readings, now);
		expect(red.at(-1)).toBe('failed');
		const other = alertBeats(
			[alert({ rule: 'disk', firedAt: new Date(at(2)).toISOString() })],
			readings,
			now,
			(a) => a.rule === 'container-down',
		);
		expect(other.at(-1)).toBe('ok');
	});

	it('draws the health orb with its two arcs and words', () => {
		expect(orbSvg(13, 14, 1)).toContain('>13/14</text>');
		expect(orbSvg(13, 14, 1)).toContain('>1 warning</text>');
		expect(orbSvg(2, 2, 2)).toContain('>2 warnings</text>');
		expect(orbSvg(3, 3, 0)).toContain('>all healthy</text>');
		expect(orbSvg(0, 0, 0, true)).toContain('>—</text>');
		expect(orbSvg(0, 0, 0, true)).toContain('>not answering</text>');
		expect(orbSvg(0, 0, 0)).toContain('stroke-dasharray="0 415"');
	});

	it('lists alerts raised and ended and local runs, newest first', () => {
		const events = fleetEvents(
			[
				alert({ firedAt: '2026-12-05T09:00:00.000Z', resolvedAt: '2026-12-05T09:30:00.000Z' }),
				alert({ id: 2, level: 'red', title: 'disk full', firedAt: '2026-12-05T10:30:00.000Z' }),
			],
			[
				{
					label: 'Deploy',
					status: 'passed',
					startedAt: '2026-12-05T08:00:00.000Z',
					finishedAt: '2026-12-05T08:05:00.000Z',
				},
				{ label: 'Checks', status: 'running', startedAt: '2026-12-05T10:45:00.000Z', finishedAt: null },
				{
					label: 'Proof',
					status: 'failed',
					startedAt: '2026-12-05T07:00:00.000Z',
					finishedAt: '2026-12-05T07:01:00.000Z',
				},
				{
					label: 'Stack',
					status: 'stopped',
					startedAt: '2026-12-05T06:00:00.000Z',
					finishedAt: '2026-12-05T06:01:00.000Z',
				},
			],
			10,
		);
		expect(events.map((e) => [e.tone, e.text])).toEqual([
			['c', 'Checks · running'],
			['r', 'disk full · alert raised'],
			['g', 'api stopped · ended'],
			['a', 'api stopped · alert raised'],
			['v', 'Deploy · passed'],
			['r', 'Proof · failed'],
			['a', 'Stack · stopped'],
		]);
		expect(fleetEvents([], [])).toEqual([]);
	});
});
