import { type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ApmFlags, injectReleaseFlags } from './apm-flags';
import { DataFamily } from './data-family';
import { DatabaseFamily, RINGS_EVERY_MS } from './database-family';
import { DepsFamily } from './deps-family';
import { HealthBeats } from './health-beats';
import { ImagesFamily } from './images-family';
import { JobLogFamily } from './job-log-family';
import { Orb, OverviewFamily, OverviewOrb } from './overview-family';
import { ProductFigures } from './product-figures';
import { SwitchesFamily } from './switches-family';
import { TrafficFamily } from './traffic-family';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { PageAction } from '../../kit/page-action';
import { Viewport } from '../../kit/viewport';

import type { Overview } from '@saha-textile/release-console-contracts';

const AT = '2026-12-07T05:00:00.000Z';
const ok = (data: unknown) => ({ state: 'ok', readAt: AT, data });
const failed = (message: string) => ({ state: 'error', message });
const REPO = {
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, domains: [] },
		{ name: 'staging', label: 'Staging', cloudId: 'do', domains: ['staging.sahatextile.com'] },
	],
};
const none = (n: number) => Array.from({ length: n }, () => 'none' as const);

interface Setup {
	api: Record<string, unknown>;
	env?: string;
	phone?: boolean;
	repo?: unknown;
	ids?: [string | null, string | null];
	pick?: { label: string; value: string | null } | null;
	inputs?: Record<string, unknown>;
}

function render<T>(component: Type<T>, s: Setup) {
	TestBed.resetTestingModule();
	const environment = signal(s.env ?? 'local');
	const phone = signal(!!s.phone);
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: s.api },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (s.ids ?? ['p1', 'r1'])[0],
					repoId: () => (s.ids ?? ['p1', 'r1'])[1],
					repo: () => ('repo' in s ? s.repo : REPO),
				},
			},
			{ provide: ConsoleState, useValue: { environment } },
			{ provide: Viewport, useValue: { phone, tablet: signal(false) } },
			{ provide: PageAction, useValue: { pick: signal(s.pick ?? null), actions: signal([]), note: signal('') } },
		],
	});
	const fixture = TestBed.createComponent(component);
	for (const [k, v] of Object.entries(s.inputs ?? {})) fixture.componentRef.setInput(k, v);
	const el = fixture.nativeElement as HTMLElement;
	const settle = async (check: () => void) => {
		await vi.waitFor(() => {
			fixture.detectChanges();
			check();
		});
	};
	return { fixture, el, settle, environment, phone };
}
const text = (e: Element | null | undefined) => e?.textContent?.replace(/\s+/g, ' ').trim();
const all = (el: HTMLElement, sel: string) => [...el.querySelectorAll(sel)].map((e) => text(e));
const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const OVERVIEW: Overview = {
	readAt: AT,
	orb: { up: 7, total: 7, warnings: 0, unread: false, note: null },
	requests: { perSecond: null, p95: null, errorShare: null },
	containers: { up: 7, total: 7, where: 'this Mac', beats: none(60) },
	alerts: { open: 6, line: 'mac-test’s agent is silent', tone: 'a', beats: none(60) },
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
			beats: none(60),
		},
		{
			name: 'production',
			label: 'Production',
			state: 'none',
			who: 'no server yet',
			ram: null,
			cpu: null,
			disk: null,
			domain: 'sahatextile.com',
			silentSince: null,
			shop: null,
			beats: none(60),
		},
	],
};

