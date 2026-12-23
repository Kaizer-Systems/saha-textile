import { resolveScaling } from '@saha-textile/release-console-contracts';
import { describe, expect, it } from 'vitest';

import { copiesSteps, flagsOf, scalingChartSvg } from './scaling-chart';
import {
	clockOf,
	copiesCardWords,
	copiesCards,
	copiesTag,
	mbWords,
	modeWords,
	moreFits,
	optionsOf,
	ordinal,
	roomOf,
	roomWords,
	spanWords,
	whenWords,
} from './scaling-model';

import type { AgentFrame, ScalingActivityRow } from '@saha-textile/release-console-contracts';

/**
 * Scaling's model (droplet brief Part 1, pictures 2 to 5): the Copies panel's cards from a server's frame and its
 * layout, the room rule's words, the title row's tags, the times on the scaling zone's clock, and the Activity chart.
 */
const NOW = Date.parse('2026-12-16T14:30:00.000Z'); // 20:00 IST
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const IST = 'Asia/Kolkata';
type Box = AgentFrame['containers'][number];
const box = (name: string, service: string, over: Partial<Box> = {}): Box => ({
	name: `saha-textile-${name}`,
	service,
	image: 'x',
	digest: 'sha256:ab',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: iso(3_600_000),
	oomKilled: false,
	cpu: 20,
	mem: 300 * MB,
	memLimit: 768 * MB,
	netRx: 1,
	netTx: 1,
	blkRead: 1,
	blkWrite: 1,
	...over,
});
const ALL: Box[] = [
	box('storefront-1', 'storefront'),
	box('storefront-2', 'storefront'),
	box('api-1', 'api'),
	box('api-2', 'api'),
	box('admin-1', 'admin', { memLimit: 256 * MB }),
	box('worker-1', 'worker', { memLimit: 1536 * MB }),
	box('mongo-1', 'mongo', { memLimit: 2048 * MB }),
	box('redis-1', 'redis', { mem: 38 * MB }),
	box('meilisearch-1', 'meilisearch', { mem: 210 * MB }),
	box('edge-1', 'edge'),
	box('storefront-3', 'storefront', { state: 'exited' }),
];
function frame(over: Partial<AgentFrame> = {}, containers: Box[] = ALL): AgentFrame {
	return {
		v: 1,
		server: 'saha-textile-production',
		environment: 'production',
		at: iso(0),
		seq: 1,
		host: {
			cores: [64, 58, 49, 41],
			cpu: 53,
			memTotal: 8 * GB,
			memUsed: 8 * GB - 3.2 * GB,
			diskTotal: 1,
			diskUsed: 1,
			netRx: 1,
			netTx: 1,
			load1: 1,
			uptimeS: 1,
		},
		containers,
		links: [],
		requests: {
			seconds: 2,
			count: 1570,
			e5: 1,
			e4: 0,
			p95: 690,
			errorShare: 0,
			buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			services: [
				{
					service: 'admin',
					count: 40,
					e5: 0,
					e4: 0,
					p95: 30,
					errorShare: 0,
					buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
				},
			],
		},
		scaler: {
			at: iso(0),
			busy: false,
			parts: {
				shop: { mode: 'watch', running: 2, inTraffic: 2, lastDecision: null },
				api: { mode: 'watch', running: 2, inTraffic: 2, lastDecision: null },
				admin: { mode: 'off', running: 1, inTraffic: 1, lastDecision: null },
				worker: { mode: 'off', running: 1, inTraffic: 1, lastDecision: null },
			},
			out: [],
			alerts: [],
			queueWaiting: 12,
		},
		upstreamP95Ms: { shop: 1240, api: 160, admin: null, worker: null },
		cpuPressurePct: null,
		...over,
	};
}
const LAYOUT = {
	environment: 'production' as const,
	copies: { shop: 2, api: 2 },
	scaling: { parts: { shop: { mode: 'watch' as const, max: 3 }, api: { mode: 'watch' as const, max: 3 } } },
};
const guards = resolveScaling(LAYOUT).guards;

