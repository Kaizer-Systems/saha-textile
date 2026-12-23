import { type Type, inputBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HexLegend } from './hex-legend';
import {
	AuditFamily,
	CertFamily,
	PoliciesFamily,
	ProductFamilies,
	SecurityFamily,
	SpacesFamily,
} from './product-families';
import { type RingCard, RingCards } from './ring-cards';
import { ServerCores } from './server-cores';
import { BuildsFamily, CostsFamily, CrawlFamily, DeliveryFamily, MessagesFamilies } from './shop-families';
import { AgentStream } from '../../data/agent-stream';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { Viewport } from '../../kit/viewport';
import { DomainsScreen } from '../domains-screen';
import { ServerStateScreen } from '../server-state';

import type { AgentFrame } from '@saha-textile/release-console-contracts';

const AT = '2026-12-07T06:05:00.000Z';
const GIB = 1024 ** 3;
const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null, domains: [] },
	{ name: 'staging', label: 'Staging', cloudId: 'do-1', domains: [] },
];
const REPO = {
	name: 'saha-textile',
	environments: ENVS,
	edge: [{ id: 'cf', vendor: 'cloudflare', zones: ['z'] }],
	cloud: [],
};
const ok = <T>(data: T) => ({ state: 'ok' as const, readAt: AT, data });

function open<T>(
	type: Type<T>,
	api: Record<string, unknown>,
	o: {
		phone?: boolean;
		env?: string;
		inputs?: Record<string, unknown>;
		screen?: string;
		bare?: boolean;
		repo?: unknown;
	} = {},
) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => false } },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (o.bare ? null : 'p'),
					repoId: () => (o.bare ? null : 'r'),
					repo: () => ('repo' in o ? o.repo : REPO),
					environments: () => ENVS,
					project: () => null,
				},
			},
			...(o.screen
				? [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: new Map([['screen', o.screen]]) } } }]
				: []),
		],
	});
	TestBed.inject(Viewport).phone.set(!!o.phone);
	TestBed.inject(ConsoleState).setEnvironment(o.env ?? 'local');
	const f = TestBed.createComponent(type, {
		bindings: Object.entries(o.inputs ?? {}).map(([k, v]) => inputBinding(k, () => v)),
	});
	f.detectChanges();
	const el = f.nativeElement as HTMLElement;
	const until = async (check: () => void) => {
		await vi.waitFor(() => {
			f.detectChanges();
			check();
		});
	};
	return { f, el, until };
}
/** The words on the page, each element's own text apart, in order (as a reader sees them). */
const text = (el: HTMLElement) => {
	const out: string[] = [];
	const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push((n.textContent ?? '').trim());
	return out.filter(Boolean).join(' ').replace(/\s+/g, ' ');
};

afterEach(() => vi.unstubAllGlobals());

describe('the ring cards and the honeycomb legend', () => {
	const cards: RingCard[] = [
		{ key: 'a', pct: 58, tone: 'g', label: 'LEFT', text: '52d', name: 'sahatextile.com', sub: 'google · active' },
		{ key: 'b', pct: 97, tone: 'g', label: 'SENT', text: null, name: 'SMS · MSG91', sub: '1,212 sent' },
	];

	it('lays them two or three to a row on a desktop, one per row on the phone', () => {
		const desk = open(RingCards, {}, { inputs: { cards, cols: 3 } }).el;
		expect(desk.querySelector('.g3')?.querySelectorAll('.xcard').length).toBe(2);
		expect(desk.querySelector('rc-k-ring')?.getAttribute('aria-label')).toBe('52d LEFT');
		expect(text(desk)).toContain('sahatextile.com google · active');
		const phone = open(RingCards, {}, { phone: true, inputs: { cards } }).el;
		expect(phone.querySelector('.g2, .g3')).toBeNull();
		expect((phone.firstElementChild as HTMLElement).style.display).toBe('grid');
		expect(open(RingCards, {}, { inputs: { cards } }).el.querySelector('.g2')).not.toBeNull();
	});

	it('words the honeycomb’s scale from low to high, with its line', () => {
		const el = open(HexLegend, {}, { inputs: { low: 'few', high: 'many', tail: '· by country' } }).el;
		expect(text(el)).toBe('few many · by country');
		expect(text(open(HexLegend, {}).el)).toBe('low high');
	});
});

