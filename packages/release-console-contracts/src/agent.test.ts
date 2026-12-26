import { describe, expect, it } from 'vitest';

import {
	AGENT_BACKLOG_MS,
	AGENT_BACKLOG_SLACK_MS,
	agentConsoleMessageSchema,
	agentEnvelopeSchema,
	agentFrameSchema,
	CLOCK_ALERT_MS,
	agentHistoryQuerySchema,
	agentNameSchema,
	agentPaceSchema,
	agentRequestsQuerySchema,
	agentsViewSchema,
	bucketPercentile,
	enrolAgentSchema,
	latencyBucketOf,
} from './index.js';

const frame = {
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: '2026-12-05T10:00:00.000Z',
	seq: 3,
	host: {
		cores: [12, 40],
		cpu: 26,
		memTotal: 4e9,
		memUsed: 2e9,
		diskTotal: 8e10,
		diskUsed: 1e10,
		netRx: 1,
		netTx: 2,
		load1: 0.4,
		uptimeS: 100,
	},
	containers: [
		{
			name: 'saha-textile-api-1',
			service: 'api',
			image: 'ghcr.io/x/api:1',
			digest: 'sha256:abc',
			state: 'running',
			health: 'healthy',
			restarts: 0,
			startedAt: null,
			oomKilled: false,
			cpu: 4,
			mem: 1,
			memLimit: 2,
			netRx: null,
			netTx: null,
			blkRead: null,
			blkWrite: null,
		},
	],
	links: [{ from: 'saha-textile-edge-1', to: 'saha-textile-api-1', port: 4000, connections: 2 }],
};

