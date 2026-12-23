import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentRegistry } from './agent-registry.js';
import { frameRows } from './fleet-rules.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AgentEnvelope, AgentFrame, AgentSlowQueries } from '@saha-textile/release-console-contracts';

const T0 = Date.parse('2026-12-07T05:00:00.000Z');

/** A data server's frame: MongoDB's slow queries over the seconds its log read covered (round-7 brief part C). */
const frameAt = (ms: number, seq: number, slowQueries: AgentSlowQueries | null): AgentFrame => ({
	v: 1,
	server: 'db-1',
	environment: 'staging',
	at: new Date(ms).toISOString(),
	seq,
	host: {
		cores: [10, 20],
		cpu: 15,
		memTotal: null,
		memUsed: null,
		diskTotal: null,
		diskUsed: null,
		netRx: null,
		netTx: null,
		load1: null,
		uptimeS: null,
		os: 'Ubuntu 24.04',
		docker: '29.1.2',
	},
	containers: [],
	links: [],
	...(slowQueries ? { slowQueries } : {}),
});
const seal = (frame: AgentFrame, privateKey: string): AgentEnvelope => {
	const text = JSON.stringify(frame);
	const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
	return { frame: text, sig: sign(null, Buffer.from(text), key).toString('base64') };
};

describe('MongoDB’s slow queries in a server’s history (round-7 brief part C)', () => {
	it('become a rate a second of the machine, only on frames that carry them', () => {
		expect(frameRows(frameAt(T0, 0, { seconds: 30, count: 6 }), null)).toContainEqual(['server', 'slow_rate', 0.2]);
		expect(frameRows(frameAt(T0, 0, null), null).some((r) => r[1] === 'slow_rate')).toBe(false);
	});

	describe('read back as the server’s line', () => {
		let store: ConsoleStore;
		let agents: AgentRegistry;
		beforeEach(() => {
			process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-slow-'));
			store = new ConsoleStore();
			agents = new AgentRegistry(store);
		});
		afterEach(() => {
			agents.onModuleDestroy();
			store.onModuleDestroy();
			delete process.env['CONSOLE_DATA_DIR'];
		});

		it('in its 30-second points over the hour, and live over the last minutes', () => {
			const { privateKey } = agents.enrol('staging', 'db-1', T0);
			let now = T0;
			for (let i = 0; i <= 120; i++) {
				now = T0 + i * 30_000;
				agents.accept(seal(frameAt(now, i, { seconds: 30, count: 3 }), privateKey), now);
			}
			const [hour] = agents.history('staging', 'db-1', undefined, ['slow_rate'], 60, now);
			expect(hour?.source).toBe('server');
			expect(hour?.points.length).toBeGreaterThan(100);
			expect(hour?.points.every(([, v]) => v === 0.1)).toBe(true);
			const [live] = agents.history('staging', 'db-1', undefined, ['slow_rate'], 5, now);
			expect(live?.points.at(-1)?.[1]).toBe(0.1);
		});
	});
});
