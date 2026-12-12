import { SECURITY_EVENTS_CAP, SPACES_PLAN_BYTES } from '@saha-textile/release-console-contracts';
import { describe, expect, it } from 'vitest';

import { CERT_DAYS, certRings, certTone, dayMonthYear } from './g2-figures';
import {
	auditTimeline,
	bucketRings,
	buildHex,
	costMonths,
	costParts,
	countryHex,
	deliveryRings,
	diskParts,
	eventLine,
	eventsChip,
	gb,
	spacesTotal,
	wholeGb,
} from './g2-more-figures';

import type { SecurityEvent } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T06:05:00.000Z');
const GIB = 1024 ** 3;

describe('G-15 · certificate rings', () => {
	it('rings each edge certificate by its days left of 90, then each server domain that did not answer in red', () => {
		const rings = certRings(
			{
				certificates: [
					{
						zone: 'z',
						hosts: ['sahatextile.com', '*.sahatextile.com'],
						issuer: 'google',
						status: 'active',
						expiresOn: '2027-01-28T06:05:00Z',
					},
					{
						zone: 'z',
						hosts: ['sahatextile.com'],
						issuer: 'lets_encrypt',
						status: 'backup_issued',
						expiresOn: '2026-12-20T06:05:00Z',
					},
					{ zone: 'z', hosts: ['old.sahatextile.com'], issuer: '', status: 'pending', expiresOn: null },
				],
				hosts: [
					{
						host: 'staging.sahatextile.com',
						environment: 'Staging',
						ok: false,
						issuer: '',
						expiresOn: null,
						error: 'getaddrinfo ENOTFOUND staging.sahatextile.com',
					},
					{
						host: 'dev.sahatextile.com',
						environment: 'Dev',
						ok: false,
						issuer: '',
						expiresOn: null,
						error: '',
					},
					{
						host: 'sahatextile.com',
						environment: 'Production',
						ok: true,
						issuer: 'Google Trust Services',
						expiresOn: '2027-01-28T06:05:00Z',
						error: '',
					},
				],
			},
			NOW,
		);
		expect(rings.map((r) => [r.text, r.label, r.tone, r.name, r.sub])).toEqual([
			['52d', 'LEFT', 'g', 'sahatextile.com, *.sahatextile.com', 'google · active · 28 Jan 2027'],
			['13d', 'LEFT', 'a', 'sahatextile.com', 'lets_encrypt · backup · 20 Dec 2026'],
			['—', 'NONE', 'm', 'old.sahatextile.com', '— · pending · no expiry date'],
			['—', 'NONE', 'r', 'staging.sahatextile.com', 'not answering · getaddrinfo ENOTFOUND'],
			['—', 'NONE', 'r', 'dev.sahatextile.com', 'not answering · no answer'],
		]);
		expect(rings[0]?.pct).toBeCloseTo((52 / CERT_DAYS) * 100);
		expect([certTone(3), certTone(29), certTone(30)]).toEqual(['r', 'a', 'g']);
		expect(dayMonthYear('2027-03-03T00:00:00Z')).toBe('3 Mar 2027');
		// A certificate past its date counts no days, not fewer than none.
		const past = certRings(
			{
				certificates: [
					{ zone: 'z', hosts: ['x'], issuer: 'i', status: 's', expiresOn: '2026-12-01T00:00:00Z' },
				],
				hosts: [],
			},
			NOW,
		);
		expect(past[0]).toMatchObject({ text: '0d', tone: 'r', pct: 0 });
	});
});

describe('G-13 · the disk donut', () => {
	it('fills used in its level’s tone and free in faint cyan, and says the size in whole gigabytes', () => {
		expect(diskParts(838.7 * GIB, 926.4 * GIB)).toEqual({
			pct: 91,
			tone: 'a',
			parts: [
				{ label: 'Used', pct: 91, tone: 'a' },
				{ label: 'Free', pct: 9, tone: 'c' },
			],
		});
		expect([diskParts(96, 100).tone, diskParts(10, 100).tone, diskParts(5, 0).pct]).toEqual(['r', 'c', 0]);
		expect(wholeGb(926.4 * GIB)).toBe('926 GB');
	});
});

