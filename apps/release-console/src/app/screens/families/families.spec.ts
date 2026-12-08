import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { AnalyticsFamily } from './analytics-family';
import { DropletsFamily } from './droplets-family';
import { NetworkFamily } from './network-family';
import { PipelinesFamily } from './pipelines-family';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';

import type { Droplet, NetVpc } from '@saha-textile/release-console-contracts';

const READ_AT = '2026-12-07T04:30:00.000Z';
const ok = (data: unknown) => ({ state: 'ok', readAt: READ_AT, data });
const TOP = Math.floor(Date.parse(READ_AT) / 3_600_000) * 3600;

function render<T>(
	component: Type<T>,
	api: Record<string, unknown>,
	repo: unknown = { name: 'saha-textile' },
	ids: [string | null, string | null] = ['p1', 'r1'],
) {
	const navigate = vi.fn(async () => true);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate } },
			{ provide: ConsoleContext, useValue: { projectId: () => ids[0], repoId: () => ids[1], repo: () => repo } },
		],
	});
	const fixture = TestBed.createComponent(component);
	const el = fixture.nativeElement as HTMLElement;
	const settle = async (check: () => void) => {
		await vi.waitFor(() => {
			fixture.detectChanges();
			check();
		});
	};
	return { fixture, el, settle, navigate };
}
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim();

const DROPLETS: Droplet[] = [
	{
		id: 1,
		name: 'web-1',
		status: 'active',
		region: 'blr1',
		size: 's-2vcpu-4gb',
		vcpus: 2,
		memoryMb: 4096,
		diskGb: 80,
		ipv4: null,
		tags: [],
		createdAt: '2026-11-25T04:30:00.000Z',
	},
];

describe('DigitalOcean › Droplets family (R2 frame 9)', () => {
	it('draws the title line, the honeycomb with its CPU · Memory · Alerts switch, and the ring cards', async () => {
		const api = {
			dropletFigures: vi.fn(async () =>
				ok([{ id: 1, environment: 'production', cpu: 22, ram: 87, from: 'agent', alerts: 1 }]),
			),
		};
		const { fixture, el, settle } = render(DropletsFamily, api);
		fixture.componentRef.setInput('droplets', DROPLETS);
		await settle(() => expect(el.querySelector('.xcard')).toBeTruthy());
		expect(api.dropletFigures).toHaveBeenCalledWith('p1', 'r1');
		expect(text(el.querySelector('.xtitle'))).toBe('Droplets DigitalOcean · 1 droplet · 1 region');
		expect(text(el.querySelector('.xhexg b'))).toBe('blr1 · production');
		expect(text(el.querySelector('.xcard'))).toBe('87RAMweb-1s-2vcpu-4gb · 12 d');
		const tabs = [...el.querySelectorAll<HTMLElement>('.xseg span')];
		expect(tabs.map((t) => [text(t), t.classList.contains('on')])).toEqual([
			['CPU', true],
			['Memory', false],
			['Alerts', false],
		]);
		const fill = () => el.querySelector('.xhexg polygon')?.getAttribute('fill');
		const cpu = fill();
		tabs[2]?.click();
		fixture.detectChanges();
		expect(fill()).not.toBe(cpu);
		tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		fixture.detectChanges();
		expect(tabs[1]?.classList.contains('on')).toBe(true);
	});

	it('says there are none yet, and draws no rings while nothing is measured', async () => {
		const { fixture, el, settle } = render(DropletsFamily, {
			dropletFigures: vi.fn(async () => ({ state: 'error', message: 'refused' })),
		});
		fixture.componentRef.setInput('droplets', []);
		await settle(() => expect(text(el.querySelector('.xp .xm'))).toBe('No droplets on this account yet.'));
		expect(el.querySelector('.xcard')).toBeNull();
	});
});

describe('Cloudflare › Analytics family (R2 frame 10)', () => {
	it('draws the three figures, the chart and the origin heartbeat from the hours', async () => {
		const hours = [
			{ t: TOP - 3600, requests: 1500, cached: 600, threats: 1300, errors: 0 },
			{ t: TOP, requests: 500, cached: 400, threats: 0, errors: 30 },
		];
		const { el, settle } = render(AnalyticsFamily, {
			edgeHours: vi.fn(async () => ok({ zone: 'sahatextile.com', hours })),
		});
		await settle(() => expect(el.querySelector('.xbeats')).toBeTruthy());
		expect(text(el.querySelector('.xtitle'))).toBe('Analytics Cloudflare · sahatextile.com · 24 h');
		expect(text(el.querySelector('.xlive'))).toBe('LIVE');
		expect([...el.querySelectorAll('.xk')].map((k) => text(k))).toEqual([
			'Requests 2 k / 24 h',
			'Cached 50 %',
			'Threats 1.3 k',
		]);
		expect(el.querySelector('.xchart svg')).toBeTruthy();
		const bars = [...el.querySelectorAll('.xbeats i')];
		expect(bars).toHaveLength(60);
		expect(bars.at(-1)?.className).toBe('r');
	});

	it('writes small counts whole, and a dash for the cache with no traffic', async () => {
		const { el, settle } = render(AnalyticsFamily, {
			edgeHours: vi.fn(async () => ok({ zone: 'sahatextile.com', hours: [] })),
		});
		await settle(() => expect(el.querySelector('.xk')).toBeTruthy());
		expect([...el.querySelectorAll('.xk')].map((k) => text(k))).toEqual([
			'Requests 0 / 24 h',
			'Cached —',
			'Threats 0',
		]);
	});

	it('draws nothing until Cloudflare answers', async () => {
		const { fixture, el } = render(AnalyticsFamily, {
			edgeHours: vi.fn(async () => ({ state: 'not-connected', message: 'no key' })),
		});
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
		expect(el.querySelector('.xtop')).toBeNull();
	});
});

