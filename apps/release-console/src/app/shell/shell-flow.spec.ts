import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import {
	MORE_GROUPS,
	RAIL,
	type PaletteKind,
	type PaletteRow,
	type RailItem,
	type SideRow,
	Shell,
	groupName,
	railKeyOf,
} from './shell';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { ConsoleSession } from '../data/session';
import { repositoryMenu } from '../menu/repo-menu';

import type { ConsoleMenu, MenuGroup } from '../menu/menu.types';
import type { Environment, Project, Repository } from '@saha-textile/release-console-contracts';

const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null, domains: [], secretsId: null, secretsPath: '', branch: '' },
	{
		name: 'staging',
		label: 'Staging',
		cloudId: 'digitalocean',
		domains: ['staging.example.com'],
		secretsId: null,
		secretsPath: '',
		branch: '',
	},
] as Environment[];
const REPO: Repository = {
	id: 'shop',
	name: 'shop',
	role: 'monorepo',
	sourceCode: { vendor: 'github', repository: 'own/shop', keyId: null },
	environments: ENVS,
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean', account: '', keyIds: [] }],
	edge: [{ id: 'cloudflare', vendor: 'cloudflare', account: '', zones: ['example.com'], keyIds: [] }],
	secrets: [{ id: 'infisical', vendor: 'infisical', account: '', keyIds: [] }],
	menus: ['payments'],
} as unknown as Repository;
const BARE: Repository = { ...REPO, id: 'bare', name: 'bare', role: '', cloud: [], edge: [], secrets: [], menus: [] };
const PROJECT = {
	id: 'proj_1',
	name: 'Saha Textile',
	workspace: 'saha-textile',
	repositories: [REPO],
	keys: [],
} as unknown as Project;
const OTHER = { ...PROJECT, id: 'proj_2', name: 'Other', repositories: [REPO, BARE] } as unknown as Project;

/** The shell's members these tests use (protected on the component). */
interface ShellView {
	envSwitch: () => boolean;
	envs: () => { name: string; label: string }[];
	attention: () => number;
	load: () => { loader: string; source: string; what: string };
	menu: () => ConsoleMenu | null;
	railRepo: () => { project: Project; repo: Repository } | null;
	pickProject: () => Project | null;
	openGroup: () => MenuGroup | null;
	railOn: () => string;
	railItems: () => (RailItem | null)[];
	phoneList: { set(v: string | null): void; (): string | null };
	phoneTab: () => string;
	back: () => string;
	listTitle: () => string;
	listGroups: () => { label: string; rows: PaletteRow[] }[];
	moreRows: () => { key: string; label: string; small: string; logo: boolean }[];
	palette: { set(v: PaletteKind | null): void; (): PaletteKind | null };
	query: { set(v: string): void; (): string };
	active: { set(v: number): void; (): number };
	scope: () => string;
	paletteGroups: () => { label: string; rows: PaletteRow[] }[];
	paletteRows: () => PaletteRow[];
	hits: () => PaletteRow[];
	planLock(key: string): unknown;
	screen(key: string): unknown;
	groupOf(key: string): MenuGroup | null;
	badge(item: RailItem): number;
	go(link: string[], query?: Record<string, string>): void;
	goScreen(key: string): void;
	openRail(item: RailItem): void;
	openEnv(name: string): void;
	me: () => { name: string } | null;
	side: () => { groups: { rows: SideRow[] }[] };
	openBell(): void;
	openPhoneTab(key: string): void;
	openBack(): void;
	openMore(key: string): void;
	openPalette(kind: PaletteKind): void;
	closePalette(): void;
	run(row: PaletteRow | undefined): void;
	rowIndex(row: PaletteRow): number;
	onPaletteKey(e: KeyboardEvent): void;
	onKey(e: KeyboardEvent): void;
}

