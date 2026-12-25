import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AddProject } from './add-project';
import { PageHead } from './page-head';
import { AccountsCard } from '../accounts/accounts-card';
import { AuditList } from '../accounts/audit-list';
import { ProfilePage } from '../accounts/profile-page';
import { ConsoleMoveCard } from '../console-move/move-card';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { DevicesPage } from '../devices/devices-page';
import { type KitBlock, KitBlocks, type KitButton } from '../kit/blocks';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { CONSOLE_PAGE_ICONS } from '../shared/icons';

import type { Project, Vendor } from '@saha-textile/release-console-contracts';

/** The console level: all projects by workspace, Add a project, Attention, Audit, Devices and alerts, Console settings, and your own Profile. */
@Component({
	selector: 'rc-console-page',
	imports: [
		PageHead,
		AccountsCard,
		AddProject,
		AuditList,
		ConsoleMoveCard,
		DevicesPage,
		KitBlocks,
		KitPanel,
		ProfilePage,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@switch (page()) {
			@case ('add') {
				<rc-add-project />
			}
			@case ('devices') {
				<!-- Settings › Devices and alerts (Servers Anywhere brief D2.8). -->
				<rc-devices-page />
			}
			@case ('settings') {
				<rc-page-head
					title="Console settings"
					[icon]="icons['settings'] ?? ''"
				/>
				<!-- Where the console runs (move brief D1–D6): its server or the Mac, and moving the data between them. -->
				<rc-console-move />
				<!-- Everyone who can sign in (brief "Console Sign-in and Access", 25 Dec 2026). -->
				<rc-accounts-card />
				<rc-k-panel
					title="Lock"
					icon="tabler/lock"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						The console locks when this tab closes, after 15 idle minutes (12 hours when this device signed
						in with its passkey), and when its local API restarts.
					</div>
					@if (!vp.phone()) {
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<button
								type="button"
								class="btn"
								(click)="lockNow()"
							>
								Lock now
							</button>
						</div>
					}
				</rc-k-panel>
				@if (vp.phone()) {
					<button
						type="button"
						class="btn"
						style="justify-content: center"
						(click)="lockNow()"
					>
						Lock now
					</button>
				}
			}
			@case ('profile') {
				<rc-profile-page />
			}
			@case ('audit') {
				<rc-page-head
					title="Audit"
					[icon]="icons['audit'] ?? ''"
				/>
				<rc-audit-list
					[entries]="audit.data()"
					[projectName]="nameOf"
				/>
			}
			@default {
				<rc-page-head
					[title]="heading()"
					[icon]="icons[page()] ?? icons['projects'] ?? ''"
					[actions]="headActions()"
				/>
				<rc-k-blocks
					[blocks]="blocks()"
					[icon]="icons[page()] ?? icons['projects'] ?? ''"
				/>
			}
		}
	`,
})
export class ConsolePage {
	protected readonly router = inject(Router);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	readonly page = input('projects');
	protected readonly icons = CONSOLE_PAGE_ICONS;

	protected readonly counts = injectQuery(() => ({
		queryKey: ['attention-counts'],
		queryFn: () => this.api.attentionCounts(),
		enabled: this.page() === 'attention',
	}));
	protected readonly audit = injectQuery(() => ({
		queryKey: ['audit', null],
		queryFn: () => this.api.audit(null),
		enabled: this.page() === 'audit',
	}));

	/** The title of each page as the approved frames name it. */
	protected readonly heading = computed(() => (this.page() === 'attention' ? 'Attention' : 'All projects'));
	/** The main action by the title: Add a project on All projects. */
	protected readonly headActions = computed<KitButton[]>(() =>
		this.page() === 'attention'
			? []
			: [{ t: 'Add a project', primary: true, run: () => void this.router.navigate(['/console', 'add']) }],
	);

	private readonly all = computed(() => this.ctx.projects.data()?.projects ?? []);
	protected readonly workspaces = computed(() => [...new Set(this.all().map((p) => p.workspace))]);
	protected inWorkspace(ws: string): Project[] {
		return this.all().filter((p) => p.workspace === ws);
	}
	/** The project an audit row is about, by its name; the console's own rows say Console. */
	protected readonly nameOf = (id: string | null): string =>
		id ? (this.all().find((p) => p.id === id)?.name ?? id) : 'Console';
	protected sourcesOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.map((r) => r.sourceCode.vendor))];
	}
	protected envsOf(p: Project): { name: string; label: string; local: boolean }[] {
		const seen = new Map<string, { name: string; label: string; local: boolean }>();
		for (const e of p.repositories.flatMap((r) => r.environments))
			if (!seen.has(e.name)) seen.set(e.name, { name: e.name, label: e.label, local: e.cloudId === null });
		return [...seen.values()];
	}
	protected cloudsOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.flatMap((r) => r.cloud.map((c) => c.vendor)))];
	}
	protected edgesOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.flatMap((r) => r.edge.map((e) => e.vendor)))];
	}

	/** Each page's body in the kit, as the approved frames draw it. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		if (this.page() === 'attention') return this.attentionBlocks();
		return this.projectBlocks();
	});

	/** All projects: a card per project, workspace by workspace. */
	private projectBlocks(): KitBlock[] {
		const names = (vs: Vendor[]) => vs.map((v) => VENDOR_NAMES[v]).join(', ');
		const cards = this.workspaces().flatMap((ws) =>
			this.inWorkspace(ws).map((p): KitBlock => ({
				k: 'card',
				title: p.name,
				icon: 'tabler/folder',
				items: [
					{
						k: 'kv',
						pairs: [
							['Workspace', ws],
							[
								'Source code',
								`${names(this.sourcesOf(p))} · ${p.repositories.length} repo${p.repositories.length === 1 ? '' : 's'}`,
							],
							[
								'Environments',
								this.envsOf(p)
									.map((e) => e.label)
									.join(' '),
							],
							['Cloud', names(this.cloudsOf(p)) || 'this computer'],
							['Edge and DNS', names(this.edgesOf(p)) || '—'],
						],
					},
				],
				buttons: [{ t: 'Open ›', primary: true, run: () => this.open(p.id, 'overview') }],
			})),
		);
		if (cards.length || !this.ctx.projects.data()) return cards;
		return [
			{
				k: 'card',
				title: '',
				empty: {
					title: 'No projects yet.',
					text: 'Add a project to choose its repositories, environments, cloud and edge platforms; then connect each one on its Connections tab.',
					act: {
						t: 'Add a project',
						primary: true,
						run: () => void this.router.navigate(['/console', 'add']),
					},
				},
			},
		];
	}

	/** Attention: what needs the owner, per project, by count only. */
	private attentionBlocks(): KitBlock[] {
		const note = "The console level never shows a project's data; open the project to see what each item is.";
		if (this.counts.isPending())
			return [
				{
					k: 'card',
					title: 'What needs you · names and counts only',
					items: [{ k: 'note', t: 'Asking each project…' }],
				},
			];
		return [
			{
				k: 'card',
				title: 'What needs you · names and counts only',
				items: [
					{
						k: 'table',
						head: ['Project', 'Needs you', ''],
						rows: (this.counts.data() ?? []).map((c) => ({
							id: c.projectId,
							cells: [
								{ t: c.name },
								{ t: c.count ? `${c.count} items` : 'nothing', pill: c.count ? 'a' : 'g' },
								{ t: 'Open ›', act: () => this.open(c.projectId, 'attention') },
							],
						})),
						open: (row) => this.open(row.id, 'attention'),
						empty: 'No projects yet.',
					},
					{ k: 'note', t: note },
				],
			},
		];
	}

	protected open(projectId: string, page: string): void {
		void this.router.navigate(['/p', projectId, page]);
	}
	protected lockNow(): void {
		void this.api.lockNow();
	}
}
