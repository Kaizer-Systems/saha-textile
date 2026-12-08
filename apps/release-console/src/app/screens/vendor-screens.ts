import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import { type Droplet, type VendorAnswer, envOfBranch, envOfHost } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { EnvTagDialog, injectDefaultBranch, injectEnvTags } from './env-tag-dialog';
import { DropletsFamily } from './families/droplets-family';
import { PipelinesFamily } from './families/pipelines-family';
import { SshList } from './ssh-list';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, type KitRow, toneOf } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { Loading } from '../shared/loading';

/** Why a vendor screen has no data: not connected (amber, with the way to connect) or an error (red). */
@Component({
	imports: [Loading, KitBlocks],
	selector: 'rc-vendor-state',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (pending()) {
			<rc-loading [what]="'Reading ' + vendor() + '…'" />
		} @else if (note(); as n) {
			<rc-k-blocks [blocks]="[n]" />
		} @else if (answer()?.state === 'ok') {
			<ng-content />
		}
	`,
})
export class VendorState {
	private readonly router = inject(Router);
	private readonly ctx = inject(ConsoleContext);
	readonly vendor = input.required<string>();
	readonly answer = input<VendorAnswer<unknown> | undefined>(undefined);
	readonly pending = input(false);
	readonly failed = input(false);
	/** The banner that takes the screen's place when there is nothing to show. */
	protected readonly note = computed<KitBlock | null>(() => {
		const a = this.answer();
		if (this.failed())
			return { k: 'banner', tone: 'r', t: 'The console API is not answering. Start it with pnpm console.' };
		if (a?.state === 'not-connected')
			return {
				k: 'banner',
				tone: 'a',
				t: `Not connected. ${a.message}`,
				act: { t: 'Open Connections ›', run: () => this.connect() },
			};
		if (a?.state === 'error') {
			// A key without one product's scope (HTTP 403): the approved permission card, with the way to fix it.
			const endpoint = /refused .* \(403\)|not allowed to perform/i.test(a.message)
				? a.message.match(/\/v2\/[a-z_/]+/)?.[0]
				: undefined;
			if (endpoint)
				return {
					k: 'denied',
					endpoint,
					act: {
						t: "Open the key's scopes",
						primary: true,
						run: () =>
							window.open('https://cloud.digitalocean.com/account/api/tokens', '_blank', 'noopener'),
					},
				};
			return { k: 'banner', tone: 'r', t: `${this.vendor()} answered with an error. ${a.message}` };
		}
		return null;
	});
	protected connect(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'settings'], { queryParams: { tab: 'connections' } });
	}
}

const ok = <T>(a: VendorAnswer<T> | undefined): T | null => (a?.state === 'ok' ? a.data : null);

/** Ship › Code › Pipelines: the latest workflow runs, read live from GitHub Actions. */
@Component({
	selector: 'rc-pipelines-screen',
	imports: [VendorState, KitBlocks, PipelinesFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="GitHub"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			<!-- The live job lane and branch rings (Servers Anywhere brief R2, frame 11); the phone has no picture of it. -->
			@if (!vp.phone()) {
				<rc-pipelines-family />
			}
			<rc-k-blocks
				icon="tabler/route-2"
				[blocks]="blocks()"
			/>
		</rc-vendor-state>
	`,
})
export class PipelinesScreen {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly when = when;
	private readonly branches = injectDefaultBranch();
	/** The environments a run's branch deploys to (owner, 23 Nov). */
	protected envOfBranch(branch: string): string {
		const envs = this.ctx.repo()?.environments ?? [];
		return envOfBranch(envs, branch, this.branches.data()?.defaultBranch ?? '') ?? '—';
	}
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'runs', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.runs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 30_000,
	}));
	protected readonly rows = computed(() => ok(this.q.data()) ?? []);
	protected readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});
	/** The runs table, its status bar drawn above it (approved frame). */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const rows: KitRow[] = this.rows().map((r) => {
			const st = this.stateOf(r.status, r.conclusion);
			return {
				id: String(r.id),
				cells: [
					{ t: r.name },
					{ t: r.branch },
					{ t: r.event },
					{ t: st[1], pill: toneOf(st[0]) },
					{ t: when(r.createdAt) },
					{ t: this.envOfBranch(r.branch) },
					{ t: 'GitHub ↗', href: r.url },
				],
			};
		});
		return [
			{
				k: 'card',
				title: `Workflow runs · latest ${rows.length} · read ${when(this.readAt())}`,
				items: [
					{
						k: 'table',
						head: ['Workflow', 'Branch', 'Event', 'State', 'Started', 'Environment', ''],
						rows,
						empty: 'No runs yet.',
					},
				],
			},
		];
	});
	protected stateOf(status: string, conclusion: string | null): [string, string] {
		if (status === 'waiting') return ['amber', 'waiting for approval'];
		if (status !== 'completed') return ['cy', status.replace('_', ' ')];
		if (conclusion === 'success') return ['ok', 'passed'];
		if (conclusion === 'failure') return ['red', 'failed'];
		return ['muted', conclusion ?? 'done'];
	}
}