describe('the server agent’s shapes (brief D1)', () => {
	it('reads a frame, and refuses names that are not plain words', () => {
		expect(agentFrameSchema.parse(frame).containers).toHaveLength(1);
		expect(agentFrameSchema.safeParse({ ...frame, v: 2 }).success).toBe(false);
		expect(agentNameSchema.safeParse('../etc').success).toBe(false);
		expect(agentNameSchema.safeParse('Prod').success).toBe(false);
	});

	it('keeps the scaler’s three fields when a frame carries them, and reads a frame without them', () => {
		const scaler = {
			at: '2026-12-05T10:00:00.000Z',
			busy: false,
			parts: Object.fromEntries(
				['shop', 'api', 'admin', 'worker'].map((p) => [
					p,
					{ mode: 'on', running: 2, inTraffic: 2, lastDecision: null },
				]),
			),
			out: [],
			alerts: [],
			copies: [
				{
					name: 'saha-textile-api-1',
					part: 'api',
					number: 1,
					traffic: 'in',
					check: { at: '2026-12-05T10:00:00.000Z', ok: true, ms: 3 },
					passes: 4,
					fails: 0,
					sharePct: 100,
				},
			],
			queueWaiting: 3,
		};
		const upstreamP95Ms = { shop: 900, api: 120, admin: null, worker: null };
		const read = agentFrameSchema.parse({ ...frame, scaler, upstreamP95Ms, cpuPressurePct: 2 });
		expect(read.scaler?.copies?.[0]?.sharePct).toBe(100);
		expect(read.scaler?.queueWaiting).toBe(3);
		expect(read.upstreamP95Ms).toEqual(upstreamP95Ms);
		expect(read.cpuPressurePct).toBe(2);
		expect(agentFrameSchema.parse({ ...frame, scaler: null }).scaler).toBeNull();
		expect(agentFrameSchema.parse(frame).scaler).toBeUndefined();
	});

	it('reads the server’s clock when a frame carries it, with nulls where chrony did not answer (F-TIME)', () => {
		const clock = { offsetMs: -612.5, stratum: 3, leap: 'Normal', at: '2026-12-19T05:00:00Z' };
		expect(agentFrameSchema.parse({ ...frame, clock }).clock).toEqual(clock);
		const silent = { offsetMs: null, stratum: null, leap: null, at: '2026-12-19T05:00:00Z' };
		expect(agentFrameSchema.parse({ ...frame, clock: silent }).clock).toEqual(silent);
		expect(agentFrameSchema.parse(frame).clock).toBeUndefined();
		expect(agentFrameSchema.safeParse({ ...frame, clock: { ...clock, stratum: 17 } }).success).toBe(false);
		expect(CLOCK_ALERT_MS).toBe(500);
		// Why there is none, from an agent that looks for it; an older one sends neither.
		expect(agentFrameSchema.parse({ ...frame, clockGap: 'missing' }).clockGap).toBe('missing');
		expect(agentFrameSchema.parse({ ...frame, clockGap: 'unreadable' }).clockGap).toBe('unreadable');
		expect(agentFrameSchema.parse(frame).clockGap).toBeUndefined();
		expect(agentFrameSchema.safeParse({ ...frame, clockGap: 'late' }).success).toBe(false);
	});

	it('reads a backlog frame, marked inside the frame, and nothing but true as the mark', () => {
		expect(agentFrameSchema.parse({ ...frame, backlog: true }).backlog).toBe(true);
		expect(agentFrameSchema.parse(frame).backlog).toBeUndefined();
		// Run › Layout's data sizes: Docker's volumes by their Compose names; an unmeasured one has no size.
		const volumes = [
			{ name: 'saha-textile-production_mongo_data', compose: 'mongo_data', bytes: 3_221_225_472 },
			{ name: 'cache', compose: '', bytes: null },
		];
		expect(agentFrameSchema.parse({ ...frame, volumes }).volumes).toEqual(volumes);
		// The nightly backup's state: the last good one, and a failure with its line until the next good one.
		const backup = { lastAt: '2026-12-06T21:04:00Z', failedAt: '2026-12-07T21:05:03Z', reason: 'FAILED: dump' };
		expect(agentFrameSchema.parse({ ...frame, backup }).backup).toEqual(backup);
		expect(agentFrameSchema.safeParse({ ...frame, backup: { ...backup, reason: 'x'.repeat(241) } }).success).toBe(
			false,
		);
		expect(
			agentFrameSchema.safeParse({ ...frame, volumes: [{ name: 'x', compose: 'x', bytes: -1 }] }).success,
		).toBe(false);
		expect(agentFrameSchema.safeParse({ ...frame, backlog: false }).success).toBe(false);
		expect(AGENT_BACKLOG_MS).toBe(7 * 24 * 3_600_000);
		expect(AGENT_BACKLOG_SLACK_MS).toBeLessThan(AGENT_BACKLOG_MS);
	});

	it('reads the envelope, the pace and an enrolment', () => {
		expect(agentEnvelopeSchema.parse({ frame: '{}', sig: 'AA==' }).sig).toBe('AA==');
		expect(agentPaceSchema.safeParse({ everyMs: 500 }).success).toBe(false);
		expect(enrolAgentSchema.safeParse({ environment: 'staging', server: 'app-1', pin: '135790' }).success).toBe(
			true,
		);
	});

	it('reads Fleet’s list of agents and a history question', () => {
		const seen = { environment: 'staging', server: 'app-1', enrolledAt: 'x', lastAt: null, silent: false, frame };
		expect(agentsViewSchema.parse({ agents: [seen], everyMs: 2000 }).agents[0]?.frame?.seq).toBe(3);
		expect(
			agentHistoryQuerySchema.parse({
				environment: 'staging',
				server: 'app-1',
				names: 'cpu,mem_used',
				minutes: '60',
			}),
		).toEqual({ environment: 'staging', server: 'app-1', names: ['cpu', 'mem_used'], minutes: 60 });
		expect(
			agentHistoryQuerySchema.safeParse({
				environment: 'staging',
				server: 'app-1',
				names: 'cpu;rm',
				minutes: '5',
			}).success,
		).toBe(false);
	});

	it('reads the edge’s requests and a container’s processes (owner msg 53, decision 7)', () => {
		const counts = { count: 4, e5: 1, e4: 1, p95: 230, errorShare: 0.25, buckets: [1, 1, 0, 2, 0, 0, 0, 0, 0, 0] };
		const requests = { seconds: 2, ...counts, services: [{ service: 'api', ...counts }] };
		expect(agentFrameSchema.parse({ ...frame, requests }).requests).toEqual(requests);
		expect(agentFrameSchema.parse(frame).requests).toBeUndefined();
		// Ten buckets exactly, a share up to 1, a plain service name, and some time read.
		for (const bad of [
			{ ...requests, buckets: [1] },
			{ ...requests, errorShare: 2 },
			{ ...requests, seconds: 0 },
			{ ...requests, services: [{ ...counts, service: 'API!' }] },
		])
			expect(agentFrameSchema.safeParse({ ...frame, requests: bad }).success).toBe(false);
		const process = {
			pid: 7,
			command: 'node',
			args: 'node dist/main.js',
			cpu: 3.5,
			rssKb: 9000,
			threads: 11,
			elapsedS: 60,
		};
		const box = { ...frame.containers[0], processes: [process] };
		expect(agentFrameSchema.parse({ ...frame, containers: [box] }).containers[0]?.processes).toEqual([process]);
		expect(
			agentFrameSchema.safeParse({ ...frame, containers: [{ ...box, processes: Array(6).fill(process) }] })
				.success,
		).toBe(false);
		expect(agentRequestsQuerySchema.parse({ environment: 'staging', minutes: '15' })).toEqual({
			environment: 'staging',
			minutes: 15,
		});
		expect(
			agentRequestsQuerySchema.safeParse({ environment: 'staging', server: '../x', minutes: '5' }).success,
		).toBe(false);
		// At most 7 days a question, so each answer's work stays small (review R2 #12).
		expect(
			agentRequestsQuerySchema.safeParse({ environment: 'staging', minutes: String(7 * 24 * 60) }).success,
		).toBe(true);
		expect(
			agentRequestsQuerySchema.safeParse({ environment: 'staging', minutes: String(7 * 24 * 60 + 1) }).success,
		).toBe(false);
	});

	it('works out latency buckets and percentiles as this Mac’s request log does', () => {
		expect([latencyBucketOf(0), latencyBucketOf(25), latencyBucketOf(26), latencyBucketOf(9000)]).toEqual([
			0, 0, 1, 9,
		]);
		expect(bucketPercentile([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0.95)).toBeNull();
		// 20 requests under 25 ms: the 19th sits at 95% of the way up the first bucket.
		expect(bucketPercentile([20, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0.95)).toBe(24);
		// Rates merge as counts do; the open-ended bucket counts as twice the one before.
		expect(bucketPercentile([0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0], 0.5)).toBe(25);
		expect(bucketPercentile([0, 0, 0, 0, 0, 0, 0, 0, 0, 4], 1)).toBe(16000);
		// A share past the whole: the slowest bucket's start.
		expect(bucketPercentile([1, 0, 0, 0, 0, 0, 0, 0, 0, 0], 2)).toBe(8000);
	});

	it('reads what the console says on the agent’s WebSocket', () => {
		expect(agentConsoleMessageSchema.parse({ ack: 4, everyMs: 2000 })).toEqual({ ack: 4, everyMs: 2000 });
		expect(agentConsoleMessageSchema.parse({ refused: null, reason: 'Not a frame.' })).toMatchObject({
			refused: null,
		});
		expect(agentConsoleMessageSchema.parse({ everyMs: 30_000 })).toEqual({ everyMs: 30_000 });
		expect(agentConsoleMessageSchema.safeParse({ ack: -1 }).success).toBe(false);
	});
});
