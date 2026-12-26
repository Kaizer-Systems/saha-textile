import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	computed,
	effect,
	inject,
	signal,
	viewChild,
} from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { ShipCards } from './ship-cards';
import { TabletList } from './tablet-list';
import { injectAgents } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { injectMe } from '../data/me';
import { ConsoleSession } from '../data/session';
import { drawsOwnTop, usesEnvironment } from '../kit/env';
import { KitIconDirective, iconifySrc } from '../kit/ic';
import { Viewport } from '../kit/viewport';
import { type ListItem, searchList, searchMenu } from '../menu/menu-search';
import { repositoryMenu } from '../menu/repo-menu';
import { InstallCard } from '../pwa/install-card';
import { Pwa } from '../pwa/pwa';
import { serviceName } from '../screens/fleet-pages';
import { FleetRestart } from '../screens/fleet-restart';
import { TOOLS_ENV, TOOLS_PAGES, injectToolsLinked } from '../screens/fleet-source';
import { injectPlanFeatures } from '../screens/product-screen';
import { type Restartable, restartHost } from '../screens/server-restart';
import { ConfirmHost } from '../shared/confirm-dialog';
import { CONSOLE_PAGE_ICONS, PROJECT_PAGE_ICONS, SETTINGS_TAB_ICONS, screenIcon } from '../shared/icons';
import { LoadOverlay } from '../shared/loaders/load-overlay';
import { LOADER_OF_PAGE, LOADER_OF_SCREEN } from '../shared/loaders/loader-art';
import { Picture } from '../shared/picture';
import { VersionBanner } from '../shared/version-banner';

import type { ConsoleMenu, MenuGroup, MenuSub } from '../menu/menu.types';
import type { AccountPerson, Project, Repository } from '@saha-textile/release-console-contracts';

/** The console-level menus. */
export const CONSOLE_PAGES: [string, string][] = [
	['projects', 'All projects'],
	['add', 'Add a project'],
	['attention', 'Attention'],
	['audit', 'Audit (every project)'],
	['devices', 'Devices and alerts'],
	['settings', 'Console settings'],
	['profile', 'Profile'],
];
/** The six project-level menus. */
export const PROJECT_PAGES: [string, string][] = [
	['overview', 'Overview'],
	['repositories', 'Repositories'],
	['environments', 'Environments'],
	['attention', 'Attention'],
	['audit', 'Audit'],
	['settings', 'Project settings'],
];
/** Project settings tabs. */
export const SETTINGS_TABS: [string, string][] = [
	['connections', 'Connections'],
	['repositories', 'Repositories'],
	['environments', 'Environments'],
	['menus', 'Project menus'],
	['remove', 'Remove project'],
];

/** One cell of the RC rail, as in the approved frames: the short name, and the menu group it opens. */
export interface RailItem {
	key: string;
	label: string;
	/** The full name, shown on hover and in the opened menu. */
	full: string;
	icon: string;
	/** A provider keeps its own logo in its colours. */
	logo?: boolean;
	/** The cell opens a menu group (the opened menu), rather than a page. */
	menu?: boolean;
	badge?: 'count' | 'attention';
}
/** The rail of every approved desktop frame, top to bottom; `null` is a divider. */
export const RAIL: (RailItem | null)[] = [
	{ key: 'overview', label: 'Overview', full: 'Overview', icon: 'tabler/layout-dashboard' },
	{ key: 'ship', label: 'Ship', full: 'Ship', icon: 'tabler/rocket', menu: true, badge: 'count' },
	{ key: 'watch', label: 'Watch', full: 'Watch', icon: 'tabler/eye', menu: true, badge: 'attention' },
	{ key: 'run', label: 'Run', full: 'Run', icon: 'tabler/player-play', menu: true, badge: 'count' },
	null,
	{
		key: 'cloud',
		label: 'Cloud',
		full: 'Cloud · DigitalOcean',
		icon: 'logos/digital-ocean-icon',
		logo: true,
		menu: true,
	},
	{
		key: 'edge',
		label: 'Edge',
		full: 'Edge · Cloudflare',
		icon: 'logos/cloudflare-icon',
		logo: true,
		menu: true,
	},
	{ key: 'shop', label: 'Shop', full: 'Shop', icon: 'tabler/building-store', menu: true },
	{ key: 'govern', label: 'Govern', full: 'Governance', icon: 'tabler/shield-check', menu: true },
	null,
	{ key: 'settings', label: 'Settings', full: 'Settings', icon: 'tabler/settings' },
];
/**
 * The rail cell of a repository menu group: the repository's own menus are Shop, a cloud is Cloud,
 * an edge is Edge; a secrets group has no cell of its own (its screen sits under Run).
 */