/** The repository's first DigitalOcean slot, the one these screens read. */
function doSlot(ctx: ConsoleContext): string {
	return ctx.repo()?.cloud.find((c) => c.vendor === 'digitalocean')?.id ?? '';
}
function cfSlot(ctx: ConsoleContext) {
	return ctx.repo()?.edge.find((e) => e.vendor === 'cloudflare') ?? null;
}

/** DigitalOcean › Compute › Droplets: every droplet the read key sees. */
@Component({
	selector: 'rc-droplets-screen',
	imports: [VendorState, KitBlocks, SshList, EnvTagDialog, DropletsFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="DigitalOcean"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			<!-- The droplets on the honeycomb with their rings (Servers Anywhere brief R2, frame 9); desktop only. -->
			@if (!vp.phone()) {
				<rc-droplets-family [droplets]="rows()" />
			}
			<rc-k-blocks
				icon="tabler/droplet"
				[blocks]="blocks()"
			/>
		</rc-vendor-state>
		@if (tagging(); as d) {
			<rc-env-tag-dialog
				[resource]="'do:droplet:' + d.id"
				[name]="d.name"
				[preset]="envOf(d.id) ?? ''"
				(closed)="tagging.set(null)"
			/>
		}
		<!-- Always shown, even with no droplets or while DigitalOcean answers: the list is needed before the first server. -->
		<rc-ssh-list />
	`,
})
export class DropletsScreen {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly when = when;
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'droplets', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.droplets(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', doSlot(this.ctx)),
		refetchInterval: 60_000,
	}));
	protected readonly rows = computed(() => ok(this.q.data()) ?? []);
	protected readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});
	private readonly router = inject(Router);
	private readonly account = injectQuery(() => ({
		queryKey: ['vendor', 'do-account', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.cloudAccount(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', doSlot(this.ctx)),
	}));
	protected readonly running = computed(() => this.rows().filter((d) => d.status === 'active').length);
	private readonly tags = injectEnvTags();
	protected readonly tagging = signal<Droplet | null>(null);
	protected envOf(id: number): string | null {
		return this.tags.data()?.[`do:droplet:${id}`] ?? null;
	}
	protected readonly month = computed(() => ok(this.account.data())?.monthToDateUsage ?? null);
	protected readonly limit = computed(() => ok(this.account.data())?.dropletLimit ?? null);
	protected open(tab: string): void {
		void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
	}
	constructor() {
		// The approved frame repeats the first button by the title.
		usePageActions(() => [this.buttons[0] as KitButton]);
	}
	private readonly buttons: KitButton[] = [
		{ t: 'Create and destroy jobs', primary: true, run: () => this.open('creating') },
		{ t: 'Destroy a server', run: () => this.open('destroy') },
		{ t: 'Create droplet', run: () => this.open('region') },
	];
	/** The approved Droplets frame: four figures, the droplet table and its three buttons. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const rows = this.rows();
		return [
			{
				k: 'stat',
				label: 'Droplets',
				value: String(rows.length),
				sub: `${this.running()} running · ${rows.length - this.running()} not running`,
			},
			{
				k: 'stat',
				label: 'This month',
				value: this.month() ? `$${this.month()}` : '—',
				sub: 'whole account · DigitalOcean billing',
			},
			{ k: 'stat', label: 'Droplet limit', value: String(this.limit() ?? '—'), sub: 'on this account' },
			{ k: 'stat', label: 'Read', value: when(this.readAt()), sub: 'with the read key, every minute' },
			{
				k: 'card',
				title: `Droplets · ${rows.length}`,
				buttons: this.buttons,
				items: [
					{
						k: 'table',
						head: [
							'Name',
							'Status',
							'Region',
							'Size',
							'CPU · memory · disk',
							'IPv4',
							'Tags',
							'Environment',
						],
						empty: 'No droplets on this account.',
						rows: rows.map((d) => ({
							id: String(d.id),
							cells: [
								{
									t: d.name,
									pill:
										d.status === 'active'
											? 'g'
											: d.status === 'off'
												? 'r'
												: d.status === 'new'
													? 'a'
													: 'c',
								},
								{ t: d.status },
								{ t: d.region },
								{ t: d.size },
								{ t: `${d.vcpus} vCPU · ${d.memoryMb / 1024} GB · ${d.diskGb} GB` },
								{ t: d.ipv4 ?? '—' },
								{ t: d.tags.join(', ') || '—' },
								{
									t: this.envOf(d.id) ?? 'Tag environment',
									act: () => this.tagging.set(d),
									label: `Tag the environment of ${d.name}`,
								},
							],
						})),
					},
				],
			},
		];
	});
}

/** DigitalOcean › Manage › Cloud account: the account, droplet limit and this cycle's usage. */
@Component({
	selector: 'rc-do-account-screen',
	imports: [VendorState, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="DigitalOcean"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			<rc-k-blocks
				icon="tabler/user-circle"
				[blocks]="blocks()"
			/>
		</rc-vendor-state>
	`,
})
export class DoAccountScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'do-account', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.cloudAccount(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', doSlot(this.ctx)),
	}));
	protected readonly account = computed(() => ok(this.q.data()));
	protected readonly blocks = computed<KitBlock[]>(() => {
		const a = this.account();
		if (!a) return [];
		return [
			{ k: 'stat', label: 'Team', value: a.team || '—', sub: a.status },
			{ k: 'stat', label: 'Droplet limit', value: String(a.dropletLimit), sub: 'on this account' },
			{
				k: 'stat',
				label: 'This cycle so far',
				value: a.monthToDateUsage ? `$${a.monthToDateUsage}` : '—',
				sub: 'month to date',
			},
			{
				k: 'stat',
				label: 'Balance',
				value: a.accountBalance ? `$${a.accountBalance}` : '—',
				sub: a.accountBalance ? 'account balance' : 'needs the billing read scope',
			},
		];
	});
}