describe('G-14 · Spaces rings', () => {
	it('puts each bucket’s GB in its ring, filled by its share of 250 GB, and an empty ring where its list was refused', () => {
		const usage = {
			buckets: [
				{ name: 'a', region: 'sgp1', cdn: true, bytes: 3.1 * GIB, objects: 10, partial: false, error: '' },
				{ name: 'b', region: 'sgp1', cdn: false, bytes: 210 * GIB, objects: 9, partial: true, error: '' },
				{ name: 'c', region: 'sgp1', cdn: true, bytes: 245 * GIB, objects: 9, partial: false, error: '' },
				{
					name: 'd',
					region: 'sgp1',
					cdn: true,
					bytes: null,
					objects: null,
					partial: false,
					error: 'Spaces answered 403.',
				},
			],
		};
		expect(bucketRings(usage).map((r) => [r.text, r.tone, r.sub])).toEqual([
			['3.1', 'c', 'sgp1 · CDN on · 3.1 GB of the 250 GB the plan includes'],
			['210.0', 'a', 'sgp1 · CDN off · at least 210.0 GB of the 250 GB the plan includes'],
			['245.0', 'r', 'sgp1 · CDN on · 245.0 GB of the 250 GB the plan includes'],
			['—', 'm', 'sgp1 · CDN on · its size could not be read (Spaces answered 403.)'],
		]);
		expect(bucketRings(usage)[0]?.pct).toBeCloseTo(((3.1 * GIB) / SPACES_PLAN_BYTES) * 100);
		expect(spacesTotal(usage)).toBe('458.1 GB of 250 GB');
		expect(spacesTotal({ buckets: [usage.buckets[3] as (typeof usage.buckets)[number]] })).toBe('— of 250 GB');
		expect(gb(0.44 * GIB)).toBe('0.4');
	});
});

describe('G-17 · the security event stream and its countries', () => {
	const ev = (over: Partial<SecurityEvent>): SecurityEvent => ({
		at: '2026-12-07T00:10:12Z',
		country: 'SG',
		action: 'block',
		ip: '203.0.113.7',
		method: 'GET',
		path: '/wp-login.php',
		source: 'firewallManaged',
		rule: 'WordPress login',
		...over,
	});

	it('words each event as the log screen does: block red, a challenge amber, anything else grey', () => {
		const block = eventLine(ev({}));
		expect(block).toMatchObject({ cls: 'e', lv: 'lv-e', word: 'BLOCK', country: 'SG' });
		expect(block.text).toBe('203.0.113.7 GET /wp-login.php · managed rule: WordPress login');
		expect(block.time).toMatch(/^\d\d:\d\d:\d\d$/);
		expect(eventLine(ev({ action: 'managed_challenge', source: 'bic', rule: '' }))).toMatchObject({
			cls: 'w',
			lv: 'lv-w',
			word: 'CHALL',
			text: '203.0.113.7 GET /wp-login.php · browser check',
		});
		expect(eventLine(ev({ action: 'log', source: 'newsource', country: '' }))).toMatchObject({
			cls: '',
			lv: 'lv-i',
			word: 'LOG',
			country: '··',
			text: '203.0.113.7 GET /wp-login.php · newsource: WordPress login',
		});
		expect(eventLine(ev({ action: 'drop' })).word).toBe('BLOCK');
	});

	it('draws the six countries with most events, the busiest red, each saying how many', () => {
		const list = [
			...Array.from({ length: 10 }, () => ev({ country: 'US' })),
			...Array.from({ length: 5 }, () => ev({ country: 'NL' })),
			ev({ country: 'DE' }),
			ev({ country: '' }),
			ev({ country: 'IN' }),
			ev({ country: 'RU' }),
			ev({ country: 'SG' }),
		];
		const [g] = countryHex(list);
		expect(g?.name).toBe('countries');
		expect(g?.cells.map((c) => [c.label, c.value])).toEqual([
			['US', 95],
			['NL', 48],
			['··', 20],
			['DE', 20],
			['IN', 20],
			['RU', 20],
		]);
		expect(g?.cells[0]?.title).toBe('US · 10 blocks in the last 24 hours');
		expect(countryHex([ev({ country: 'US' })])[0]?.cells[0]?.title).toBe('US · 1 block in the last 24 hours');
		expect(countryHex([])[0]?.cells).toEqual([]);
	});
});

