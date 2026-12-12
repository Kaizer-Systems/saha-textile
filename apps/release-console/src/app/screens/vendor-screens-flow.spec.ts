import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import {
	CfDomainsScreen,
	DnsScreen,
	DoAccountScreen,
	DropletsScreen,
	PipelinesScreen,
	VendorState,
} from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';

/** The screens' members these tests use (protected on the components). */
interface Screen {
	q: { data: () => unknown };
	rows: () => unknown[];
	readAt: () => string | null;
	running?: () => number;
	envOfBranch?(branch: string): string;
	stateOf?(status: string, conclusion: string | null): [string, string];
	envOfRecord?(type: string, name: string): string;
}

const READ_AT = '2026-11-24T04:00:00.000Z';
const answer = (data: unknown) => ({ state: 'ok', data, readAt: READ_AT });
const REPO = {
	sourceCode: { vendor: 'github', repository: 'own/shop' },
	cloud: [{ id: 'c1', vendor: 'digitalocean' }],
	edge: [{ id: 'e1', vendor: 'cloudflare', zones: ['example.test'] }],
	environments: [
		{ name: 'staging', label: 'Staging', branch: 'dev', domains: ['staging.example.test'], cloudId: 'c1' },
		{ name: 'production', label: 'Production', branch: '', domains: ['example.test'], cloudId: 'c1' },
	],
};

function make<T>(component: Type<T>, repo: unknown = REPO, over: Record<string, unknown> = {}) {
	const api = {
		runs: vi.fn(async () => answer([{ id: 1 }])),
		droplets: vi.fn(async () =>
			answer([
				{ id: 1, status: 'active' },
				{ id: 2, status: 'off' },
			]),
		),
		cloudAccount: vi.fn(async () => answer({ monthToDateUsage: '1.00' })),
		zones: vi.fn(async () => answer([{ id: 'z1' }])),
		dns: vi.fn(async () => answer([{ id: 'r1' }])),
		envTags: vi.fn(async () => ({})),
		repositoryBranches: vi.fn(async () => ({ defaultBranch: 'main', branches: [] })),
		...over,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			PageAction,
			{
				provide: ConsoleContext,
				useValue: { projectId: () => 'proj_1', repoId: () => 'shop', repo: () => repo },
			},
		],
	});
	TestBed.overrideComponent(component, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Screen, api };
}

describe('the screens read live from a vendor', () => {
	it('list what each vendor answered, with when it was read', async () => {
		for (const component of [PipelinesScreen, DropletsScreen, CfDomainsScreen, DnsScreen] as Type<unknown>[]) {
			const { c } = make(component);
			expect(c.rows()).toEqual([]);
			expect(c.readAt()).toBeNull();
			await vi.waitFor(() => expect(c.q.data()).toBeTruthy());
			expect(c.rows().length).toBeGreaterThan(0);
			expect(c.readAt()).toBe(READ_AT);
		}
		expect(make(DoAccountScreen).c).toBeTruthy();
	});

	it('counts the droplets that are running', async () => {
		const { c } = make(DropletsScreen);
		await vi.waitFor(() => expect(c.running?.()).toBe(1));
	});

	it('names the environments a branch deploys to, and a dash for none', async () => {
		const pipelines = make(PipelinesScreen);
		await vi.waitFor(() => expect(pipelines.api.repositoryBranches).toHaveBeenCalled());
		await vi.waitFor(() => expect(pipelines.c.envOfBranch?.('main')).toBe('Production'));
		expect(pipelines.c.envOfBranch?.('dev')).toBe('Staging');
		expect(pipelines.c.envOfBranch?.('feature/x')).toBe('—');
		const runs = make(PipelinesScreen, null);
		expect(runs.c.envOfBranch?.('main')).toBe('—');
		const fresh = make(PipelinesScreen);
		expect(fresh.c.envOfBranch?.('dev')).toBe('Staging');
	});

	it('says how each pipeline run went', () => {
		const { c } = make(PipelinesScreen);
		const states = [
			c.stateOf?.('waiting', null),
			c.stateOf?.('in_progress', null),
			c.stateOf?.('completed', 'success'),
			c.stateOf?.('completed', 'failure'),
			c.stateOf?.('completed', 'cancelled'),
			c.stateOf?.('completed', null),
		];
		expect(states).toEqual([
			['amber', 'waiting for approval'],
			['cy', 'in progress'],
			['ok', 'passed'],
			['red', 'failed'],
			['muted', 'cancelled'],
			['muted', 'done'],
		]);
	});

	it('names the environment of a web record from its host, and none for mail or text records', () => {
		const { c } = make(DnsScreen);
		expect(c.envOfRecord?.('MX', 'example.test')).toBe('—');
		expect(c.envOfRecord?.('A', 'staging.example.test')).toBe('Staging');
		expect(c.envOfRecord?.('CNAME', 'other.test')).toBe('—');
		expect(make(DnsScreen, null).c.envOfRecord?.('A', 'example.test')).toBe('—');
	});
});

