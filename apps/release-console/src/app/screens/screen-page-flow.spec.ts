import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ScreenPage } from './screen-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { KitChoice } from '../kit/page-action';
import type { ConsoleMenu, PlanLock, ScreenInfo } from '../menu/menu.types';

/** The page's members these tests use (protected on the component). */
interface Page {
	titleVendor: () => string | undefined;
	crumbParts: () => string[];
	title: () => string;
	icon: () => string;
	isLater: () => boolean;
	envDependent: () => boolean;
	envs: () => unknown[];
	deskTabs: () => Array<{ key: string }>;
	moreTabs: () => number;
	phoneTabs: () => Array<{ key: string }>;
	tabsOpen: { set(v: boolean): void; (): boolean };
	notes: () => Array<{ k: string; t?: string; empty?: { title: string } }>;
	vendorLogo(v: string): string;
	tabs: () => Array<{ key: string; off: string | null; part: string | null; plan: PlanLock | null }>;
	tabKey: () => string;
	envTabs: () => boolean;
	live: () => boolean;
	productScreens: { data: () => unknown };
	product: () => boolean;
	productVendor: () => string;
	envOnServer: () => boolean;
	deployOnServer: () => boolean;
	laterVendor: () => string | null;
	openTab(key: string): void;
	pickOpen: { set(v: boolean): void; (): boolean };
	pickText(pk: KitChoice): string;
	choosePick(pk: KitChoice, value: string): void;
	closeLists(): void;
	pageAction: { actions: { set(v: Array<{ t: string; primary?: boolean; run: () => void }>): void } };
	titleActions: () => Array<{ t: string }>;
}

const lock = (feature: string): PlanLock => ({ feature, needs: 'Pro', tier: 'pro' });
const screen = (states: Record<string, string>, more: Partial<ScreenInfo> = {}): ScreenInfo => ({
	label: 'Screen',
	states,
	off: false,
	tip: null,
	part: null,
	offStates: null,
	partStates: null,
	captions: {},
	...more,
});
const MENU: ConsoleMenu = {
	menu: [
		{ label: 'Ship', subs: [{ label: null, items: ['pulls', 'deploy'] }] },
		{ label: 'Cloud', vendor: 'digitalocean', subs: [{ label: 'Servers', items: ['droplets', 'later-do-x'] }] },
		{ label: 'Run', subs: [{ label: null, items: ['many'] }] },
	],
	aliases: {},
	later: ['pulls'],
	screens: {
		overview: screen({ main: 'Overview' }),
		pulls: screen({ list: 'List', creating: 'Creating' }),
		deploy: screen({ local: 'Local', staging: 'Staging' }),
		droplets: screen(
			{ list: 'List', region: 'Region', hidden: '' },
			{
				offStates: { region: 'Not yet' },
				partStates: { list: 'Part of it' },
				planStates: { list: lock('f1') },
				plan: lock('f2'),
			},
		),
		'later-do-x': screen({ a: 'A' }, { offStates: { a: 'Later' }, captions: { list: 'Its screens come later.' } }),
		many: screen(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`t${i}`, `Tab ${i}`]))),
	},
};
const REPO = {
	name: 'shop',
	sourceCode: { vendor: 'github' },
	environments: [
		{ name: 'local', cloudId: null },
		{ name: 'staging', cloudId: 'c1' },
	],
};

function make(
	inputs: Record<string, unknown>,
	options: { menu?: ConsoleMenu | null; repo?: unknown; env?: string; read?: 'pending' | 'done' | 'failed' } = {},
) {
	const api = {
		productTab: vi.fn(async () => ({
			state: 'ok',
			data: {
				type: 'view',
				view: {
					facts: [
						['f1', 'on', 'ok'],
						['f2', 'off', null],
					],
				},
			},
		})),
		productScreens: vi.fn(async () => ({
			droplets: { tabs: ['list'], forms: [], vendor: 'digitalocean' },
			pulls: { tabs: [], forms: ['create'], vendor: 'cloudflare' },
		})),
	};
	const router = { navigate: vi.fn(async () => true) };
	const menu = 'menu' in options ? options.menu : MENU;
	const repo = 'repo' in options ? options.repo : REPO;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'proj_1',
					repoId: () => 'shop',
					repoMenu: () => menu,
					project: () => ({ name: 'Saha Textile' }),
					repo: () => repo,
					environments: () => (repo as { environments?: unknown[] } | null)?.environments ?? [],
					projects: {
						isPending: () => (options.read ?? 'done') === 'pending',
						isSuccess: () => (options.read ?? 'done') === 'done',
					},
				},
			},
		],
	});
	TestBed.overrideComponent(ScreenPage, { set: { imports: [], template: '' } });
	TestBed.inject(ConsoleState).setEnvironment(options.env ?? 'local');
	const fixture = TestBed.createComponent(ScreenPage);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Page, api, router };
}

