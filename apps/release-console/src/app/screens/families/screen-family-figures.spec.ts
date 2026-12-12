import { describe, expect, it } from 'vitest';

import {
	backupNights,
	clock,
	databaseCards,
	dayLine,
	dependencyHoneycomb,
	environmentCard,
	healthName,
	hhmm,
	imageCards,
	jobLogView,
	messageSwitches,
	orbLine,
	overviewFigures,
	p95Line,
	queueRings,
	readOn,
	releaseMarks,
	trafficMap,
} from './screen-family-figures';
import { orbSvg } from '../fleet-figures';

import type { Overview, OverviewEnvironment } from '@saha-textile/release-console-contracts';

const none60 = Array.from({ length: 60 }, () => 'none' as const);
const OVERVIEW: Overview = {
	readAt: '2026-12-07T05:00:00.000Z',
	orb: { up: 7, total: 7, warnings: 0, unread: false, note: null },
	requests: { perSecond: null, p95: null, errorShare: null },
	containers: { up: 7, total: 7, where: 'this Mac', beats: none60 },
	alerts: { open: 6, line: 'mac-test’s agent is silent', tone: 'a', beats: none60 },
	mac: { ram: 73, cpu: 58, disk: 91 },
	environments: [],
};
const env = (over: Partial<OverviewEnvironment>): OverviewEnvironment => ({
	name: 'staging',
	label: 'Staging',
	state: 'live',
	who: 'web-1',
	ram: 50,
	cpu: 40,
	disk: 20,
	domain: 'staging.sahatextile.com',
	silentSince: null,
	shop: null,
	beats: [],
	...over,
});

describe('Overview’s figures (G-01)', () => {
	it('says the server figures come with the agent until one sends, then reads them', () => {
		expect(
			overviewFigures(OVERVIEW).map((f) => [f.label, f.value, f.tone, f.sub, f.beats?.length ?? null]),
		).toEqual([
			['Requests / s', '—', 'tm', 'comes with the server agent', null],
			['p95 response', '—', 'tm', 'comes with the server agent', null],
			['Errors', '—', 'tm', 'comes with the server agent', null],
			['Containers', '7', 'tc', '/ 7 up · this Mac', 40],
			['Open alerts', '6', 'ta', 'mac-test’s agent is silent', 40],
		]);
		const read = overviewFigures({ ...OVERVIEW, requests: { perSecond: 1.24, p95: 240, errorShare: 0.02 } });
		expect(read.slice(0, 3).map((f) => [f.value, f.tone, f.sub])).toEqual([
			['1.2', 'tc', 'servers’ edges · last 5 min'],
			['240 ms', 'tv', 'the slowest minute’s p95 · last 5 min'],
			['2.00%', 'tr', 'budget 1%'],
		]);
		expect(overviewFigures({ ...OVERVIEW, requests: { perSecond: 0, p95: 10, errorShare: 0 } })[2]?.tone).toBe(
			'tg',
		);
	});

	it('draws each environment’s card from its state', () => {
		expect(
			environmentCard(
				env({ name: 'local', who: 'this Mac', domain: null, shop: 'ok', ram: 73, cpu: 58, disk: 91 }),
			),
		).toMatchObject({
			pill: { text: 'LIVE', cls: 'xlive' },
			ram: 73,
			ringTone: 'c',
			dot: 'xdot',
			sub: 'RAM 73% · CPU 58% · disk 91% · Shop API ok',
		});
		expect(environmentCard(env({})).sub).toBe('RAM 50% · CPU 40% · disk 20% · staging.sahatextile.com');
		expect(environmentCard(env({ domain: null, ram: null, cpu: null, disk: null })).sub).toBe(
			'RAM — · CPU — · disk —',
		);
		const silent = environmentCard(env({ state: 'silent', silentSince: '2026-12-07T04:29:45.000Z', ram: null }));
		expect(silent).toMatchObject({
			pill: { text: 'SILENT', cls: 'tr xpill' },
			ram: 0,
			ringText: '—',
			ringTone: 'm',
			dot: 'r xdot',
		});
		expect(silent.sub).toBe(`Silent since ${clock('2026-12-07T04:29:45.000Z')} · staging.sahatextile.com`);
		expect(environmentCard(env({ state: 'silent', domain: null })).sub).toBe('Silent');
		expect(environmentCard(env({ name: 'local', state: 'down', shop: 'not running' }))).toMatchObject({
			pill: { text: 'NOT ANSWERING', cls: 'tr xpill' },
			sub: 'the Mac helper is not answering · Shop API not running',
		});
		expect(environmentCard(env({ state: 'down', shop: null })).sub).toBe(
			'the Mac helper is not answering · Shop API not running',
		);
		expect(environmentCard(env({ state: 'none', who: 'no server yet', domain: 'sahatextile.com' }))).toMatchObject({
			pill: { text: 'NO SERVER', cls: 'tm xpill' },
			dot: null,
			sub: 'sahatextile.com · its agent comes with its server',
		});
		expect(environmentCard(env({ state: 'none', domain: null })).sub).toBe('its agent comes with its server');
	});

	it('writes the phone’s line under the orb', () => {
		expect(orbLine(OVERVIEW)).toBe('this Mac · RAM 73% · CPU 58% · 6 open alerts');
		expect(
			orbLine({
				...OVERVIEW,
				mac: { ram: null, cpu: null, disk: null },
				alerts: { ...OVERVIEW.alerts, open: 1 },
			}),
		).toBe('this Mac · RAM — · CPU — · 1 open alert');
	});

	it('writes times on this device’s clock', () => {
		expect(hhmm('2026-12-07T05:44:00.000Z')).toMatch(/^\d\d:\d\d$/);
		expect(clock('2026-12-07T05:44:09.000Z')).toMatch(/^\d\d:\d\d:\d\d$/);
		expect(readOn('2026-12-07T05:44:00.000Z')).toMatch(/^\d{1,2} Dec \d\d:\d\d$/);
	});
});

