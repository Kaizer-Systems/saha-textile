import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type TemplateRef, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { CONSOLE_PAGES, PROJECT_PAGES, type SideList, Shell } from './shell';
import { TabletList, type TabletPart, useTabletList } from './tablet-list';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { repositoryMenu } from '../menu/repo-menu';
import { Pwa } from '../pwa/pwa';

import type { Environment, Project, Repository } from '@saha-textile/release-console-contracts';

const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null, domains: [], secretsId: null, secretsPath: '', branch: '' },
] as Environment[];
const REPO: Repository = {
	id: 'shop',
	name: 'shop',
	role: 'monorepo',
	sourceCode: { vendor: 'github', repository: 'own/shop', keyId: null },
	environments: ENVS,
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean', account: '', keyIds: [] }],
	edge: [{ id: 'cloudflare', vendor: 'cloudflare', account: '', zones: ['example.com'], keyIds: [] }],
	secrets: [],
	menus: ['payments'],
} as unknown as Repository;
const BARE: Repository = { ...REPO, id: 'bare', name: 'bare', role: '', cloud: [], edge: [], menus: [] };
const PROJECT = {
	id: 'proj_1',
	name: 'Saha Textile',
	workspace: 'saha-textile',
	repositories: [REPO, BARE],
	keys: [],
} as unknown as Project;

/** The shell's members these tests use (protected on the component). */
interface TabletView {
	home: () => boolean;
	phoneList: { set(v: string | null): void; (): string | null };
	sideKey: () => string;
	sideTab: () => string;
	side: () => SideList;
	sidePart: () => TabletPart | null;
}

function make(attention: { projectId: string; name: string; count: number }[] = []) {
	const level = signal<'console' | 'project' | 'repository'>('repository');
	const page = signal('overview');
	const repo = signal<Repository | null>(REPO);
	const project = signal<Project | null>(PROJECT);
	const ctx = {
		level,
		page,
		tab: signal<string | null>(null),
		repo,
		project,
		projectId: signal<string | null>('proj_1'),
		repoId: signal<string | null>('shop'),
		environments: signal(ENVS),
		repoMenu: computed(() => {
			const r = repo();
			return r ? repositoryMenu(r) : null;
		}),
		projects: { data: signal({ projects: [PROJECT] }) },
	};
	const api = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
		get: (target, key: string) => (target[key] ??= vi.fn(async () => (key === 'attentionCounts' ? attention : {}))),
	});
	const router = { navigate: vi.fn(async () => true) };
	const pwa = { badge: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConsoleContext, useValue: ctx },
			{ provide: Router, useValue: router },
			{ provide: Pwa, useValue: pwa },
		],
	});
	TestBed.overrideComponent(Shell, { set: { imports: [], template: '', templateUrl: undefined } });
	TestBed.inject(ConsoleState).setEnvironment('local');
	const fixture = TestBed.createComponent(Shell);
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as TabletView;
	const list = fixture.debugElement.injector.get(TabletList);
	return { c, ctx, router, api, pwa, fixture, list };
}
const rows = (l: SideList) => l.groups.flatMap((g) => g.rows);
const labels = (l: SideList) => rows(l).map((r) => r.label);
const row = (l: SideList, label: string) => rows(l).find((r) => r.label === label);
const went = (router: { navigate: ReturnType<typeof vi.fn> }) => router.navigate.mock.calls.at(-1);

