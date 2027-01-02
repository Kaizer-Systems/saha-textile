import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	CERTS_MS,
	DOWN_AFTER,
	EVENTS_MS,
	HOST_MS,
	type EventsHttp,
	HOLD_MS,
	PushEvents,
	backupFailed,
	eventTag,
	deployState,
	weekOf,
} from './push-events.js';
import { DevicesStore } from '../devices/devices-store.js';
import { ConsoleStore } from '../store/console-store.js';

import type { LayoutsService } from '../layouts/layouts.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { PushService } from './push.service.js';
import type { PushMessage } from '@saha-textile/release-console-contracts';

/** Monday 7 Dec 2026, 10:00 in Kolkata: past the weekly list's 09:00, outside quiet hours. */
const MONDAY = Date.parse('2026-12-07T04:30:00.000Z');
const NIGHT = Date.parse('2026-12-07T18:30:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const run = (id: number, title: string, status: string, conclusion: string | null, updated = MONDAY - 60_000) => ({
	id,
	display_title: title,
	status,
	conclusion,
	updated_at: iso(updated),
});

const env = (name: string, label: string, cloudId: string | null) => ({ name, label, cloudId, branch: '' });
const PROJECT = {
	id: 'saha-textile',
	keys: [
		{ id: 'gh', kind: 'github-token' },
		{ id: 'cf', kind: 'cf-change' },
	],
	repositories: [
		{
			id: 'shop',
			sourceCode: { vendor: 'github', repository: 'owner/shop', keyId: 'gh' },
			environments: [env('production', 'Production', 'do-1'), env('local', 'Local', null)],
			edge: [{ vendor: 'cloudflare', keyIds: ['cf'], zones: ['sahatextile.com', 'missing.example'] }],
		},
		// Not on GitHub; on GitHub with no server; on GitHub without a key; no edge key.
		{ id: 'other', sourceCode: { vendor: 'gitlab', repository: 'x/y', keyId: 'gh' }, environments: [], edge: [] },
		{
			id: 'mac',
			sourceCode: { vendor: 'github', repository: 'owner/mac', keyId: 'gh' },
			environments: [env('local', 'Local', null), env('preview', 'Preview', 'do-2')],
			edge: [{ vendor: 'cloudflare', keyIds: ['none'], zones: ['x.example'] }],
		},
		// An edge with no domains listed.
		{
			id: 'bare',
			sourceCode: { vendor: 'gitlab', repository: 'x/z', keyId: 'gh' },
			environments: [],
			edge: [{ vendor: 'cloudflare', keyIds: ['cf'] }],
		},
		{
			id: 'keyless',
			sourceCode: { vendor: 'github', repository: 'owner/keyless', keyId: 'missing' },
			environments: [env('staging', 'Staging', 'do-3')],
			edge: [],
		},
	],
};

const RUNS = [
	run(1, 'Deploy production · main', 'waiting', null),
	run(2, 'Deploy production · main', 'completed', 'success'),
	run(3, 'Roll back production · main', 'completed', 'success'),
	run(4, 'Roll back production · main', 'completed', 'failure'),
	run(5, 'Deploy production · main', 'completed', 'failure'),
	run(6, 'Deploy production · main', 'completed', 'failure'),
	run(7, 'Deploy production · main', 'completed', 'failure'),
	run(8, 'Deploy production · main', 'completed', 'failure'),
	// A target this repository has no server for, an old run, one running, one cancelled, a plan.
	run(9, 'Deploy development · dev', 'completed', 'success'),
	run(10, 'Deploy production · main', 'completed', 'success', MONDAY - 7 * HOUR),
	run(11, 'Deploy production · main', 'in_progress', null),
	run(12, 'Deploy production · main', 'completed', 'cancelled'),
	run(13, 'Plan production · main', 'completed', 'success'),
	// A run name that names no target at all.
	run(14, 'Deploy  · main', 'completed', 'success'),
];

const answer = (body: unknown, status = 200) => ({ status, headers: new Headers(), body });