describe('Overview (G-01, G-P1)', () => {
	it('draws the orb, the five figures and a card per environment on the desktop', async () => {
		const familyRead = vi.fn(async () => ok(OVERVIEW));
		const { el, settle } = render(OverviewFamily, { api: { familyRead } });
		await settle(() => expect(el.querySelectorAll('.xk')).toHaveLength(5));
		expect(familyRead).toHaveBeenCalledWith('p1', 'r1', 'overview', expect.anything());
		expect(el.querySelector('.xp svg')?.getAttribute('width')).toBe('170');
		expect(all(el, '.xk .l')).toEqual(['Requests / s', 'p95 response', 'Errors', 'Containers', 'Open alerts']);
		expect(el.querySelectorAll('.xrow.c5 rc-k-beats')).toHaveLength(2);
		expect(all(el, '.xh')).toEqual(['Local LIVE', 'Production NO SERVER']);
		expect(all(el, '.xcard .nm')).toEqual(['this Mac', 'no server yet']);
		expect(el.querySelectorAll('.xcard .xdot')).toHaveLength(1);
		expect(text(el.querySelector('.xcard .sub'))).toBe('RAM 73% · CPU 58% · disk 91% · Shop API ok');
		// Review R7 M1: a card with no server has the kit's empty ring, never a 0.
		expect([...el.querySelectorAll('.xcard rc-k-ring')].map((r) => r.getAttribute('aria-label'))).toEqual([
			'RAM 73%',
			'— RAM',
		]);
	});

	it('draws nothing while the read fails, and on the phone the orb card with its line', async () => {
		const failing = render(OverviewFamily, { api: { familyRead: vi.fn(async () => failed('down')) } });
		await failing.settle(() => expect(failing.fixture.componentInstance).toBeTruthy());
		await sleep();
		failing.fixture.detectChanges();
		expect(failing.el.querySelector('.xmain')).toBeNull();
		const phone = render(OverviewOrb, { api: { familyRead: vi.fn(async () => ok(OVERVIEW)) } });
		await phone.settle(() => expect(phone.el.querySelector('.pcard')).toBeTruthy());
		expect(text(phone.el.querySelector('.pcard .xm'))).toBe('this Mac · RAM 73% · CPU 58% · 6 open alerts');
		const quiet = render(OverviewOrb, { api: { familyRead: vi.fn(async () => failed('down')) } });
		await sleep();
		quiet.fixture.detectChanges();
		expect(quiet.el.querySelector('.pcard')).toBeNull();
		const idle = render(OverviewOrb, { api: { familyRead: vi.fn() }, ids: [null, null] });
		idle.fixture.detectChanges();
		expect(idle.el.querySelector('.pcard')).toBeNull();
	});

	it('makes the orb again only when its counts change', () => {
		TestBed.resetTestingModule();
		const orb = TestBed.runInInjectionContext(() => new Orb());
		const first = orb.of(OVERVIEW);
		expect(orb.of(OVERVIEW)).toBe(first);
		expect(orb.of({ ...OVERVIEW, orb: { ...OVERVIEW.orb, up: 6 } })).not.toBe(first);
	});
});

describe('Job logs (G-02)', () => {
	const LOG = {
		run: 74,
		conclusion: 'failure',
		lines: 3,
		bins: [{ t: Date.parse('2026-12-05T19:59:00Z'), lines: 3, errors: 1 }],
		errors: [{ step: 'Tests and coverage', at: '2026-12-05T19:59:17.000Z', text: 'FAIL adapters-db-mongo' }],
	};
	it('reads the job the title’s pick names: the minutes, the chips and the error lines', async () => {
		const familyRead = vi.fn(async () => ok(LOG));
		const { el, settle } = render(JobLogFamily, { api: { familyRead }, pick: { label: 'Job', value: '123' } });
		await settle(() => expect(el.querySelector('.xlog')).toBeTruthy());
		expect(familyRead).toHaveBeenCalledWith('p1', 'r1', 'job-log', expect.anything(), '?job=123');
		// India time (review R7 L9): 19:59 UTC is 01:29 the next morning.
		expect(all(el, '.chipg')).toEqual(['#74 · failed', '3 lines · 01:29–01:29']);
		expect(text(el.querySelector('.xlog .e'))).toBe('Tests and coverage ERR 01:29:17 FAIL adapters-db-mongo');
		expect(el.querySelector('rc-k-loghist')).toBeTruthy();
	});

	it('leaves the error lines out of a clean log, says why a log is missing, and waits for a job', async () => {
		const clean = render(JobLogFamily, {
			api: { familyRead: vi.fn(async () => ok({ ...LOG, conclusion: 'success', errors: [] })) },
			pick: { label: 'Job', value: '1' },
		});
		await clean.settle(() => expect(clean.el.querySelector('rc-k-loghist')).toBeTruthy());
		expect(clean.el.querySelector('.xlog')).toBeNull();
		const gone = render(JobLogFamily, {
			api: { familyRead: vi.fn(async () => failed('GitHub answered 404 for /repos/o/r/actions/jobs/1/logs.')) },
			pick: { label: 'Job', value: '1' },
		});
		await gone.settle(() => expect(text(gone.el.querySelector('.xm'))).toContain('GitHub answered 404'));
		const familyRead = vi.fn();
		render(JobLogFamily, { api: { familyRead }, pick: { label: 'Droplet', value: '1' } }).fixture.detectChanges();
		render(JobLogFamily, { api: { familyRead } }).fixture.detectChanges();
		await sleep();
		expect(familyRead).not.toHaveBeenCalled();
	});
});

