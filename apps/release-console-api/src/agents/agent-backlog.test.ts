import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { AGENT_BACKLOG_MS, AGENT_BACKLOG_SLACK_MS } from '@saha-textile/release-console-contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentRegistry } from './agent-registry.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AgentEnvelope, AgentFrame } from '@saha-textile/release-console-contracts';

const GB = 1024 ** 3;
const MINUTE = 60_000;
const NOW = Date.parse('2026-12-06T10:00:00.000Z');

const frameAt = (ms: number, backlog: boolean, over: Partial<AgentFrame> = {}): AgentFrame => ({
	v: 1,
	server: 'app-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq: 0,
	...(backlog ? { backlog: true as const } : {}),
	host: {
		cores: [10],
		cpu: 20,
		memTotal: 4 * GB,
		memUsed: 2 * GB,
		// 96% full: an alert, were it judged now.
		diskTotal: 100 * GB,
		diskUsed: 96 * GB,
		netRx: 5000,
		netTx: 6000,
		load1: 0.4,
		uptimeS: 100,
	},
	containers: [
		{
			name: 'api',
			service: 'api',
			image: 'ghcr.io/x/api:1',
			digest: 'sha256:a',
			state: 'running',
			health: 'healthy',
			restarts: 0,
			startedAt: null,
			release: null,
			oomKilled: false,
			cpu: 5,
			mem: 1,
			memLimit: 2,
			netRx: 1000,
			netTx: 2000,
			blkRead: 10,
			blkWrite: 20,
		},
	],
	links: [],
	...over,
});
const seal = (frame: AgentFrame, privateKey: string): AgentEnvelope => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

describe('the agents’ durable backlog, console side', () => {
	let store: ConsoleStore;
	let agents: AgentRegistry;
	let key: string;
	beforeEach(() => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-backlog-'));
		store = new ConsoleStore();
		agents = new AgentRegistry(store);
		key = agents.enrol('staging', 'app-1', NOW - 10 * 24 * 60 * MINUTE).privateKey;
	});
	afterEach(() => {
		store.onModuleDestroy();
		delete process.env['CONSOLE_DATA_DIR'];
	});
	const openAlerts = () =>
		(store.db().prepare('SELECT rule FROM alerts WHERE resolved_at IS NULL').all() as { rule: string }[]).map(
			(a) => a.rule,
		);

	it('takes a backlog frame up to 7 days late into the history only, and a live frame only 15 minutes late', () => {
		const seen: string[] = [];
		agents.onFrame((e) => seen.push(e));
		// Too old even for the backlog.
		expect(() =>
			agents.accept(seal(frameAt(NOW - AGENT_BACKLOG_MS - AGENT_BACKLOG_SLACK_MS - 1, true), key), NOW),
		).toThrow(ForbiddenException);
		// Two days of backlog, every 30 s for 12 minutes: rates against the frame before, no alert, no live frame.
		const from = NOW - 2 * 24 * 60 * MINUTE;
		for (let i = 0; i <= 24; i++)
			agents.accept(
				seal(
					frameAt(from + i * 30_000, true, {
						seq: i,
						host: { ...frameAt(0, true).host, netRx: 5000 + i * 3000 },
					}),
					key,
				),
				NOW,
			);
		expect(openAlerts()).toEqual([]);
		expect(seen).toEqual([]);
		expect(agents.view('staging', NOW).agents[0]).toMatchObject({
			frame: null,
			lastAt: new Date(from + 720_000).toISOString(),
		});
		// Its 30-second points and 5-minute points are written, at their own times.
		const points = (tier: number) =>
			store
				.db()
				.prepare(
					"SELECT ts, value FROM fleet_samples WHERE tier = ? AND source = 'server' AND name = 'net_rx_rate' ORDER BY ts",
				)
				.all(tier) as { ts: number; value: number }[];
		// The first frame has no frame before it, so the first rate is the second frame's: 3000 bytes in 30 s.
		expect(points(30)[0]).toEqual({ ts: from + 30_000, value: 100 });
		expect(points(300).length).toBeGreaterThan(0);
		expect(
			agents.history('staging', 'app-1', undefined, ['cpu'], 3 * 24 * 60, NOW)[0]?.points.length,
		).toBeGreaterThan(0);
		// A live frame may not be as late as a backlog one.
		expect(() => agents.accept(seal(frameAt(NOW - 20 * MINUTE, false, { seq: 30 }), key), NOW)).toThrow(
			'Refused: the frame’s clock is off.',
		);
		// A backlog frame from the last 10 minutes shows in the live chart too; still no alert, no live frame.
		agents.accept(seal(frameAt(NOW - 2 * MINUTE, true, { seq: 31 }), key), NOW);
		expect(agents.history('staging', 'app-1', undefined, ['cpu'], 5, NOW)[0]?.points).toEqual([
			[NOW - 2 * MINUTE, 20],
		]);
		expect(openAlerts()).toEqual([]);
		// The live frames that follow are judged and shown as before; the rules remember what the backlog saw.
		agents.accept(seal(frameAt(NOW - MINUTE, false, { seq: 32 }), key), NOW);
		expect(openAlerts()).toEqual(['server-disk']);
		expect(seen).toEqual(['staging']);
		expect(agents.view('staging', NOW).agents[0]?.frame?.seq).toBe(32);
		// Still strictly newer than the last frame taken, whatever its kind.
		expect(() => agents.accept(seal(frameAt(NOW - 3 * MINUTE, true, { seq: 33 }), key), NOW)).toThrow(
			'Refused: not newer than the last frame.',
		);
	});

	it('answers "not now" while held, so the agents keep their frames, and forgets memory when told', () => {
		const heldTimes: number[] = [];
		const off = agents.onHold(() => heldTimes.push(1));
		agents.accept(seal(frameAt(NOW - MINUTE, false, { seq: 1 }), key), NOW);
		agents.hold('Moved to the Mac on 6 Dec.');
		expect(agents.held()).toBe('Moved to the Mac on 6 Dec.');
		expect(heldTimes).toEqual([1]);
		expect(() => agents.accept(seal(frameAt(NOW, false, { seq: 2 }), key), NOW)).toThrow(
			ServiceUnavailableException,
		);
		agents.hold(null);
		expect(agents.held()).toBeNull();
		expect(heldTimes).toEqual([1]);
		off();
		agents.hold('again');
		expect(heldTimes).toEqual([1]);
		agents.hold(null);
		expect(agents.view('staging', NOW).agents[0]?.frame?.seq).toBe(1);
		agents.forgetLive();
		expect(agents.view('staging', NOW).agents[0]?.frame).toBeNull();
	});
});