function world(
	opts: {
		runs?: unknown[];
		runsStatus?: number;
		host?: string;
		layouts?: Awaited<ReturnType<LayoutsService['view']>>[];
	} = {},
) {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-events-'));
	const store = new ConsoleStore();
	vi.spyOn(store, 'read').mockReturnValue({ projects: [PROJECT] } as never);
	const devices = new DevicesStore(store);
	const sent: PushMessage[] = [];
	const push = { broadcast: vi.fn(async (m: PushMessage) => (sent.push(m), 1)), onEventAct: vi.fn() };
	const projects = {
		valueOf: vi.fn(async (ref: { id: string }) => (ref.id === 'gh' || ref.id === 'cf' ? `key-${ref.id}` : null)),
	};
	const views = [...(opts.layouts ?? [])];
	const layouts = { view: vi.fn(async () => views.shift() ?? { state: 'not-connected', message: 'no' }) };
	const events = new PushEvents(
		store,
		projects as unknown as ProjectsService,
		push as unknown as PushService,
		devices,
		layouts as unknown as LayoutsService,
	);
	const soon = (days: number) => iso(MONDAY + days * DAY);
	const get = vi.fn<EventsHttp['get']>(async (url) => {
		if (url.includes('/workflows/deploy.yml/runs'))
			return answer({ workflow_runs: opts.runs ?? RUNS }, opts.runsStatus);
		if (url.includes('/runs/5/jobs')) return answer({ jobs: [{ id: 50, conclusion: 'failure' }] });
		if (url.includes('/runs/6/jobs')) return answer({ jobs: [{ id: 60, conclusion: 'failure' }] });
		if (url.includes('/runs/7/jobs')) return answer({ jobs: [{ id: 70, conclusion: 'success' }] });
		if (url.includes('/runs/8/jobs')) return answer({ jobs: [{ id: 80, conclusion: 'failure' }] });
		if (url.includes('/zones?name=sahatextile.com')) return answer({ result: [{ id: 'z1' }] });
		if (url.includes('/zones?name=')) return answer({ result: [] });
		if (url.includes('/certificate_packs'))
			return answer({
				result: [
					{
						certificates: [
							{ id: 'edge-1', expires_on: soon(10) },
							{ id: 'edge-2', expires_on: soon(30) },
						],
					},
					{ certificates: [{ id: 'edge-3', expires_on: soon(-1) }] },
				],
			});
		if (url.includes('/certificates?zone_id='))
			return answer({ result: [{ id: 'origin-1', expires_on: soon(5) }] });
		if (url.includes('/environments/production/variables/API_HOST'))
			return answer({ value: opts.host ?? 'api.sahatextile.com' });
		return answer(null, 404);
	});
	const log = vi.fn<EventsHttp['log']>(async (url) =>
		url.includes('/jobs/50/')
			? 'Backing up MongoDB\nFAILED: the upload stopped'
			: url.includes('/jobs/60/')
				? 'Backing up MongoDB\nBackup finished: 2026-12-07\n✗ migrations: duplicate key'
				: null,
	);
	const health = vi.fn<EventsHttp['health']>(async () => true);
	events.http = { get, log, health };
	return { store, devices, events, sent, push, layouts, get, log, health };
}
const kept = (t: ReturnType<typeof world>) =>
	t.store.db().prepare('SELECT id, kind, title, body, url, sent FROM push_events ORDER BY id').all() as {
		id: string;
		kind: string;
		title: string;
		body: string;
		url: string;
		sent: number;
	}[];