function make(attention: { projectId: string; name: string; count: number }[] = []) {
	const level = signal<'console' | 'project' | 'repository'>('repository');
	const page = signal('overview');
	const tab = signal<string | null>(null);
	const repo = signal<Repository | null>(REPO);
	const project = signal<Project | null>(PROJECT);
	const projectId = signal<string | null>('proj_1');
	const repoId = signal<string | null>('shop');
	const environments = signal<Environment[]>(ENVS);
	const menuOverride = signal<ConsoleMenu | null | undefined>(undefined);
	const projects = signal<{ projects: Project[] } | undefined>({ projects: [PROJECT, OTHER] });
	const ctx = {
		level,
		page,
		tab,
		repo,
		project,
		projectId,
		repoId,
		environments,
		menuOverride,
		repoMenu: computed(() => {
			const forced = menuOverride();
			if (forced !== undefined) return forced;
			const r = repo();
			return r ? repositoryMenu(r) : null;
		}),
		projects: { data: projects },
	};
	const api = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
		get: (target, key: string) => (target[key] ??= vi.fn(async () => (key === 'attentionCounts' ? attention : {}))),
	});
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConsoleContext, useValue: ctx },
			{ provide: Router, useValue: router },
		],
	});
	TestBed.overrideComponent(Shell, { set: { imports: [], template: '', templateUrl: undefined } });
	const state = TestBed.inject(ConsoleState);
	state.setEnvironment('production');
	const fixture = TestBed.createComponent(Shell);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as ShellView, ctx, router, api, state, fixture, projects };
}
const key = (k: string, over: object = {}) =>
	({ key: k, preventDefault: vi.fn(), ...over }) as unknown as KeyboardEvent;
const item = (k: string) => RAIL.find((r) => r?.key === k) as RailItem;
const firstOf = (c: ShellView, rail: string) => c.groupOf(rail)?.subs[0]?.items[0] as string;

