import { describe, expect, it } from 'vitest';

import { productTableSchema } from './products.js';
import {
	ALERTS_CHECK,
	CHECKS_KEPT,
	CONTAINERS_CHECK,
	LOCAL_STACK_CHECK,
	backupsViewAnswerSchema,
	checksViewSchema,
	databaseRingsAnswerSchema,
	environmentCheckId,
	ghcrImagesAnswerSchema,
	healthCheckId,
	jobLogFiguresAnswerSchema,
	opsSwitchesAnswerSchema,
	outdatedAnswerSchema,
	overviewAnswerSchema,
	releaseFlagsAnswerSchema,
	uptimeCheckId,
} from './screen-families.js';

const at = '2026-12-07T04:00:00.000Z';
const ok = (data: unknown) => ({ state: 'ok', readAt: at, data });

describe('the remaining screen families (round of 7 Dec, part G)', () => {
	it('names each check the console keeps, and keeps 60 results of each', () => {
		expect(uptimeCheckId('https://sahatextile.com/')).toBe('uptime:https://sahatextile.com/');
		expect(environmentCheckId('staging')).toBe('env:staging');
		expect(healthCheckId('docker')).toBe('health:docker');
		expect([LOCAL_STACK_CHECK, CONTAINERS_CHECK, ALERTS_CHECK]).toEqual([
			'uptime:local',
			'containers:local',
			'alerts',
		]);
		expect(CHECKS_KEPT).toBe(60);
		const beats = Array.from({ length: 61 }, () => 'ok');
		expect(checksViewSchema.safeParse({ checks: [{ id: 'alerts', beats, lastAt: null }] }).success).toBe(false);
		expect(
			checksViewSchema.parse({ checks: [{ id: 'alerts', beats: ['ok', 'none'], lastAt: at }] }).checks,
		).toHaveLength(1);
	});

	it('reads the overview, with figures nothing measured as null', () => {
		const a = overviewAnswerSchema.parse(
			ok({
				readAt: at,
				orb: { up: 7, total: 7, warnings: 0, unread: false, note: null },
				requests: { perSecond: null, p95: null, errorShare: null },
				containers: { up: 7, total: 7, where: 'this Mac', beats: ['ok'] },
				alerts: { open: 6, line: 'mac-test’s agent is silent', tone: 'a', beats: [] },
				mac: { ram: 73, cpu: 58, disk: 91 },
				environments: [
					{
						name: 'local',
						label: 'Local',
						state: 'live',
						who: 'this Mac',
						ram: 73,
						cpu: 58,
						disk: 91,
						domain: null,
						silentSince: null,
						shop: 'ok',
						beats: [],
					},
				],
			}),
		);
		expect(a.state).toBe('ok');
	});

	it('reads a job log, outdated packages, images, release flags, the database, backups and switches', () => {
		expect(
			jobLogFiguresAnswerSchema.parse(
				ok({ run: 74, conclusion: 'failure', lines: 3, bins: [{ t: 0, lines: 3, errors: 1 }], errors: [] }),
			).state,
		).toBe('ok');
		expect(
			outdatedAnswerSchema.parse(
				ok({
					readAt: at,
					ref: 'main',
					packages: [{ name: 'h3', current: '1.0.0', latest: '2.0.0', behind: 'major' }],
				}),
			).state,
		).toBe('ok');
		expect(
			ghcrImagesAnswerSchema.parse(
				ok({ images: [{ name: 'api', tag: null, digest: 'sha256:1', bytes: null, updatedAt: at, url: 'u' }] }),
			).state,
		).toBe('ok');
		expect(
			releaseFlagsAnswerSchema.parse(
				ok({ environment: 'staging', flags: [{ name: 'n', at, commit: 'c', changes: '' }] }),
			).state,
		).toBe('ok');
		expect(
			databaseRingsAnswerSchema.parse(
				ok({
					environment: 'local',
					where: 'this Mac',
					version: '9.0.4',
					open: 37,
					free: 204_369,
					cacheHit: 98,
					members: [{ name: 'a', state: 'PRIMARY', healthy: true }],
					upSeconds: 3600,
				}),
			).state,
		).toBe('ok');
		expect(
			backupsViewAnswerSchema.parse(
				ok({
					environment: 'staging',
					servers: [{ server: 'db-1', events: [{ at, ok: false, reason: 'disk' }] }],
				}),
			).state,
		).toBe('ok');
		expect(
			opsSwitchesAnswerSchema.parse(
				ok({ at, switches: [{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: null }] }),
			).state,
		).toBe('ok');
	});

	it('lets a product table carry beats under one column', () => {
		const t = productTableSchema.parse({
			title: 'Checked now',
			columns: [{ key: 'url', label: 'Address' }],
			rows: [{ id: 'a', name: 'a', cells: { url: 'a' }, beats: ['ok', 'failed'] }],
			empty: '',
			beatsUnder: 'url',
		});
		expect(t.rows[0]?.beats).toEqual(['ok', 'failed']);
		expect(t.beatsUnder).toBe('url');
	});
});