describe('Job logs (G-02)', () => {
	const t = (hhmm: string) => Date.parse(`2026-12-05T${hhmm}:00Z`);
	it('chips the run and its lines, the minutes under the bars, and each error with its step', () => {
		const v = jobLogView({
			run: 74,
			conclusion: 'failure',
			lines: 559,
			bins: [
				{ t: t('19:42'), lines: 176, errors: 0 },
				{ t: t('19:51'), lines: 1, errors: 0 },
				{ t: t('20:00'), lines: 60, errors: 2 },
			],
			errors: [{ step: 'Tests and coverage', at: '2026-12-05T19:59:17.000Z', text: 'FAIL adapters-db-mongo' }],
		});
		expect(v.run).toEqual({ t: '#74 · failed', tone: 'r' });
		// India time: 19:42 UTC is 01:12 the next morning.
		expect(v.lines).toEqual({ t: '559 lines · 01:12–01:30', tone: 'm' });
		expect(v.times).toEqual(['01:12', '01:21', '01:30']);
		expect(v.bins[2]).toEqual({ lines: 60, errors: 2 });
		expect(v.errors).toEqual([{ step: 'Tests and coverage', at: '01:29:17', text: 'FAIL adapters-db-mongo' }]);
	});

	it('names every way a job ends, and an empty log as no minutes', () => {
		const run = (conclusion: string) => jobLogView({ run: 1, conclusion, lines: 0, bins: [], errors: [] });
		expect(run('success').run).toEqual({ t: '#1 · passed', tone: 'g' });
		expect(run('cancelled').run).toEqual({ t: '#1 · cancelled', tone: 'm' });
		expect(run('timed_out').run).toEqual({ t: '#1 · timed out', tone: 'r' });
		expect(run('action_required').run).toEqual({ t: '#1 · action required', tone: 'c' });
		expect(run('success').lines.t).toBe('0 lines');
		expect(run('success').times).toEqual([]);
	});
});