beforeEach(() => vi.useRealTimers());
afterEach(() => {
	vi.restoreAllMocks();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('pushes that are not alerts: their words and moments', () => {
	it('reads a deploy run’s state, a backup that stopped it, and the weekly list’s week', () => {
		expect(deployState(run(1, 'Plan production · main', 'completed', 'success'))).toBeNull();
		expect(deployState(run(1, 'Deploy production · main', 'waiting', null))).toEqual({
			state: 'waiting',
			rollback: false,
		});
		expect(deployState(run(1, 'Roll back production · main', 'completed', 'success'))).toEqual({
			state: 'finished',
			rollback: true,
		});
		expect(deployState(run(1, 'Deploy production · main', 'completed', 'failure'))?.state).toBe('failed');
		expect(deployState(run(1, 'Deploy production · main', 'in_progress', null))).toBeNull();
		expect(deployState(run(1, 'Deploy production · main', 'completed', 'cancelled'))).toBeNull();
		expect(backupFailed('Backing up MongoDB\nFAILED: x')).toBe(true);
		expect(backupFailed('Backing up MongoDB\nBackup finished: 2026-12-07')).toBe(false);
		expect(backupFailed('FAILED: x')).toBe(false);
		expect(weekOf(MONDAY, 'Asia/Kolkata')).toEqual({ week: '2026-12-07', due: true });
		expect(weekOf(Date.parse('2026-12-07T02:00:00.000Z'), 'Asia/Kolkata')).toEqual({
			week: '2026-12-07',
			due: false,
		});
		expect(weekOf(Date.parse('2026-12-13T10:00:00.000Z'), 'Asia/Kolkata')).toEqual({
			week: '2026-12-07',
			due: true,
		});
	});
});

describe('a job’s log, as GitHub hands it over', () => {
	it('follows GitHub’s redirect to the text, and answers null when it cannot be read', async () => {
		const live = new PushEvents(
			new ConsoleStore(),
			{} as ProjectsService,
			{ onEventAct: () => undefined } as unknown as PushService,
			{} as DevicesStore,
			{} as LayoutsService,
		).http;
		const fetch = vi.fn<typeof globalThis.fetch>();
		vi.stubGlobal('fetch', fetch);
		fetch.mockResolvedValueOnce(new Response('Backing up MongoDB', { status: 200 }));
		expect(await live.log('https://api.github.com/x', 'k')).toBe('Backing up MongoDB');
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'follow' });
		fetch.mockResolvedValueOnce(new Response('gone', { status: 410 }));
		expect(await live.log('https://api.github.com/x', 'k')).toBeNull();
		fetch.mockRejectedValueOnce(new Error('offline'));
		expect(await live.log('https://api.github.com/x', 'k')).toBeNull();
		vi.unstubAllGlobals();
	});
});

