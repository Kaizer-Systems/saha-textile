import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PushEvents } from './push-events.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { DevicesStore } from '../devices/devices-store.js';
import { ConsoleStore } from '../store/console-store.js';

import type { LayoutsService } from '../layouts/layouts.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { PushService } from './push.service.js';
import type { AgentBackup, AgentBoot, AgentFrame, PushMessage } from '@saha-textile/release-console-contracts';

/** "Backup failed" for a server's nightly backup, and parts not back after a restart, from its agent's frame. */

const NOW = Date.parse('2026-12-08T02:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString().replace('.000', '');
/** A repository with no GitHub deploys or edge to read: only the backups speak here. */
const PROJECT = {
	id: 'saha-textile',
	keys: [],
	repositories: [
		{
			id: 'shop',
			sourceCode: { vendor: 'gitlab', repository: 'owner/shop', keyId: 'gh' },
			environments: [{ name: 'production', label: 'production', cloudId: null, branch: '' }],
			edge: [],
		},
	],
};
const frame = (environment: string, server: string, backup?: AgentBackup, boot?: AgentBoot): AgentFrame =>
	({
		v: 1,
		environment,
		server,
		at: iso(NOW),
		seq: 1,
		containers: [],
		links: [],
		...(backup ? { backup } : {}),
		...(boot ? { boot } : {}),
	}) as never;

function events(frames: AgentFrame[] | null) {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-backup-events-'));
	const store = new ConsoleStore();
	vi.spyOn(store, 'read').mockReturnValue({ projects: [PROJECT] } as never);
	const sent: PushMessage[] = [];
	const push = { broadcast: vi.fn(async (m: PushMessage) => (sent.push(m), 1)), onEventAct: vi.fn() };
	const agents = frames === null ? undefined : ({ frames: () => frames } as unknown as AgentRegistry);
	const devices = new DevicesStore(store);
	const e = new PushEvents(
		store,
		{} as ProjectsService,
		push as unknown as PushService,
		devices,
		{ view: vi.fn() } as unknown as LayoutsService,
		agents,
	);
	return { e, sent, devices };
}

afterEach(() => {
	vi.restoreAllMocks();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('parts that did not come back after a server started, from the agents', () => {
	it('pushes each failure once, critical, and an old one never', async () => {
		const reason = 'After a restart of this server these parts did not come back: shop.';
		const { e, sent, devices } = events([
			frame('production', 'web-1', undefined, { failedAt: iso(NOW - HOUR), reason }),
			frame('staging', 'web-2', undefined, { failedAt: iso(NOW - HOUR), reason: null }),
			frame('production', 'web-3', undefined, { failedAt: iso(NOW - 25 * HOUR), reason }),
		]);
		await e.tick(NOW);
		await e.tick(NOW + 60_000);
		const body = 'A part did not come back after a server restarted.';
		expect(sent.map((m) => [m.title, m.body, m.url, m.level])).toEqual([
			['Production · critical', body, '/p/saha-textile/r/shop/fleet', 'critical'],
			['Staging · critical', body, '/', 'critical'],
		]);
		e['db']().prepare('UPDATE push_events SET sent = 0').run();
		devices.setShowNames(true);
		await e.flush(NOW);
		expect(sent.slice(2).map((m) => m.body)).toEqual([
			`web-1: ${reason}`,
			'web-2: a part did not come back after a restart.',
		]);
	});
});

describe('a failed nightly backup, from the agents', () => {
	it('pushes each failure once, critical, with its server and its line of why', async () => {
		const failed = {
			lastAt: iso(NOW - 26 * HOUR),
			failedAt: iso(NOW - 2 * HOUR),
			reason: 'FAILED: Spaces refused',
		};
		const frames = [
			frame('production', 'db-1', failed),
			// An environment no repository names, a failure with no words.
			frame('staging', 'db-2', { lastAt: null, failedAt: iso(NOW - HOUR), reason: null }),
			// Nothing to push: no backup state, a backup that works, a failure over a day old.
			frame('production', 'web-1'),
			frame('production', 'db-3', { lastAt: iso(NOW - 3 * HOUR), failedAt: null, reason: null }),
			frame('production', 'db-4', { lastAt: null, failedAt: iso(NOW - 25 * HOUR), reason: 'old' }),
		];
		const { e, sent, devices } = events(frames);
		// Lock screens use generic words until names are turned on (D5, Q4 A).
		await e.tick(NOW);
		expect(sent.map((m) => [m.title, m.body, m.url, m.level])).toEqual([
			['Production · critical', 'A server’s nightly backup failed.', '/p/saha-textile/r/shop/fleet', 'critical'],
			['Staging · critical', 'A server’s nightly backup failed.', '/', 'critical'],
		]);
		// Before 7 Dec's fix the tag (and so the unencrypted Topic) named the server even with names off.
		expect(sent.every((m) => !m.tag.includes('db-1') && !m.tag.includes('db-2') && m.tag.length <= 32)).toBe(true);
		// With names on, the server and its line of why.
		e['db']().prepare('UPDATE push_events SET sent = 0').run();
		devices.setShowNames(true);
		await e.flush(NOW);
		expect(sent.slice(2).map((m) => m.body)).toEqual([
			'The nightly backup on db-1 failed: FAILED: Spaces refused',
			'The nightly backup on db-2 failed.',
		]);
		sent.splice(2);
		// The agent keeps sending the same failure until a backup works: it is pushed once.
		await e.tick(NOW + 60_000);
		expect(sent).toHaveLength(2);
		// The next night's failure is news again.
		frames[0] = frame('production', 'db-1', { ...failed, failedAt: iso(NOW + 22 * HOUR) });
		await e.tick(NOW + 23 * HOUR);
		expect(sent).toHaveLength(3);
	});

	it('pushes nothing without the agents', async () => {
		const { e, sent } = events(null);
		await e.tick(NOW);
		expect(sent).toEqual([]);
	});

	it('reads each agent’s latest live frame without counting as someone watching', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-backup-frames-'));
		const registry = new AgentRegistry(new ConsoleStore());
		const live = (registry as unknown as { live: Map<string, { frame: AgentFrame | null }> }).live;
		live.set('production/db-1', { frame: frame('production', 'db-1') });
		live.set('production/db-2', { frame: null });
		expect(registry.frames().map((f) => f.server)).toEqual(['db-1']);
	});
});