describe('G-19 · delivery rings and the build honeycomb', () => {
	const ch = (channel: string, total: number, sent: number, delivered: number, failed: number) => ({
		channel,
		total,
		sent,
		delivered,
		failed,
		suppressed: 0,
		queued: 0,
	});

	it('rings each channel that sent anything by the share that went out, toned by its failures', () => {
		const view = {
			at: '',
			since: '',
			recent: [],
			channels: [
				ch('sms', 1248, 1000, 212, 36),
				ch('email', 100, 90, 0, 10),
				ch('whatsapp', 10, 5, 0, 5),
				ch('push', 0, 0, 0, 0),
			],
		};
		expect(deliveryRings(view, 7).map((r) => [r.name, Math.round(r.pct), r.tone, r.sub])).toEqual([
			['SMS · MSG91', 97, 'g', '1,212 sent · 36 failed'],
			['Email · MSG91', 90, 'a', '90 sent · 10 failed'],
			['WhatsApp · MSG91', 50, 'r', '5 sent · 5 failed'],
		]);
		expect(deliveryRings({ ...view, channels: [ch('fax', 2, 2, 0, 0)] }, 7)[0]?.name).toBe('fax · MSG91');
		expect(deliveryRings({ ...view, channels: [] }, 7).map((r) => [r.name, r.text, r.sub])).toEqual([
			['SMS · MSG91', '—', 'nothing sent in 7 days'],
			['Email · MSG91', '—', 'nothing sent in 7 days'],
		]);
	});

	it('draws every build still calling in, newest coldest and oldest hottest', () => {
		const b = (build: string, firstAt: string) => ({
			build,
			requests: 3,
			installed: 0,
			lastHour: 1,
			firstAt,
			lastAt: firstAt,
		});
		const [g] = buildHex({
			source: 'edge',
			since: '',
			apps: [
				{
					service: 'storefront',
					builds: [b('c71d03aa', '2026-12-07T01:00:00Z'), b('a9e1f0bb', '2026-12-01T01:00:00Z')],
				},
				{ service: 'admin', builds: [b('4b1c9e00', '2026-12-05T01:00:00Z')] },
				{ service: 'other', builds: [] },
			],
		});
		expect(g?.cells.map((c) => [c.label, c.value, c.title])).toEqual([
			['c71d03', 20, 'Shop c71d03aa · 3 calls in 24 hours'],
			['4b1c9e', 54, 'Admin 4b1c9e00 · 3 calls in 24 hours'],
			['a9e1f0', 88, 'Shop a9e1f0bb · 3 calls in 24 hours'],
		]);
		const [one] = buildHex({
			source: 'edge',
			since: '',
			apps: [{ service: 'api', builds: [b('abcdef12', '2026-12-07T01:00:00Z')] }],
		});
		expect(one?.cells.map((c) => [c.value, c.title])).toEqual([[20, 'api abcdef12 · 3 calls in 24 hours']]);
	});
});