describe('Images (G-04)', () => {
	const IMAGES = {
		images: [
			{ name: 'api', tag: 'c71d03aa', digest: 'sha256:91f2ab', bytes: 412_000_000, updatedAt: AT, url: 'u' },
			{
				name: 'storefront',
				tag: 'c71d03aa',
				digest: 'sha256:5be0ab',
				bytes: 298_000_000,
				updatedAt: AT,
				url: 'u',
			},
		],
	};
	it('draws each image as a card, three to a row on a desktop and one per row on the phone', async () => {
		const desk = render(ImagesFamily, { api: { familyRead: vi.fn(async () => ok(IMAGES)) } });
		await desk.settle(() => expect(desk.el.querySelectorAll('.xcard')).toHaveLength(2));
		expect(desk.el.querySelector('.g3')).toBeTruthy();
		expect(text(desk.el.querySelector('.chipg'))).toBe('2 images');
		expect(all(desk.el, '.xcard .sub')[1]).toBe('412 MB · the ring compares it with the largest image');
		// Review R7 M1: the ring holds the image's own size.
		expect(desk.el.querySelector('rc-k-ring')?.getAttribute('aria-label')).toBe('412 MB');
		const phone = render(ImagesFamily, {
			api: { familyRead: vi.fn(async () => ok({ images: IMAGES.images.slice(0, 1) })) },
			phone: true,
		});
		await phone.settle(() => expect(phone.el.querySelectorAll('.xcard')).toHaveLength(1));
		expect(phone.el.querySelector('.g3')).toBeNull();
		expect(text(phone.el.querySelector('.chipg'))).toBe('1 image');
	});

	it('says there are none yet, or why GitHub would not list them', async () => {
		const empty = render(ImagesFamily, { api: { familyRead: vi.fn(async () => ok({ images: [] })) } });
		await empty.settle(() =>
			expect(text(empty.el.querySelector('.xm'))).toBe('No images on GHCR for this repository yet.'),
		);
		const refused = render(ImagesFamily, {
			api: { familyRead: vi.fn(async () => failed('Packages needs read:packages.')) },
		});
		await refused.settle(() => expect(text(refused.el.querySelector('.xm'))).toBe('Packages needs read:packages.'));
		expect(refused.el.querySelector('.chipg')).toBeNull();
	});
});

describe('Database (G-08)', () => {
	const RINGS = {
		environment: 'local',
		where: 'this Mac',
		version: '9.0.4',
		open: 37,
		free: 204_369,
		cacheHit: 98,
		members: [{ name: '127.0.0.1:27017', state: 'PRIMARY', healthy: true }],
		upSeconds: 313_200,
	};
	it('rings the connections, the cache and the replica set, chipped PRIMARY', async () => {
		const familyRead = vi.fn(async () => ok(RINGS));
		const { el, settle } = render(DatabaseFamily, { api: { familyRead }, inputs: { environment: 'local' } });
		await settle(() => expect(el.querySelectorAll('.xcard')).toHaveLength(3));
		expect(familyRead).toHaveBeenCalledWith('p1', 'r1', 'database', expect.anything(), '?env=local');
		expect(el.querySelector('.chipg')?.classList.contains('g')).toBe(true);
		expect(all(el, '.xcard .nm')).toEqual(['37 open', 'cache hit 98%', '1 of 1 healthy']);
	});

	it('chips another member’s state in amber, none for a server’s report, and says why it failed', async () => {
		const second = render(DatabaseFamily, {
			api: {
				familyRead: vi.fn(async () =>
					ok({ ...RINGS, members: [{ name: 'a', state: 'SECONDARY', healthy: true }] }),
				),
			},
			inputs: { environment: 'local' },
		});
		await second.settle(() => expect(text(second.el.querySelector('.chipg'))).toBe('SECONDARY'));
		expect(second.el.querySelector('.chipg')?.classList.contains('a')).toBe(true);
		const server = render(DatabaseFamily, {
			api: { familyRead: vi.fn(async () => ok({ ...RINGS, members: null, cacheHit: null })) },
			inputs: { environment: 'staging' },
		});
		await server.settle(() => expect(server.el.querySelectorAll('.xcard')).toHaveLength(3));
		expect(server.el.querySelector('.chipg')).toBeNull();
		const down = render(DatabaseFamily, {
			api: { familyRead: vi.fn(async () => failed('The local MongoDB container is not running.')) },
			inputs: { environment: 'local' },
		});
		await down.settle(() =>
			expect(text(down.el.querySelector('.xm'))).toBe('The local MongoDB container is not running.'),
		);
	});
});