describe('the tablet split view’s list (D3b)', () => {
	it('lists the tab the owner opened, else the open screen’s group, else Home, and lights its tab', () => {
		const { c, ctx } = make();
		expect([c.sideKey(), c.sideTab()]).toEqual(['home', 'overview']);
		ctx.page.set('pulls');
		expect([c.sideKey(), c.sideTab()]).toEqual(['ship', 'ship']);
		ctx.page.set('images');
		expect([c.sideKey(), c.sideTab()]).toEqual(['cloud', 'more']);
		c.phoneList.set('watch');
		expect([c.sideKey(), c.sideTab()]).toEqual(['watch', 'watch']);
		c.phoneList.set('more');
		expect([c.sideKey(), c.sideTab()]).toEqual(['more', 'more']);
		c.phoneList.set(null);
		ctx.level.set('project');
		expect(c.sideKey()).toBe('home');
	});

	it('lists a group’s screens under their headings, the open one lit, each opening its screen', () => {
		const { c, ctx, router } = make();
		ctx.page.set('pulls');
		const ship = c.side();
		expect(ship.title).toBe('Ship');
		expect(ship.groups.length).toBeGreaterThan(1);
		expect(
			rows(ship)
				.filter((r) => r.on)
				.map((r) => r.id),
		).toEqual(['/p/proj_1/r/shop/pulls']);
		expect(rows(ship).every((r) => !r.logo && r.small === '' && r.icon)).toBe(true);
		row(ship, 'Pipelines')?.open();
		expect(went(router)).toEqual([['/p', 'proj_1', 'r', 'shop', 'pipeline'], { queryParams: {} }]);
		// A screen waiting for something says so where the chevron is.
		ctx.page.set('tail');
		expect(row(c.side(), 'Cache and CDN')?.kbd).toBe('later');
		expect(row(c.side(), 'Live logs')?.kbd).toBe('›');
	});

	it('sets a word in place of the chevron small, so the row’s name keeps its room (16 Dec)', () => {
		// "Web3 gateways (paid)" at the chevron's 18 px covered the row's name "Web3" in the tablet's Edge list.
		const html = readFileSync(join(process.cwd(), 'src/app/shell/shell.html'), 'utf8');
		const chevs = [...html.matchAll(/class="chev"\s+\[style\]="([^"]+)"/g)].map((m) => m[1]);
		expect(chevs).toEqual([
			"r.kbd === '›' ? null : 'font: 500 11.5px var(--f-mono); text-align: right; max-width: 110px'",
			"r.kbd === '↵' ? null : 'font: 500 11.5px var(--f-mono); text-align: right; max-width: 110px'",
		]);
	});

	it('lights no row while the list is of another level, and names a list it cannot find More', () => {
		const { c, ctx } = make();
		ctx.level.set('console');
		ctx.page.set('pulls');
		c.phoneList.set('ship');
		expect(rows(c.side()).some((r) => r.on)).toBe(false);
		c.phoneList.set('nothing');
		expect(c.side()).toEqual({ title: 'More', groups: [] });
	});

	it('lists More as the phone does: its rows open groups, Settings and Lock now', () => {
		const { c, api } = make();
		c.phoneList.set('more');
		const more = c.side();
		expect(more.title).toBe('More');
		expect(labels(more)).toEqual([
			'Profile',
			'Cloud · DigitalOcean',
			'Edge · Cloudflare',
			'Governance',
			'Shop',
			'Settings',
			'Lock now',
		]);
		expect(rows(more).every((r) => !r.on && r.kbd === '›')).toBe(true);
		expect(row(more, 'Cloud · DigitalOcean')?.logo).toBe(true);
		row(more, 'Cloud · DigitalOcean')?.open();
		expect(c.phoneList()).toBe('cloud');
		row(more, 'Lock now')?.open();
		expect(api['lockNow']).toHaveBeenCalled();
	});

	it('lists a repository’s Home as its rail: Overview, its groups (each opens its list) and Settings', () => {
		const { c, ctx, router } = make();
		const home = c.side();
		expect(home.title).toBe('shop');
		expect(labels(home)).toEqual([
			'Overview',
			'Ship',
			'Watch',
			'Run',
			'Cloud · DigitalOcean',
			'Edge · Cloudflare',
			'Shop',
			'Governance',
			'Settings',
		]);
		expect(
			rows(home)
				.filter((r) => r.on)
				.map((r) => r.id),
		).toEqual(['overview']);
		expect(
			rows(home)
				.filter((r) => r.logo)
				.map((r) => r.id),
		).toEqual(['cloud', 'edge']);
		row(home, 'Watch')?.open();
		expect(c.phoneList()).toBe('watch');
		row(home, 'Settings')?.open();
		expect(went(router)).toEqual([['/console', 'settings'], { queryParams: {} }]);
		ctx.page.set('settings');
		expect(
			rows(c.side())
				.filter((r) => r.on)
				.map((r) => r.id),
		).toEqual(['settings']);
		row(c.side(), 'Overview')?.open();
		expect(went(router)?.[0]).toEqual(['/p', 'proj_1', 'r', 'shop', 'overview']);
		ctx.repo.set(null);
		expect(c.side().title).toBe('Home');
	});

	it('lists a project’s pages and its repositories, and the console’s pages', () => {
		const { c, ctx, router } = make();
		ctx.level.set('project');
		ctx.page.set('audit');
		const project = c.side();
		expect(project.title).toBe('Saha Textile');
		expect(project.groups.map((g) => g.label)).toEqual(['', 'Repositories']);
		expect(labels(project)).toEqual([...PROJECT_PAGES.map(([, label]) => label), 'shop', 'bare']);
		expect(
			rows(project)
				.filter((r) => r.on)
				.map((r) => r.id),
		).toEqual(['audit']);
		expect(project.groups[1]?.rows.map((r) => r.small)).toEqual(['monorepo', 'own/shop']);
		row(project, 'Environments')?.open();
		expect(went(router)).toEqual([['/p', 'proj_1', 'environments'], { queryParams: {} }]);
		row(project, 'bare')?.open();
		expect(went(router)?.[0]).toEqual(['/p', 'proj_1', 'r', 'bare', 'overview']);
		// A project still being read lists the console's pages meanwhile.
		ctx.project.set(null);
		expect(c.side().title).toBe('Console');
		ctx.level.set('console');
		ctx.page.set('projects');
		const console = c.side();
		expect(labels(console)).toEqual(CONSOLE_PAGES.map(([, label]) => label));
		expect(
			rows(console)
				.filter((r) => r.on)
				.map((r) => r.id),
		).toEqual(['projects']);
		row(console, 'Audit (every project)')?.open();
		expect(went(router)?.[0]).toEqual(['/console', 'audit']);
	});

	it('shows a screen’s own list (Fleet’s containers) until the owner opens a tab’s list over it', () => {
		const { c, list } = make();
		const part = { title: 'Containers', rows: {} as TemplateRef<unknown> };
		list.part.set(part);
		expect(c.sidePart()).toBe(part);
		c.phoneList.set('ship');
		expect(c.sidePart()).toBeNull();
	});
});