describe('G-20 · the audit timeline', () => {
	it('keeps the latest actions in the order they happened, under their day, a failed one red', () => {
		const e = (at: string, action: string) => ({ at, projectId: null, action, detail: 'd' });
		const days = auditTimeline(
			[
				e('2026-12-02T10:38:00Z', 'key-checked'),
				e('2026-12-01T10:00:00Z', 'project-added'),
				e('2026-12-02T10:39:00Z', 'pin-change-failed'),
			],
			2,
		);
		expect(days.map((d) => [d.day, d.rows.map((r) => [r.tone, r.text])])).toEqual([
			[
				new Date('2026-12-02T10:38:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }),
				[
					['', 'key-checked · d'],
					['r', 'pin-change-failed · d'],
				],
			],
		]);
		expect(days[0]?.rows[0]?.time).toMatch(/^\d\d:\d\d$/);
		expect(auditTimeline([e('2026-12-01T10:00:00Z', 'a'), e('2026-12-03T10:00:00Z', 'b')])).toHaveLength(2);
		expect(auditTimeline([])).toEqual([]);
	});
});

describe('G-24 · the cost donut and month bars', () => {
	it('splits this month by service, largest first, and bars the last three months and this one', () => {
		const view = {
			month: { period: '2026-12', amount: 36 },
			parts: [
				{ name: 'Droplets', amount: 24 },
				{ name: 'Volumes', amount: 7 },
				{ name: 'Spaces', amount: 5 },
				{ name: 'Snapshots', amount: 0.5 },
				{ name: 'Backups', amount: 0.5 },
				{ name: 'Load balancers', amount: 0.1 },
			],
			months: [
				{ period: '2026-08', amount: 1 },
				{ period: '2026-09', amount: 0 },
				{ period: '2026-10', amount: 0 },
				{ period: '2026-11', amount: 5.04 },
			],
		};
		const d = costParts(view);
		expect(d.centre).toBe('$36');
		expect(d.parts.map((p) => [p.label, Math.round(p.pct), p.tone])).toEqual([
			['Droplets', 67, 'c'],
			['Volumes', 19, 'v'],
			['Spaces', 14, 'p'],
			['Snapshots', 1, 'g'],
			['Backups', 1, 'a'],
			['Load balancers', 0, 'c'],
		]);
		expect(costMonths(view)).toEqual({
			bins: [0, 0, 5.04, 36].map((lines) => ({ lines, errors: 0 })),
			words: ['Sep · $0', 'Oct · $0', 'Nov · $5', 'Dec · $36'],
		});
		const none = { month: null, parts: [], months: [] };
		expect(costParts(none)).toEqual({ centre: '—', parts: [] });
		expect(costMonths(none)).toEqual({ bins: [], words: [] });
		expect(costParts({ ...view, month: { period: '2026-12', amount: 0 } }).parts).toEqual([]);
	});
});

describe('the pictures’ months', () => {
	it('writes "Sep", never "Sept", and keeps a period it cannot read', () => {
		expect(
			costMonths({ month: { period: '2026-09', amount: 1 }, parts: [], months: [{ period: 'odd', amount: 0 }] })
				.words,
		).toEqual(['odd · $0', 'Sep · $1']);
	});
});

describe('a certificate without its issuer', () => {
	it('says "—" for the issuer it does not know', () => {
		const [r] = certRings(
			{
				certificates: [
					{ zone: 'z', hosts: ['x'], issuer: '', status: 'active', expiresOn: '2027-01-28T06:05:00Z' },
				],
				hosts: [],
			},
			NOW,
		);
		expect(r?.sub).toBe('— · active · 28 Jan 2027');
	});
});

describe('review R7 L7: blocks by country, and a capped event list', () => {
	const ev = (country: string, action: string): SecurityEvent => ({
		at: '2026-12-07T00:10:12Z',
		country,
		action,
		ip: '203.0.113.7',
		method: 'GET',
		path: '/',
		source: 'firewallManaged',
		rule: '',
	});

	it('counts only the events Cloudflare blocked, not those it logged, skipped, allowed or challenged', () => {
		const [g] = countryHex([
			ev('US', 'block'),
			ev('US', 'log'),
			ev('NL', 'managed_challenge'),
			ev('DE', 'skip'),
			ev('SG', 'connection_close'),
			ev('SG', 'allow'),
		]);
		expect(g?.cells.map((c) => [c.label, c.title])).toEqual([
			['SG', 'SG · 1 block in the last 24 hours'],
			['US', 'US · 1 block in the last 24 hours'],
		]);
	});

	it('says "at least 1,000" when Cloudflare’s list stopped at the console’s cap', () => {
		expect(eventsChip(SECURITY_EVENTS_CAP)).toBe('at least 1,000 in 24 h');
		expect(eventsChip(999)).toBe('999 in 24 h');
	});
});
