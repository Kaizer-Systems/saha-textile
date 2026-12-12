import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ServerCores } from './families/server-cores';
import { levelTone } from './local-parts';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, type KitItem, KitBlocks, type Tone } from '../kit/blocks';
import { KitPanel } from '../kit/panel';
import { when } from '../pages/format-time';
import { Loading } from '../shared/loading';

/**
 * Run › Server, Infrastructure, Live logs and Watch › Health on an environment that runs on a server
 * (Release Path brief Part 7, Q8 approved 23 Nov): the server from DigitalOcean's monitoring, the
 * shop from the API's /ops address, containers and logs through the observer login once the server
 * has it. Drawn in the approved kit as the Services frame draws a stack: the server's figures four
 * across, then a card for the server, the shop and its queues, the containers and an open log.
 */
@Component({
	selector: 'rc-server-state',
	imports: [Loading, KitBlocks, KitPanel, ServerCores],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data() && !view.isError()) {
			<rc-loading what="Reading the server from DigitalOcean and the shop's /ops…" />
		}
		@if (cores) {
			<!-- R2 (G-13): the server's cores and disk from its agent. -->
			<rc-server-cores where="server" />
		}
		<rc-k-blocks
			icon="tabler/server"
			[blocks]="blocks()"
		/>
		@if (logService(); as service) {
			<rc-k-panel
				icon="tabler/logs"
				[title]="service + ' · last 15 minutes, masked on the server'"
			>
				@if (logs.data(); as l) {
					<div
						class="xlog"
						style="max-height: 330px; overflow-y: auto; grid-auto-rows: max-content"
					>
						@for (line of l.lines; track $index) {
							<div style="white-space: normal">
								<b class="k1">{{ l.service }}</b>
								{{ line }}
							</div>
						} @empty {
							<div>No lines in the last 15 minutes.</div>
						}
					</div>
				} @else if (logs.isError()) {
					<div
						class="t tr"
						style="font-size: 13px"
					>
						{{ logs.error().message }}
					</div>
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						Reading the log through the observer login…
					</div>
				}
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					<button
						type="button"
						class="btn"
						(click)="logService.set('')"
					>
						Close
					</button>
				</div>
			</rc-k-panel>
		}
		<rc-k-blocks [blocks]="readNote()" />
	`,
})
export class ServerStateScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly when = when;
	/**
	 * Run › Server and Infrastructure show the server's cores and disk on top (R2, G-13); Watch › Health, which this
	 * screen also draws, does not.
	 */
	protected readonly cores = ['server', 'infra'].includes(
		inject(ActivatedRoute, { optional: true })?.snapshot.paramMap.get('screen') ?? '',
	);
	private readonly envName = computed(() => this.state.environment());
	protected readonly envLabel = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.label ?? this.envName(),
	);
	protected readonly view = injectQuery(() => ({
		queryKey: ['server-state', this.ctx.projectId(), this.ctx.repoId(), this.envName()],
		queryFn: () => this.api.serverState(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.envName()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId() && !!this.envName(),
		refetchInterval: 60_000,
	}));
	protected pct(v: number | null): string {
		return v === null ? '—' : `${Math.round(v)}%`;
	}
	protected mb(v: number | null): string {
		return v === null
			? '—'
			: v >= 1024 ** 3
				? `${(v / 1024 ** 3).toFixed(1)} GB`
				: `${Math.round(v / 1024 ** 2)} MB`;
	}
	/** The service whose log is open (observe.sh `logs`, through the observer login). */
	protected readonly logService = signal('');
	protected readonly logs = injectQuery(() => ({
		queryKey: ['server-logs', this.ctx.projectId(), this.ctx.repoId(), this.envName(), this.logService()],
		queryFn: () =>
			this.api.serverLogs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.envName(), this.logService()),
		enabled: !!this.logService(),
	}));

	/** A part's state chip: green when it answered well, red when it failed, amber while it has nothing yet. */
	protected chip(state: string, ok: boolean, t = state): { t: string; tone: Tone } {
		return { t, tone: state === 'error' ? 'r' : ok ? 'g' : 'a' };
	}

	protected readonly blocks = computed<KitBlock[]>(() => {
		const s = this.view.data();
		if (!s)
			return this.view.isError()
				? [
						{
							k: 'banner',
							tone: 'r',
							t: `The server could not be read. ${(this.view.error() as Error).message}`,
						},
					]
				: [];
		const m = s.machine;
		const out: KitBlock[] = [];
		if (m.state === 'ok')
			out.push(
				{ k: 'stat', label: 'CPU', value: this.pct(m.cpuPercent), tone: levelTone(m.cpuPercent ?? 0) },
				{ k: 'stat', label: 'Memory', value: this.pct(m.memoryPercent), tone: levelTone(m.memoryPercent ?? 0) },
				{ k: 'stat', label: 'Disk', value: this.pct(m.diskPercent), tone: levelTone(m.diskPercent ?? 0) },
				{ k: 'stat', label: 'Read', value: when(s.readAt) },
			);
		const shopReady = s.shop.state === 'ok' && s.shop.message === 'queues empty';
		const queues: KitItem[] = s.shop.queues.length
			? [
					{
						k: 'table',
						head: ['Queue', 'Waiting', 'Active', 'Delayed', 'Failed'],
						rows: s.shop.queues.map((q) => ({
							id: q.queue,
							cells: [
								{ t: q.queue },
								{ t: String(q.waiting) },
								{ t: String(q.active) },
								{ t: String(q.delayed) },
								q.failed > 0 ? { t: String(q.failed), pill: 'r' as const } : { t: String(q.failed) },
							],
						})),
					},
				]
			: [];
		out.push(
			{
				k: 'card',
				title: 'Server · DigitalOcean monitoring',
				icon: 'tabler/server',
				chips: [this.chip(m.state, m.state === 'ok')],
				items: [{ k: 'note', t: m.message }],
			},
			{
				k: 'card',
				title: 'Shop · /ops',
				icon: 'tabler/building-store',
				chips: [this.chip(s.shop.state, shopReady, s.shop.state === 'ok' ? 'ready' : s.shop.state)],
				items: [
					{ k: 'note', t: s.shop.state === 'ok' ? `ready · ${s.shop.message}` : s.shop.message },
					...queues,
				],
			},
			{
				k: 'card',
				title: 'Containers · observer',
				icon: 'tabler/brand-docker',
				chips: [this.chip(s.containers.state, s.containers.state === 'ok')],
				items: [
					{ k: 'note', t: s.containers.message },
					...(s.containers.items.length
						? [
								{
									k: 'table' as const,
									head: ['Container', 'State', 'CPU', 'Memory / limit', ''],
									open: (row: { id: string }) => this.logService.set(row.id),
									rows: s.containers.items.map((c) => {
										const ok = c.state === 'running' && c.health !== 'unhealthy';
										return {
											id: c.service,
											sel: this.logService() === c.service,
											cells: [
												{ t: c.service },
												{
													t: `${c.health || c.state}${c.restarts ? ` · ${c.restarts} restarts` : ''}`,
													pill: ok ? ('g' as const) : ('r' as const),
												},
												{ t: this.pct(c.cpuPercent) },
												{ t: `${this.mb(c.memBytes)} / ${this.mb(c.memLimitBytes)}` },
												{ t: 'Log', act: () => this.logService.set(c.service) },
											],
										};
									}),
								},
							]
						: []),
				],
			},
		);
		return out;
	});
	/** Under everything: when it was read and how (no new open port, no agent). */
	protected readonly readNote = computed<KitBlock[]>(() => {
		const s = this.view.data();
		return s
			? [
					{
						k: 'banner',
						tone: 'c',
						t: `Read ${when(s.readAt)} for ${this.envLabel()}: no new open port and no agent on the server. This Mac's own containers are on the Local tab.`,
					},
				]
			: [];
	});
}