describe('a repository screen', () => {
	it('names where the screen sits, and the provider of a screen still to come', () => {
		expect(make({ screen: 'droplets' }).c.crumbParts()).toEqual(['Saha Textile', 'shop', 'Cloud', 'Servers']);
		expect(make({ screen: 'pulls' }).c.crumbParts()).toEqual(['Saha Textile', 'shop', 'Ship']);
		expect(make({}).c.crumbParts()).toEqual(['Saha Textile', 'shop']);
		expect(make({ screen: 'droplets' }, { menu: null }).c.crumbParts()).toEqual(['Saha Textile', 'shop']);
		expect(make({ screen: 'droplets' }, { repo: null }).c.crumbParts()).toEqual([
			'Saha Textile',
			'Cloud',
			'Servers',
		]);
		expect(make({ screen: 'pulls' }).c.title()).toBe('Screen');
		expect(make({ screen: 'pulls' }).c.icon()).toBe('tabler/git-pull-request');
		expect(make({ screen: 'nowhere' }).c.title()).toBe('Not in this repository');
		expect(make({ screen: 'nowhere' }, { read: 'pending' }).c.title()).toBe('');
		expect(make({ screen: 'pulls' }).c.isLater()).toBe(true);
		expect(make({ screen: 'pulls' }, { menu: null }).c.isLater()).toBe(false);
		expect(make({ screen: 'later-do-x' }).c.titleVendor()).toBe('digitalocean');
		expect(make({ screen: 'later-none' }).c.titleVendor()).toBeUndefined();
		expect(make({ screen: 'pulls' }).c.titleVendor()).toBeUndefined();
	});

	it('lists the tabs with their states and plan locks, and opens the first one that is on', async () => {
		const { c, router } = make({ screen: 'droplets', tab: 'region' });
		// A tab that is off is left out, as in the approved frames.
		expect(c.tabs().map((t) => t.key)).toEqual(['list']);
		// Until the plan is read, every lock shows.
		expect(c.tabs()[0]?.plan).toEqual(lock('f1'));
		await vi.waitFor(() => expect(c.tabs()[0]?.plan).toBeNull());
		expect(c.tabs()[0]).toMatchObject({ off: null, part: 'Part of it' });
		expect(c.tabKey()).toBe('list');
		c.tabsOpen.set(true);
		c.openTab('list');
		expect(c.tabsOpen()).toBe(false);
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'list' },
			queryParamsHandling: 'merge',
		});
		const pulls = make({ screen: 'pulls' });
		expect(pulls.c.tabs()[0]?.plan).toBeNull();
		expect(make({ screen: 'later-do-x' }).c.tabKey()).toBe('');
		expect(make({ screen: 'nowhere' }).c.tabs()).toEqual([]);
	});

	it('says which tabs have live data', () => {
		expect(make({}).c.live()).toBe(true);
		expect(make({ screen: 'droplets' }).c.live()).toBe(true);
		expect(make({ screen: 'pulls' }).c.live()).toBe(true);
		expect(make({ screen: 'pulls', tab: 'creating' }).c.live()).toBe(false);
		expect(make({ screen: 'later-do-x' }).c.live()).toBe(false);
		expect(make({ screen: 'deploy', tab: 'staging' }).c.live()).toBe(true);
		expect(make({ screen: 'deploy' }, { repo: null }).c.live()).toBe(false);
	});

	it('draws a tab from the live product reads, with its vendor', async () => {
		const droplets = make({ screen: 'droplets' });
		await vi.waitFor(() => expect(droplets.c.productScreens.data()).toBeTruthy());
		expect(droplets.c.product()).toBe(true);
		expect(droplets.c.productVendor()).toBe('digitalocean');
		const creating = make({ screen: 'pulls', tab: 'creating' });
		await vi.waitFor(() => expect(creating.c.productScreens.data()).toBeTruthy());
		expect(creating.c.product()).toBe(true);
		expect(creating.c.productVendor()).toBe('cloudflare');
		const list = make({ screen: 'pulls' });
		await vi.waitFor(() => expect(list.c.productScreens.data()).toBeTruthy());
		expect(list.c.product()).toBe(false);
		const deploy = make({ screen: 'deploy' });
		await vi.waitFor(() => expect(deploy.c.productScreens.data()).toBeTruthy());
		expect(deploy.c.product()).toBe(false);
		expect(deploy.c.productVendor()).toBe('digitalocean');
	});

	it('repeats one button by the title: the first main one, or the first that starts something', () => {
		const { c } = make({ screen: 'droplets' });
		const run = () => undefined;
		c.pageAction.actions.set([{ t: 'Delete image', run }]);
		expect(c.titleActions()).toEqual([]);
		c.pageAction.actions.set([
			{ t: 'Delete image', run },
			{ t: 'Start garbage collection', run },
			{ t: 'Save', primary: true, run },
		]);
		expect(c.titleActions().map((a) => a.t)).toEqual(['Start garbage collection']);
		c.pageAction.actions.set([{ t: 'Reboot', primary: true, run }]);
		expect(c.titleActions().map((a) => a.t)).toEqual(['Reboot']);
	});

	it('names the chosen item on the title’s pick, chooses from its list, and closes both lists with Escape', () => {
		const { c } = make({ screen: 'droplets' });
		const set = vi.fn();
		const pk: KitChoice = { label: 'Droplet', value: 'd1', options: [{ value: 'd1', label: 'web-1' }], set };
		expect(c.pickText(pk)).toBe('web-1');
		expect(c.pickText({ ...pk, value: null })).toBe('—');
		c.pickOpen.set(true);
		c.choosePick(pk, 'd1');
		expect(set).toHaveBeenCalledWith('d1');
		expect(c.pickOpen()).toBe(false);
		c.pickOpen.set(true);
		c.tabsOpen.set(true);
		c.closeLists();
		expect([c.pickOpen(), c.tabsOpen()]).toEqual([false, false]);
	});

	it('lets the environment switch pick Live deploy’s tab, and an address that names one picks it', () => {
		const deploy = make({ screen: 'deploy' });
		expect(deploy.c.envTabs()).toBe(true);
		expect(deploy.c.tabKey()).toBe('local');
		TestBed.inject(ConsoleState).setEnvironment('staging');
		expect(deploy.c.tabKey()).toBe('staging');
		expect(make({ screen: 'deploy', tab: 'local' }).c.tabKey()).toBe('local');
		expect(TestBed.inject(ConsoleState).environment()).toBe('local');
		make({ screen: 'deploy', tab: 'nowhere' }, { env: 'staging' });
		expect(TestBed.inject(ConsoleState).environment()).toBe('staging');
		expect(make({ screen: 'droplets', tab: 'region' }).c.envTabs()).toBe(false);
		expect(make({ screen: 'deploy' }, { repo: null }).c.envTabs()).toBe(false);
	});

	it('knows when the environment runs on a server, and which screens show the phone’s switch', () => {
		expect(make({}, { env: 'staging' }).c.envOnServer()).toBe(true);
		expect(make({}).c.envOnServer()).toBe(false);
		expect(make({}, { repo: null }).c.envOnServer()).toBe(false);
		const deploy = make({ screen: 'deploy', tab: 'staging' });
		expect(deploy.c.deployOnServer()).toBe(true);
		expect(make({ screen: 'deploy' }).c.deployOnServer()).toBe(false);
		expect(make({ screen: 'many' }).c.envDependent()).toBe(true);
		expect(make({ screen: 'pulls' }).c.envDependent()).toBe(false);
		expect(make({ screen: 'many' }).c.envs().length).toBe(2);
	});

	it('shows seven tabs at most on a desktop (the open one kept) and three chips around it on a phone', () => {
		const first = make({ screen: 'many' });
		expect(first.c.deskTabs().map((t) => t.key)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5']);
		expect(first.c.moreTabs()).toBe(3);
		expect(first.c.phoneTabs().map((t) => t.key)).toEqual(['t0', 't1', 't2']);
		const late = make({ screen: 'many', tab: 't7' });
		expect(late.c.deskTabs().map((t) => t.key)).toEqual(['t0', 't1', 't2', 't3', 't4', 't7']);
		expect(late.c.phoneTabs().map((t) => t.key)).toEqual(['t6', 't7', 't8']);
		expect(make({ screen: 'pulls' }).c.deskTabs().length).toBe(2);
		expect(make({ screen: 'pulls' }).c.moreTabs()).toBe(0);
	});

	it('notes a screen this repository lacks, a provider whose screens come later, and gives logos', () => {
		expect(make({ screen: 'nowhere' }).c.notes()[0]?.empty?.title).toContain('not in this repository');
		expect(make({ screen: 'nowhere' }, { read: 'pending' }).c.notes()).toEqual([]);
		expect(make({ screen: 'later-do-x' }).c.notes()[0]?.t).toBe('Screens later. Its screens come later.');
		expect(make({ screen: 'pulls' }).c.notes()).toEqual([]);
		const gitlab = { ...REPO, sourceCode: { vendor: 'gitlab' } };
		expect(make({ screen: 'pulls' }, { repo: gitlab }).c.notes()[0]?.t).toContain('GitLab screens later.');
		expect(
			make(
				{ screen: 'later-none' },
				{ menu: { ...MENU, screens: { ...MENU.screens, 'later-none': screen({ a: 'A' }) } } },
			).c.notes()[0]?.t,
		).toBe('Screens later. ');
		const c = make({}).c;
		expect(c.vendorLogo('digitalocean')).toContain('digital-ocean-icon');
		expect(c.vendorLogo('infisical')).toContain('selfhst/infisical');
	});

	it('notes a source-code vendor that has no Ship screens yet', () => {
		const gitlab = { ...REPO, sourceCode: { vendor: 'gitlab' } };
		expect(make({ screen: 'pulls' }, { repo: gitlab }).c.laterVendor()).toBe('GitLab');
		expect(make({ screen: 'droplets' }, { repo: gitlab }).c.laterVendor()).toBeNull();
		expect(make({ screen: 'pulls' }).c.laterVendor()).toBeNull();
		expect(make({ screen: 'pulls' }, { repo: null }).c.laterVendor()).toBeNull();
	});
});