interface Block {
	k: string;
	t?: string;
	tone?: string;
	value?: string;
	endpoint?: string;
	act?: { run: () => void };
	buttons?: Array<{ run: () => void }>;
	items?: Array<{ rows?: Array<{ cells: Array<{ t: string; pill?: string; act?: () => void }> }> }>;
}
const blocksOf = (c: Screen) => (c as unknown as { blocks: () => Block[] }).blocks();

const DROPLET = (id: number, status: string, more: object = {}) => ({
	id,
	name: `d${id}`,
	status,
	region: 'blr1',
	size: 's',
	vcpus: 1,
	memoryMb: 1024,
	diskGb: 25,
	ipv4: null,
	tags: [],
	...more,
});
const fixed = (value: unknown) => vi.fn(async () => value);

describe('the vendor screens in the approved kit', () => {
	it('draws runs with their state chips and links', async () => {
		const { c } = make(PipelinesScreen, REPO, {
			runs: fixed(
				answer([
					{
						id: 1,
						name: 'CI',
						branch: 'dev',
						event: 'push',
						status: 'completed',
						conclusion: 'success',
						createdAt: READ_AT,
						url: 'u',
					},
				]),
			),
		});
		await vi.waitFor(() => expect(blocksOf(c)[0]?.items?.[0]?.rows?.length).toBe(1));
		const cells = blocksOf(c)[0]?.items?.[0]?.rows?.[0]?.cells ?? [];
		expect(cells[3]).toMatchObject({ t: 'passed', pill: 'g' });
		expect(cells[6]).toMatchObject({ t: 'GitHub ↗' });
	});

	it('draws droplets with their figures, their status chips, their tags and the three buttons', async () => {
		const empty = make(DropletsScreen, REPO, {
			droplets: fixed(answer([])),
			cloudAccount: fixed(answer({ monthToDateUsage: '', dropletLimit: null })),
		});
		await vi.waitFor(() => expect(empty.api.cloudAccount).toHaveBeenCalled());
		await vi.waitFor(() => expect(blocksOf(empty.c)[3]?.value).not.toBe('—'));
		expect(
			blocksOf(empty.c)
				.map((b) => b.value)
				.slice(0, 3),
		).toEqual(['0', '—', '—']);
		const router = TestBed.inject(Router) as unknown as { navigate: ReturnType<typeof vi.fn> };
		TestBed.tick();
		expect(TestBed.inject(PageAction).actions()[0]?.t).toBe('Create and destroy jobs');
		blocksOf(empty.c)[4]?.buttons?.forEach((b) => b.run());
		expect(router.navigate).toHaveBeenCalledTimes(3);
		const { c } = make(DropletsScreen, REPO, {
			droplets: fixed(
				answer([
					DROPLET(1, 'active', { ipv4: '1.2.3.4', tags: ['a'] }),
					DROPLET(2, 'off'),
					DROPLET(3, 'new'),
					DROPLET(4, 'archive'),
				]),
			),
			cloudAccount: fixed(answer({ monthToDateUsage: '3.50', dropletLimit: 10 })),
			envTags: fixed({ 'do:droplet:1': 'staging' }),
		});
		await vi.waitFor(() => expect(blocksOf(c)[1]?.value).toBe('$3.50'));
		await vi.waitFor(() => expect(blocksOf(c)[4]?.items?.[0]?.rows?.[0]?.cells[7]?.t).toBe('staging'));
		const rows = blocksOf(c)[4]?.items?.[0]?.rows ?? [];
		expect(rows.map((x) => x.cells[0]?.pill)).toEqual(['g', 'r', 'a', 'c']);
		expect([rows[0]?.cells[5]?.t, rows[1]?.cells[5]?.t, rows[1]?.cells[6]?.t, rows[1]?.cells[7]?.t]).toEqual([
			'1.2.3.4',
			'—',
			'—',
			'Tag environment',
		]);
		rows[1]?.cells[7]?.act?.();
		expect((c as unknown as { tagging: () => unknown }).tagging()).toBeTruthy();
	});

	it('draws the account figures, the domains and the records with their chips', async () => {
		expect(
			blocksOf(make(DoAccountScreen, REPO, { cloudAccount: fixed({ state: 'error', message: 'x' }) }).c),
		).toEqual([]);
		const full = make(DoAccountScreen, REPO, {
			cloudAccount: fixed(
				answer({
					team: 'Kaizer',
					status: 'active',
					dropletLimit: 10,
					monthToDateUsage: '2.00',
					accountBalance: '5.00',
				}),
			),
		});
		await vi.waitFor(() =>
			expect(blocksOf(full.c).map((x) => x.value)).toEqual(['Kaizer', '10', '$2.00', '$5.00']),
		);
		const plain = make(DoAccountScreen, REPO, {
			cloudAccount: fixed(
				answer({ team: '', status: 'active', dropletLimit: 3, monthToDateUsage: '', accountBalance: '' }),
			),
		});
		await vi.waitFor(() => expect(blocksOf(plain.c).map((x) => x.value)).toEqual(['—', '3', '—', '—']));
		const z = make(CfDomainsScreen, REPO, {
			zones: fixed(
				answer([
					{ id: 'z1', name: 'a.test', status: 'active', plan: 'free', account: 'x' },
					{ id: 'z2', name: 'b.test', status: 'pending', plan: 'free', account: 'x' },
				]),
			),
		});
		await vi.waitFor(() =>
			expect(blocksOf(z.c)[0]?.items?.[0]?.rows?.map((x) => x.cells[0]?.pill)).toEqual(['g', 'a']),
		);
		const n = make(DnsScreen, REPO, {
			dns: fixed(
				answer([
					{ id: 'r1', type: 'A', name: 'example.test', content: '1.2.3.4', proxied: true, ttl: 1 },
					{ id: 'r2', type: 'MX', name: 'example.test', content: 'mx', proxied: null, ttl: 300 },
					{ id: 'r3', type: 'CNAME', name: 'w.example.test', content: 'x', proxied: false, ttl: 1 },
				]),
			),
		});
		await vi.waitFor(() => expect(blocksOf(n.c)[0]?.items?.[0]?.rows?.length).toBe(3));
		expect(
			blocksOf(n.c)[0]?.items?.[0]?.rows?.map((x) => [
				x.cells[3]?.t,
				x.cells[3]?.pill,
				x.cells[3]?.glow,
				x.cells[4]?.t,
			]),
		).toEqual([
			// R2 (G-18): proxied glows orange, DNS only is grey.
			['proxied', 'a', true, 'auto'],
			['—', undefined, undefined, '300'],
			['DNS only', 'm', false, 'auto'],
		]);
	});
});