export function railKeyOf(g: MenuGroup): string {
	if (g.own) return 'shop';
	if (g.label.startsWith('Cloud · ')) return 'cloud';
	if (g.label.startsWith('Edge · ')) return 'edge';
	return (
		({ Ship: 'ship', Watch: 'watch', Run: 'run', Governance: 'govern' } as Record<string, string>)[g.label] ?? ''
	);
}
/** The name a group goes by on the phone (its list's title and the back link): the provider, not "Cloud". */
export function groupName(g: MenuGroup): string {
	if (g.own) return 'Shop';
	const cut = g.label.indexOf(' · ');
	return cut < 0 ? g.label : g.label.slice(cut + 3);
}
/** The phone app's tab bar (approved phone carousel): Home, Ship, Watch, Run and More. */
export const PHONE_TABS = [
	{ key: 'overview', label: 'Home', icon: 'tabler/layout-dashboard' },
	{ key: 'ship', label: 'Ship', icon: 'tabler/rocket' },
	{ key: 'watch', label: 'Watch', icon: 'tabler/eye' },
	{ key: 'run', label: 'Run', icon: 'tabler/player-play' },
	{ key: 'more', label: 'More', icon: 'tabler/apps' },
] as const;
/** The page a phone tab opens (P7 Alerts, P1 Fleet); the others open their list. */
export const PHONE_TAB_HOME: Readonly<Record<string, string>> = { watch: 'alerts', run: 'fleet' };
/** The rail cells that live under More on the phone, in the approved More frame's order. */
export const MORE_GROUPS = ['cloud', 'edge', 'govern', 'shop'];

/** One row of the command palette (D2.7): an icon, the words, and what ↵ does on the right. */
export interface PaletteRow {
	label: string;
	path: string;
	icon: string;
	/** The person's own picture instead of the icon (Profile). */
	person?: AccountPerson | null;
	kbd: string;
	link: string[];
	query: Record<string, string>;
	/** Runs instead of opening a link: Lock now, or restart a container (D2.7, behind the device check). */
	act?: 'lock' | 'restart' | 'off';
	/** The container a restart row names. */
	target?: string;
	/** The server a restart row's container runs on (an environment on a server). */
	server?: string;
	/** Words drawn in bold inside the label (D2.7: "Restart <b>worker</b> on app-1"). */
	bold?: string;
}
export interface PaletteGroup {
	label: string;
	rows: PaletteRow[];
}
/** One row of the tablet's list (D3b's left column): a page, a screen, a menu group, or one of More's rows. */
export interface SideRow {
	id: string;
	label: string;
	small: string;
	icon: string;
	logo: boolean;
	/** The person's own picture instead of the icon (Profile). */
	person?: AccountPerson | null;
	/** The page the detail shows. */
	on: boolean;
	/** The row's right side: › or what a screen waits for (a plan, "later"). */
	kbd: string;
	open: () => void;
}
/** The tablet's list: its large title and its rows, under their sub-group headings. */
export interface SideList {
	title: string;
	groups: { label: string; rows: SideRow[] }[];
}

/** What the palette was opened for: ⌘K search, a rail group (the opened menu), the pickers or the owner menu. */
export type PaletteKind = 'search' | 'project' | 'repo' | 'who' | `group:${string}`;

const tabQuery = (tab: string | null): Record<string, string> => (tab ? { tab } : {});

const PAGE_WORDS: Record<string, string[]> = {
	attention: ['expiring', 'failed', 'approval', 'needs me'],
	audit: ['who did what', 'history', 'log'],
	settings: ['accounts', 'people', 'lock', 'keys', 'connections', 'infisical'],
	profile: ['picture', 'photo', 'pin', 'password', 'my name', 'email', 'login id'],
	add: ['new project', 'wizard'],
	repositories: ['repo', 'source code'],
	environments: ['staging', 'production', 'local'],
};

/**
 * The console frame: on a desktop the top bar and the RC rail around the page, on a phone the app
 * with its navigation bar, scrolling body and tab bar (Servers Anywhere brief R, carousels
 * VggUnHzBDzyrpTByJdwRqS and 9UNiHaRsoEvgnP2JUXDhm8), and on a tablet the split view (brief D3b):
 * the phone app's tab list on the left and the desktop page on the right.
 */