describe('the Copies panel’s cards (round 2, picture 2)', () => {
	it('every running part on the server, in order, with the picture’s words', () => {
		const cards = copiesCards(frame(), LAYOUT);
		expect(cards.map((c) => c.name)).toEqual([
			'shop',
			'api',
			'admin',
			'worker',
			'MongoDB',
			'Redis',
			'Meilisearch',
			'edge',
		]);
		const [shop, api, admin, worker, mongo, redis, search, edge] = cards;
		expect(shop).toMatchObject({
			sub: 'storefront · page server',
			pill: { text: 'p95 1,240 ms · busy', tone: 'a' },
			running: 2,
			runningWords: '2 copies · storefront-1, storefront-2',
			standingWords: '2 · layout file copies: shop: 2 · auto range 2 to 3',
			eachLabel: 'Each copy',
			eachWords: 'under half a core now · up to 768 MB',
			label: 'Copies',
			reason: '4 needs more room than this server has',
			hint: 'Pick a number to scale the shop',
			eachMb: 768,
			scalable: true,
		});
		expect(shop?.options.map((o) => o.label)).toEqual(['1', '2 · now', '3', '4']);
		expect(api?.pill).toEqual({ text: 'p95 160 ms · calm', tone: 'g' });
		// The admin's p95 comes from the edge's own figures when the scaler has none.
		expect(admin?.pill.text).toBe('p95 30 ms · calm');
		expect(admin?.standingWords).toBe('1 · layout file copies: admin: 1 · configured today at 1, ready to raise');
		expect(admin?.eachWords).toBe('almost no CPU · up to 256 MB');
		expect(admin?.reason).toBe('3 and 4 need more room than this server has');
		expect(worker?.pill.text).toBe('12 waiting · calm');
		expect(worker?.eachWords).toBe('2 cores when encoding · up to 1,536 MB');
		expect(mongo).toMatchObject({
			pill: { text: 'primary · calm', tone: 'g' },
			runningWords: '1 member · mongo-1 (primary)',
			eachLabel: 'Each member',
			eachWords: 'the full data · up to 2,048 MB',
			label: 'Members',
			reason: '2 and 4: a replica set needs an odd number of members',
			hint: '3 and 5 need more servers',
			scalable: false,
		});
		expect(redis).toMatchObject({
			pill: { text: '38 MB · calm' },
			runningWords: 'main only · redis-1, no standby',
		});
		expect(redis?.label).toBe('Main + standby');
		expect(search?.pill.text).toBe('210 MB · calm');
		expect(search?.eachWords).toBe('a full index · up to 768 MB');
		expect(edge).toMatchObject({
			pill: { text: '785 req/s · calm' },
			standingWords: '1 · layout file copies: edge: 1 · one per server',
			eachWords: 'little CPU · up to 768 MB',
		});
		expect(copiesTag(cards)).toBe('shop ×2 · api ×2');
	});

	it('the other states: busy copies, a standby, several members, no figures and a part with scaling off', () => {
		const f = frame(
			{
				upstreamP95Ms: null,
				requests: undefined,
				scaler: null,
				host: { ...frame().host, memTotal: null, memUsed: null, cores: [] },
			},
			[
				box('storefront-1', 'storefront', { cpu: 120, memLimit: null }),
				box('api-1', 'api', { cpu: 260 }),
				box('worker-1', 'worker'),
				box('mongo-1', 'mongo'),
				box('mongo-2', 'mongo'),
				box('mongo-3', 'mongo'),
				box('redis-1', 'redis', { mem: null }),
				box('redis-2', 'redis'),
				box('edge-1', 'edge'),
			],
		);
		const [shop, api, worker, mongo, redis, edge] = copiesCards(f, {
			environment: 'development',
			copies: { shop: 2 },
			scaling: { parts: { shop: { mode: 'off' as const }, api: { mode: 'off' as const } } },
		});
		expect(shop?.pill).toEqual({ text: 'p95 — · calm', tone: 'g' });
		expect(shop?.eachWords).toBe('about 1 core now');
		expect(shop?.eachMb).toBeNull();
		expect(shop?.standingWords).toBe('2 · layout file copies: shop: 2');
		expect(shop?.reason).toBe('1 copy: a crash stops the shop until it restarts');
		expect(api?.eachWords).toBe('about 3 cores now · up to 768 MB');
		expect(worker?.pill.text).toBe('queue — · calm');
		expect(mongo?.runningWords).toBe('3 members · mongo-1, mongo-2, mongo-3');
		expect(redis?.runningWords).toBe('main + 1 standby · redis-1, redis-2');
		expect(redis?.pill.text).toBe('0 MB · calm');
		expect(edge?.pill.text).toBe('— req/s · calm');
		const quiet = frame({ requests: { ...(frame().requests as NonNullable<AgentFrame['requests']>), seconds: 0 } });
		expect(copiesCards(quiet, LAYOUT).find((c) => c.part === 'edge')?.pill.text).toBe('— req/s · calm');
		const empty = frame({ scaler: { ...(frame().scaler as NonNullable<AgentFrame['scaler']>), queueWaiting: 0 } });
		expect(copiesCards(empty, LAYOUT).find((c) => c.part === 'worker')?.pill.text).toBe('queue empty · calm');
		expect(copiesTag(copiesCards(frame({}, [box('edge-1', 'edge'), box('edge-2', 'edge')]), LAYOUT))).toBeNull();
	});

	it('the picker: the rules of the parts the workflow cannot change, and the server’s room for the others', () => {
		const room = roomOf(frame());
		const s = resolveScaling(LAYOUT);
		expect(optionsOf('mongo', 1, null, room, s).map((o) => o.refusal)).toEqual([
			null,
			'A replica set needs an odd number of members',
			'Needs more servers: each member on its own server',
			'A replica set needs an odd number of members',
			'Needs more servers: each member on its own server',
		]);
		expect(optionsOf('redis', 1, null, room, s).map((o) => o.label)).toEqual([
			'1 · now',
			'1 + 1',
			'1 + 2',
			'1 + 3',
		]);
		expect(optionsOf('redis', 1, null, room, s)[1]?.refusal).toBe(
			'A standby runs on a server of its own: change it in Run › Layout',
		);
		expect(optionsOf('edge', 1, null, room, s).map((o) => o.label)).toEqual(['1 per server · now', '2', '3', '4']);
		expect(optionsOf('edge', 1, null, room, s)[2]?.refusal).toBe('More edges need a load balancer in front');
		expect(optionsOf('search', 1, null, room, s).map((o) => o.refusal)).toEqual([
			null,
			'Each copy runs on a server of its own: change it in Run › Layout',
			'Each copy runs on a server of its own: change it in Run › Layout',
			'Up to 3 search copies',
		]);
		expect(optionsOf('shop', 2, 768, room, s).map((o) => o.refusal)).toEqual([
			null,
			null,
			null,
			'Not enough room: 2 more copies need 2 idle cores',
		]);
	});

	it('the room check’s lines for a pick, and how many more copies fit', () => {
		const room = roomOf(frame());
		expect(room).toEqual({ cores: 4, idle: 1.9, totalMb: 8192, freeMb: 3277 });
		const [shop, , , , mongo] = copiesCards(frame(), LAYOUT);
		const card = shop as NonNullable<typeof shop>;
		expect(roomWords(card, 3, room, guards)).toEqual({
			cores: '1.9 of 4 · needs 1',
			free: '3.2 GB · needs 1.04',
			coresOk: true,
			memOk: true,
		});
		expect(roomWords(card, 2, room, guards)).toEqual({
			cores: '1.9 of 4',
			free: '3.2 GB',
			coresOk: null,
			memOk: null,
		});
		expect(roomWords(mongo as typeof card, 3, room, guards).coresOk).toBeNull();
		const unknown = { cores: 0, idle: null, totalMb: null, freeMb: null };
		expect(roomWords({ ...card, eachMb: null }, 4, unknown, guards)).toEqual({
			cores: '— of 0 · needs 2',
			free: '—',
			coresOk: null,
			memOk: null,
		});
		expect(roomWords(card, 4, { ...room, freeMb: null }, guards).memOk).toBeNull();
		expect(roomWords(card, 4, room, guards).coresOk).toBe(false);
		expect(moreFits(card, room, guards)).toBe(1);
		expect(moreFits({ running: 4, eachMb: 768 }, room, guards)).toBe(0);
		expect(moreFits({ running: 1, eachMb: null }, unknown, guards)).toBe(3);
	});

	it('the panel’s mode, memory limits, ordinals, and the scaling zone’s clock', () => {
		expect(modeWords(LAYOUT)).toBe('AUTO-SCALING · WATCH ONLY');
		expect(
			modeWords({ environment: 'production', copies: undefined, scaling: { parts: { api: { mode: 'on' } } } }),
		).toBe('AUTO-SCALING · ON');
		expect(
			modeWords({
				environment: 'development',
				copies: undefined,
				scaling: { parts: { shop: { mode: 'off' as const }, api: { mode: 'off' as const } } },
			}),
		).toBe('AUTO-SCALING · OFF');
		expect(modeWords({ environment: 'development', copies: undefined, scaling: undefined })).toBe(
			'AUTO-SCALING · WATCH ONLY',
		);
		expect([mbWords(null), mbWords(768), mbWords(1536), mbWords(2048)]).toEqual(['—', '768 MB', '1.5 GB', '2 GB']);
		expect([ordinal(3), ordinal(6)]).toEqual(['third', '6th']);
		expect(clockOf(NOW, IST)).toBe('20:00');
		expect(whenWords(iso(3_600_000), NOW, IST)).toBe('Today 19:00');
		expect(whenWords('2026-12-09T05:50:00.000Z', NOW, IST)).toBe('9 Dec 11:20');
		expect(spanWords(NOW - 5 * 3_600_000, NOW, IST)).toBe('today 15:00 to 20:00');
		expect(spanWords(Date.parse('2026-12-15T17:00:00.000Z'), Date.parse('2026-12-15T22:00:00.000Z'), IST)).toBe(
			'15 Dec 22:30 to 03:30',
		);
	});
});