describe('a server not answering (deploy.yml’s own health check)', () => {
	it('pushes once per outage after two failed looks, and ends it when the server answers', async () => {
		const t = world({ runs: [] });
		t.health.mockResolvedValue(false);
		await t.events.tick(MONDAY);
		expect(kept(t).filter((e) => e.kind === 'server-down')).toEqual([]);
		expect(t.health).toHaveBeenCalledWith('https://api.sahatextile.com/health/live');
		for (let i = 1; i < DOWN_AFTER + 2; i++) await t.events.tick(MONDAY + i * EVENTS_MS);
		const down = kept(t).filter((e) => e.kind === 'server-down');
		expect(down).toEqual([
			expect.objectContaining({
				id: 'down-shop-production-2026-12-07T04:30',
				title: 'Production · critical',
				body: 'A server is not answering health checks.',
				url: '/p/saha-textile/r/shop/fleet',
			}),
		]);
		// Answering again ends it; a new outage is a new push.
		t.health.mockResolvedValueOnce(true).mockResolvedValue(false);
		for (let i = 10; i < 13; i++) await t.events.tick(MONDAY + i * EVENTS_MS);
		expect(kept(t).filter((e) => e.kind === 'server-down')).toHaveLength(2);
		// The API address is read again every 10 minutes, not on every look.
		const reads = () => t.get.mock.calls.filter(([url]) => url.includes('variables/API_HOST')).length;
		expect(reads()).toBe(2);
		await t.events.tick(MONDAY + 12 * EVENTS_MS + HOST_MS);
		expect(reads()).toBe(3);
	});

	it('carries Acknowledge and Snooze 1 h (P14): acknowledged it rests, snoozed it comes back in an hour', async () => {
		const t = world({ runs: [] });
		t.health.mockResolvedValue(false);
		for (let i = 0; i < DOWN_AFTER; i++) await t.events.tick(MONDAY + i * EVENTS_MS);
		const id = 'down-shop-production-2026-12-07T04:30';
		const first = t.sent.find((m) => m.tag === eventTag(id));
		expect(first).toMatchObject({
			body: 'A server is not answering health checks.',
			actions: ['acknowledge', 'open', 'snooze'],
		});
		// Each device gets its own token for the buttons, made by the push service from the event's id.
		expect(t.push.broadcast).toHaveBeenLastCalledWith(first, id);
		const device = { id: 'd1', name: 'Pixel' };
		// Its acts, registered with the push service at start.
		const [registered] = t.push.onEventAct.mock.calls[0] as [(...a: unknown[]) => void];
		registered(id, 'snooze', device, MONDAY + 2 * EVENTS_MS);
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'push-snoozed',
			detail: 'Production · critical · A server is not answering health checks. · snoozed 1 h from a notification on Pixel',
		});
		// Still down within the hour: nothing more. Past it: pushed again.
		await t.events.tick(MONDAY + 30 * EVENTS_MS);
		expect(t.sent.filter((m) => m.tag === eventTag(id))).toHaveLength(1);
		await t.events.tick(MONDAY + 2 * EVENTS_MS + HOUR + 1);
		expect(t.sent.filter((m) => m.tag === eventTag(id))).toHaveLength(2);
		// Acknowledged: never again for this outage; a snooze after it, or a second press, changes nothing and is not
		// recorded (before 7 Dec's fix each press wrote an audit line).
		t.events.act(id, 'acknowledge', device, MONDAY + 2 * HOUR);
		const lines = t.store.auditEntries(null).length;
		t.events.act(id, 'snooze', device, MONDAY + 2 * HOUR);
		t.events.act(id, 'acknowledge', device, MONDAY + 2 * HOUR);
		expect(t.store.auditEntries(null)).toHaveLength(lines);
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'push-acknowledged' });
		await t.events.tick(MONDAY + 4 * HOUR);
		expect(t.sent.filter((m) => m.tag === eventTag(id))).toHaveLength(2);
		expect(() => t.events.act('down-gone', 'acknowledge', device, MONDAY)).toThrow(/no longer kept/);
		// With names on, the address that is not answering.
		t.devices.setShowNames(true);
		t.health.mockResolvedValueOnce(true).mockResolvedValue(false);
		for (let i = 0; i < DOWN_AFTER + 1; i++) await t.events.tick(MONDAY + 5 * HOUR + i * EVENTS_MS);
		expect(t.sent.at(-1)?.body).toBe('api.sahatextile.com is not answering health checks.');
	});

	it('brings an older table up to its columns', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-events-old-'));
		const store = new ConsoleStore();
		store
			.db()
			.exec(
				'CREATE TABLE push_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, at TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0)',
			);
		const events = new PushEvents(
			store,
			{} as ProjectsService,
			{ onEventAct: () => undefined } as unknown as PushService,
			new DevicesStore(store),
			{} as LayoutsService,
		);
		expect(
			events.note(
				{ id: 'x', kind: 'certificate', where: 'Certificates', body: 'b', named: 'n', url: '/' },
				MONDAY,
			),
		).toBe(true);
		const columns = (store.db().prepare('PRAGMA table_info(push_events)').all() as { name: string }[]).map(
			(c) => c.name,
		);
		expect(columns).toEqual(expect.arrayContaining(['named', 'acked_at', 'snoozed_until']));
	});

	it('checks nothing where the environment names no usable address', async () => {
		const t = world({ runs: [], host: 'not a host!' });
		await t.events.tick(MONDAY);
		expect(t.health).not.toHaveBeenCalled();
		const refused = world({ runs: [] });
		refused.get.mockImplementation(async () => answer(null, 404));
		await refused.events.tick(MONDAY);
		expect(refused.health).not.toHaveBeenCalled();
		const live = new PushEvents(
			new ConsoleStore(),
			{} as ProjectsService,
			{ onEventAct: () => undefined } as unknown as PushService,
			{} as DevicesStore,
			{} as LayoutsService,
		).http;
		const fetch = vi.fn<typeof globalThis.fetch>();
		vi.stubGlobal('fetch', fetch);
		fetch.mockResolvedValueOnce(new Response('ok', { status: 200 }));
		expect(await live.health('https://api.sahatextile.com/health/live')).toBe(true);
		fetch.mockResolvedValueOnce(new Response('down', { status: 502 }));
		expect(await live.health('https://api.sahatextile.com/health/live')).toBe(false);
		fetch.mockRejectedValueOnce(new Error('offline'));
		expect(await live.health('https://api.sahatextile.com/health/live')).toBe(false);
		vi.unstubAllGlobals();
	});
});