const RUN = {
	id: 9,
	name: 'CI',
	branch: 'dev',
	event: 'pull_request',
	status: 'in_progress',
	conclusion: null,
	pullRequest: 412,
	startedAt: '2026-12-07T04:24:00.000Z',
	updatedAt: READ_AT,
	url: 'https://github.com/o/r/actions/runs/9',
};

describe('GitHub › Pipelines family (R2 frame 11)', () => {
	it('draws the running count, the job lane with its meter, and the rings', async () => {
		const jobs = [
			{
				name: 'Lint and types',
				status: 'completed',
				conclusion: 'success',
				startedAt: '2026-12-07T04:24:00.000Z',
				completedAt: '2026-12-07T04:26:00.000Z',
				steps: 4,
				stepsDone: 4,
			},
			{
				name: 'Console checks',
				status: 'in_progress',
				conclusion: null,
				startedAt: '2026-12-07T04:26:00.000Z',
				completedAt: null,
				steps: 100,
				stepsDone: 61,
			},
		];
		const view = {
			runs: [RUN, { ...RUN, id: 8, branch: 'main', status: 'completed', conclusion: 'success' }],
			lane: { run: RUN, jobs },
			defaultBranch: 'main',
		};
		const { el, settle } = render(PipelinesFamily, { pipelinesView: vi.fn(async () => ok(view)) });
		await settle(() => expect(el.querySelector('.xev')).toBeTruthy());
		expect(text(el.querySelector('.xtitle'))).toBe('Pipelines GitHub Actions · saha-textile');
		expect(text(el.querySelector('.xpill'))).toBe('1 RUNNING');
		expect(text(el.querySelector('.xp .xh'))).toBe('CI · pull request 412 6 min');
		const events = [...el.querySelectorAll<HTMLElement>('.xev')];
		expect(events.map((e) => text(e))).toEqual(['✓Lint and types · 2 min', '◐Console checks · 61%']);
		const dot = events[1]?.querySelector<HTMLElement>('.xdot');
		expect(dot?.className).toBe('xdot xpulse');
		expect(dot?.style.background).toBe('var(--c)');
		expect(events[1]?.lastElementChild?.className).toBe('tc');
		expect(events[0]?.querySelector<HTMLElement>('.xdot')?.style.background).toBe('');
		expect(el.querySelector<HTMLElement>('.xmeter i')?.style.width).toBe('61%');
		expect([...el.querySelectorAll('.xcard')].map((c) => text(c))).toEqual([
			'100PASSmain1 run · all green',
			'61LIVE#412running',
		]);
	});

	it('says there are no runs yet, with no repository name known', async () => {
		const { el, settle } = render(
			PipelinesFamily,
			{ pipelinesView: vi.fn(async () => ok({ runs: [], lane: null, defaultBranch: null })) },
			null,
		);
		await settle(() => expect(text(el.querySelector('.xp .xm'))).toBe('No runs yet.'));
		expect(text(el.querySelector('.xtitle'))).toBe('Pipelines GitHub Actions ·');
		expect(el.querySelector('.xcard')).toBeNull();
	});
});

const VPC: NetVpc = {
	id: 'v1',
	name: 'saha-textile-production',
	region: 'blr1',
	range: '10.0.0.0/24',
	environment: 'production',
	firewall: { names: ['edge'], rules: 6 },
	nodes: [
		{
			key: 'lb:1',
			kind: 'balancer',
			name: 'load balancer',
			address: null,
			parts: [],
			data: false,
			hot: false,
			live: false,
		},
		{
			key: 'web-1',
			kind: 'server',
			name: 'web-1',
			address: '10.0.0.11',
			parts: ['shop'],
			data: false,
			hot: false,
			live: true,
		},
	],
	flows: [
		{ from: 'lb:1', to: 'web-1', kind: 'web', parts: [], connections: null, perSecond: 184 },
		{ from: 'web-1', to: 'lb:1', kind: 'app', parts: [], connections: null, perSecond: null },
	],
	live: true,
};

