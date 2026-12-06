import { describe, expect, it } from 'vitest';

import {
	AGENT_BACKLOG_MS,
	AGENT_BACKLOG_SLACK_MS,
	agentConsoleMessageSchema,
	agentEnvelopeSchema,
	agentFrameSchema,
	agentHistoryQuerySchema,
	agentNameSchema,
	agentPaceSchema,
	agentsViewSchema,
	enrolAgentSchema,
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

	it('reads what the console says on the agent’s WebSocket', () => {
		expect(agentConsoleMessageSchema.parse({ ack: 4, everyMs: 2000 })).toEqual({ ack: 4, everyMs: 2000 });
		expect(agentConsoleMessageSchema.parse({ refused: null, reason: 'Not a frame.' })).toMatchObject({
			refused: null,
		});
		expect(agentConsoleMessageSchema.parse({ everyMs: 30_000 })).toEqual({ everyMs: 30_000 });
		expect(agentConsoleMessageSchema.safeParse({ ack: -1 }).success).toBe(false);
	});
});