describe('why a vendor screen shows nothing', () => {
	function state(inputs: Record<string, unknown>) {
		const router = { navigate: vi.fn(async () => true) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: Router, useValue: router },
				{ provide: ConsoleContext, useValue: { projectId: () => 'proj_1' } },
			],
		});
		TestBed.overrideComponent(VendorState, { set: { imports: [], template: '' } });
		const f = TestBed.createComponent(VendorState);
		f.componentRef.setInput('vendor', 'DigitalOcean');
		for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
		f.detectChanges();
		return { note: (f.componentInstance as unknown as { note: () => Block | null }).note(), router };
	}

	it('says the API is down, how to connect, what the vendor refused, or nothing while all is well', () => {
		expect(state({ failed: true }).note?.tone).toBe('r');
		const notConnected = state({ answer: { state: 'not-connected', message: 'No key.' } });
		expect(notConnected.note?.t).toBe('Not connected. No key.');
		notConnected.note?.act?.run();
		expect(notConnected.router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'settings'], {
			queryParams: { tab: 'connections' },
		});
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const denied = state({ answer: { state: 'error', message: 'DigitalOcean refused GET /v2/volumes (403).' } });
		expect(denied.note).toMatchObject({ k: 'denied', endpoint: '/v2/volumes' });
		denied.note?.act?.run();
		expect(open).toHaveBeenCalled();
		open.mockRestore();
		expect(state({ answer: { state: 'error', message: 'You are not allowed to perform this.' } }).note?.k).toBe(
			'banner',
		);
		expect(state({ answer: { state: 'error', message: 'Timeout.' } }).note?.t).toBe(
			'DigitalOcean answered with an error. Timeout.',
		);
		expect(state({ answer: { state: 'ok', data: [] } }).note).toBeNull();
	});
});