/* --------------------------------------------------------------------------------------------- the chart -- */

const row = (
	minAgo: number,
	kind: ScalingActivityRow['kind'],
	part: string,
	change: string,
	by = 'scaler',
): ScalingActivityRow => ({
	at: iso(minAgo * 60_000),
	kind,
	part,
	change,
	why: 'x',
	by,
	result: { text: 'done', tone: 'g' },
	url: null,
});

describe('Scaling › Activity’s chart (picture 5)', () => {
	it('the copies as steps from the changes, ending at the count running now', () => {
		const from = NOW - 5 * 3_600_000;
		const rows = [
			row(10, 'change', 'shop', '3 → 2', 'owner · console'),
			row(137, 'change', 'shop', '2 → 3', 'owner · GitHub › Scale #3'),
			row(140, 'change', 'api', '2 → 3'),
			row(150, 'watch', 'shop', 'would 2 → 3'),
			row(200, 'change', 'shop', 'kept 2'),
			row(60 * 24, 'change', 'shop', '1 → 2'),
		];
		expect(copiesSteps(rows, from, NOW, 2)).toEqual([
			[from, 2],
			[NOW - 137 * 60_000, 3],
			[NOW - 10 * 60_000, 2],
			[NOW, 2],
		]);
		expect(copiesSteps([row(30, 'change', 'shop', '→ 4')], from, NOW, 4)).toEqual([
			[from, 4],
			[NOW - 30 * 60_000, 4],
			[NOW, 4],
		]);
		expect(copiesSteps([], from, NOW, 1)).toEqual([
			[from, 1],
			[NOW, 1],
		]);
	});

	it('a flag for each change and decision of the window, in the picture’s words and colours', () => {
		const from = NOW - 5 * 3_600_000;
		const flags = flagsOf(
			[
				row(10, 'change', 'shop', '3 → 2', 'owner · console'),
				row(20, 'watch', 'shop', 'would 3 → 2'),
				row(30, 'refused', 'shop', 'would 3 → 4'),
				row(40, 'change', 'shop · api', 'kept 2 · 2', 'scaler'),
				row(50, 'alert', 'shop', 'at the maximum'),
				row(60, 'change', 'api', '2 → 3'),
				row(60 * 24, 'change', 'shop', '1 → 2'),
			],
			from,
		);
		expect(flags.map((f) => [f.text, f.tone])).toEqual([
			['auto kept 2 · 2', 'g'],
			['refused: full', 'a'],
			['would 3 → 2', 'm'],
			['manual 3 → 2', 'g'],
		]);
	});

	it('the SVG: the p95 line, the copies steps, the up line, hour ticks, and flag words kept apart and on the chart', () => {
		const from = NOW - 5 * 3_600_000;
		const svg = scalingChartSvg({
			p95: [
				[from, 300],
				[NOW - 60_000, 1350],
			],
			copies: [
				[from, 2],
				[NOW - 600_000, 3],
				[NOW, 3],
			],
			from,
			to: NOW,
			upLine: 1000,
			flags: [
				{ at: NOW - 7_000_000, text: 'would raise minimum 2 → 3', tone: 'm' },
				{ at: NOW - 6_990_000, text: 'manual 2 → 3', tone: 'g' },
				{ at: NOW - 6_980_000, text: 'refused: full', tone: 'a' },
				{ at: NOW - 6_970_000, text: 'a <fourth> & more', tone: 'a' },
				{ at: NOW - 30_000, text: 'manual 3 → 2', tone: 'g' },
			],
			clock: (t) => clockOf(t, IST),
		});
		expect(svg).toContain('aria-label="Shop p95 and shop copies"');
		expect(svg).toContain('shop up line 1,000 ms');
		expect(svg.match(/<path /g)).toHaveLength(2);
		expect(svg).toContain('>16:00<');
		expect(svg).toContain('y="20"');
		expect(svg).toContain('y="34"');
		expect(svg).toContain('y="48"');
		expect(svg).toContain('a &lt;fourth&gt; &amp; more');
		// The last flag's words sit left of its line, so they stay on the chart.
		expect(svg).toContain(
			'text-anchor="end" fill="#5dffa8" font-family="IBM Plex Mono" font-size="10">manual 3 → 2',
		);
		const bare = scalingChartSvg({
			p95: [],
			copies: [],
			from: NOW,
			to: NOW,
			upLine: 1000,
			flags: [],
			clock: () => '',
		});
		expect(bare.match(/<path /g)).toBeNull();
	});

	it('hour ticks fall on whole hours of the screen’s clock, whatever zone the browser is in', () => {
		const from = NOW - 5 * 3_600_000 + 17_000;
		const ticksOn = (zone: string) =>
			[
				...scalingChartSvg({
					p95: [],
					copies: [],
					from,
					to: NOW,
					upLine: 1000,
					flags: [],
					clock: (t) => clockOf(t, zone),
				}).matchAll(/>(\d\d:\d\d)</g),
			].map((tick) => tick[1]);
		// Whatever the machine's own zone, at least one of these two is part of an hour away from it.
		expect(ticksOn(IST)).toEqual(['16:00', '17:00', '18:00', '19:00', '20:00']);
		expect(ticksOn('UTC')).toEqual(['10:00', '11:00', '12:00', '13:00', '14:00']);
	});
});