describe('G-13 · per-core bars and the disk donut', () => {
	const mac = (over: Record<string, unknown> = {}) => ({
		at: AT,
		cpu: { user: 50, sys: 27, idle: 23, used: 77 },
		memory: { total: 48 * GIB, used: 31 * GIB, compressed: 0, wired: 0 },
		swapUsed: 0,
		load: null,
		disk: { total: 926.4 * GIB, free: 87.7 * GIB, used: 838.7 * GIB },
		network: { rx: 0, tx: 0 },
		cpus: 16,
		cores: [90, 40, 70],
		...over,
	});

	it('draws this Mac’s cores by load and its start-up disk, as the Server picture', async () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const { el, until } = open(ServerCores, { mac: vi.fn(async () => mac()) });
		await until(() => expect(el.querySelectorAll('rc-k-bars rect').length).toBe(3));
		expect([...el.querySelectorAll('rc-k-bars rect')].map((r) => r.getAttribute('fill'))).toEqual([
			'#ff4f6d',
			'#5ed6ff',
			'#ffb547',
		]);
		expect(el.querySelector('.g2')).not.toBeNull();
		const t = text(el);
		expect(t).toContain('CPU per core · now 3 cores');
		expect(t).toContain('the Server page reads 77% in all right now · each core read from this Mac');
		expect(t).toContain('Start-up disk 91% full');
		expect(t).toContain('838.7 GB used · 87.7 GB free · read from this Mac');
		expect(el.querySelector('rc-k-donut')?.textContent).toContain('of 926 GB');
		expect(el.querySelector('.chipg.a')?.textContent?.trim()).toBe('91% full');
	});

	it('says where the cores come from while an older helper sends none, and when the disk cannot be read', async () => {
		const { el, until } = open(
			ServerCores,
			{ mac: vi.fn(async () => mac({ cores: undefined, cpu: null, disk: null })) },
			{ phone: true },
		);
		await until(() => expect(text(el)).toContain('Mac helper once it is restarted'));
		expect(text(el)).toContain('The disk could not be read.');
		expect(el.querySelector('.g2')).toBeNull();
		expect([...el.querySelectorAll('.chipg')].map((c) => c.textContent?.trim())).toEqual(['—', '—']);
		// Cores without a CPU total name only where they came from.
		const bare = open(ServerCores, { mac: vi.fn(async () => mac({ cpu: null })) });
		await bare.until(() => expect(text(bare.el)).toMatch(/busiest 90% each core read from this Mac/));
	});

	it('draws a server’s cores and disk from its agent, and says they come with it before it sends', async () => {
		const frame = {
			v: 1,
			server: 'saha-textile-staging',
			environment: 'staging',
			at: AT,
			seq: 1,
			host: {
				cores: [10, 20],
				cpu: 15,
				memTotal: 1,
				memUsed: 1,
				diskTotal: 100 * GIB,
				diskUsed: 40 * GIB,
				netRx: 0,
				netTx: 0,
				load1: 0,
				uptimeS: 0,
			},
			containers: [],
			links: [],
		} as unknown as AgentFrame;
		const api = {
			serverState: vi.fn(async () => ({})),
			agents: vi.fn(async () => ({
				agents: [{ environment: 'staging', server: 'saha-textile-staging', frame, silent: false }],
				everyMs: 2000,
			})),
		};
		const s = open(ServerCores, api, { env: 'staging', inputs: { where: 'server' } });
		await s.until(() => expect(text(s.el)).toContain('2 cores'));
		expect(text(s.el)).toContain(
			'the server reads 15% in all right now · each core read by saha-textile-staging’s agent',
		);
		expect(text(s.el)).toContain('Disk 40% full');
		expect(text(s.el)).toContain('40.0 GB used · 60.0 GB free');
		const none = open(
			ServerCores,
			{ serverState: vi.fn(async () => ({})), agents: vi.fn(async () => ({ agents: [], everyMs: 2000 })) },
			{ env: 'staging', inputs: { where: 'server' } },
		);
		await none.until(() => expect(text(none.el)).toContain('Each core’s share comes with the server agent.'));
		expect(text(none.el)).toContain('The disk comes with the server agent.');
	});

	it('sits on a server’s Server and Infrastructure pages, not on its Health page', () => {
		const api = {
			serverState: vi.fn(() => new Promise(() => undefined)),
			agents: vi.fn(() => new Promise(() => undefined)),
		};
		for (const [screen, shown] of [
			['server', true],
			['infra', true],
			['health', false],
		] as const) {
			const s = open(ServerStateScreen, api, { env: 'staging', screen });
			expect(!!s.el.querySelector('rc-server-cores')).toBe(shown);
		}
		expect(open(ServerStateScreen, api, { env: 'staging' }).el.querySelector('rc-server-cores')).toBeNull();
	});
});

