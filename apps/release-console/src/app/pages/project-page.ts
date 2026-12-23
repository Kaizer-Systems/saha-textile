import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { Connections } from './connections';
import { when } from './format-time';
import { PageHead } from './page-head';
import { RepoCi } from './repo-ci';
import { RepositoryEditor } from './repository-editor';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, type Tone } from '../kit/blocks';
import { PageAction } from '../kit/page-action';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';
import { PROJECT_PAGE_ICONS, SETTINGS_TAB_ICONS } from '../shared/icons';
import { SettingsCheck } from '../shared/setting-check';
import { PROJECT_PAGES, SETTINGS_TABS } from '../shell/shell';

import type { Project, Repository } from '@saha-textile/release-console-contracts';

/** The tone of an Attention row: keys gone and failed runs are red, waiting and expiring amber. */
export function attentionTone(kind: string): Tone {
	if (['key-expired', 'key-failed', 'ci-failed', 'local-alert'].includes(kind)) return 'r';
	if (['key-expiring', 'approval-waiting', 'key-missing'].includes(kind)) return 'a';
	return 'c';
}

/** The project level: every repository at a glance, environments, Attention, Audit and settings. */
@Component({
	selector: 'rc-project-page',
	imports: [PageHead, Connections, RepoCi, RepositoryEditor, KitBlocks, KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	providers: [PageAction],
	host: { style: 'display: contents' },
	template: `
		@if (ctx.project(); as p) {
			<rc-page-head
				[crumb]="[p.name]"
				[title]="title()"
				[tabs]="page() === 'settings' ? settingsTabs : []"
				[tab]="settingsTab()"
				[icon]="headIcon()"
				[actions]="actions()"
			/>
			@if (page() === 'settings') {
				@switch (settingsTab()) {
					@case ('repositories') {
						<rc-repository-editor
							[project]="p"
							[open]="repo()"
						/>
					}
					@case ('remove') {
						<form
							style="display: contents"
							(submit)="remove($event, typed.value)"
						>
							<rc-k-panel
								icon="tabler/trash"
								tone="r"
								[title]="'Remove ' + p.name"
							>
								<div
									class="t m"
									style="font-size: 13px"
								>
									This removes the project from this console with its {{ p.keys.length }} key link{{
										p.keys.length === 1 ? '' : 's'
									}}; the keys stay in Infisical. No other project is touched, and nothing changes on
									GitHub or any cloud.
								</div>
								<div class="fld">
									<label for="rc-remove-name">Type “{{ p.name }}”</label>
									<input
										#typed
										id="rc-remove-name"
										class="in"
										type="text"
										autocomplete="off"
									/>
									@if (removeMessage(); as m) {
										<span class="err">{{ m }}</span>
									}
								</div>
								@if (!vp.phone()) {
									<div
										class="row"
										style="flex-wrap: wrap"
									>
										<button
											type="submit"
											class="btn d"
										>
											Remove project
										</button>
									</div>
								}
							</rc-k-panel>
							@if (vp.phone()) {
								<button
									type="submit"
									class="btn d"
									style="justify-content: center"
								>
									Remove project
								</button>
							}
						</form>
					}
					@case ('connections') {
						<rc-connections [project]="p" />
					}
					@default {
						<rc-k-blocks
							[blocks]="blocks()"
							[icon]="headIcon()"
						/>
					}
				}
			} @else if (page() === 'overview' || !knownPage()) {
				<!-- A card per repository, as the generator draws a card of key-values: two to a row; the CI line is RepoCi's. -->
				@if (vp.phone()) {
					@for (r of p.repositories; track r.id) {
						<div class="pgh">{{ r.name }}</div>
						<div class="plist">
							@for (kv of repoPairs(r); track kv[0]) {
								<div
									class="li"
									style="grid-template-columns: minmax(0, 1fr) auto"
								>
									<span>
										<small style="margin: 0 0 2px">{{ kv[0] }}</small>
										<span
											class="clamp"
											style="-webkit-line-clamp: 2"
										>
											{{ kv[1] }}
										</span>
									</span>
									<span></span>
								</div>
							}
							<div
								class="li"
								style="grid-template-columns: minmax(0, 1fr) auto"
							>
								<dl
									class="xkv"
									style="font-size: 12.5px; gap: 8px 16px; margin: 0"
								>
									<rc-repo-ci
										[projectId]="p.id"
										[repo]="r"
									/>
								</dl>
								<span></span>
							</div>
						</div>
						<button
							type="button"
							class="btn p"
							style="justify-content: center"
							(click)="openRepo(r.id)"
						>
							Open repository ›
						</button>
					}
				} @else {
					@for (row of repoRows(); track $index) {
						<div
							[class]="row.length > 1 ? 'g2' : ''"
							[style.display]="row.length > 1 ? null : 'contents'"
						>
							@for (r of row; track r.id) {
								<rc-k-panel [title]="r.name">
									<dl
										class="xkv"
										style="font-size: 12.5px; gap: 8px 16px"
									>
										@for (kv of repoPairs(r); track kv[0]) {
											<dt>{{ kv[0] }}</dt>
											<dd>{{ kv[1] }}</dd>
										}
										<rc-repo-ci
											[projectId]="p.id"
											[repo]="r"
										/>
									</dl>
									<div
										class="row"
										style="flex-wrap: wrap"
									>
										<button
											type="button"
											class="btn p"
											(click)="openRepo(r.id)"
										>
											Open repository ›
										</button>
									</div>
								</rc-k-panel>
							}
						</div>
					}
				}
			} @else {
				<rc-k-blocks
					[blocks]="blocks()"
					[icon]="headIcon()"
				/>
			}
		} @else if (ctx.projects.isSuccess()) {
			<rc-page-head
				title="No such project"
				icon="tabler/folder"
			/>
			<rc-k-blocks [blocks]="missing" />
		}
	`,
})
export class ProjectPage {
	private readonly router = inject(Router);
	private readonly api = inject(ConsoleApi);
	private readonly settingsCheck = inject(SettingsCheck);
	private readonly queries = inject(QueryClient);
	private readonly pageAction = inject(PageAction);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	readonly page = input('overview');
	readonly tab = input<string | undefined>(undefined);
	/** The repository opened from its menu's Repository settings. */
	readonly repo = input<string | undefined>(undefined);
	protected readonly when = when;
	protected readonly settingsTabs = SETTINGS_TABS;
	protected readonly removeMessage = signal('');
	protected readonly missing: KitBlock[] = [
		{
			k: 'card',
			title: '',
			empty: {
				title: 'This project is not in the console.',
				text: 'Choose one from the Project switcher.',
				icon: 'tabler/folder',
			},
		},
	];

	/** The page's title as the approved frames name it; settings show their tabs beside it. */
	protected readonly title = computed(() => {
		if (this.page() === 'settings') return 'Project settings';
		if (this.page() === 'overview') return 'Project overview';
		return PROJECT_PAGES.find(([k]) => k === this.page())?.[1] ?? 'Project overview';
	});
	protected readonly settingsTab = computed(() => {
		const t = this.tab();
		return SETTINGS_TABS.some(([k]) => k === t) ? (t as string) : 'connections';
	});
	/** The main action by the title: the overview opens the first repository; a tab sets its own. */
	protected readonly actions = computed<KitButton[]>(() => {
		if (this.page() === 'settings') return this.pageAction.actions();
		const first = this.ctx.project()?.repositories[0];
		// Any page without a body of its own shows the overview, and with it the overview's action.
		return !this.knownPage() && first
			? [{ t: 'Open repository ›', primary: true, run: () => this.openRepo(first.id) }]
			: [];
	});

	protected readonly attention = injectQuery(() => {
		const id = this.ctx.projectId();
		return {
			queryKey: ['attention', id],
			// Enabled only with a project open, so the id is there whenever it runs.
			queryFn: () => this.api.attention(id as string),
			enabled: this.page() === 'attention' && !!id,
		};
	});
	protected readonly audit = injectQuery(() => ({
		queryKey: ['audit', this.ctx.projectId()],
		queryFn: () => this.api.audit(this.ctx.projectId()),
		enabled: this.page() === 'audit' && !!this.ctx.projectId(),
	}));
	/** The overview's cards, two to a row (the generator's rule for small cards); a last one alone. */
	protected readonly repoRows = computed(() => {
		const repos = this.ctx.project()?.repositories ?? [];
		const rows: Repository[][] = [];
		for (let i = 0; i < repos.length; i += 2) rows.push(repos.slice(i, i + 2));
		return rows;
	});
	/** A repository's key-values on the overview (its CI line follows, from RepoCi). */
	protected repoPairs(r: Repository): [string, string][] {
		return [
			['Is', r.role || '—'],
			['Source code', r.sourceCode.repository],
			['Runs on', r.cloud.map((c) => VENDOR_NAMES[c.vendor]).join(', ') || 'this computer only'],
			['Edge', r.edge.map((e) => VENDOR_NAMES[e.vendor]).join(', ') || '—'],
		];
	}
	/** Pages with their own body; any other page shows the overview. */
	protected readonly knownPage = computed(() =>
		['repositories', 'environments', 'attention', 'audit'].includes(this.page()),
	);

	protected readonly envRows = computed(() =>
		(this.ctx.project()?.repositories ?? []).flatMap((r) =>
			r.environments.map((e) => {
				const cloud = r.cloud.find((c) => c.id === e.cloudId);
				const secrets = r.secrets.find((x) => x.id === e.secretsId);
				return {
					repo: r.name,
					env: e.name,
					label: e.label,
					runsOn: cloud?.vendor ?? null,
					domains: e.domains.join(', ') || '—',
					secrets: secrets?.vendor ?? null,
					secretsPath: e.secretsPath,
				};
			}),
		),
	);

	protected readonly headIcon = computed(() =>
		this.page() === 'settings'
			? // Every settings tab has an icon.
				(SETTINGS_TAB_ICONS[this.settingsTab()] as string)
			: (PROJECT_PAGE_ICONS[this.page()] ?? 'tabler/layout-dashboard'),
	);

	/** The page's body in the kit, as the approved frames draw it. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const p = this.ctx.project();
		if (!p) return [];
		if (this.page() === 'settings') return this.settingsTab() === 'menus' ? this.menuBlocks(p) : this.envBlocks();
		switch (this.page()) {
			case 'repositories':
				return this.repoBlocks(p);
			case 'environments':
				return this.envBlocks();
			case 'attention':
				return this.attentionBlocks(p.name);
			case 'audit':
				return this.auditBlocks(p.name);
			default:
				return [];
		}
	});

	private repoBlocks(p: Project): KitBlock[] {
		const repos = p.repositories;
		return [
			{
				k: 'card',
				title: 'Repositories · one source-code vendor each',
				icon: 'tabler/brand-git',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Source code', 'Environments', 'Clouds', 'Edges', 'Secrets', ''],
						rows: repos.map((r) => ({
							id: r.id,
							cells: [
								{ t: r.role ? `${r.name} · ${r.role}` : r.name },
								{ t: `${VENDOR_NAMES[r.sourceCode.vendor]} · ${r.sourceCode.repository}` },
								{ t: r.environments.map((e) => e.label).join(', ') },
								{ t: r.cloud.map((c) => VENDOR_NAMES[c.vendor]).join(', ') || 'this computer only' },
								{
									t:
										r.edge
											.map(
												(e) =>
													`${VENDOR_NAMES[e.vendor]}${e.zones.length ? ` ${e.zones.join(', ')}` : ''}`,
											)
											.join(', ') || '—',
								},
								{ t: r.secrets.map((x) => VENDOR_NAMES[x.vendor]).join(', ') || 'no manager' },
								{ t: 'Open ›', act: () => this.openRepo(r.id) },
							],
						})),
						open: (row) => this.openRepo(row.id),
						empty: 'No repositories yet.',
					},
				],
			},
		];
	}

	private envBlocks(): KitBlock[] {
		return [
			{
				k: 'card',
				title: 'Environments and where each runs',
				icon: 'tabler/stack-2',
				items: [
					{
						k: 'table',
						head: ['Environment', 'Repository', 'Runs on', 'Domains', 'Secrets from'],
						rows: this.envRows().map((row) => ({
							id: `${row.repo}/${row.env}`,
							cells: [
								{ t: row.label },
								{ t: row.repo },
								{ t: row.runsOn ? VENDOR_NAMES[row.runsOn] : 'this computer' },
								{ t: row.domains },
								{
									t: row.secrets
										? `${VENDOR_NAMES[row.secrets]}${row.secretsPath ? ` · ${row.secretsPath}` : ''}`
										: 'no manager',
								},
							],
						})),
						empty: 'No environments yet.',
					},
				],
			},
		];
	}

	private menuBlocks(p: Project): KitBlock[] {
		return [
			{
				k: 'card',
				title: "Each repository's own menus · from its .release-console.json",
				icon: 'tabler/list-details',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Own menus'],
						rows: p.repositories.map((r) => ({
							id: r.id,
							cells: [{ t: r.name }, { t: this.menusOf(r) }],
						})),
						empty: 'No repositories yet.',
					},
					{
						k: 'note',
						t: "A repository's own menus appear as the first group of its menu, labelled with its name.",
					},
				],
			},
		];
	}

	private attentionBlocks(name: string): KitBlock[] {
		if (this.attention.isPending())
			return [
				{
					k: 'card',
					title: `What needs you in ${name}`,
					icon: 'tabler/bell-ringing',
					items: [{ k: 'note', t: 'Checking keys and pipelines…' }],
				},
			];
		return [
			{
				k: 'card',
				title: `What needs you in ${name}`,
				icon: 'tabler/bell-ringing',
				items: [
					{
						k: 'table',
						head: ['What', 'Repository', 'Detail'],
						rows: (this.attention.data() ?? []).map((a, i) => ({
							id: String(i),
							cells: [
								{ t: a.title, pill: attentionTone(a.kind) },
								{ t: a.repositoryId ?? 'project' },
								a.detail.startsWith('https://')
									? { t: 'open on GitHub ↗', href: a.detail }
									: { t: a.detail },
							],
						})),
						empty: 'Nothing needs you.',
					},
				],
			},
		];
	}

	private auditBlocks(name: string): KitBlock[] {
		return [
			{
				k: 'card',
				title: `${name} · who did what, newest first`,
				icon: 'tabler/history',
				items: [
					{
						k: 'table',
						head: ['When', 'Action', 'Detail'],
						rows: (this.audit.data() ?? []).map((e, i) => ({
							id: String(i),
							cells: [{ t: when(e.at) }, { t: e.action }, { t: e.detail }],
						})),
						empty: this.audit.isPending() ? 'Reading the audit…' : 'Nothing has happened yet.',
					},
				],
			},
		];
	}

	protected menusOf(r: Repository): string {
		return r.menus.map((k) => CONSOLE_MENU.screens[k]?.label ?? k).join(', ') || 'none';
	}
	protected openRepo(repoId: string): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', repoId, 'overview']);
	}
	protected async remove(e: Event, typed: string): Promise<void> {
		e.preventDefault();
		const p = this.ctx.project();
		if (!p) return;
		if (typed.trim() !== p.name) {
			this.removeMessage.set(`Type the project name exactly: ${p.name}`);
			return;
		}
		// On the console's server removing a project takes the device check too (owner msg 66).
		const check = await this.settingsCheck.check({
			title: `Remove ${p.name}`,
			body: 'Its repositories and key links go; the keys stay in Infisical.',
			confirm: 'Remove',
			danger: true,
		});
		if (!check) return;
		try {
			await this.api.removeProject(p.id, check);
			await this.queries.invalidateQueries({ queryKey: ['projects'] });
			void this.router.navigate(['/console', 'projects']);
		} catch (err) {
			this.removeMessage.set((err as Error).message);
		}
	}
}