describe('Logs and traffic (G-09)', () => {
	const DOCKER = {
		reachable: true,
		version: '29.10.1',
		containers: [
			{ name: 'saha-textile-mongo', state: 'running' },
			{ name: 'saha-textile-old', state: 'exited' },
		],
		stats: [
			{ name: 'saha-textile-mongo', netRxBytes: 7.5e9, netTxBytes: 23e9 },
			{ name: 'saha-textile-old', netRxBytes: 1, netTxBytes: 1 },
		],
	};
	it('maps this Mac’s running containers with Docker’s version, on the desktop and the phone', async () => {
		const desk = render(TrafficFamily, { api: { docker: vi.fn(async () => DOCKER) } });
		await desk.settle(() => expect(desk.el.querySelector('svg rect')).toBeTruthy());
		expect(text(desk.el.querySelector('.ch'))).toContain('Live map · this Mac’s containers');
		expect(desk.el.querySelectorAll('svg rect')).toHaveLength(1);
		expect(desk.el.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 900 390');
		expect(all(desk.el, 'svg text')).toEqual([
			'this',
			'Mac',
			'Docker 29.10.1',
			'saha-textile-mongo',
			'in 7.0 GB · out 21.4 GB',
		]);
		expect(text(desk.el.querySelector('.xm'))).toContain('read by Docker on this Mac');
		const phone = render(TrafficFamily, {
			api: { docker: vi.fn(async () => ({ ...DOCKER, version: null })) },
			phone: true,
		});
		await phone.settle(() => expect(phone.el.querySelector('svg rect')).toBeTruthy());
		expect(phone.el.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 380 220');
		expect(all(phone.el, 'svg text')).toEqual(['this', 'Mac', 'mongo', 'in 7.0 GB · out 21.4 GB']);
	});

	it('says Docker is not running, and nothing while it reads', async () => {
		const off = render(TrafficFamily, { api: { docker: vi.fn(async () => ({ ...DOCKER, reachable: false })) } });
		await off.settle(() => expect(text(off.el.querySelector('.xm'))).toBe('Docker is not running on this Mac.'));
		const reading = render(TrafficFamily, { api: { docker: vi.fn(() => new Promise(() => undefined)) } });
		reading.fixture.detectChanges();
		expect(reading.el.querySelector('rc-k-panel')).toBeNull();
	});

	it('maps each server of a server environment from its agent’s frame', async () => {
		const frame = { containers: [{ name: 'saha-textile-api', netRx: 2e6, netTx: 3e6 }] };
		const agents = vi.fn(async () => ({
			everyMs: 2000,
			agents: [
				{ server: 'saha-textile-web-1', frame },
				{ server: 'db-1', frame: null },
			],
		}));
		const { el, settle } = render(TrafficFamily, { api: { agents, docker: vi.fn() }, env: 'staging' });
		await settle(() => expect(el.querySelector('svg rect')).toBeTruthy());
		expect(agents).toHaveBeenCalledWith('staging');
		expect(text(el.querySelector('.ch'))).toContain('Live map · saha-textile-web-1’s containers');
		expect(all(el, 'svg text')[0]).toBe('web-1');
		expect(text(el.querySelector('.xm'))).toContain('read by its agent on saha-textile-web-1');
		const quiet = render(TrafficFamily, {
			api: { agents: vi.fn(async () => ({ everyMs: 2000, agents: [] })) },
			env: 'staging',
		});
		await quiet.settle(() =>
			expect(text(quiet.el.querySelector('.xm'))).toContain('No server of this environment'),
		);
		const reading = render(TrafficFamily, {
			api: { agents: vi.fn(() => new Promise(() => undefined)) },
			env: 'staging',
			repo: undefined,
		});
		reading.fixture.detectChanges();
		expect(reading.el.querySelector('rc-k-panel')).toBeNull();
	});
});

describe('Switches (G-11)', () => {
	it('draws a switch chip per kind, glowing while on, and says why it could not read', async () => {
		const familyRead = vi.fn(async () =>
			ok({
				at: AT,
				switches: [
					{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: null },
					{ channel: 'email', category: 'marketing', enabled: false, updatedAt: null },
				],
			}),
		);
		const { el, settle } = render(SwitchesFamily, { api: { familyRead }, env: 'staging' });
		await settle(() => expect(el.querySelectorAll('[role=switch]')).toHaveLength(2));
		expect(familyRead).toHaveBeenCalledWith('p1', 'r1', 'switches', expect.anything(), '?env=staging');
		const chips = [...el.querySelectorAll<HTMLElement>('[role=switch]')];
		expect(
			chips.map((c) => [text(c), c.getAttribute('aria-checked'), c.classList.contains('c'), !!c.style.boxShadow]),
		).toEqual([
			['on', 'true', true, true],
			['off', 'false', false, false],
		]);
		expect(text(el.querySelector('.ch .chipg'))).toMatch(/^read \d\d:\d\d$/);
		const down = render(SwitchesFamily, {
			api: { familyRead: vi.fn(async () => failed('The stack’s API is not answering.')) },
		});
		await down.settle(() => expect(text(down.el.querySelector('.xm'))).toBe('The stack’s API is not answering.'));
	});
});

describe('the product screens’ cards (G-02, G-04, G-08, G-09, G-11)', () => {
	it('puts each card on its screen and tab only', async () => {
		const api = {
			familyRead: vi.fn(async () => failed('x')),
			docker: vi.fn(async () => ({ reachable: false, version: null, containers: [], stats: [] })),
		};
		const tags = (screen: string, tab: string, repo: unknown = REPO) => {
			const r = render(ProductFigures, {
				api,
				inputs: { screen, tab },
				repo,
				pick: { label: 'Job', value: '1' },
			});
			r.fixture.detectChanges();
			return [...r.el.children].map((c) => c.tagName.toLowerCase());
		};
		expect(tags('logs', 'finished')).toEqual(['rc-job-log-family']);
		expect(tags('logs', 'running')).toEqual([]);
		expect(tags('images', 'list')).toEqual(['rc-images-family']);
		expect(tags('database', 'normal')).toEqual(['rc-database-family']);
		expect(tags('network', 'normal')).toEqual(['rc-traffic-family']);
		expect(tags('flags', 'list')).toEqual(['rc-switches-family']);
		tags('database', 'normal', { environments: [] });
		await sleep();
		expect(api.familyRead).toHaveBeenCalledWith('p1', 'r1', 'database', expect.anything(), '?env=local');
		tags('database', 'normal', undefined);
	});
});

describe('Dependencies (G-03)', () => {
	const OUTDATED = {
		readAt: AT,
		ref: 'feat/combined-after-pr6',
		packages: [
			{ name: '@analogjs/platform', current: '2.9.5', latest: '3.0.1', behind: 'major' },
			{ name: 'eslint', current: '9.0.0', latest: '9.1.0', behind: 'minor' },
		],
	};
	it('draws the honeycomb by distance with its counts, and reads afresh on Check again', async () => {
		const familyRead = vi.fn(async () => ok(OUTDATED));
		const { el, settle, fixture } = render(DepsFamily, { api: { familyRead } });
		await settle(() => expect(el.querySelectorAll('.xhexg')).toHaveLength(2));
		expect(all(el, '.ch .chipg')).toEqual(['1 major', '1 minor', '0 patch']);
		expect(text(el.querySelector('.legend'))).toContain('feat/combined-after-pr6 against the npm registry');
		expect(familyRead).toHaveBeenLastCalledWith('p1', 'r1', 'outdated', expect.anything(), '');
		fixture.componentInstance.again();
		await settle(() =>
			expect(familyRead).toHaveBeenLastCalledWith('p1', 'r1', 'outdated', expect.anything(), '?fresh=1'),
		);
	});

	it('says every package is on its latest, or why the lockfile could not be read', async () => {
		const latest = render(DepsFamily, {
			api: { familyRead: vi.fn(async () => ok({ ...OUTDATED, packages: [] })) },
		});
		await latest.settle(() =>
			expect(text(latest.el.querySelector('.xm'))).toBe('Every package is on its latest version.'),
		);
		const refused = render(DepsFamily, { api: { familyRead: vi.fn(async () => failed('GitHub answered 404.')) } });
		await refused.settle(() => expect(text(refused.el.querySelector('.xm'))).toBe('GitHub answered 404.'));
	});
});

describe('APM’s flags (G-05)', () => {
	const now = Date.parse(AT);
	const series = Array.from(
		{ length: 120 },
		(_, i) => [now - (119 - i) * 60_000, i % 7 ? 180 : null, 0, 12] as const,
	);
	const FLAGS = {
		environment: 'local',
		flags: [
			{
				name: 'local-20261207-0430',
				at: new Date(now - 30 * 60_000).toISOString(),
				commit: '',
				changes: 'a local pipeline passed',
			},
		],
	};
	it('charts this computer’s last day with its releases’ violet flags', async () => {
		const familyRead = vi.fn(async () => ok(FLAGS));
		const requests = vi.fn(async () => ({ series }));
		const { el, settle } = render(ApmFlags, { api: { familyRead, requests } });
		await settle(() => expect(el.querySelectorAll('rc-k-area')).toHaveLength(2));
		expect(requests).toHaveBeenCalledWith(1440);
		expect(all(el, '.ch')[0]).toContain('p95 response · Local');
		expect(all(el, '.ch .chipg')).toEqual(['1 release', '1 release']);
		expect(text(el.querySelector('.xm'))).toBe(
			'ms · the last 24 hours · a violet flag marks a release; hover it for its changes',
		);
		await settle(() =>
			expect(el.querySelector('rc-k-area title')?.textContent).toBe(
				'local-20261207-0430 · a local pipeline passed',
			),
		);
	});

	it('reads a server environment from its agents, and draws nothing without figures or an environment', async () => {
		const agentRequests = vi.fn(async () => ({ series }));
		const server = render(ApmFlags, {
			api: {
				familyRead: vi.fn(async () => ok({ environment: 'staging', flags: [FLAGS.flags[0], FLAGS.flags[0]] })),
				agentRequests,
			},
			env: 'staging',
		});
		await server.settle(() => expect(all(server.el, '.ch .chipg')).toEqual(['2 releases', '2 releases']));
		expect(agentRequests).toHaveBeenCalledWith('staging', 1440);
		const quiet = render(ApmFlags, {
			api: { familyRead: vi.fn(async () => failed('x')), requests: vi.fn(async () => ({ series: [] })) },
		});
		await sleep();
		quiet.fixture.detectChanges();
		expect(quiet.el.querySelector('rc-k-area')).toBeNull();
		const nowhere = render(ApmFlags, { api: { familyRead: vi.fn(), requests: vi.fn() }, env: 'qa' });
		nowhere.fixture.detectChanges();
		expect(nowhere.el.querySelector('rc-k-area')).toBeNull();
	});

	it('shares one read of the flags, empty until it answers', async () => {
		TestBed.resetTestingModule();
		const familyRead = vi.fn(async () => failed('x'));
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: { familyRead } },
				{ provide: ConsoleContext, useValue: { projectId: () => 'p1', repoId: () => 'r1' } },
			],
		});
		const flags = TestBed.runInInjectionContext(() => injectReleaseFlags(() => 'local'));
		expect(flags()).toEqual([]);
		await vi.waitFor(() => expect(familyRead).toHaveBeenCalled());
		expect(flags()).toEqual([]);
	});
});