describe('G-14, G-16, G-17, G-20 · the cards over the product screens', () => {
	const policy = (over: Record<string, unknown> = {}) => ({
		uuid: 'u',
		description: 'CPU over 80% for 5 min',
		rule: 'CPU > 80% for 5m',
		on: 'saha-textile-staging',
		tell: 'email',
		enabled: true,
		beats: Array(60).fill('ok'),
		note: '',
		...over,
	});
	const API = {
		spacesUsage: vi.fn(async () =>
			ok({
				buckets: [
					{
						name: 'saha-textile-media',
						region: 'sgp1',
						cdn: true,
						bytes: 3.1 * GIB,
						objects: 9,
						partial: false,
						error: '',
					},
					{
						name: 'saha-textile-media-dev',
						region: 'sgp1',
						cdn: true,
						bytes: null,
						objects: null,
						partial: false,
						error: '403',
					},
				],
			}),
		),
		alertPolicies: vi.fn(async () =>
			ok({
				policies: [
					policy(),
					policy({ uuid: 'v', description: '', enabled: false, note: 'No droplet to measure.' }),
				],
			}),
		),
		securityEvents: vi.fn(async () =>
			ok({
				zone: 'sahatextile.com',
				threats: 24,
				events: [
					{
						at: AT,
						country: 'US',
						action: 'block',
						ip: '198.51.100.22',
						method: 'GET',
						path: '/.env',
						source: 'firewallManaged',
						rule: 'sensitive files',
					},
				],
			}),
		),
		audit: vi.fn(async () => [{ at: AT, projectId: null, action: 'key-checked', detail: 'GitHub: verified' }]),
	};

	it('draws each on the tab its picture draws, and nothing on the others', async () => {
		for (const [screen, tab, card] of [
			['spaces', 'buckets', 'rc-spaces-family'],
			['domonitoring', 'list', 'rc-policies-family'],
			['cfwaf', 'custom', 'rc-security-family'],
			['audit', 'list', 'rc-audit-family'],
		]) {
			const { el } = open(ProductFamilies, API, { inputs: { screen, tab } });
			expect(el.querySelector(card as string)).not.toBeNull();
		}
		expect(open(ProductFamilies, API, { inputs: { screen: 'spaces', tab: 'keys' } }).el.children.length).toBe(0);
	});

	it('G-14: rings each bucket in GB against the plan, an empty ring where its size could not be read', async () => {
		const { el, until } = open(SpacesFamily, API);
		await until(() => expect(el.querySelectorAll('.xcard').length).toBe(2));
		expect(text(el)).toContain('Spaces · usage against the plan 3.1 GB of 250 GB');
		expect(text(el)).toContain('sgp1 · CDN on · its size could not be read (403)');
	});

	it('G-14: says why the sizes could not be read, and shows nothing while it reads or without a key', async () => {
		const failed = open(SpacesFamily, {
			spacesUsage: vi.fn(async () => ({ state: 'error', message: 'Spaces needs its key.' })),
		});
		await failed.until(() => expect(text(failed.el)).toContain('— Spaces needs its key.'));
		const off = open(SpacesFamily, { spacesUsage: vi.fn(async () => ({ state: 'not-connected', message: 'x' })) });
		await off.until(() => expect(off.f.componentInstance).toBeTruthy());
		expect(off.el.querySelector('rc-k-panel')).toBeNull();
	});

	it('G-16: a row of 60 checks per policy, the rule when it has no description, and one grey row when there is none', async () => {
		const { el, until } = open(PoliciesFamily, API);
		await until(() => expect(el.querySelectorAll('rc-k-beats').length).toBe(2));
		expect(el.querySelectorAll('rc-k-beats')[0]?.querySelectorAll('i').length).toBe(60);
		expect(text(el)).toContain('2 policies');
		expect(text(el)).toContain('CPU over 80% for 5 min saha-textile-staging · email');
		expect(text(el)).toContain('CPU > 80% for 5m saha-textile-staging · email · off · No droplet to measure.');
		const none = open(PoliciesFamily, { alertPolicies: vi.fn(async () => ok({ policies: [] })) }, { phone: true });
		await none.until(() => expect(text(none.el)).toContain('No alert policy yet'));
		expect(text(none.el)).toContain('0 policies');
		expect(none.el.querySelectorAll('rc-k-beats i.e').length).toBe(60);
		const one = open(PoliciesFamily, { alertPolicies: vi.fn(async () => ok({ policies: [policy()] })) });
		await one.until(() => expect(text(one.el)).toContain('1 policy'));
		const failed = open(PoliciesFamily, {
			alertPolicies: vi.fn(async () => ({ state: 'error', message: 'Refused.' })),
		});
		await failed.until(() => expect(text(failed.el)).toContain('Not read Refused.'));
		expect(text(failed.el)).toContain('—');
	});

	it('G-17: the event stream and the countries with the threats count, or why nothing came', async () => {
		const { el, until } = open(SecurityFamily, API);
		await until(() => expect(el.querySelectorAll('.xlog div.e').length).toBe(1));
		expect(text(el)).toContain('1 in 24 h');
		// The parts of a line are spaced as the picture's: "US BLOCK 05:40:12 …".
		expect((el.querySelector('.xlog div')?.textContent ?? '').replace(/\s+/g, ' ').trim()).toMatch(
			/^US BLOCK \d\d:\d\d:\d\d 198/,
		);
		expect(text(el)).toContain('198.51.100.22 GET /.env · managed rule: sensitive files');
		expect(text(el)).toContain('24 threats · Cloudflare');
		expect(el.querySelectorAll('rc-k-hex polygon').length).toBe(1);
		const quiet = open(
			SecurityFamily,
			{ securityEvents: vi.fn(async () => ok({ zone: 'z', threats: null, events: [] })) },
			{ phone: true },
		);
		await quiet.until(() => expect(text(quiet.el)).toContain('No security events in the last 24 hours.'));
		expect(text(quiet.el)).toContain('— threats · Cloudflare');
		expect(text(quiet.el)).toContain('No country blocked anything in the last 24 hours.');
		const failed = open(SecurityFamily, {
			securityEvents: vi.fn(async () => ({ state: 'error', message: 'Needs Analytics read.' })),
		});
		await failed.until(() => expect(text(failed.el)).toContain('Needs Analytics read.'));
		const off = open(SecurityFamily, {
			securityEvents: vi.fn(async () => ({ state: 'not-connected', message: 'x' })),
		});
		await off.until(() => expect(off.f.componentInstance).toBeTruthy());
		expect(off.el.querySelector('rc-k-panel')).toBeNull();
	});

	it('G-20: the latest actions as a timeline under their day, with how many there are', async () => {
		const { el, until } = open(AuditFamily, API);
		await until(() => expect(el.querySelectorAll('.xev').length).toBe(1));
		expect(API.audit).toHaveBeenCalledWith('p');
		expect(text(el)).toContain('1 action');
		expect(text(el)).toContain('key-checked · GitHub: verified');
		const many = open(AuditFamily, { audit: vi.fn(async () => []) });
		await many.until(() => expect(text(many.el)).toContain('Nothing recorded yet.'));
		expect(text(many.el)).toContain('0 actions');
	});
});

