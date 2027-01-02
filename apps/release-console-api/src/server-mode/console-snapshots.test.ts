import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	ConsoleSnapshots,
	SNAPSHOT_CHECK_MS,
	SNAPSHOT_EVERY_MS,
	SNAPSHOT_TAG,
	SNAPSHOTS_KEPT,
	isOwnSnapshot,
} from './console-snapshots.js';
import { readServerEnv } from './server-env.js';
import { VendorError } from '../vendors/http.js';

import type { KeySourceService } from '../keys/key-source.js';
import type { PushEvents } from '../push/push-events.js';
import type { ConsoleStore } from '../store/console-store.js';

/** 7 Dec 2026, 04:00 UTC. */
const NOW = Date.parse('2026-12-07T04:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** One of the console's own snapshot names, `days` before NOW. */
const ownName = (days: number) =>
	`saha-textile-release-console-data-${iso(NOW - days * DAY)
		.slice(0, 16)
		.replace(/[-:]/g, '')
		.replace('T', '-')}`;

/** The console's snapshots against a stand-in DigitalOcean: nothing leaves this test. */
function snapshots(
	opts: {
		mode?: 'mac' | 'server';
		key?: string | null;
		days?: number[];
		volume?: boolean;
		events?: boolean;
		extra?: { id: string; name: string; createdAt: string; tags: string[] }[];
	} = {},
) {
	const audit = vi.fn();
	const note = vi.fn(() => true);
	const keys = {
		get: vi.fn((name: string) => (name === 'CONSOLE_DO_WRITE_TOKEN' ? (opts.key ?? 'example-key') : null)),
	};
	if (opts.key === null) keys.get.mockReturnValue(null);
	const s = new ConsoleSnapshots(
		readServerEnv(opts.mode === 'mac' ? {} : { CONSOLE_MODE: 'server' }),
		keys as unknown as KeySourceService,
		{ audit, step: (work: () => unknown) => work() } as unknown as ConsoleStore,
		opts.events === false ? undefined : ({ note } as unknown as PushEvents),
	);
	const kept = (opts.days ?? []).map((d, i) => ({
		id: `snap-${i}`,
		name: ownName(d),
		createdAt: iso(NOW - d * DAY),
		tags: [SNAPSHOT_TAG],
	}));
	const calls = {
		volumesNamed: vi.fn(async () =>
			opts.volume === false ? [] : [{ id: 'vol-1', region: 'blr1', dropletIds: [9] }],
		),
		volumeSnapshots: vi.fn(async () => [
			...kept,
			...(opts.extra ?? []),
			{ id: 'other', name: 'owner-made', createdAt: iso(NOW - 30 * DAY), tags: [] },
		]),
		snapshotVolume: vi.fn(async () => 'snap-new'),
		deleteSnapshot: vi.fn(async (_key: string, _id: string) => undefined),
	};
	s.do = calls;
	return { s, calls, audit, note };
}

afterEach(() => vi.useRealTimers());

describe('the console’s daily volume snapshots, seven kept', () => {
	it('takes today’s snapshot when the newest is a day old, and deletes its own past the newest seven', async () => {
		const { s, calls, audit } = snapshots({ days: [1, 2, 3, 4, 5, 6, 7] });
		expect(await s.tick(NOW)).toBe('made');
		expect(calls.snapshotVolume).toHaveBeenCalledWith(
			'example-key',
			'vol-1',
			'saha-textile-release-console-data-20261207-0400',
			[SNAPSHOT_TAG],
		);
		// The oldest of its own goes; a snapshot it did not make is left alone.
		expect(calls.deleteSnapshot.mock.calls).toEqual([['example-key', 'snap-6']]);
		expect(audit.mock.calls.map((c) => [c[1], c[2]])).toEqual([
			['console-snapshot', "saha-textile-release-console-data-20261207-0400 of the console's volume"],
			['console-snapshot-pruned', `${ownName(7)} deleted; the newest ${SNAPSHOTS_KEPT} are kept`],
		]);
	});

	it('never counts or deletes a snapshot of the volume it did not make, even one named like its own', async () => {
		expect(isOwnSnapshot({ name: 'saha-textile-release-console-data-20261207-0400', tags: [SNAPSHOT_TAG] })).toBe(
			true,
		);
		// Before 7 Dec's fix any name starting with the volume's was "own": the owner's "…-before-move" could go.
		const handMade = [
			{
				id: 'before-move',
				name: 'saha-textile-release-console-data-before-move',
				createdAt: iso(NOW - 40 * DAY),
				tags: [SNAPSHOT_TAG],
			},
			{
				id: 'do-named',
				name: 'saha-textile-release-console-data-1765080000000',
				createdAt: iso(NOW - 50 * DAY),
				tags: [],
			},
			{ id: 'untagged', name: ownName(60), createdAt: iso(NOW - 60 * DAY), tags: ['other'] },
			// Newer than a day, but not its own: today's snapshot is still due.
			{ id: 'fresh-hand', name: 'saha-textile-release-console-data-fresh', createdAt: iso(NOW - 1000), tags: [] },
		];
		const { s, calls } = snapshots({ days: [1, 2, 3, 4, 5, 6, 7], extra: handMade });
		expect(await s.tick(NOW)).toBe('made');
		expect(calls.deleteSnapshot.mock.calls.map((c) => c[1])).toEqual(['snap-6']);
	});

	it('takes none while the newest is under a day old, and keeps seven or fewer as they are', async () => {
		const { s, calls, audit } = snapshots({ days: [0.5, 1.5] });
		expect(await s.tick(NOW)).toBe('kept');
		expect(calls.snapshotVolume).not.toHaveBeenCalled();
		expect(calls.deleteSnapshot).not.toHaveBeenCalled();
		expect(audit).not.toHaveBeenCalled();
		// The first ever: none of its own yet.
		const first = snapshots();
		expect(await first.s.tick(NOW)).toBe('made');
		expect(SNAPSHOT_EVERY_MS).toBeLessThan(DAY);
	});

	it('names each snapshot it deleted at once, so a prune that stops halfway still says what went', async () => {
		const { s, calls, audit } = snapshots({ days: [0.5, 1, 2, 3, 4, 5, 6, 7, 8] });
		calls.deleteSnapshot
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new VendorError('DigitalOcean answered 500.', 500));
		expect(await s.tick(NOW)).toBe('failed');
		expect(audit.mock.calls.map((c) => c[1])).toEqual(['console-snapshot-pruned', 'console-snapshot-failed']);
		expect(audit.mock.calls[0]?.[2]).toContain(ownName(7));
	});

	it('is never silent: without the key, or when DigitalOcean refuses, it says so once a day and pushes “backup failed”', async () => {
		const noKey = snapshots({ key: null });
		expect(await noKey.s.tick(NOW)).toBe('failed');
		expect(await noKey.s.tick(NOW + SNAPSHOT_CHECK_MS)).toBe('failed');
		expect(noKey.audit.mock.calls).toEqual([
			[
				null,
				'console-snapshot-failed',
				'The console has no DigitalOcean full-access key (CONSOLE_DO_WRITE_TOKEN), so it cannot snapshot its volume.',
			],
		]);
		expect(noKey.note).toHaveBeenCalledTimes(1);
		expect(noKey.note.mock.calls[0]).toEqual([
			{
				id: 'console-snapshot-2026-12-07',
				kind: 'backup-failed',
				where: 'Release Console',
				body: 'The console’s daily snapshot failed.',
				named: 'The console’s daily snapshot failed: The console has no DigitalOcean full-access key (CONSOLE_DO_WRITE_TOKEN), so it cannot snapshot its volume.',
				url: '/',
			},
			NOW,
		]);
		await noKey.s.tick(NOW + DAY);
		expect(noKey.audit).toHaveBeenCalledTimes(2);
		const none = snapshots({ volume: false, events: false });
		expect(await none.s.tick(NOW)).toBe('failed');
		expect(none.audit.mock.calls[0]?.[2]).toBe(
			'DigitalOcean lists no volume named saha-textile-release-console-data.',
		);
		// DigitalOcean's own words for a refusal; anything else is said plainly.
		const refused = snapshots();
		refused.calls.volumesNamed.mockRejectedValueOnce(
			new VendorError('DigitalOcean refused this for the account (403).', 403),
		);
		await refused.s.tick(NOW);
		const offline = snapshots();
		offline.calls.volumesNamed.mockRejectedValueOnce(new TypeError('fetch failed'));
		await offline.s.tick(NOW);
		expect([refused.audit.mock.calls[0]?.[2], offline.audit.mock.calls[0]?.[2]]).toEqual([
			'DigitalOcean refused this for the account (403).',
			'DigitalOcean could not be reached.',
		]);
	});

	it('says it at the next look when it could not be written down, not a day later', async () => {
		const { s, audit, note } = snapshots({ key: null });
		note.mockImplementationOnce(() => {
			throw new Error('the disk is full');
		});
		await expect(s.tick(NOW)).rejects.toThrow('the disk is full');
		expect(await s.tick(NOW + SNAPSHOT_CHECK_MS)).toBe('failed');
		expect(audit).toHaveBeenCalledTimes(2);
		expect(note).toHaveBeenCalledTimes(2);
	});

	it('runs one look at a time', async () => {
		const slow = snapshots();
		let release: () => void = () => undefined;
		slow.calls.volumesNamed.mockImplementationOnce(
			() => new Promise((r) => (release = () => r([{ id: 'vol-1', region: 'blr1', dropletIds: [] }]))),
		);
		const first = slow.s.tick(NOW);
		expect(await slow.s.tick(NOW)).toBe('busy');
		release();
		expect(await first).toBe('made');
	});

	it('looks every hour on its server only, and stops with the console', async () => {
		vi.useFakeTimers();
		const server = snapshots();
		const look = vi.spyOn(server.s, 'tick');
		server.s.onModuleInit();
		vi.advanceTimersByTime(SNAPSHOT_CHECK_MS);
		expect(look).toHaveBeenCalledTimes(1);
		server.s.onModuleDestroy();
		vi.advanceTimersByTime(SNAPSHOT_CHECK_MS);
		expect(look).toHaveBeenCalledTimes(1);
		const mac = snapshots({ mode: 'mac' });
		const macLook = vi.spyOn(mac.s, 'tick');
		mac.s.onModuleInit();
		vi.advanceTimersByTime(SNAPSHOT_CHECK_MS);
		expect(macLook).not.toHaveBeenCalled();
		mac.s.onModuleDestroy();
	});
});