describe('Data: backups and queues (G-10)', () => {
	const QUEUES = {
		at: AT,
		queues: [{ queue: 'saha-textile-media', waiting: 30, active: 0, delayed: 0, failed: 1, completed: 42 }],
	};
	const NIGHT = { at: '2026-12-07T02:30:00Z', ok: true, reason: null };
	it('draws the nights and the queues side by side on a desktop', async () => {
		const familyRead = vi.fn(async () =>
			ok({ environment: 'staging', servers: [{ server: 'db-1', events: [NIGHT] }] }),
		);
		const opsJobs = vi.fn(async () => ok(QUEUES));
		const { el, settle } = render(DataFamily, { api: { familyRead, opsJobs }, env: 'staging' });
		await settle(() => expect(el.querySelector('.xcard')).toBeTruthy());
		expect(el.querySelector('.g2')).toBeTruthy();
		expect(familyRead).toHaveBeenCalledWith('p1', 'r1', 'backups', expect.anything(), '?env=staging');
		expect(opsJobs).toHaveBeenCalledWith('p1', 'r1', 'staging');
		expect(text(el.querySelector('.ch .chipg'))).toBe('Staging');
		expect(el.querySelector('.xh')).toBeNull();
		expect(text(el.querySelector('.xev'))).toContain('backup done');
		expect(text(el.querySelector('.xcard .nm'))).toBe('media');
		expect(el.querySelector('.xmeter')?.classList.contains('a')).toBe(true);
		expect(all(el, '.ch .chipg')[1]).toMatch(/^read \d\d:\d\d$/);
	});

	it('names each server when several keep a backup, and says why there are none', async () => {
		const two = render(DataFamily, {
			api: {
				familyRead: vi.fn(async () =>
					ok({
						environment: 'staging',
						servers: [
							{ server: 'db-1', events: [NIGHT] },
							{ server: 'db-2', events: [] },
						],
					}),
				),
				opsJobs: vi.fn(async () =>
					ok({
						at: AT,
						queues: [{ queue: 'mail', waiting: 0, active: 0, delayed: 0, failed: 0, completed: 1 }],
					}),
				),
			},
			env: 'staging',
			phone: true,
		});
		await two.settle(() => expect(all(two.el, '.xh')).toEqual(['db-1', 'db-2']));
		expect(two.el.querySelector('.g2')).toBeNull();
		expect(two.el.querySelector('.xmeter')?.classList.contains('a')).toBe(false);
		const local = render(DataFamily, {
			api: {
				familyRead: vi.fn(async () => ok({ environment: 'local', servers: [] })),
				opsJobs: vi.fn(async () => ok({ at: AT, queues: [] })),
			},
		});
		await local.settle(() =>
			expect(all(local.el, '.xm')).toEqual([
				'This computer keeps no nightly backup: a server running MongoDB or Redis does, and its agent reports it.',
				'Redis answered for no queue.',
			]),
		);
		const server = render(DataFamily, {
			api: {
				familyRead: vi.fn(async () => ok({ environment: 'staging', servers: [] })),
				opsJobs: vi.fn(async () => failed('Add CONSOLE_OPS_TOKEN_STAGING')),
			},
			env: 'staging',
		});
		await server.settle(() =>
			expect(all(server.el, '.xm')).toEqual([
				'No backup reported yet: the data server’s agent sends each night’s once it is linked.',
				'Add CONSOLE_OPS_TOKEN_STAGING',
			]),
		);
		const failing = render(DataFamily, {
			api: {
				familyRead: vi.fn(async () => failed('no such environment')),
				opsJobs: vi.fn(async () => failed('x')),
			},
			env: 'qa',
		});
		await failing.settle(() => expect(all(failing.el, '.xm')[0]).toBe('no such environment'));
		expect(text(failing.el.querySelector('.ch .chipg'))).toBe('qa');
	});
});