describe('the rail of the approved frames', () => {
	it('names the cell of every kind of menu group, and a group by its provider on the phone', () => {
		const g = (label: string, own = false) => ({ label, own, subs: [] }) as unknown as MenuGroup;
		expect(railKeyOf(g('shop', true))).toBe('shop');
		expect(railKeyOf(g('Cloud · DigitalOcean'))).toBe('cloud');
		expect(railKeyOf(g('Edge · Cloudflare'))).toBe('edge');
		expect(['Ship', 'Watch', 'Run', 'Governance'].map((l) => railKeyOf(g(l)))).toEqual([
			'ship',
			'watch',
			'run',
			'govern',
		]);
		expect(railKeyOf(g('Secrets · Infisical Cloud'))).toBe('');
		expect(groupName(g('shop', true))).toBe('Shop');
		expect(groupName(g('Cloud · DigitalOcean'))).toBe('DigitalOcean');
		expect(groupName(g('Run'))).toBe('Run');
		expect(MORE_GROUPS).toEqual(['cloud', 'edge', 'govern', 'shop']);
	});

	it('lights the cell of the open screen: none at the console, Overview at the project, the group in a repository', () => {
		const { c, ctx } = make();
		expect(c.railOn()).toBe('overview');
		ctx.page.set('settings');
		expect(c.railOn()).toBe('settings');
		ctx.page.set('pulls');
		expect(c.railOn()).toBe('ship');
		expect(c.openGroup()?.label).toBe('Ship');
		// Secrets sits in Run and in its own group; the rail lights Run, as the frames do.
		ctx.page.set('secrets');
		expect(c.railOn()).toBe('run');
		// Images sits in Ship › Packages and in the cloud's group; it belongs to the cloud, as its crumb does.
		ctx.page.set('images');
		expect(c.railOn()).toBe('cloud');
		expect(c.back()).toBe('DigitalOcean');
		ctx.page.set('not-a-screen');
		expect(c.railOn()).toBe('overview');
		ctx.level.set('project');
		expect(c.railOn()).toBe('overview');
		ctx.level.set('console');
		expect(c.railOn()).toBe('');
	});

	it('shows a cell only for groups the repository has, and every cell before any menu is read', () => {
		const { c, ctx, projects } = make();
		expect(c.railItems().filter(Boolean).length).toBe(9);
		ctx.repo.set(BARE);
		ctx.project.set(OTHER);
		expect(c.railItems().filter((r) => r?.key === 'cloud' || r?.key === 'edge' || r?.key === 'shop')).toEqual([]);
		ctx.repo.set(null);
		ctx.project.set(null);
		projects.set(undefined);
		expect(c.railRepo()).toBeNull();
		expect(c.railItems().length).toBe(RAIL.length);
		ctx.page.set('pulls');
		expect(c.openGroup()).toBeNull();
	});

	it('badges Ship and Run with their screen counts and Watch with what needs the owner', async () => {
		const { c, ctx } = make([
			{ projectId: 'proj_1', name: 'Saha Textile', count: 2 },
			{ projectId: 'proj_2', name: 'Other', count: 3 },
		]);
		await vi.waitFor(() => expect(c.attention()).toBe(2));
		expect(c.badge(item('ship'))).toBe(16);
		// Run counts its screens, Fleet, Server agents, Layout and Load balancing among them.
		expect(c.badge(item('run'))).toBe(22);
		expect(c.badge(item('watch'))).toBe(2);
		expect(c.badge(item('cloud'))).toBe(0);
		ctx.projectId.set(null);
		expect(c.attention()).toBe(5);
		ctx.repo.set(BARE);
		ctx.project.set(OTHER);
		expect(c.badge(item('ship'))).toBe(16);
		c.openPalette('repo');
		expect(c.paletteRows()[2]?.path).toBe('own/shop');
		ctx.repo.set(null);
		ctx.project.set(null);
		ctx.menuOverride.set(null);
		expect(c.badge(item('ship'))).toBe(16);
		ctx.menuOverride.set({ menu: [], screens: {}, aliases: {}, later: [] });
		expect(c.badge(item('ship'))).toBe(0);
	});

	it('opens a group as the palette, and Overview and Settings as the page of the level', () => {
		const { c, ctx, router } = make();
		c.openRail(item('ship'));
		expect(c.palette()).toBe('group:ship');
		const rows = c.paletteRows();
		expect(rows.length).toBe(16);
		expect(c.paletteGroups().map((g) => g.label)).toEqual(['Code', 'Release', 'Plan', 'Packages']);
		c.query.set('pull');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Pull requests']);
		c.openRail(item('overview'));
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview'], {
			queryParams: {},
		});
		expect(c.palette()).toBeNull();
		ctx.level.set('project');
		c.openRail(item('settings'));
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'settings'], { queryParams: {} });
		ctx.level.set('console');
		c.openRail(item('settings'));
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'settings'], { queryParams: {} });
		c.openRail(item('overview'));
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'projects'], { queryParams: {} });
		ctx.level.set('project');
		ctx.projectId.set(null);
		c.openRail(item('overview'));
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview'], {
			queryParams: {},
		});
	});

	it('opens the open project’s first repository from any page, and names an unnamed sub-group by its group', () => {
		const { c, ctx, fixture } = make();
		ctx.repo.set(null);
		c.openPalette('group:watch');
		fixture.detectChanges();
		expect(c.paletteGroups().at(-1)?.label).toBe('Watch');
		expect(c.paletteRows()[0]?.link.slice(0, 4)).toEqual(['/p', 'proj_1', 'r', 'shop']);
		expect(c.paletteRows()[0]?.path).toBe('Watch › Problems');
		c.closePalette();
		expect(c.paletteRows()).toEqual([]);
		expect(c.listGroups()).toEqual([]);
		const menu = repositoryMenu(REPO);
		const first = firstOf(c, 'ship');
		ctx.repo.set(REPO);
		ctx.menuOverride.set({
			...menu,
			screens: {
				...menu.screens,
				[first]: {
					...(menu.screens[first] as object),
					plan: { feature: 'x', needs: 'Pro plan', tier: 'pro' },
				} as never,
			},
		});
		c.openPalette('group:ship');
		expect(c.paletteRows()[0]?.kbd).toBe('Pro plan');
	});

	it('marks a plan lock or a later screen in the opened menu, and leaves out screens that are off', () => {
		const { c, ctx } = make();
		const menu = c.menu() as ConsoleMenu;
		const later = menu.later[0] as string;
		const locked = Object.entries(menu.screens).find(([, s]) => s.plan)?.[0];
		const forced: ConsoleMenu = {
			...menu,
			later: [firstOf(c, 'ship')],
			screens: {
				...menu.screens,
				[firstOf(c, 'run')]: { ...(menu.screens[firstOf(c, 'run')] as object), off: true } as never,
			},
		};
		ctx.menuOverride.set(forced);
		c.openPalette('group:ship');
		expect(c.paletteRows()[0]?.kbd).toBe('later');
		c.openPalette('group:run');
		expect(c.paletteRows().some((r) => r.link.at(-1) === firstOf(c, 'run'))).toBe(false);
		if (locked) {
			ctx.menuOverride.set(undefined);
			expect(c.planLock(locked)).toBeTruthy();
		}
		expect(later).toBeDefined();
		expect(c.planLock('not-a-screen')).toBeNull();
		c.openPalette('group:nothing');
		expect(c.paletteGroups()).toEqual([]);
		ctx.menuOverride.set({ ...menu, menu: [{ label: 'Governance', subs: [{ label: null, items: ['zzz'] }] }] });
		expect(c.moreRows()[1]?.small).toBe('zzz');
	});
});