describe('G-19, G-23, G-24 · the Shop and Governance cards', () => {
	const channel = { channel: 'sms', total: 10, sent: 9, delivered: 0, failed: 1, suppressed: 0, queued: 0 };

	it('G-19: rings each channel over 7 days beside the build honeycomb, one per row on the phone', async () => {
		const opsMessages = vi.fn(async () => ok({ at: AT, since: AT, channels: [channel], recent: [] }));
		const clientBuilds = vi.fn(async () => ({
			source: 'edge',
			since: AT,
			apps: [
				{
					service: 'storefront',
					builds: [{ build: 'c71d03aa', requests: 3, installed: 0, lastHour: 1, firstAt: AT, lastAt: AT }],
				},
			],
		}));
		const { el, until } = open(MessagesFamilies, { opsMessages, clientBuilds });
		await until(() => expect(el.querySelectorAll('rc-k-hex polygon').length).toBe(1));
		await until(() => expect(text(el)).toContain('SMS · MSG91 9 sent · 1 failed'));
		expect(opsMessages).toHaveBeenCalledWith('p', 'r', 'local', 168);
		expect(text(el)).toContain('10 messages');
		expect(text(el)).toContain('1 build · 24 h');
		expect(el.querySelector('.g2')).not.toBeNull();
		expect(
			open(MessagesFamilies, { opsMessages, clientBuilds }, { phone: true }).el.querySelector('.g2'),
		).toBeNull();
	});

	it('G-19: says why the shop could not be read, while it reads, and when no build called', async () => {
		const failed = open(DeliveryFamily, { opsMessages: vi.fn(async () => ({ state: 'error', message: 'Off.' })) });
		expect(text(failed.el)).toContain('Reading the shop’s operations address…');
		await failed.until(() => expect(text(failed.el)).toContain('Email · MSG91 not read Off.'));
		expect(failed.el.querySelectorAll('rc-k-ring').length).toBe(2);
		const one = open(DeliveryFamily, {
			opsMessages: vi.fn(async () => ok({ at: AT, since: AT, channels: [{ ...channel, total: 1 }], recent: [] })),
		});
		await one.until(() => expect(text(one.el)).toContain('1 message'));
		const none = open(BuildsFamily, { clientBuilds: vi.fn(async () => ({ source: 'none', since: AT, apps: [] })) });
		expect(text(none.el)).toContain('Reading the request log…');
		await none.until(() => expect(text(none.el)).toContain('No build has called in the last 24 hours.'));
		expect(text(none.el)).toContain('0 builds · 24 h');
	});

	it('G-24: this month by service and month by month, or the empty donut and DigitalOcean’s refusal', async () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const bill = ok({
			month: { period: '2026-12', amount: 36 },
			parts: [
				{ name: 'Droplets', amount: 24 },
				{ name: 'Volumes', amount: 12 },
			],
			months: [{ period: '2026-11', amount: 5 }],
		});
		const { el, until } = open(CostsFamily, { billing: vi.fn(async () => bill) });
		await until(() => expect(text(el)).toContain('Nov · $5 Dec · $36'));
		expect(el.querySelector('rc-k-donut')?.textContent).toContain('$36');
		expect(text(el)).toContain('Droplets 67%');
		const refused = open(
			CostsFamily,
			{ billing: vi.fn(async () => ({ state: 'error', message: 'DigitalOcean refused the billing read.' })) },
			{ phone: true },
		);
		await refused.until(() => expect(text(refused.el)).toContain('DigitalOcean refused the billing read.'));
		expect(text(refused.el)).toContain('The months show once DigitalOcean’s billing can be read.');
		expect(refused.el.querySelector('rc-k-donut')?.textContent).toContain('—');
		const fresh = open(CostsFamily, { billing: vi.fn(async () => ok({ month: null, parts: [], months: [] })) });
		await fresh.until(() => expect(text(fresh.el)).toContain('No invoice yet.'));
	});

	it('G-23: keeps the crawl bars’ place for the last seven days and says Search Console gives no such figure', () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const el = open(CrawlFamily, {}).el;
		expect(el.querySelectorAll('.row .xm').length).toBe(7);
		expect(text(el)).toContain('Search Console’s API does not give this figure');
		expect(el.querySelectorAll('rc-k-loghist rect').length).toBe(7);
	});
});