/** Cloudflare › Account › Domains: every site (zone) the read token sees. */
@Component({
	selector: 'rc-cf-domains-screen',
	imports: [VendorState, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="Cloudflare"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			<rc-k-blocks
				icon="tabler/world"
				[blocks]="blocks()"
			/>
		</rc-vendor-state>
	`,
})
export class CfDomainsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly when = when;
	protected readonly blocks = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: `Sites on the account · read ${when(this.readAt())}`,
			items: [
				{
					k: 'table',
					head: ['Domain', 'Status', 'Plan', 'Account'],
					empty: 'The token sees no site.',
					rows: this.rows().map((z) => ({
						id: z.id,
						cells: [
							{ t: z.name, pill: z.status === 'active' ? 'g' : 'a' },
							{ t: z.status },
							{ t: z.plan },
							{ t: z.account },
						],
					})),
				},
			],
		},
	]);
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'zones', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.zones(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', cfSlot(this.ctx)?.id ?? ''),
	}));
	protected readonly rows = computed(() => ok(this.q.data()) ?? []);
	protected readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});
}

/** Cloudflare › Domain › DNS: every record in the slot's first zone. */
@Component({
	selector: 'rc-dns-screen',
	imports: [VendorState, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="Cloudflare"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			<rc-k-blocks
				icon="tabler/world-www"
				[blocks]="blocks()"
			/>
		</rc-vendor-state>
	`,
})
export class DnsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly when = when;
	/** A web record's environment from its host (owner, 23 Nov); mail and text records belong to no one. */
	protected envOfRecord(type: string, name: string): string {
		if (!['A', 'AAAA', 'CNAME'].includes(type)) return '—';
		return envOfHost(this.ctx.repo()?.environments ?? [], name) ?? '—';
	}
	protected readonly zone = computed(() => cfSlot(this.ctx)?.zones[0] ?? '');
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'dns', this.ctx.projectId(), this.ctx.repoId(), this.zone()],
		queryFn: () =>
			this.api.dns(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', cfSlot(this.ctx)?.id ?? '', this.zone()),
		enabled: !!this.zone(),
	}));
	protected readonly rows = computed(() => ok(this.q.data()) ?? []);
	protected readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});
	protected readonly blocks = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: `${this.zone()} · ${this.rows().length} records · read ${when(this.readAt())}`,
			items: [
				{
					k: 'table',
					head: ['Type', 'Name', 'Content', 'Proxy', 'TTL', 'Environment'],
					empty: 'No records.',
					rows: this.rows().map((r) => ({
						id: r.id,
						cells: [
							{ t: r.type },
							{ t: r.name },
							{ t: r.content },
							r.proxied === null
								? { t: '—' }
								: {
										t: r.proxied ? 'proxied' : 'DNS only',
										pill: r.proxied ? ('a' as const) : ('c' as const),
									},
							{ t: r.ttl === 1 ? 'auto' : String(r.ttl) },
							{ t: this.envOfRecord(r.type, r.name) },
						],
					})),
				},
			],
		},
	]);
}