describe('Health’s checks (G-07)', () => {
	it('lists each part with its last 60 checks', async () => {
		const familyRead = vi.fn(
			async (_p: string, _r: string, _w: string, _s: unknown, q: string) =>
				ok({
					checks: decodeURIComponent(q.slice(5))
						.split(',')
						.map((id, i) => ({ id, beats: ['ok'], lastAt: i ? null : AT })),
				}).data,
		);
		const docker = vi.fn(async () => ({ reachable: true, containers: [{ name: 'saha-textile-redis' }] }));
		const { el, settle } = render(HealthBeats, { api: { familyRead, docker } });
		await settle(() =>
			expect(all(el, 'b')).toEqual(['Docker', 'redis', 'Shop API · pnpm dev', 'Shop API · stack']),
		);
		expect(all(el, '.mono')[0]).toMatch(/^last checked \d\d:\d\d$/);
		expect(all(el, '.mono')[1]).toBe('not checked yet');
		const phone = render(HealthBeats, {
			api: { familyRead, docker: vi.fn(async () => ({ reachable: false, containers: [] })) },
			phone: true,
		});
		await phone.settle(() =>
			expect(all(phone.el, 'b')).toEqual(['Docker', 'Shop API · pnpm dev', 'Shop API · stack']),
		);
		expect((phone.el.querySelector('b')?.closest('div') as HTMLElement).style.gridTemplateColumns).toBe(
			'minmax(0, 1fr)',
		);
	});
});

describe('review R7 of 12 Dec', () => {
	it('L4: reads the database rings once a minute at most (a server’s report is an SSH session)', () => {
		expect(RINGS_EVERY_MS).toBe(60_000);
	});
});