describe('the phone’s Copies (droplet brief Part 8, pictures 1 and 2)', () => {
	it('each card’s shorter words, the numbers alone in the picker, and the server page’s Copies line', () => {
		const cards = copiesCards(frame(), LAYOUT);
		const by = (part: string) => cards.find((c) => c.part === part);
		expect(by('shop')?.phone).toEqual({
			sub: 'page server',
			running: '2 · storefront-1, storefront-2',
			standing: '2 · auto range 2 to 3',
			each: 'under half a core now · up to 768 MB',
		});
		expect(by('api')?.phone.sub).toBe('checkout and shop data');
		expect(by('admin')?.phone.standing).toBe('1 · configured today at 1, ready to raise');
		expect(by('mongo')?.phone).toEqual({
			sub: 'database · replica set rs0',
			running: '1 member · mongo-1 (primary)',
			standing: '1 · layout file copies: mongo: 1',
			each: 'the full data · up to 2,048 MB',
		});
		expect(by('redis')?.phone.each).toBeNull();
		expect(by('search')?.phone.each).toBeNull();
		expect(by('edge')?.phone).toMatchObject({ standing: '1 · one per server', each: null });
		expect(by('edge')?.options.map((o) => o.phone)).toEqual(['1', '2', '3', '4']);
		expect(by('redis')?.options.map((o) => o.phone)).toEqual(['1', '1 + 1', '1 + 2', '1 + 3']);
		expect(by('shop')?.options.map((o) => o.phone)).toEqual(['1', '2', '3', '4']);
		// Two copies standing with auto-scaling off: the count alone.
		const off = copiesCards(frame(), {
			environment: 'development',
			copies: { shop: 2 },
			scaling: { parts: { shop: { mode: 'off' as const } } },
		});
		expect(off.find((c) => c.part === 'shop')?.phone.standing).toBe('2');
		expect(copiesCardWords(cards, modeWords(LAYOUT))).toBe('shop 2 · api 2 · shop busy · auto-scaling watch only');
		expect(copiesCardWords([], 'AUTO-SCALING · OFF')).toBe('auto-scaling off');
	});

	it('the phone’s chart: smaller, flags as lines only, no up-line words, hour ticks clear of the edges', () => {
		const from = NOW - 5 * 3_600_000;
		const svg = scalingChartSvg(
			{
				p95: [
					[from, 300],
					[NOW, 1240],
				],
				copies: [
					[from, 2],
					[NOW, 2],
				],
				from,
				to: NOW,
				upLine: 1000,
				flags: [{ at: NOW - 600_000, text: 'manual 3 → 2', tone: 'g' }],
				clock: (t) => clockOf(t, IST),
			},
			true,
		);
		expect(svg).toContain('viewBox="0 0 276 120"');
		expect(svg).not.toContain('shop up line');
		expect(svg).not.toContain('manual 3 → 2');
		expect(svg).toContain('stroke="#5dffa8" stroke-dasharray="2 2"');
		expect(svg.match(/<path /g)).toHaveLength(2);
		// 16:00 to 19:00 sit inside; 20:00 is the chart's right edge and is left out.
		expect(svg).toContain('>16:00<');
		expect(svg).toContain('>19:00<');
		expect(svg).not.toContain('>20:00<');
		const bare = scalingChartSvg(
			{ p95: [], copies: [], from, to: NOW, upLine: 1000, flags: [], clock: () => '' },
			true,
		);
		expect(bare.match(/<path /g)).toBeNull();
	});
});