describe('the person signed in', () => {
	it('is named in the top bar’s menu, in More and in Profile, and their session is known to be theirs', async () => {
		const { c, ctx, router, api } = make();
		expect(c.me()).toBeNull();
		c.openPalette('who');
		expect(c.paletteGroups()[0]?.label).toBe('You');
		const asha = { id: 'asha-1', name: 'Asha Roy', photo: null, email: 'asha@example.com', login: 'asha' };
		api['lockStatus']?.mockImplementation(async () => ({ account: asha }));
		const session = TestBed.inject(ConsoleSession);
		session.set('token-1');
		await vi.waitFor(() => {
			TestBed.tick();
			expect(c.me()?.name).toBe('Asha Roy');
		});
		expect(session.person()).toEqual({ id: 'asha-1', typed: 'asha' });
		// The words they signed in with stay: the account is already known.
		session.belongsTo({ id: 'asha-1', typed: 'asha@example.com' });
		TestBed.tick();
		expect(session.person()?.typed).toBe('asha@example.com');
		expect(c.paletteGroups()[0]?.label).toBe('Asha Roy');
		expect(c.paletteRows()[0]).toMatchObject({ label: 'Profile', person: asha });
		expect(c.moreRows()[0]).toMatchObject({ label: 'Asha Roy', person: asha });
		c.openMore('profile');
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'profile'], { queryParams: {} });
		ctx.level.set('console');
		c.phoneList.set(null);
		const listed = c.side().groups[0]?.rows ?? [];
		expect(listed.filter((r) => r.person).map((r) => [r.label, r.person])).toEqual([['Profile', asha]]);
		session.clear();
		session.leave();
	});
});

describe('the top bar', () => {
	it('keeps one environment switch: live where the screen is about one environment, dimmed elsewhere', () => {
		const { c, ctx, state } = make();
		expect(state.environment()).toBe('local');
		expect(c.envs().map((e) => e.label)).toEqual(['Local', 'Staging']);
		expect(c.envSwitch()).toBe(false);
		c.openEnv('staging');
		expect(state.environment()).toBe('local');
		ctx.page.set('services');
		expect(c.envSwitch()).toBe(true);
		c.openEnv('staging');
		expect(state.environment()).toBe('staging');
		ctx.level.set('project');
		expect(c.envSwitch()).toBe(false);
		ctx.environments.set([]);
		expect(c.envs().map((e) => e.name)).toEqual(['local', 'staging', 'production']);
	});

	it('opens the project and repository pickers and the owner menu, each filtered by typing', () => {
		const { c, ctx, router, api } = make();
		c.openPalette('project');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Saha Textile', 'Other', 'Add a project', 'All projects']);
		expect(c.paletteRows()[0]?.kbd).toBe('open');
		expect(c.paletteRows()[1]?.path).toBe('saha-textile · 2 repos');
		c.query.set('add');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Add a project']);
		c.openPalette('repo');
		expect(c.paletteRows().map((r) => [r.label, r.kbd])).toEqual([
			['Project overview', '↵'],
			['shop', 'open'],
		]);
		ctx.repo.set(null);
		ctx.repoId.set(null);
		expect(c.paletteRows()[0]?.kbd).toBe('open');
		ctx.project.set(null);
		// On the console's own pages the picks name the project and repository the rail opens.
		expect(c.pickProject()?.name).toBe('Saha Textile');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Project overview', 'shop']);
		c.openPalette('who');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Profile', 'Lock now', 'Console settings']);
		c.run(c.paletteRows()[1]);
		expect(api['lockNow']).toHaveBeenCalled();
		expect(c.palette()).toBeNull();
		c.openPalette('who');
		c.run(c.paletteRows()[2]);
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'settings'], { queryParams: {} });
		c.run(undefined);
		projectsGone(ctx);
		c.openPalette('project');
		expect(c.paletteRows().map((r) => r.label)).toEqual(['Add a project', 'All projects']);
		expect(c.pickProject()).toBeNull();
		c.openPalette('repo');
		expect(c.paletteRows()).toEqual([]);
	});

	it('rings the bell to the open project’s Attention, or the console’s', () => {
		const { c, ctx, router } = make();
		c.openBell();
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'attention'], { queryParams: {} });
		ctx.projectId.set(null);
		c.openBell();
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'attention'], { queryParams: {} });
	});
});