describe('G-15 · the certificate rings on Domains and email', () => {
	it('rings each certificate over the table, and none before the certificates are read', async () => {
		const certificates = vi.fn(async () =>
			ok({
				certificates: [
					{
						zone: 'z',
						hosts: ['sahatextile.com'],
						issuer: 'google',
						status: 'active',
						expiresOn: '2099-01-01T00:00:00Z',
					},
				],
				hosts: [],
			}),
		);
		const { el, until } = open(DomainsScreen, { certificates });
		expect(el.querySelector('rc-ring-cards')).toBeNull();
		await until(() => expect(el.querySelectorAll('rc-ring-cards .xcard').length).toBe(1));
		expect(text(el)).toContain('Certificates · days left of 90');
		const refused = open(DomainsScreen, {
			certificates: vi.fn(async () => ({ state: 'error', message: 'Token.' })),
		});
		await refused.until(() => expect(text(refused.el)).toContain('Token.'));
		expect(refused.el.querySelector('rc-ring-cards')).toBeNull();
	});
});

describe('before a repository is open', () => {
	it('asks with empty names, which the console API refuses', async () => {
		const never = () => new Promise(() => undefined);
		const api = {
			spacesUsage: vi.fn(never),
			alertPolicies: vi.fn(never),
			securityEvents: vi.fn(never),
			opsMessages: vi.fn(never),
			billing: vi.fn(never),
		};
		for (const c of [SpacesFamily, PoliciesFamily, SecurityFamily, DeliveryFamily, CostsFamily] as Type<unknown>[])
			open(c, api, { bare: true });
		await vi.waitFor(() => expect(api.billing).toHaveBeenCalledWith('', ''));
		expect(api.spacesUsage).toHaveBeenCalledWith('', '');
		expect(api.alertPolicies).toHaveBeenCalledWith('', '');
		expect(api.securityEvents).toHaveBeenCalledWith('', '');
		expect(api.opsMessages).toHaveBeenCalledWith('', '', 'local', 168);
	});
});