describe('the events the console pushes', () => {
	it('pushes each deploy state once, the backup that stopped one, and certificates near their end', async () => {
		const t = world({
			layouts: [
				{
					state: 'ok',
					readAt: '',
					data: { plan: { plan: { findings: [{ accepted: {} }, { accepted: null }, { accepted: {} }] } } },
				} as never,
			],
		});
		await t.events.tick(MONDAY);
		expect(kept(t).map((e) => [e.id, e.kind])).toEqual([
			['accepted-2026-12-07', 'accepted-warnings'],
			['cert-edge-1-2026-12-17', 'certificate'],
			['cert-origin-1-2026-12-12', 'certificate'],
			['deploy-1-waiting', 'deploy-waiting'],
			['deploy-2-finished', 'deploy-finished'],
			['deploy-3-finished', 'rollback-done'],
			['deploy-4-failed', 'deploy-failed'],
			['deploy-5-failed', 'backup-failed'],
			['deploy-6-failed', 'deploy-failed'],
			['deploy-7-failed', 'deploy-failed'],
			['deploy-8-failed', 'deploy-failed'],
		]);
		const byId = Object.fromEntries(kept(t).map((e) => [e.id, e]));
		expect(byId['deploy-5-failed']).toMatchObject({
			title: 'Production · critical',
			body: 'The backup before a deploy failed, so the deploy stopped.',
			url: '/p/saha-textile/r/shop/deploy',
		});
		expect(byId['deploy-4-failed']?.body).toBe('A rollback failed.');
		expect(byId['deploy-1-waiting']).toMatchObject({
			title: 'Production · info',
			body: 'A deploy is waiting for your approval.',
		});
		expect(byId['deploy-3-finished']?.body).toBe('A rollback is done.');
		expect(byId['deploy-2-finished']?.body).toBe('A deploy finished.');
		// Generic on lock screens; the domain only while names are on (D5, Q4 A).
		expect(byId['cert-edge-1-2026-12-17']).toMatchObject({
			title: 'Certificates · warning',
			body: 'A certificate expires within 14 days.',
			url: '/p/saha-textile/r/shop/cfssl',
		});
		expect(t.sent.find((m) => m.tag === eventTag('cert-edge-1-2026-12-17'))?.body).toBe(
			'A certificate expires within 14 days.',
		);
		expect(
			(
				t.store.db().prepare("SELECT named FROM push_events WHERE id = 'cert-edge-1-2026-12-17'").get() as {
					named: string;
				}
			).named,
		).toBe('A certificate of sahatextile.com expires within 14 days.');
		expect(byId['accepted-2026-12-07']).toMatchObject({
			title: 'Layouts · info',
			body: '2 accepted layout warnings are still open (Production 2).',
			url: '/p/saha-textile/r/shop/layout',
		});
		// All sent at once (10:00 is outside quiet hours), each as its own notification with its level.
		expect(t.sent).toHaveLength(11);
		expect(t.sent.find((m) => m.tag === eventTag('deploy-5-failed'))).toMatchObject({
			level: 'critical',
			actions: ['open'],
		});
		expect(kept(t).every((e) => e.sent === 1)).toBe(true);
		// The next look finds nothing new: no job log is read again, no certificate before 6 hours.
		t.get.mockClear();
		await t.events.tick(MONDAY + EVENTS_MS);
		expect(t.sent).toHaveLength(11);
		expect(t.get.mock.calls.map(([url]) => url).filter((u) => !u.includes('deploy.yml/runs'))).toEqual([]);
		await t.events.tick(MONDAY + CERTS_MS);
		expect(t.get.mock.calls.some(([url]) => url.includes('/certificates?zone_id='))).toBe(true);
	});

	it('holds warnings and info through quiet hours, sends critical at once, and drops what waited too long', async () => {
		const t = world({ runs: [run(1, 'Deploy production · main', 'waiting', null, NIGHT - 60_000)] });
		t.events.note(
			{ id: 'deploy-9-failed', kind: 'deploy-failed', where: 'Production', body: 'A deploy failed.', url: '/' },
			NIGHT,
		);
		expect(
			t.events.note(
				{ id: 'deploy-9-failed', kind: 'deploy-failed', where: 'Production', body: 'again', url: '/' },
				NIGHT,
			),
		).toBe(false);
		await t.events.tick(NIGHT);
		const deploys = () =>
			t.sent
				.map((m) => m.tag)
				.filter((tag) => [eventTag('deploy-9-failed'), eventTag('deploy-1-waiting')].includes(tag));
		expect(deploys()).toEqual([eventTag('deploy-9-failed')]);
		// 07:00 in Kolkata: the waiting deploy goes out.
		await t.events.flush(NIGHT + 7 * HOUR);
		expect(deploys()).toEqual([eventTag('deploy-9-failed'), eventTag('deploy-1-waiting')]);
		// One held past 12 hours is dropped, never sent; rows older than 60 days go.
		t.events.note({ id: 'old', kind: 'deploy-finished', where: 'Production', body: 'b', url: '/' }, NIGHT);
		await t.events.flush(NIGHT + HOLD_MS + 1);
		expect(kept(t).find((e) => e.id === 'old')?.sent).toBe(2);
		await t.events.flush(NIGHT + 61 * DAY);
		expect(kept(t)).toEqual([]);
	});

	it('sends each push once when two rounds start together, and goes on after one that failed', async () => {
		const t = world();
		const note = (id: string) =>
			t.events.note(
				{ id, kind: 'deploy-failed', where: 'Production', body: 'A deploy failed.', url: '/' },
				MONDAY,
			);
		note('deploy-9-failed');
		await Promise.all([t.events.flush(MONDAY), t.events.flush(MONDAY)]);
		expect(t.sent.map((m) => m.tag)).toEqual([eventTag('deploy-9-failed')]);
		note('deploy-10-failed');
		t.push.broadcast.mockRejectedValueOnce(new Error('offline'));
		const [failed, next] = [t.events.flush(MONDAY), t.events.flush(MONDAY)];
		await expect(failed).rejects.toThrow('offline');
		await next;
		expect(t.sent.map((m) => m.tag)).toEqual([eventTag('deploy-9-failed'), eventTag('deploy-10-failed')]);
	});

	it('reads nothing it cannot: no runs, a refused list, a layout not read, nothing accepted', async () => {
		const t = world({
			runsStatus: 404,
			layouts: [{ state: 'ok', readAt: '', data: { plan: { plan: null } } } as never],
		});
		await t.events.tick(MONDAY);
		expect(kept(t).filter((e) => e.id.startsWith('deploy'))).toEqual([]);
		expect(kept(t).some((e) => e.id.startsWith('accepted'))).toBe(false);
		// Before Monday 09:00 the weekly list is not looked at.
		const early = world();
		await early.events.tick(Date.parse('2026-12-07T02:00:00.000Z'));
		expect(early.layouts.view).not.toHaveBeenCalled();
	});

	it('names one open warning, and keeps going when a read fails', async () => {
		const t = world({
			layouts: [{ state: 'ok', readAt: '', data: { plan: { plan: { findings: [{ accepted: {} }] } } } } as never],
		});
		t.get.mockImplementation(async () => {
			throw new Error('offline');
		});
		await t.events.tick(MONDAY);
		expect(kept(t).map((e) => e.body)).toEqual(['1 accepted layout warning is still open (Production 1).']);
		// With names on, the list itself: the server, the warning in the pictures' words and when it was accepted.
		const wording = 'mongo, redis and search on db-1 would sit on a server with no attached volume.';
		const named = world({
			layouts: [
				{
					state: 'ok',
					readAt: '',
					data: {
						plan: {
							layout: { servers: { 'db-1': { parts: ['mongo', 'redis', 'search'] } } },
							plan: {
								findings: [
									{
										check: 'data-volume',
										level: 'warn',
										wording,
										accepted: { date: '2026-12-07', reason: 'Until launch.', by: 'owner' },
									},
								],
							},
						},
					},
				} as never,
			],
		});
		await named.events.tick(MONDAY);
		expect(
			(
				named.store.db().prepare("SELECT named FROM push_events WHERE id = 'accepted-2026-12-07'").get() as {
					named: string;
				}
			).named,
		).toBe(
			'Accepted layout warnings still open: Production · db-1: mongo, redis and search with no attached volume · accepted 7 Dec.',
		);
		const broken = world();
		broken.layouts.view.mockRejectedValue(new Error('helper down'));
		await broken.events.tick(MONDAY);
		expect(kept(broken).some((e) => e.id.startsWith('accepted'))).toBe(false);
	});

	it('runs one look at a time, every minute while the console runs', async () => {
		vi.useFakeTimers();
		const t = world();
		const tick = vi.spyOn(t.events, 'tick').mockResolvedValue();
		t.events.onModuleInit();
		vi.advanceTimersByTime(EVENTS_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		t.events.onModuleDestroy();
		t.events.onModuleDestroy();
		vi.advanceTimersByTime(EVENTS_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
		tick.mockRestore();
		const first = t.events.tick(MONDAY);
		await t.events.tick(MONDAY);
		await first;
		expect(t.sent.length).toBeGreaterThan(0);
		// Read again the moment of the next tick from the clock when none is given.
		await t.events.tick();
		await t.events.flush();
	});
});