function projectsGone(ctx: ReturnType<typeof make>['ctx']): void {
	(ctx.projects.data as unknown as { set(v: undefined): void }).set(undefined);
}

describe('the command palette (⌘K)', () => {
	it('searches only what the level can open and moves through the results with the keys', () => {
		const { c, router } = make();
		c.onKey(key('k', { metaKey: true }));
		expect(c.palette()).toBe('search');
		expect(c.paletteGroups()[0]?.label).toBe('Go to');
		c.query.set('secret');
		expect(c.paletteGroups()[0]?.label).toBe('In shop');
		const n = c.paletteRows().length;
		expect(n).toBeGreaterThan(0);
		expect(c.paletteRows()[0]?.link.slice(0, 4)).toEqual(['/p', 'proj_1', 'r', 'shop']);
		c.onPaletteKey(key('ArrowDown'));
		expect(c.active()).toBe(1 % n);
		c.onPaletteKey(key('ArrowUp'));
		c.onPaletteKey(key('ArrowUp'));
		expect(c.active()).toBe(n - 1);
		expect(c.rowIndex(c.paletteRows()[n - 1] as PaletteRow)).toBe(n - 1);
		c.onPaletteKey(key('Enter'));
		expect(router.navigate).toHaveBeenCalled();
		c.openPalette('search');
		c.query.set('zzzz-no-such-thing');
		c.onPaletteKey(key('ArrowDown'));
		c.onPaletteKey(key('ArrowUp'));
		expect(c.active()).toBe(0);
		c.onPaletteKey(key('Tab'));
		c.onKey(key('Escape'));
		expect(c.palette()).toBeNull();
		c.onKey(key('K', { ctrlKey: true }));
		expect(c.palette()).toBe('search');
		c.onKey(key('x'));
		expect(c.palette()).toBe('search');
	});

	it('names a hit by the alias it matched', () => {
		const { c } = make();
		c.openPalette('search');
		c.query.set('who did what');
		expect(c.paletteRows().some((r) => r.path.includes('“'))).toBe(true);
	});

	it('searches the project’s pages, settings tabs and repositories, then the console’s, with their icons', () => {
		const { c, ctx } = make();
		ctx.level.set('project');
		ctx.page.set('settings');
		expect(c.load().source).toBe('the console');
		expect(c.scope()).toBe('Saha Textile');
		c.query.set('keys');
		expect(c.hits().some((h) => h.query['tab'] === 'connections')).toBe(true);
		c.query.set('shop');
		expect(c.hits().some((h) => h.link.length > 3 && h.icon === 'tabler/brand-git')).toBe(true);
		c.query.set('environments');
		expect(c.hits().every((h) => h.icon)).toBe(true);
		c.query.set('repositories');
		expect(c.hits().some((h) => h.link[2] === 'settings' && h.query['tab'] === 'repositories')).toBe(true);
		ctx.project.set(null);
		expect(c.scope()).toBe('this project');
		c.query.set('audit');
		expect(c.hits().every((h) => h.link[0] === '/console')).toBe(true);
		ctx.level.set('console');
		expect(c.scope()).toBe('the console');
		ctx.repo.set(null);
		ctx.level.set('repository');
		expect(c.scope()).toBe('this repository');
	});
});