describe('Dependencies (G-03)', () => {
	it('groups the packages by distance, twelve at most each, and counts every one', () => {
		const pkg = (name: string, behind: 'major' | 'minor' | 'patch') => ({
			name,
			current: '1.0.0',
			latest: '2.0.0',
			behind,
		});
		const h = dependencyHoneycomb({
			readAt: '2026-12-07T05:44:00.000Z',
			ref: 'main',
			packages: [
				...Array.from({ length: 14 }, (_, i) => pkg(`@analogjs/platform-${i}`, 'major')),
				pkg('h3', 'minor'),
			],
		});
		expect(h.counts).toEqual({ major: 14, minor: 1, patch: 0 });
		expect(h.groups.map((g) => [g.name, g.cells.length])).toEqual([
			['a major behind', 12],
			['a minor behind', 1],
		]);
		expect(h.groups[0]?.cells[0]).toEqual({
			label: 'platfor',
			value: 95,
			title: '@analogjs/platform-0 1.0.0 → 2.0.0',
		});
		expect(h.groups[1]?.cells[0]).toMatchObject({ label: 'h3', value: 82 });
	});
});

describe('Images (G-04)', () => {
	it('sizes each image against the largest, and says — where GHCR gave no size', () => {
		const cards = imageCards({
			images: [
				{
					name: 'api',
					tag: 'c71d03aa',
					digest: 'sha256:91f2abcdef',
					bytes: 412_000_000,
					updatedAt: '',
					url: 'u',
				},
				{
					name: 'release-console',
					tag: null,
					digest: 'sha256:0d7c',
					bytes: 506_000_000,
					updatedAt: '',
					url: 'u',
				},
				{ name: 'web', tag: null, digest: '', bytes: null, updatedAt: '', url: 'u' },
			],
		});
		expect(cards.map((c) => [c.name, Math.round(c.ring.pct), c.ring.text, c.tag, c.size])).toEqual([
			['api', 81, '412', 'c71d03aa · sha256:91f2…', '412 MB · the ring compares it with the largest image'],
			[
				'release-console',
				100,
				'506',
				'untagged · sha256:0d7c…',
				'506 MB · the ring compares it with the largest image',
			],
			['web', 0, '—', 'untagged · no version', 'size — · GHCR gave no size for it'],
		]);
		expect(
			imageCards({ images: [{ name: 'a', tag: null, digest: 'd', bytes: 0, updatedAt: '', url: '' }] })[0]?.ring,
		).toEqual({ pct: 0, text: '0', label: 'MB', tone: 'c' });
	});
});

describe('APM’s flags (G-05)', () => {
	it('puts each release inside the span at its nearest point, with what it brought on hover', () => {
		const flags = [
			{ name: 'staging-20261206-2214', at: '2026-12-06T22:14:00Z', commit: 'a', changes: '2 commits' },
			{ name: 'staging-20261101-0000', at: '2026-11-01T00:00:00Z', commit: 'b', changes: 'old' },
		];
		const times = [
			Date.parse('2026-12-06T22:00:00Z'),
			Date.parse('2026-12-06T22:10:00Z'),
			Date.parse('2026-12-06T22:20:00Z'),
		];
		expect(releaseMarks(flags, times)).toEqual([
			{ at: 1, label: 'staging-20261206-2214', title: 'staging-20261206-2214 · 2 commits' },
		]);
	});

	it('draws a day of minutes as at most 96 points with their times', () => {
		const series: [number, number | null, number, number][] = Array.from({ length: 192 }, (_, i) => [
			i,
			i % 2 ? null : 10,
			0,
			2,
		]);
		const line = dayLine(series, (m) => m[1] ?? 0);
		expect(line.values).toHaveLength(96);
		expect(line.values[0]).toBe(5);
		expect(line.times[0]).toBe(0.5);
	});
});

describe('Health (G-07)', () => {
	it('names each check as the screen’s tiles name the part', () => {
		expect(
			['health:docker', 'health:shop-dev', 'health:shop-stack', 'health:saha-textile-redis'].map(healthName),
		).toEqual(['Docker', 'Shop API · pnpm dev', 'Shop API · stack', 'redis']);
	});
});