@Component({
	selector: 'rc-shell',
	imports: [
		RouterOutlet,
		NgTemplateOutlet,
		KitIconDirective,
		ConfirmHost,
		LoadOverlay,
		VersionBanner,
		FleetRestart,
		ShipCards,
		InstallCard,
		Picture,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	providers: [TabletList],
	host: { '(document:keydown)': 'onKey($event)' },
	templateUrl: './shell.html',
})
export class Shell {
	private readonly router = inject(Router);
	private readonly api = inject(ConsoleApi);
	protected readonly state = inject(ConsoleState);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	private readonly pwa = inject(Pwa);
	private readonly session = inject(ConsoleSession);
	/** The person signed in: their name and picture in the top bar, the menu under it, More and Profile. */
	protected readonly me = injectMe().person;
	/** A screen's own list for the tablet's left column (Fleet's containers, D3b), while it has one. */
	private readonly tabletList = inject(TabletList);
	protected readonly rail = RAIL;
	protected readonly phoneTabs = PHONE_TABS;
	protected readonly src = iconifySrc;
	private readonly paletteInput = viewChild<ElementRef<HTMLInputElement>>('paletteInput');

	/**
	 * The Local / Staging / Production switch applies only where a page is about one environment
	 * (owner, 23 Nov): Ship › Release, Run, Watch, the repository's own menus (Shop) and Secrets.
	 * Elsewhere the switch stays in the top bar, dimmed, as in the approved frames.
	 */
	protected readonly envSwitch = computed(
		() => this.ctx.level() === 'repository' && usesEnvironment(this.menu(), this.ctx.page()),
	);
	/** The tools server's agent is linked (round-7 brief Q11 A). */
	private readonly toolsLinked = injectToolsLinked();
	/** Tools is a fourth entry, after Production, on Fleet and the Live map once its agent is linked (Q11-A1). */
	private readonly showsTools = computed(
		() =>
			this.toolsLinked() &&
			this.ctx.level() === 'repository' &&
			TOOLS_PAGES.includes(this.ctx.page()) &&
			this.ctx.environments().length > 0,
	);
	/** The switch's three places (and Tools); before a project is open it shows the usual three, dimmed. */
	protected readonly envs = computed(() => {
		const envs = this.ctx.environments();
		const tools = this.showsTools() ? [{ name: TOOLS_ENV.name, label: TOOLS_ENV.label }] : [];
		return envs.length
			? [...envs.map((e) => ({ name: e.name, label: e.label })), ...tools]
			: [
					{ name: 'local', label: 'Local' },
					{ name: 'staging', label: 'Staging' },
					{ name: 'production', label: 'Production' },
				];
	});
	/** Live plan answer for the open repository: a plan-locked screen says what it needs in the menu. */
	private readonly planFeatures = injectPlanFeatures(
		() => this.ctx.projectId(),
		() => this.ctx.repoId(),
	);
	protected planLock(key: string) {
		const lock = this.screen(key)?.plan ?? null;
		return lock && !this.planFeatures()?.[lock.feature] ? lock : null;
	}
	/** Things that need the owner, across the console or in the open project: the bell and the Watch badge. */
	private readonly attentionCounts = injectQuery(() => ({
		queryKey: ['attention-counts'],
		queryFn: () => this.api.attentionCounts(),
		refetchInterval: 60_000,
	}));
	protected readonly attention = computed(() => {
		const counts = this.attentionCounts.data() ?? [];
		const id = this.ctx.projectId();
		return counts.filter((c) => !id || c.projectId === id).reduce((n, c) => n + c.count, 0);
	});
	/** The app icon's count (P12): what needs the owner in every project, once it has been read. */
	private readonly attentionEverywhere = computed(() =>
		this.attentionCounts.data()?.reduce((n, c) => n + c.count, 0),
	);
	/** The Home pages (All projects, an overview): where the install card shows (P12) while it applies. */
	protected readonly home = computed(
		() => this.ctx.page() === 'overview' || (this.ctx.level() === 'console' && this.ctx.page() === 'projects'),
	);
	/**
	 * Which loader the content area shows on its first read, who it says it is reading and what
	 * (brief N5kmX6DLJv1ECitVUPFHJ8): each screen's own drawing, picked by its place in the menu.
	 */
	protected readonly load = computed(() => {
		const page = this.ctx.page();
		if (this.ctx.level() !== 'repository')
			return { loader: LOADER_OF_PAGE[page] ?? 'boot', source: 'the console', what: page.replace(/-/g, ' ') };
		const menu = this.ctx.repoMenu();
		const info = menu?.screens[page];
		const group = menu?.menu.find((g) => g.subs.some((s) => s.items.includes(page)));
		const tab = this.ctx.tab();
		const tabLabel = info ? (tab && info.states[tab]) || Object.values(info.states)[0] : '';
		const label = group?.label ?? '';
		const repo = this.ctx.repo();
		const source =
			page === 'overview'
				? 'this Mac'
				: group?.own
					? (repo?.name ?? 'the repository')
					: group?.vendor
						? VENDOR_NAMES[group.vendor]
						: label.startsWith('Ship')
							? repo
								? VENDOR_NAMES[repo.sourceCode.vendor]
								: 'GitHub'
							: label.startsWith('Shop') || page === 'cron'
								? 'the shop'
								: label.startsWith('Governance') || page === 'settings'
									? 'the console'
									: 'this Mac';
		return {
			loader: LOADER_OF_SCREEN[page] ?? 'reactor',
			source,
			what: [info?.label, tabLabel].filter(Boolean).join(' · '),
		};
	});

	protected readonly menu = this.ctx.repoMenu;
	/**
	 * The repository the rail and the tab bar open: the one on screen, else the open project's first,
	 * else the first project's first (the rail is the same on every page).
	 */
	protected readonly railRepo = computed<{ project: Project; repo: Repository } | null>(() => {
		const project = this.ctx.project() ?? this.ctx.projects.data()?.projects[0] ?? null;
		const repo = this.ctx.repo() ?? project?.repositories[0] ?? null;
		return project && repo ? { project, repo } : null;
	});
	/**
	 * The project the top bar's Project pick names: the open one, else the one the rail opens (the
	 * approved frames name it on every page, the console's own pages included).
	 */
	protected readonly pickProject = computed(() => this.ctx.project() ?? this.railRepo()?.project ?? null);
	private readonly railMenu = computed<ConsoleMenu | null>(() => {
		const at = this.railRepo();
		return this.menu() ?? (at ? repositoryMenu(at.repo) : null);
	});
	/** The menu group of the open screen that has a rail cell (null for the overview and settings). */
	protected readonly openGroup = computed<MenuGroup | null>(() => {
		const page = this.ctx.page();
		// A screen listed in two groups (Images: Ship › Packages and the cloud) belongs to the last, as its crumb does.
		const groups = [...(this.menu()?.menu ?? [])].reverse();
		return groups.find((g) => railKeyOf(g) && g.subs.some((s) => s.items.includes(page))) ?? null;
	});
	/** The rail cell lit for this page: none at the console level, Overview at the project level. */
	protected readonly railOn = computed(() => {
		const level = this.ctx.level();
		// Devices and alerts sits under Settings (D2.8 lights the rail's Settings).
		if (level === 'console') return this.ctx.page() === 'devices' ? 'settings' : '';
		if (level === 'project') return 'overview';
		const page = this.ctx.page();
		if (page === 'overview' || page === 'settings') return page;
		const g = this.openGroup();
		return g ? railKeyOf(g) : 'overview';
	});
	/** Rail cells for groups this repository has (a repository without a cloud has no Cloud cell). */
	protected readonly railItems = computed(() => {
		const m = this.railMenu();
		return RAIL.filter((r) => !r?.menu || !m || !!this.groupOf(r.key));
	});

	/** The phone app: a list screen of one group's screens (Ship, Watch, Run, a More group) or of More itself. */
	protected readonly phoneList = signal<string | null>(null);
	protected readonly phoneTab = computed(() => {
		const list = this.phoneList();
		if (list) return ['ship', 'watch', 'run'].includes(list) ? list : 'more';
		const on = this.railOn();
		return ['overview', 'ship', 'watch', 'run'].includes(on) ? on : 'more';
	});
	/** A Fleet page on the phone has no app bar: its own back link and large title lead (D3 pictures). */
	protected readonly ownTop = computed(() => this.ctx.level() === 'repository' && drawsOwnTop(this.ctx.page()));
	/** "‹ Ship" over a screen opens its group's list; the Home screen has the project picker instead. */
	protected readonly back = computed(() => {
		const level = this.ctx.level();
		if (level === 'console') return 'Console';
		if (level === 'project') return '';
		const page = this.ctx.page();
		if (page === 'overview') return '';
		if (page === 'settings') return 'Settings';
		const g = this.openGroup();
		return g ? groupName(g) : '';
	});
	/** The title of the open phone list. */
	protected readonly listTitle = computed(() => {
		const list = this.phoneList();
		if (!list || list === 'more') return 'More';
		const g = this.groupOf(list);
		return g ? groupName(g) : 'More';
	});
	/** Rows of a phone list: each sub-group under its own heading, a row per screen. */
	protected readonly listGroups = computed<PaletteGroup[]>(() => {
		const list = this.phoneList();
		const g = list ? this.groupOf(list) : null;
		return g ? this.groupRows(g) : [];
	});
	/** More (approved round 1 frame): every other group, settings and Lock now. */
	protected readonly moreRows = computed(() => {
		const groups = MORE_GROUPS.flatMap((key) => {
			const g = this.groupOf(key);
			if (!g) return [];
			const item = RAIL.find((r) => r?.key === key) as RailItem;
			const keys = g.subs.flatMap((s) => s.items);
			const small = item.logo
				? `${keys.length} screens`
				: keys
						.slice(0, 4)
						.map((k) => this.railMenu()?.screens[k]?.label.toLowerCase() ?? k)
						.join(', ');
			return [{ key, label: item.full, small, icon: item.icon, logo: !!item.logo }];
		});
		const me = this.me();
		return [
			{
				key: 'profile',
				label: me?.name ?? 'Profile',
				small: 'profile, picture and PIN',
				icon: CONSOLE_PAGE_ICONS['profile'] as string,
				logo: false,
				person: me,
			},
			...groups.map((g) => ({ ...g, person: null })),
			{
				key: 'settings',
				label: 'Settings',
				small: 'repository and console',
				icon: 'tabler/settings',
				logo: false,
				person: null,
			},
			{ key: 'lock', label: 'Lock now', small: '', icon: 'tabler/lock', logo: false, person: null },
		];
	});

	/**
	 * The tablet's list (D3b's left column): the tab the owner opened, else the open screen's group, else Home (the
	 * pages of the level the owner is on).
	 */
	protected readonly sideKey = computed(() => {
		const list = this.phoneList();
		if (list) return list;
		const g = this.ctx.level() === 'repository' ? this.openGroup() : null;
		return g ? railKeyOf(g) : 'home';
	});
	/** The open screen's own list, unless the owner opened a tab's list over it. */
	protected readonly sidePart = computed(() => (this.phoneList() ? null : this.tabletList.part()));
	/** The tablet's tab bar lights the tab its list belongs to. */
	protected readonly sideTab = computed(() => {
		const key = this.sideKey();
		if (key === 'home') return 'overview';
		return ['ship', 'watch', 'run'].includes(key) ? key : 'more';
	});
	protected readonly side = computed<SideList>(() => {
		const key = this.sideKey();
		if (key === 'home') return this.homeList();
		if (key === 'more')
			return {
				title: 'More',
				groups: [
					{
						label: '',
						rows: this.moreRows().map((r) => ({
							id: r.key,
							label: r.label,
							small: r.small,
							icon: r.icon,
							logo: r.logo,
							person: r.person,
							on: false,
							kbd: '›',
							open: () => this.openMore(r.key),
						})),
					},
				],
			};
		const g = this.groupOf(key);
		const page = this.ctx.level() === 'repository' ? this.ctx.page() : '';
		return {
			title: g ? groupName(g) : 'More',
			groups: (g ? this.groupRows(g) : []).map((s) => ({
				label: s.label,
				rows: s.rows.map((r) => ({
					id: r.link.join('/'),
					label: r.label,
					small: '',
					icon: r.icon,
					logo: false,
					on: r.link.at(-1) === page,
					kbd: r.kbd === '↵' ? '›' : r.kbd,
					open: () => this.run(r),
				})),
			})),
		};
	});

	/** The command palette (D2.7): ⌘K search, a rail group's opened menu, the pickers and the owner menu. */
	protected readonly palette = signal<PaletteKind | null>(null);
	/** The container a ⌘K restart is asking the device check for, with its machine and, on a server, its host. */
	protected readonly restarting = signal<Restartable | null>(null);
	protected readonly query = signal('');
	protected readonly active = signal(0);
	protected readonly scope = computed(() => {
		if (this.ctx.level() === 'repository') return this.ctx.repo()?.name ?? 'this repository';
		if (this.ctx.level() === 'project') return this.ctx.project()?.name ?? 'this project';
		return 'the console';
	});
	/** ⌘K searches a repository: its environment's containers can be acted on (D2.7), on this Mac or its servers. */
	private readonly actsHere = computed(() => this.palette() === 'search' && this.ctx.level() === 'repository');
	/** The environment on a server whose agents ⌘K reads while it searches (owner, 7 Dec 2026); null on this Mac. */
	private readonly paletteServerEnv = computed(() => {
		const env = this.state.environment();
		const onServer = (this.ctx.environments().find((e) => e.name === env)?.cloudId ?? null) !== null;
		return this.actsHere() && onServer ? env : null;
	});
	private readonly paletteDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		enabled: this.actsHere() && this.paletteServerEnv() === null,
	}));
	private readonly paletteAgents = injectAgents(() => this.paletteServerEnv());
	/** The running containers ⌘K can act on: this Mac's, or each server's from its agent, with the server's name. */
	private readonly paletteContainers = computed<{ name: string; server: string | null; silent: boolean }[]>(() => {
		const env = this.paletteServerEnv();
		if (env === null)
			return (this.paletteDocker.data()?.containers ?? [])
				.filter((c) => c.state === 'running')
				.map((c) => ({ name: c.name, server: null, silent: false }));
		return (this.paletteAgents.data()?.agents ?? [])
			.filter((a) => a.environment === env)
			.flatMap((a) =>
				(a.frame?.containers ?? [])
					.filter((c) => c.state === 'running')
					.map((c) => ({ name: c.name, server: a.server, silent: a.silent })),
			);
	});
	/**
	 * D2.7's actions for the words typed: restart a container (it always asks for the device check),
	 * its log's errors, or its page, for every container running on this Mac.
	 */
	protected readonly actionRows = computed<PaletteRow[]>(() => {
		const q = this.query().trim().toLowerCase();
		const project = this.ctx.project();
		const repo = this.ctx.repo();
		if (!this.actsHere() || q.length < 2 || !project || !repo) return [];
		const env = this.ctx.environments().find((e) => e.name === this.state.environment())?.label ?? '';
		const at = ['/p', project.id, 'r', repo.id];
		const rows = this.paletteContainers()
			.flatMap((c): (PaletteRow & { words: string })[] => {
				const short = serviceName(c.name);
				return [
					{
						label: `Restart ${short} on ${c.server ?? 'this Mac'}`,
						path: env,
						icon: 'tabler/refresh',
						// A silent agent's last reading may be old: its row shows, dimmed, and runs nothing (review R3 #11).
						kbd: c.silent ? 'agent silent' : 'device check',
						link: [],
						query: {},
						act: c.silent ? 'off' : 'restart',
						target: c.name,
						...(c.server ? { server: c.server } : {}),
						bold: short,
						words: `restart ${short}`,
					},
					{
						label: `Logs · ${short} · errors only`,
						path: '',
						icon: 'tabler/logs',
						kbd: '↵',
						link: [...at, 'tail'],
						query: { tab: 'errors', container: c.name },
						bold: short,
						words: `logs ${short} errors`,
					},
					{
						label: `Open ${short}`,
						path: 'Fleet',
						icon: 'tabler/hexagons',
						kbd: '↵',
						link: [...at, 'fleet'],
						query: { server: c.server ?? 'mac', container: c.name },
						bold: short,
						words: `open ${short} container`,
					},
				];
			})
			.filter((r) => r.words.includes(q) || r.words.split(' ').some((w) => w.startsWith(q)));
		return rows.slice(0, 6).map(({ words: _words, ...r }) => r);
	});
	protected readonly paletteGroups = computed<PaletteGroup[]>(() => {
		const kind = this.palette();
		const q = this.query().trim().toLowerCase();
		const keep = (rows: PaletteRow[]) =>
			q ? rows.filter((r) => `${r.label} ${r.path}`.toLowerCase().includes(q)) : rows;
		if (!kind) return [];
		if (kind === 'search' && this.actionRows().length)
			return [
				{ label: 'Actions', rows: this.actionRows() },
				{ label: 'Go to', rows: this.hits() },
			];
		if (kind === 'search') return [{ label: q ? `In ${this.scope()}` : 'Go to', rows: this.hits() }];
		if (kind === 'project') return [{ label: 'Projects', rows: keep(this.projectRows()) }];
		if (kind === 'repo') return [{ label: 'Repositories', rows: keep(this.repoRows()) }];
		if (kind === 'who') return [{ label: this.me()?.name ?? 'You', rows: keep(this.whoRows()) }];
		const g = this.groupOf(kind.slice(6));
		if (!g) return [];
		return g.subs
			.map((s) => ({ label: s.label ?? g.label, rows: keep(s.items.flatMap((k) => this.screenRow(k, g, s))) }))
			.filter((x) => x.rows.length);
	});
	protected readonly paletteRows = computed(() => this.paletteGroups().flatMap((g) => g.rows));

	/** Search finds only what the current level can open; never across projects or repositories. */
	protected readonly hits = computed<PaletteRow[]>(() => {
		const q = this.query();
		const project = this.ctx.project();
		const repo = this.ctx.repo();
		const menu = this.menu();
		if (this.ctx.level() === 'repository' && project && repo && menu)
			return searchMenu(menu, q).map((h) => ({
				label: h.label,
				path: `${repo.name} › ${h.path}${h.via ? ` · “${h.via}”` : ''}`,
				icon: screenIcon(h.screen),
				kbd: '↵',
				link: ['/p', project.id, 'r', repo.id, h.screen],
				query: tabQuery(h.state),
			}));
		const items: ListItem[] =
			this.ctx.level() === 'project' && project ? this.projectItems(project) : this.consoleItems();
		return searchList(items, q).map((h) => ({
			label: h.label,
			path: `${h.path}${h.via ? ` · “${h.via}”` : ''}`,
			icon: this.linkIcon(h.link, h.query ?? {}),
			kbd: '↵',
			link: h.link,
			query: h.query ?? {},
		}));
	});

	constructor() {
		// Whose session this tab has, so a lock in the middle of the work opens at their picture and PIN.
		effect(() => {
			const me = this.me();
			if (me && this.session.person()?.id !== me.id) this.session.belongsTo({ id: me.id, typed: me.login });
		});
		// Keep the chosen environment one that the current repository or project has (Tools only where it shows).
		effect(() => {
			const envs = this.ctx.environments();
			const chosen = this.state.environment();
			if (chosen === TOOLS_ENV.name && this.showsTools()) return;
			if (envs.length && !envs.some((e) => e.name === chosen))
				this.state.setEnvironment((envs[0] as { name: string }).name);
		});
		// Opening the palette puts the cursor in its box.
		effect(() => {
			if (this.palette()) queueMicrotask(() => this.paletteInput()?.nativeElement.focus());
		});
		// The count on the installed app's icon follows the bell (P12), once it has been read.
		effect(() => {
			const n = this.attentionEverywhere();
			if (n !== undefined) this.pwa.badge(n);
		});
	}

	/** A menu group's screens, under its sub-group headings (the phone's list, the tablet's list). */
	private groupRows(g: MenuGroup): PaletteGroup[] {
		return g.subs.map((s) => ({ label: s.label ?? '', rows: s.items.flatMap((k) => this.screenRow(k, g, s)) }));
	}
	/**
	 * Home on the tablet: the console's pages; a project's pages and repositories; or a repository's Overview, its
	 * groups (each opens its list) and Settings, as its rail has them.
	 */
	private homeList(): SideList {
		const level = this.ctx.level();
		const page = this.ctx.page();
		const project = this.ctx.project();
		const row = (id: string, label: string, icon: string, open: () => void): SideRow => ({
			id,
			label,
			small: '',
			icon,
			logo: false,
			on: id === page,
			kbd: '›',
			open,
		});
		if (level === 'repository')
			return {
				title: this.ctx.repo()?.name ?? 'Home',
				groups: [
					{
						label: '',
						rows: this.railItems().flatMap((r) =>
							r
								? [
										{
											...row(r.key, r.full, r.icon, () =>
												r.menu ? this.phoneList.set(r.key) : this.openRail(r),
											),
											logo: !!r.logo,
											on: !r.menu && r.key === page,
										},
									]
								: [],
						),
					},
				],
			};
		if (level === 'project' && project)
			return {
				title: project.name,
				groups: [
					{
						label: '',
						rows: PROJECT_PAGES.map(([key, label]) =>
							row(key, label, PROJECT_PAGE_ICONS[key] as string, () => this.go(['/p', project.id, key])),
						),
					},
					{
						label: 'Repositories',
						rows: project.repositories.map((r) => ({
							...row(r.id, r.name, 'tabler/brand-git', () =>
								this.go(['/p', project.id, 'r', r.id, 'overview']),
							),
							small: r.role || r.sourceCode.repository,
							on: false,
						})),
					},
				],
			};
		return {
			title: 'Console',
			groups: [
				{
					label: '',
					rows: CONSOLE_PAGES.map(([key, label]) => ({
						...row(key, label, CONSOLE_PAGE_ICONS[key] as string, () => this.go(['/console', key])),
						person: key === 'profile' ? this.me() : null,
					})),
				},
			],
		};
	}

	private screenRow(key: string, g: MenuGroup, sub: MenuSub): PaletteRow[] {
		const at = this.railRepo();
		const s = this.railMenu()?.screens[key];
		if (!at || !s || s.off) return [];
		const lock = this.planLock(key);
		const later = this.railMenu()?.later.includes(key);
		return [
			{
				label: s.label,
				path: [g.label, sub.label].filter(Boolean).join(' › '),
				icon: screenIcon(key),
				kbd: lock ? lock.needs : later ? 'later' : '↵',
				link: ['/p', at.project.id, 'r', at.repo.id, key],
				query: {},
			},
		];
	}
	private projectRows(): PaletteRow[] {
		return [
			...(this.ctx.projects.data()?.projects ?? []).map((p) => ({
				label: p.name,
				path: `${p.workspace} · ${p.repositories.length} repo${p.repositories.length === 1 ? '' : 's'}`,
				icon: 'tabler/folder',
				kbd: p.id === this.ctx.projectId() ? 'open' : '↵',
				link: ['/p', p.id, 'overview'],
				query: {},
			})),
			{
				label: 'Add a project',
				path: 'source code, environments, cloud, edge',
				icon: 'tabler/square-rounded-plus',
				kbd: '↵',
				link: ['/console', 'add'],
				query: {},
			},
			{
				label: 'All projects',
				path: 'the console level',
				icon: 'tabler/layout-grid',
				kbd: '↵',
				link: ['/console', 'projects'],
				query: {},
			},
		];
	}
	private repoRows(): PaletteRow[] {
		const p = this.pickProject();
		if (!p) return [];
		return [
			{
				label: 'Project overview',
				path: 'the project level: repositories, environments, keys',
				icon: 'tabler/layout-dashboard',
				kbd: this.ctx.repo() ? '↵' : 'open',
				link: ['/p', p.id, 'overview'],
				query: {},
			},
			...p.repositories.map((r) => ({
				label: r.name,
				path: r.role || r.sourceCode.repository,
				icon: 'tabler/brand-git',
				kbd: r.id === this.ctx.repoId() ? 'open' : '↵',
				link: ['/p', p.id, 'r', r.id, 'overview'],
				query: {},
			})),
		];
	}
	private whoRows(): PaletteRow[] {
		return [
			{
				label: 'Profile',
				path: 'picture, name and PIN',
				icon: CONSOLE_PAGE_ICONS['profile'] as string,
				person: this.me(),
				kbd: '↵',
				link: ['/console', 'profile'],
				query: {},
			},
			{
				label: 'Lock now',
				path: 'your PIN opens it again',
				icon: 'tabler/lock',
				kbd: '↵',
				link: [],
				query: {},
				act: 'lock',
			},
			{
				label: 'Console settings',
				path: 'where it runs, accounts',
				icon: 'tabler/settings',
				kbd: '↵',
				link: ['/console', 'settings'],
				query: {},
			},
		];
	}

	private consoleItems(): ListItem[] {
		return CONSOLE_PAGES.map(([key, label]) => ({
			label,
			path: 'Console',
			link: ['/console', key],
			aliases: PAGE_WORDS[key],
		}));
	}
	private projectItems(p: Project): ListItem[] {
		const at = `${p.name} › project level`;
		return [
			...PROJECT_PAGES.map(([key, label]) => ({
				label,
				path: at,
				link: ['/p', p.id, key],
				aliases: PAGE_WORDS[key],
			})),
			...SETTINGS_TABS.map(([tab, label]) => ({
				label: `Project settings › ${label}`,
				path: at,
				link: ['/p', p.id, 'settings'],
				query: { tab },
				aliases:
					tab === 'connections'
						? ['keys', 'tokens', 'infisical', 'secrets', 'github', 'digitalocean', 'cloudflare']
						: [],
			})),
			...p.repositories.map((r) => ({
				label: r.name,
				path: `${p.name} › repositories`,
				link: ['/p', p.id, 'r', r.id, 'overview'],
				aliases: [r.sourceCode.repository.toLowerCase()],
			})),
		];
	}
	/** The icon of a console or project search result, from where it leads. */
	private linkIcon(link: string[], query: Record<string, string>): string {
		if (link[0] === '/console') return CONSOLE_PAGE_ICONS[link[1] as string] as string;
		if (link.length > 3) return 'tabler/brand-git';
		if (link[2] === 'settings' && query['tab']) return SETTINGS_TAB_ICONS[query['tab']] as string;
		// Every project page has its own icon (shared/icons.ts).
		return PROJECT_PAGE_ICONS[link[2] as string] as string;
	}

	protected screen(key: string) {
		return this.menu()?.screens[key];
	}
	/** The menu group behind a rail cell, in the repository the rail opens. */
	protected groupOf(railKey: string): MenuGroup | null {
		return this.railMenu()?.menu.find((g) => railKeyOf(g) === railKey) ?? null;
	}
	/** A rail cell's corner badge: Ship and Run count their screens; Watch counts what needs the owner. */
	protected badge(item: RailItem): number {
		if (item.badge === 'attention') return this.attention();
		if (item.badge !== 'count') return 0;
		return this.groupOf(item.key)?.subs.reduce((n, s) => n + s.items.length, 0) ?? 0;
	}

	protected go(link: string[], query: Record<string, string> = {}): void {
		this.closePalette();
		this.phoneList.set(null);
		void this.router.navigate(link, { queryParams: query });
	}
	protected goScreen(key: string): void {
		const at = this.railRepo();
		if (at) this.go(['/p', at.project.id, 'r', at.repo.id, key]);
	}
	/** Overview and Settings open the page of the level the owner is on; a group cell opens its menu. */
	protected openRail(item: RailItem): void {
		if (item.menu) return this.openPalette(`group:${item.key}`);
		const level = this.ctx.level();
		const p = this.ctx.projectId();
		if (level === 'console') return this.go(['/console', item.key === 'settings' ? 'settings' : 'projects']);
		if (level === 'project' && p) return this.go(['/p', p, item.key]);
		// A repository has no settings screen of its own: Settings there is Console settings (owner, 7 Dec 2026).
		if (item.key === 'settings') return this.go(['/console', 'settings']);
		this.goScreen(item.key);
	}
	protected openEnv(name: string): void {
		if (this.envSwitch()) this.state.setEnvironment(name);
	}
	protected openBell(): void {
		const p = this.ctx.projectId();
		this.go(p ? ['/p', p, 'attention'] : ['/console', 'attention']);
	}
	protected openPhoneTab(key: string): void {
		if (key === 'overview') {
			this.phoneList.set(null);
			if (this.ctx.level() === 'repository') this.goScreen('overview');
			else this.openRail(RAIL[0] as RailItem);
			return;
		}
		// Watch opens Alerts (P7) and Run opens Fleet (P1), as the approved phone frames draw (owner, 7 Dec 2026); the
		// tab tapped again on that page opens its list. Ship opens its list, with P9's cards above it (shell.html).
		const home = PHONE_TAB_HOME[key];
		const there = this.ctx.level() === 'repository' && this.ctx.page() === home && !this.phoneList();
		if (home && this.railRepo() && !there) return this.goScreen(home);
		this.phoneList.set(key);
	}
	protected openBack(): void {
		const g = this.openGroup();
		this.phoneList.set(g ? railKeyOf(g) : 'more');
	}
	protected openMore(key: string): void {
		if (key === 'lock') return this.lockNow();
		if (key === 'profile') return this.go(['/console', 'profile']);
		if (key === 'settings') return this.openRail(RAIL[RAIL.length - 1] as RailItem);
		this.phoneList.set(key);
	}
	protected openPalette(kind: PaletteKind): void {
		this.query.set('');
		this.active.set(0);
		this.palette.set(kind);
	}
	protected closePalette(): void {
		this.palette.set(null);
		this.query.set('');
	}
	protected run(row: PaletteRow | undefined): void {
		if (!row) return;
		if (row.act === 'lock') {
			this.closePalette();
			return this.lockNow();
		}
		if (row.act === 'off') return;
		if (row.act === 'restart') {
			// Every restart row names its container; a server's names its server too.
			const host = restartHost(this.paletteServerEnv(), row.server ?? null);
			this.closePalette();
			this.restarting.set({ name: row.target as string, server: row.server ?? 'this Mac', host });
			return;
		}
		this.go(row.link, row.query);
	}
	/** A row's label around its bold words: before, the bold words, after. */
	protected labelParts(row: PaletteRow): [string, string, string] {
		const at = row.bold ? row.label.indexOf(row.bold) : -1;
		if (!row.bold || at < 0) return [row.label, '', ''];
		return [row.label.slice(0, at), row.bold, row.label.slice(at + row.bold.length)];
	}
	protected rowIndex(row: PaletteRow): number {
		return this.paletteRows().indexOf(row);
	}
	protected lockNow(): void {
		void this.api.lockNow();
	}

	protected onPaletteKey(e: KeyboardEvent): void {
		const n = this.paletteRows().length;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			this.active.set(n ? (this.active() + 1) % n : 0);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			this.active.set(n ? (this.active() - 1 + n) % n : 0);
		} else if (e.key === 'Enter') {
			this.run(this.paletteRows()[this.active()]);
		}
	}
	protected onKey(e: KeyboardEvent): void {
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
			e.preventDefault();
			this.openPalette('search');
		} else if (e.key === 'Escape') {
			this.closePalette();
		}
	}
}