describe('the phone app', () => {
	it('shows the tab of the open screen and opens Ship, Watch and Run as lists of their screens', () => {
		const { c, ctx, router } = make();
		expect(c.phoneTab()).toBe('overview');
		ctx.page.set('pulls');
		expect(c.phoneTab()).toBe('ship');
		ctx.page.set('droplets');
		expect(c.phoneTab()).toBe('more');
		// Watch opens Alerts (P7) and Run opens Fleet (P1); tapped again there, their lists (owner, 7 Dec 2026).
		c.openPhoneTab('run');
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'fleet'], { queryParams: {} });
		c.openPhoneTab('watch');
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'alerts'], {
			queryParams: {},
		});
		expect(c.phoneList()).toBeNull();
		ctx.page.set('alerts');
		expect(c.phoneTab()).toBe('watch');
		// Alerts draws its own top on the phone (D3), as the Fleet pages do.
		expect((c as unknown as { ownTop: () => boolean }).ownTop()).toBe(true);
		c.openPhoneTab('watch');
		expect(c.phoneList()).toBe('watch');
		expect(c.phoneTab()).toBe('watch');
		expect(c.listTitle()).toBe('Watch');
		expect(
			c
				.listGroups()
				.map((g) => g.label)
				.slice(0, 3),
		).toEqual(['Problems', 'Performance', 'Availability']);
		const row = c.listGroups()[0]?.rows[0] as PaletteRow;
		c.run(row);
		expect(router.navigate).toHaveBeenLastCalledWith(row.link, { queryParams: {} });
		expect(c.phoneList()).toBeNull();
		c.openPhoneTab('more');
		expect(c.listTitle()).toBe('More');
		expect(c.listGroups()).toEqual([]);
		expect(c.phoneTab()).toBe('more');
		c.openPhoneTab('overview');
		expect(c.phoneList()).toBeNull();
		expect(router.navigate).toHaveBeenLastCalledWith(['/p', 'proj_1', 'r', 'shop', 'overview'], {
			queryParams: {},
		});
		ctx.level.set('console');
		c.openPhoneTab('overview');
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'projects'], { queryParams: {} });
	});

	it('lists More as the approved frame: the other groups, Settings and Lock now', () => {
		const { c, ctx, router, api } = make();
		const more = c.moreRows();
		expect(more.map((r) => r.label)).toEqual([
			'Profile',
			'Cloud · DigitalOcean',
			'Edge · Cloudflare',
			'Governance',
			'Shop',
			'Settings',
			'Lock now',
		]);
		expect(more[1]?.small).toMatch(/^\d+ screens$/);
		expect(more[3]?.small).toBe('who has access, audit, privacy requests, costs and quotas');
		c.openMore('cloud');
		expect(c.listTitle()).toBe('DigitalOcean');
		// Inside a repository, More › Settings is Console settings (owner, 7 Dec 2026).
		c.openMore('settings');
		expect(router.navigate).toHaveBeenLastCalledWith(['/console', 'settings'], { queryParams: {} });
		c.openMore('lock');
		expect(api['lockNow']).toHaveBeenCalled();
		c.phoneList.set('nothing');
		expect(c.listTitle()).toBe('More');
		ctx.repo.set(BARE);
		ctx.project.set(OTHER);
		expect(c.moreRows().map((r) => r.key)).toEqual(['profile', 'govern', 'settings', 'lock']);
	});

	it('names the group above a screen and goes back to its list', () => {
		const { c, ctx } = make();
		expect(c.back()).toBe('');
		ctx.page.set('settings');
		expect(c.back()).toBe('Settings');
		c.openBack();
		expect(c.phoneList()).toBe('more');
		ctx.page.set('droplets');
		expect(c.back()).toBe('DigitalOcean');
		c.openBack();
		expect(c.phoneList()).toBe('cloud');
		ctx.page.set('not-a-screen');
		expect(c.back()).toBe('');
		ctx.level.set('project');
		expect(c.back()).toBe('');
		ctx.level.set('console');
		expect(c.back()).toBe('Console');
	});
});