describe('G-15 · the certificate rings on SSL/TLS and DigitalOcean › Certificates', () => {
	const cert = {
		zone: 'z',
		hosts: ['sahatextile.com'],
		issuer: 'lets_encrypt',
		status: 'verified',
		expiresOn: '2099-01-01T00:00:00Z',
	};

	it('rings Cloudflare’s edge certificates on Edge certificates and DigitalOcean’s own on Certificates', async () => {
		const certificates = vi.fn(async () => ok({ certificates: [cert], hosts: [] }));
		const doCertificates = vi.fn(async () => ok({ certificates: [], hosts: [] }));
		for (const [screen, tab] of [
			['cfssl', 'edge'],
			['certificates', 'list'],
		])
			expect(
				open(ProductFamilies, { certificates, doCertificates }, { inputs: { screen, tab } }).el.querySelector(
					'rc-cert-family',
				),
			).not.toBeNull();
		const cf = open(CertFamily, { certificates });
		await cf.until(() => expect(cf.el.querySelectorAll('.xcard').length).toBe(1));
		expect(certificates).toHaveBeenCalledWith('p', 'r', 'cf');
		const dg = open(CertFamily, { doCertificates }, { inputs: { from: 'digitalocean' } });
		await dg.until(() => expect(text(dg.el)).toContain('No certificate here none to count down'));
		expect(doCertificates).toHaveBeenCalledWith('p', 'r');
	});

	it('says why it could not read them, and draws nothing without a key or a repository', async () => {
		const failed = open(CertFamily, { certificates: vi.fn(async () => ({ state: 'error', message: 'Token.' })) });
		await failed.until(() => expect(text(failed.el)).toContain('Token.'));
		const off = open(CertFamily, { certificates: vi.fn(async () => ({ state: 'not-connected', message: 'x' })) });
		await off.until(() => expect(off.f.componentInstance).toBeTruthy());
		expect(off.el.querySelector('rc-k-panel')).toBeNull();
		const certificates = vi.fn(() => new Promise(() => undefined));
		const doCertificates = vi.fn(() => new Promise(() => undefined));
		open(CertFamily, { certificates }, { bare: true });
		open(CertFamily, { doCertificates }, { bare: true, inputs: { from: 'digitalocean' } });
		await vi.waitFor(() => expect(certificates).toHaveBeenCalledWith('', '', 'cf'));
		expect(doCertificates).toHaveBeenCalledWith('', '');
		// Without a Cloudflare slot (or before the repository is read) the read names none, which the API refuses.
		const noEdge = vi.fn(() => new Promise(() => undefined));
		open(CertFamily, { certificates: noEdge }, { repo: { edge: [{ id: 'f', vendor: 'fastly' }] } });
		open(CertFamily, { certificates: noEdge }, { repo: null });
		await vi.waitFor(() => expect(noEdge).toHaveBeenCalledTimes(2));
		expect(noEdge).toHaveBeenCalledWith('p', 'r', '');
	});
});