describe('the installable app in the shell (P12)', () => {
	it('shows the install card on the Home pages only', () => {
		const { c, ctx } = make();
		expect(c.home()).toBe(true);
		ctx.page.set('pulls');
		expect(c.home()).toBe(false);
		ctx.level.set('console');
		ctx.page.set('projects');
		expect(c.home()).toBe(true);
		ctx.page.set('attention');
		expect(c.home()).toBe(false);
		ctx.level.set('project');
		ctx.page.set('overview');
		expect(c.home()).toBe(true);
	});

	it('puts what needs the owner in every project on the app icon, once it has been read', async () => {
		const { pwa, fixture } = make([
			{ projectId: 'proj_1', name: 'Saha Textile', count: 2 },
			{ projectId: 'proj_2', name: 'Other', count: 3 },
		]);
		expect(pwa.badge).not.toHaveBeenCalled();
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(pwa.badge).toHaveBeenCalledWith(5);
		});
		const none = make([]);
		await vi.waitFor(() => {
			none.fixture.detectChanges();
			expect(none.pwa.badge).toHaveBeenCalledWith(0);
		});
	});
});

describe('a screen’s own list for the tablet', () => {
	const part = { title: 'Containers', rows: {} as TemplateRef<unknown> };

	it('is set while the screen is open and gives one, and cleared when it closes', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [TabletList] });
		const list = TestBed.inject(TabletList);
		const on = signal(true);
		TestBed.runInInjectionContext(() => useTabletList(() => (on() ? part : null)));
		TestBed.tick();
		expect(list.part()).toBe(part);
		on.set(false);
		TestBed.tick();
		expect(list.part()).toBeNull();
		on.set(true);
		TestBed.tick();
		expect(list.part()).toBe(part);
		TestBed.resetTestingModule();
		expect(list.part()).toBeNull();
	});

	it('does nothing outside the shell', () => {
		TestBed.resetTestingModule();
		expect(() => TestBed.runInInjectionContext(() => useTabletList(() => part))).not.toThrow();
	});
});