describe('the loader of each screen', () => {
	it('names the source of every screen in the menu, and a known or a plain loader elsewhere', () => {
		const { c, ctx } = make();
		const menu = c.menu() as ConsoleMenu;
		const seen = new Set<string>();
		for (const g of menu.menu)
			for (const sub of g.subs)
				for (const key of sub.items) {
					ctx.page.set(key);
					ctx.tab.set(null);
					const plain = c.load();
					ctx.tab.set(Object.keys(menu.screens[key]?.states ?? {})[1] ?? 'nope');
					seen.add(`${plain.source}|${c.load().what !== ''}`);
				}
		expect(seen.size).toBeGreaterThan(3);
		for (const page of ['overview', 'settings', 'not-a-screen']) {
			ctx.page.set(page);
			expect(c.load().source).toBeTruthy();
		}
		ctx.level.set('console');
		ctx.page.set('some-new-page');
		expect(c.load()).toMatchObject({ loader: 'boot', source: 'the console', what: 'some new page' });
	});

	it('words own, Ship and Shop groups without a repository, and keeps the environment it has', () => {
		const { c, ctx, state, fixture } = make();
		const menu = (groups: object[]): ConsoleMenu =>
			({
				menu: groups,
				screens: { a: { label: 'A', states: {} }, b: { label: 'B', states: { x: 'X' } } },
				later: [],
			}) as unknown as ConsoleMenu;
		ctx.repo.set(null);
		ctx.menuOverride.set(
			menu([
				{ label: 'Mine', own: true, subs: [{ items: ['a'] }] },
				{ label: 'Ship', subs: [{ items: ['b'] }] },
				{ label: 'Shop', subs: [{ items: ['c'] }] },
			]),
		);
		ctx.page.set('a');
		expect(c.load().source).toBe('the repository');
		ctx.page.set('b');
		expect(c.load().source).toBe('GitHub');
		ctx.page.set('c');
		expect(c.load().source).toBe('the shop');
		// Schedules, in Run, reads the shop's API of the environment the switch is on.
		ctx.page.set('cron');
		expect(c.load().source).toBe('the shop');
		expect(c.screen('a')).toBeTruthy();
		ctx.environments.set([]);
		state.setEnvironment('production');
		fixture.detectChanges();
		expect(state.environment()).toBe('production');
		ctx.menuOverride.set(null);
		expect(c.screen('a')).toBeUndefined();
	});

	it('goes nowhere without a repository to open', () => {
		const { c, ctx, router, projects } = make();
		ctx.repo.set(null);
		ctx.project.set(null);
		projects.set({ projects: [] });
		const calls = router.navigate.mock.calls.length;
		c.goScreen('overview');
		c.openRail(item('ship'));
		expect(c.paletteRows()).toEqual([]);
		expect(router.navigate.mock.calls.length).toBe(calls);
	});
});