describe('review R7 L7 on the Security card', () => {
	const event = (action: string) => ({
		at: AT,
		country: 'US',
		action,
		ip: '198.51.100.22',
		method: 'GET',
		path: '/',
		source: 'firewallManaged',
		rule: '',
	});

	it('says "at least 1,000" for a list Cloudflare cut at 1,000, and draws no country for events it did not block', async () => {
		const full = open(SecurityFamily, {
			securityEvents: vi.fn(async () =>
				ok({ zone: 'z', threats: 3, events: Array.from({ length: 1000 }, () => event('block')) }),
			),
		});
		await full.until(() => expect(text(full.el)).toContain('at least 1,000 in 24 h'));
		const logged = open(SecurityFamily, {
			securityEvents: vi.fn(async () => ok({ zone: 'z', threats: 0, events: [event('log'), event('skip')] })),
		});
		await logged.until(() =>
			expect(text(logged.el)).toContain('No country blocked anything in the last 24 hours.'),
		);
		expect(text(logged.el)).toContain('2 in 24 h');
		expect(logged.el.querySelector('rc-k-hex')).toBeNull();
	});
});

describe('review R7 L2: the client builds are this Mac’s', () => {
	const opsMessages = vi.fn(async () => ok({ at: AT, since: AT, channels: [], recent: [] }));
	const clientBuilds = vi.fn(async () => ({ source: 'edge', since: AT, apps: [] }));

	it('says so on the honeycomb, and Messages shows it beside the deliveries only on an environment on this Mac', async () => {
		const builds = open(BuildsFamily, { clientBuilds });
		await builds.until(() => expect(text(builds.el)).toContain('0 builds · 24 h · this Mac'));
		const local = open(MessagesFamilies, { opsMessages, clientBuilds });
		expect(local.el.querySelector('rc-builds-family')).not.toBeNull();
		const staging = open(MessagesFamilies, { opsMessages, clientBuilds }, { env: 'staging' });
		expect(staging.el.querySelector('rc-delivery-family')).not.toBeNull();
		expect(staging.el.querySelector('rc-builds-family')).toBeNull();
		expect(staging.el.querySelector('.g2')).toBeNull();
		// An environment the repository does not list is read as this Mac's, as the local screens read it.
		expect(
			open(MessagesFamilies, { opsMessages, clientBuilds }, { env: 'nowhere' }).el.querySelector(
				'rc-builds-family',
			),
		).not.toBeNull();
	});
});