describe('Database (G-08)', () => {
	it('rings the connections, the cache’s hits and the members on this Mac', () => {
		const d = databaseCards({
			environment: 'local',
			where: 'this Mac',
			version: '9.0.4',
			open: 37,
			free: 204_369,
			cacheHit: 98,
			members: [{ name: '127.0.0.1:27017', state: 'PRIMARY', healthy: true }],
			upSeconds: 313_200,
		});
		expect(d.chip).toBe('PRIMARY');
		expect(d.connections).toMatchObject({
			text: '37',
			name: '37 open',
			sub: '204,369 free · this Mac’s MongoDB 9.0.4',
		});
		expect(d.connections.pct).toBeLessThan(1);
		expect(d.cache).toMatchObject({ pct: 98, text: null, tone: 'g', name: 'cache hit 98%' });
		expect(d.members).toMatchObject({
			pct: 100,
			text: null,
			tone: 'g',
			name: '1 of 1 healthy',
			sub: '127.0.0.1:27017 PRIMARY · up 87 h',
		});
	});

	it('says — for what a server’s report does not give, and warns on a set without a primary', () => {
		const server = databaseCards({
			environment: 'staging',
			where: 'Staging',
			version: null,
			open: null,
			free: null,
			cacheHit: null,
			members: null,
			upSeconds: 7200,
		});
		expect(server.chip).toBeNull();
		expect(server.connections).toMatchObject({
			pct: 0,
			text: '—',
			name: '— open',
			sub: '— free · Staging’s MongoDB',
		});
		expect(server.cache).toMatchObject({
			pct: 0,
			text: '—',
			tone: 'm',
			sub: 'the server’s report gives no cache figure yet',
		});
		expect(server.members).toMatchObject({
			pct: 0,
			text: '—',
			tone: 'm',
			sub: 'up 2 h · the server’s report gives no replica set yet',
		});
		const odd = databaseCards({
			environment: 'local',
			where: 'this Mac',
			version: null,
			open: 3,
			free: 0,
			cacheHit: 60,
			members: [
				{ name: 'a', state: 'SECONDARY', healthy: true },
				{ name: 'b', state: 'RECOVERING', healthy: false },
			],
			upSeconds: 0,
		});
		expect(odd.chip).toBe('SECONDARY');
		expect(odd.cache.tone).toBe('a');
		expect(odd.members).toMatchObject({ pct: 50, tone: 'a', name: '1 of 2 healthy', sub: 'no primary' });
		const empty = databaseCards({
			...odd.members,
			environment: 'l',
			where: 'this Mac',
			version: null,
			open: 0,
			free: 0,
			cacheHit: null,
			members: [],
			upSeconds: null,
		});
		expect(empty.chip).toBeNull();
		expect(empty.members).toMatchObject({ pct: 0, text: '—', tone: 'm', name: 'replica set —' });
		expect(empty.connections.pct).toBe(0);
		expect(
			databaseCards({
				...empty.members,
				environment: 'l',
				where: 'x',
				version: null,
				open: 0,
				free: 0,
				cacheHit: null,
				members: null,
				upSeconds: null,
			}).members.sub,
		).toBe('the server’s report gives no replica set yet');
	});
});