describe('⌘K actions (brief D2.7)', () => {
	interface Acts {
		actionRows: () => PaletteRow[];
		restarting: { (): string | null; set(v: string | null): void };
		labelParts(row: PaletteRow): [string, string, string];
	}
	it('offers restart, errors and the page of each container on this Mac; a restart asks the device check', async () => {
		const { c, api, state, ctx } = make();
		const a = c as unknown as ShellView & Acts;
		api['docker'] = vi.fn(async () => ({
			containers: [
				{ name: 'saha-textile-api', state: 'running' },
				{ name: 'saha-textile-old', state: 'exited' },
			],
		}));
		state.setEnvironment('local');
		c.openPalette('search');
		c.query.set('rest');
		await vi.waitFor(() => expect(a.actionRows().map((r) => r.label)).toEqual(['Restart api on this Mac']));
		expect(c.paletteGroups().map((g) => g.label)).toEqual(['Actions', 'Go to']);
		const restart = a.actionRows()[0] as PaletteRow;
		expect([restart.kbd, restart.path]).toEqual(['device check', 'Local']);
		expect(a.labelParts(restart)).toEqual(['Restart ', 'api', ' on this Mac']);
		expect(a.labelParts({ ...restart, bold: undefined })).toEqual(['Restart api on this Mac', '', '']);
		expect(a.labelParts({ ...restart, bold: 'nope' })).toEqual(['Restart api on this Mac', '', '']);
		c.run(restart);
		expect(a.restarting()).toEqual({ name: 'saha-textile-api', server: 'this Mac', host: null });
		expect(c.palette()).toBeNull();
		c.openPalette('search');
		c.query.set('logs');
		expect(a.actionRows()[0]).toMatchObject({
			label: 'Logs · api · errors only',
			link: ['/p', 'proj_1', 'r', 'shop', 'tail'],
			query: { tab: 'errors', container: 'saha-textile-api' },
		});
		c.query.set('open');
		expect(a.actionRows()[0]?.query).toEqual({ server: 'mac', container: 'saha-textile-api' });
		// One letter, a server's environment, or a project page: no actions.
		c.query.set('r');
		expect(a.actionRows()).toEqual([]);
		c.query.set('rest');
		state.setEnvironment('staging');
		expect(a.actionRows()).toEqual([]);
		// A server's environment: each server's running containers, from its agent (owner, 7 Dec 2026).
		api['agents'] = vi.fn(async () => ({
			everyMs: 30_000,
			agents: [
				{
					environment: 'staging',
					server: 'app-1',
					silent: false,
					frame: {
						containers: [
							{ name: 'saha-textile-worker-1', state: 'running' },
							{ name: 'saha-textile-old-1', state: 'exited' },
						],
					},
				},
				{ environment: 'staging', server: 'db-1', silent: false, frame: null },
				{
					environment: 'staging',
					server: 'app-2',
					silent: true,
					frame: { containers: [{ name: 'saha-textile-api-1', state: 'running' }] },
				},
				{
					environment: 'production',
					server: 'web-1',
					frame: { containers: [{ name: 'x', state: 'running' }] },
				},
			],
		}));
		c.closePalette();
		c.openPalette('search');
		c.query.set('rest');
		await vi.waitFor(() =>
			expect(a.actionRows().map((r) => r.label)).toEqual(['Restart worker-1 on app-1', 'Restart api-1 on app-2']),
		);
		expect(a.labelParts(a.actionRows()[0] as PaletteRow)).toEqual(['Restart ', 'worker-1', ' on app-1']);
		// R3 #11: a silent agent's last reading may be old: its row says so, dimmed, and runs nothing.
		const silent = a.actionRows()[1] as PaletteRow;
		expect([silent.kbd, silent.act]).toEqual(['agent silent', 'off']);
		c.run(silent);
		expect(c.palette()).toBe('search');
		// Still the restart asked for before: the silent row asked nothing.
		expect(a.restarting()?.server).toBe('this Mac');
		c.run(a.actionRows()[0]);
		expect(a.restarting()).toEqual({
			name: 'saha-textile-worker-1',
			server: 'app-1',
			host: { environment: 'staging', server: 'app-1' },
		});
		c.openPalette('search');
		c.query.set('open');
		expect(a.actionRows()[0]?.query).toEqual({ server: 'app-1', container: 'saha-textile-worker-1' });
		c.query.set('rest');
		// An environment the repository does not name counts as this Mac's, with no label.
		state.setEnvironment('elsewhere');
		expect(a.actionRows()[0]?.path).toBe('');
		state.setEnvironment('local');
		ctx.project.set(null);
		expect(a.actionRows()).toEqual([]);
	});
});

describe('Tools in the top bar’s switch (round-7 brief Q11-A1)', () => {
	it('is a fourth entry after Production on Fleet and the Live map once its agent is linked; elsewhere it goes', async () => {
		const { c, ctx, state, fixture } = make();
		ctx.page.set('fleet');
		const names = () => c.envs().map((e) => e.name);
		expect(names()).toEqual(ENVS.map((e) => e.name));
		// The tools server's agent is linked (its environment, `tools`, reads like any other).
		await vi.waitFor(() =>
			expect(TestBed.inject(QueryClient).getQueryState(['agents', 'tools'])?.status).toBe('success'),
		);
		TestBed.inject(QueryClient).setQueryData(['agents', 'tools'], {
			everyMs: 30_000,
			agents: [{ environment: 'tools', server: 'saha-textile-tools' }],
		});
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(c.envs().at(-1)).toEqual({ name: 'tools', label: 'Tools' });
		});
		expect(names()).toEqual([...ENVS.map((e) => e.name), 'tools']);
		c.openEnv('tools');
		TestBed.tick();
		expect(state.environment()).toBe('tools');
		ctx.page.set('livemap');
		TestBed.tick();
		expect(state.environment()).toBe('tools');
		// Another screen has no Tools: the switch goes back to the repository's first environment.
		ctx.page.set('deploy');
		TestBed.tick();
		expect(names()).toEqual(ENVS.map((e) => e.name));
		expect(state.environment()).toBe(ENVS[0]?.name);
		// A project page, or a repository without environments, shows no Tools.
		ctx.page.set('fleet');
		ctx.level.set('project');
		expect(names()).not.toContain('tools');
		ctx.level.set('repository');
		ctx.environments.set([]);
		expect(names()).toEqual(['local', 'staging', 'production']);
	});
});