describe('DigitalOcean › Networking family (R2 frame 13)', () => {
	it('draws each VPC with its boxes, moving lines and labels, LIVE while an agent sends', async () => {
		const { el, settle } = render(NetworkFamily, {
			networkMap: vi.fn(async () => ok({ vpcs: [VPC, { ...VPC, id: 'v2', region: 'sgp1', live: false }] })),
		});
		await settle(() => expect(el.querySelectorAll('svg')).toHaveLength(2));
		expect(text(el.querySelector('.xtitle'))).toBe('Networking DigitalOcean · VPC blr1, sgp1 · live');
		expect(text(el.querySelector('.xlive'))).toBe('LIVE');
		const svg = el.querySelector('svg') as SVGElement;
		expect(svg.getAttribute('viewBox')).toBe('0 0 760 230');
		expect(text(svg.querySelector('text'))).toBe(
			'VPC saha-textile-production · 10.0.0.0/24 · Cloud Firewall: 6 rules',
		);
		const paths = [...svg.querySelectorAll('path')];
		expect(paths.map((p) => p.getAttribute('class'))).toEqual(['xflow', 'xflow']);
		expect(paths[1]?.getAttribute('opacity')).toBe('.8');
		expect(paths[0]?.getAttribute('opacity')).toBeNull();
		expect([...svg.querySelectorAll('text')].map((t) => text(t))).toEqual([
			'VPC saha-textile-production · 10.0.0.0/24 · Cloud Firewall: 6 rules',
			'load balancer',
			'web-1 .11',
			'184 req/s',
		]);
		expect(text(svg.querySelectorAll('rect')[1]?.querySelector('title'))).toBe('load balancer · load balancer');
	});

	it('draws a peering slow, and leaves LIVE out while no agent sends', async () => {
		const peer = {
			...VPC,
			live: false,
			nodes: [
				...VPC.nodes,
				{
					key: 'peer:v9',
					kind: 'peer' as const,
					name: 'sgp1',
					address: null,
					parts: [],
					data: false,
					hot: false,
					live: false,
				},
			],
			flows: [
				{ from: 'v1', to: 'peer:v9', kind: 'peering' as const, parts: [], connections: null, perSecond: null },
			],
		};
		const { el, settle } = render(NetworkFamily, { networkMap: vi.fn(async () => ok({ vpcs: [peer] })) });
		await settle(() => expect(el.querySelector('svg path')).toBeTruthy());
		expect(el.querySelector('.xlive')).toBeNull();
		expect(text(el.querySelector('.xtitle'))).toBe('Networking DigitalOcean · VPC blr1');
		const path = el.querySelector('svg path') as SVGPathElement;
		expect(path.getAttribute('class')).toBe('xflow slow');
		expect(path.getAttribute('stroke-dasharray')).toBe('2 8');
	});

	it('shows the kit empty state with nothing in a VPC, its button opening Create droplet', async () => {
		const { el, settle, navigate } = render(NetworkFamily, { networkMap: vi.fn(async () => ok({ vpcs: [] })) });
		await settle(() => expect(el.querySelector('.empty')).toBeTruthy());
		expect(text(el.querySelector('.xtitle'))).toBe('Networking DigitalOcean · no VPC in use yet');
		expect(text(el.querySelector('.empty h3'))).toBe('No server in a private network yet.');
		el.querySelector<HTMLButtonElement>('.empty .btn')?.click();
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'droplets'], { queryParams: { tab: 'region' } });
	});

	it('draws nothing while DigitalOcean is not connected', async () => {
		const { fixture, el } = render(NetworkFamily, {
			networkMap: vi.fn(async () => ({ state: 'not-connected', message: 'no key' })),
		});
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
		expect(el.querySelector('.xtop')).toBeNull();
	});
});

describe('before a repository is open', () => {
	it('asks with empty names, as every screen does', async () => {
		const api = {
			dropletFigures: vi.fn(async () => ok([])),
			edgeHours: vi.fn(async () => ok({ zone: 'z', hours: [] })),
			pipelinesView: vi.fn(async () => ok({ runs: [], lane: null, defaultBranch: null })),
			networkMap: vi.fn(async () => ok({ vpcs: [] })),
		};
		for (const component of [DropletsFamily, AnalyticsFamily, PipelinesFamily, NetworkFamily] as Type<unknown>[]) {
			const { fixture } = render(component, api, null, [null, null]);
			if (component === DropletsFamily) fixture.componentRef.setInput('droplets', []);
			fixture.detectChanges();
		}
		await vi.waitFor(() => {
			for (const call of [api.dropletFigures, api.edgeHours, api.pipelinesView, api.networkMap])
				expect(call).toHaveBeenCalledWith('', '');
		});
	});
});