describe('Data (G-10)', () => {
	it('beats the last seven nights, oldest first, and lines the newest four', () => {
		const n = backupNights([
			{ at: '2026-12-07T02:30:00Z', ok: true, reason: null },
			{ at: '2026-12-06T02:30:00Z', ok: false, reason: 'disk full on the server' },
			{ at: '2026-12-05T02:30:00Z', ok: false, reason: null },
		]);
		expect(n.beats).toEqual(['none', 'none', 'none', 'none', 'failed', 'failed', 'ok']);
		expect(n.lines.map((l) => [l.ok, l.text])).toEqual([
			[true, 'backup done'],
			[false, 'backup failed · disk full on the server'],
			[false, 'backup failed'],
		]);
		expect(n.lines[0]?.when).toMatch(/^7 Dec · \d\d:\d\d$/);
		expect(
			backupNights(Array.from({ length: 9 }, () => ({ at: '2026-12-07T02:30:00Z', ok: true, reason: null })))
				.lines,
		).toHaveLength(4);
	});

	it('rings each queue (done of all it holds) with its waiting bar', () => {
		expect(
			queueRings({
				at: 'now',
				queues: [
					{ queue: 'saha-textile-media', waiting: 3, active: 0, delayed: 0, failed: 0, completed: 42 },
					{ queue: 'mail', waiting: 30, active: 0, delayed: 0, failed: 2, completed: 61 },
					{ queue: 'empty', waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
				],
			}).map((q) => [q.name, Math.round(q.pct), q.tone, q.sub, q.bar, q.barTone]),
		).toEqual([
			['media', 93, 'g', '42 done · 3 waiting · 0 failed · kept now', 15, ''],
			['mail', 66, 'a', '61 done · 30 waiting · 2 failed · kept now', 100, 'a'],
			['empty', 0, 'm', '0 done · 0 waiting · 0 failed · kept now', 0, ''],
		]);
	});
});

describe('Switches (G-11)', () => {
	it('turns a kind on while any channel sends, and names the channels’ states', () => {
		const rows = messageSwitches({
			at: 'now',
			switches: [
				{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: null },
				{ channel: 'email', category: 'marketing', enabled: false, updatedAt: null },
				{ channel: 'whatsapp', category: 'transactional', enabled: false, updatedAt: null },
			],
		});
		expect(rows).toEqual([
			{
				key: 'transactional',
				name: 'Transactional messages',
				on: true,
				sub: 'OTPs, order updates · SMS and email on · WhatsApp off',
			},
			{
				key: 'marketing',
				name: 'Marketing messages',
				on: false,
				sub: 'newsletter and offers · SMS and email off',
			},
		]);
		expect(messageSwitches({ at: 'now', switches: [] })[0]?.sub).toBe('OTPs, order updates · SMS and email');
	});
});

describe('Logs and traffic (G-09)', () => {
	const size = (b: number | null) => (b === null ? '—' : `${b} B`);
	it('places the busiest container first with the thickest line, violet to the data parts', () => {
		const m = trafficMap(
			[
				{ name: 'saha-textile-release-console', rx: 10, tx: 10 },
				{ name: 'saha-textile-mongo', rx: 1e9, tx: 2e9 },
				{ name: 'saha-textile-api', rx: null, tx: null },
				{ name: 'saha-textile-redis', rx: 10, tx: 10 },
			],
			size,
		);
		expect(m.boxes.map((b) => [b.name, b.width, b.slow, b.colour])).toEqual([
			['saha-textile-mongo', 3.2, false, '#9b7bff'],
			['saha-textile-redis', 1.3, true, '#9b7bff'],
			['saha-textile-release-console', 1.3, true, '#5ed6ff'],
			['saha-textile-api', 1, true, '#5ed6ff'],
		]);
		expect(m).toMatchObject({
			width: 900,
			height: 390,
			hostX: 150,
			hostY: 115,
			boxX: 420,
			boxW: 440,
			phone: false,
		});
		expect(m.boxes[0]?.d).toBe('M200,115 C300,115 300,37 420,37');
		expect(m.boxes[3]?.text).toBe('in — · out —');
	});

	it('draws one thickness for equal traffic, no boxes for none, and the phone’s narrower map', () => {
		expect(trafficMap([{ name: 'a', rx: 1, tx: 1 }], size).boxes[0]?.width).toBe(1.6);
		expect(trafficMap([], size)).toMatchObject({ boxes: [], hostY: 37 });
		const p = trafficMap(
			Array.from({ length: 9 }, (_, i) => ({ name: `saha-textile-c${i}`, rx: i, tx: i })),
			size,
			true,
		);
		expect(p).toMatchObject({ width: 380, height: 438, hostX: 40, boxX: 150, boxW: 222, phone: true });
		expect(p.boxes[0]?.name).toBe('c8');
	});
});

describe('review R7 of 12 Dec', () => {
	it('M1: an image’s ring holds its own size, its fill the share of the largest; an unknown size is —', () => {
		const rings = imageCards({
			images: [
				{ name: 'api', tag: 't', digest: 'd', bytes: 412_000_000, updatedAt: '', url: 'u' },
				{ name: 'console', tag: 't', digest: 'd', bytes: 1_240_000_000, updatedAt: '', url: 'u' },
				{ name: 'web', tag: null, digest: '', bytes: null, updatedAt: '', url: 'u' },
			],
		}).map((c) => [c.ring.text, c.ring.label, Math.round(c.ring.pct), c.ring.tone, c.size]);
		expect(rings).toEqual([
			['412', 'MB', 33, 'c', '412 MB · the ring compares it with the largest image'],
			['1.2', 'GB', 100, 'c', '1240 MB · the ring compares it with the largest image'],
			['—', 'MB', 0, 'm', 'size — · GHCR gave no size for it'],
		]);
	});

	it('M1: an environment’s memory ring says — where nothing measured it', () => {
		expect(environmentCard(env({ state: 'silent', ram: null })).ringText).toBe('—');
		expect(environmentCard(env({ state: 'none', ram: null })).ringText).toBe('—');
		expect(environmentCard(env({ state: 'down', ram: null })).ringText).toBe('—');
		expect(environmentCard(env({ ram: null })).ringText).toBe('—');
		expect(environmentCard(env({ ram: 73 })).ringText).toBeNull();
	});

	it('M1: an empty queue’s ring and a replica set with no members say —, never 0', () => {
		const [empty, busy] = queueRings({
			at: 'now',
			queues: [
				{ queue: 'empty', waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
				{ queue: 'mail', waiting: 1, active: 0, delayed: 0, failed: 0, completed: 3 },
			],
		});
		expect([empty?.text, empty?.tone, busy?.text]).toEqual(['—', 'm', null]);
		const none = databaseCards({
			environment: 'local',
			where: 'this Mac',
			version: null,
			open: 1,
			free: 9,
			cacheHit: 50,
			members: [],
			upSeconds: 0,
		});
		expect(none.members).toMatchObject({ pct: 0, text: '—', tone: 'm', name: 'replica set —' });
		expect(none.members.sub).toBe('the report lists no replica set members');
	});

	it('M2: the p95 line leaves out the minutes without requests, never drawing them as 0 ms', () => {
		const series: [number, number | null, number, number][] = Array.from({ length: 192 }, (_, i) => [
			i,
			i < 4 ? null : i % 2 ? null : 900,
			0,
			i % 2 ? 0 : 2,
		]);
		const line = p95Line(series);
		// The first four minutes had no request: their two points are left out, every other is the measured 900 ms.
		expect(line.values).toHaveLength(94);
		expect(new Set(line.values)).toEqual(new Set([900]));
		expect(line.times[0]).toBe(4.5);
		expect(p95Line([]).values).toEqual([]);
	});

	it('L9: writes the job log’s minutes and error times in India time', () => {
		const v = jobLogView({
			run: 1,
			conclusion: 'failure',
			lines: 2,
			bins: [
				{ t: Date.parse('2026-12-05T19:42:00Z'), lines: 1, errors: 0 },
				{ t: Date.parse('2026-12-05T19:43:00Z'), lines: 1, errors: 1 },
			],
			errors: [{ step: 's', at: '2026-12-05T19:43:17.000Z', text: 'FAIL x' }],
		});
		expect(v.lines.t).toBe('2 lines · 01:12–01:13');
		expect(v.times).toEqual(['01:12', '01:12', '01:13']);
		expect(v.errors[0]?.at).toBe('01:13:17');
	});

	it('L6: the orb writes its note as text, never as markup', () => {
		const svg = orbSvg(1, 2, 0, false, `<script>alert(1)</script> & "x" 'y'`);
		expect(svg).not.toContain('<script>');
		expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot; &#39;y&#39;');
	});

	it('L8: says the p95 figure is the slowest minute’s', () => {
		const p95 = overviewFigures({ ...OVERVIEW, requests: { perSecond: 1, p95: 240, errorShare: 0 } })[1];
		expect(p95?.sub).toBe('the slowest minute’s p95 · last 5 min');
	});
});
