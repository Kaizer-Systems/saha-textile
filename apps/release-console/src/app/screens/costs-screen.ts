import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { VENDOR_NAMES, type Vendor } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { injectEnvTags } from './env-tag-dialog';
import { CostsFamily } from './families/shop-families';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, firstCardButtons, type KitButton } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** Once a day while open (brief 26gq3NbcbBESea6abRtsa3: billing changes about daily), and at once on opening. */
export const COSTS_REFRESH_MS = 24 * 60 * 60 * 1000;

/**
 * Governance › Costs and quotas (brief 26gq3NbcbBESea6abRtsa3, screen 10): what each service of this
 * repository charges this month. DigitalOcean's figures come from its billing read (the read key
 * linked on Connections); a service whose bill the console cannot read says so.
 */
@Component({
	selector: 'rc-costs-screen',
	imports: [Loading, KitBlocks, CostsFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (bills.isPending()) {
			<rc-loading what="Reading DigitalOcean's billing…" />
		}
		<!-- R2 (G-24): this month by service and month by month, from DigitalOcean's invoices. -->
		<rc-costs-family />
		<rc-k-blocks
			icon="tabler/receipt"
			[blocks]="blocks()"
		/>
	`,
})
export class CostsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly names = VENDOR_NAMES;
	private readonly slots = computed(() => (this.ctx.repo()?.cloud ?? []).filter((c) => c.vendor === 'digitalocean'));
	protected readonly bills = injectQuery(() => ({
		queryKey: ['costs', this.ctx.projectId(), this.ctx.repoId(), this.slots().map((s) => s.id)],
		queryFn: () =>
			Promise.all(
				this.slots().map(async (s) => {
					const a = await this.api.cloudAccount(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', s.id);
					return a.state === 'ok'
						? {
								slot: s.id,
								ok: true,
								usage: a.data.monthToDateUsage,
								balance: a.data.accountBalance,
								message: '',
							}
						: { slot: s.id, ok: false, usage: null, balance: null, message: a.message };
				}),
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
		refetchInterval: COSTS_REFRESH_MS,
	}));
	private readonly tags = injectEnvTags();
	protected readonly servers = injectQuery(() => ({
		queryKey: ['costs-servers', this.ctx.projectId(), this.ctx.repoId(), this.slots().map((s) => s.id)],
		queryFn: () =>
			Promise.all(
				this.slots().map(async (s) => {
					const p = this.ctx.projectId() ?? '';
					const r = this.ctx.repoId() ?? '';
					const [droplets, catalog] = await Promise.all([
						this.api.droplets(p, r, s.id),
						this.api.doCatalog(p, r, s.id),
					]);
					const price = new Map(
						(catalog.state === 'ok' ? catalog.data.sizes : []).map((z) => [z.slug, z.priceMonthly]),
					);
					return (droplets.state === 'ok' ? droplets.data : []).map((d) => ({
						id: d.id,
						name: d.name,
						monthly: price.get(d.size) ?? null,
					}));
				}),
			).then((all) => all.flat()),
		enabled: this.slots().length > 0,
		refetchOnMount: 'always' as const,
		refetchInterval: COSTS_REFRESH_MS,
	}));
	/** Servers grouped by their environment tag, untagged ones last. */
	protected readonly byEnv = computed(() => {
		const envs = this.ctx.repo()?.environments ?? [];
		const tags = this.tags.data() ?? {};
		const groups = new Map<string, { env: string; names: string[]; monthly: number | null }>();
		for (const d of this.servers.data() ?? []) {
			const name = tags[`do:droplet:${d.id}`];
			const env = name ? (envs.find((e) => e.name === name)?.label ?? name) : 'no environment';
			const g = groups.get(env) ?? { env, names: [], monthly: 0 };
			g.names.push(d.name);
			g.monthly = g.monthly === null || d.monthly === null ? null : g.monthly + d.monthly;
			groups.set(env, g);
		}
		return [...groups.values()].sort((a, b) =>
			a.env === 'no environment' ? 1 : b.env === 'no environment' ? -1 : a.env.localeCompare(b.env),
		);
	});
	/** The repository's other services: their bills are not read. */
	protected readonly others = computed(() => {
		const r = this.ctx.repo();
		if (!r) return [] as Vendor[];
		const all: Vendor[] = [r.sourceCode.vendor, ...r.edge.map((e) => e.vendor), ...r.secrets.map((x) => x.vendor)];
		return [...new Set(all)];
	});
	protected readonly readAt = computed(() =>
		this.bills.dataUpdatedAt()
			? `read ${new Date(this.bills.dataUpdatedAt()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);
	protected money(value: string | null): string {
		return value === null || value === '' ? '—' : `$${value}`;
	}
	protected readonly againButton = computed<KitButton>(() => ({
		t: 'Check again',
		primary: true,
		disabled: this.bills.isFetching(),
		run: () => void this.bills.refetch(),
	}));
	constructor() {
		usePageActions(() => [this.againButton()]);
	}
	/** This month's bills, then (with a cloud) the servers by environment at list price. */
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() => firstCardButtons(this.cards(), [this.againButton()]));
	private readonly cards = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: `This month · ${this.readAt()}`,
			icon: 'tabler/receipt',
			items: [
				{
					k: 'table',
					head: ['Service', 'This month so far', 'Balance', 'Read from'],
					rows: [
						...(this.bills.data() ?? []).map((b) => ({
							id: b.slot,
							cells: b.ok
								? [
										{ t: 'DigitalOcean' },
										{ t: this.money(b.usage) },
										{ t: this.money(b.balance) },
										{ t: 'DigitalOcean billing' },
									]
								: [{ t: 'DigitalOcean' }, { t: b.message }],
						})),
						...this.others().map((v) => ({
							id: v,
							cells: [{ t: this.names[v] }, { t: `The console reads no bill from ${this.names[v]}.` }],
						})),
					],
				},
			],
		},
		...(this.slots().length
			? [
					{
						k: 'card' as const,
						title: 'Servers by environment · monthly list price',
						icon: 'tabler/server',
						items: [
							{
								k: 'table' as const,
								head: ['Environment', 'Servers', 'A month'],
								empty: 'No droplets on this account.',
								rows: this.byEnv().map((g) => ({
									id: g.env,
									cells: [
										{ t: g.env },
										{ t: g.names.join(', ') },
										{ t: g.monthly === null ? '—' : `$${g.monthly.toFixed(2)}` },
									],
								})),
							},
							{
								k: 'note' as const,
								t: 'Each server counts under the environment it is tagged with on DigitalOcean › Droplets; volumes, backups and snapshots are billed on top.',
							},
						],
					},
				]
			: []),
	]);
}
