import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { Loading } from '../shared/loading';
import { DatabaseFamily } from './families/database-family';

/**
 * Watch › Database monitor on an environment that runs on a server (Release Path brief Q9, approved
 * 23 Nov): the server's figures, slow-query shapes with every value shown as "?", and index use,
 * read by observe.sh's `db-report` with the read-only monitor login on a server, and by the same
 * script with the local monitor login on this Mac (its Query plan tab keeps reading as before).
 */
@Component({
	selector: 'rc-db-monitor',
	imports: [Loading, KitBlocks, DatabaseFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data() && !view.isError()) {
			<rc-loading what="Reading the database report with the read-only monitor login…" />
		}
		<!-- R2 (G-08, and the Database monitor): connections, cache and the replica set as rings. -->
		<rc-database-family [environment]="envName()" />
		<rc-k-blocks
			icon="tabler/database-search"
			[blocks]="blocks()"
		/>
	`,
})
export class DbMonitorScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly envName = computed(() => this.state.environment());
	protected readonly onServer = computed(
		() => (this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.cloudId ?? null) !== null,
	);
	protected readonly envLabel = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.label ?? this.envName(),
	);
	protected readonly view = injectQuery(() => ({
		queryKey: ['db-report', this.ctx.projectId(), this.ctx.repoId(), this.envName()],
		queryFn: () =>
			// Runs only when the project and repository are set (enabled below).
			this.onServer()
				? this.api.dbReport(this.ctx.projectId() as string, this.ctx.repoId() as string, this.envName())
				: this.api.localDbReport(),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId() && !!this.envName(),
		staleTime: 60_000,
	}));
	protected size(bytes: number): string {
		return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
	}
	protected days(s: number): string {
		return s >= 86_400 ? `${Math.floor(s / 86_400)} d` : `${Math.floor(s / 3600)} h`;
	}
	protected ops(counters: Record<string, number>): string {
		return Object.values(counters)
			.reduce((a, b) => a + b, 0)
			.toLocaleString('en-IN');
	}
	/** The database's figures, its slow queries and how often each index is used. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const d = this.view.data();
		if (!d)
			return this.view.isError()
				? // A failed read always carries its error.
					[
						{
							k: 'banner',
							tone: 'r',
							t: `The database report could not be read. ${(this.view.error() as Error).message}`,
						},
					]
				: [];
		if ('error' in d)
			return [
				{
					k: 'banner',
					tone: 'a',
					t: `${d.error} Set /infrastructure/mongo-monitor-password for ${this.envLabel()} (Run › Secrets › Rotate, Database monitor password), then Live deploy's Deploy and rotate.`,
				},
			];
		return [
			{ k: 'stat', label: 'Up', value: this.days(d.uptimeSeconds) },
			{ k: 'stat', label: 'Data · storage', value: this.size(d.dataBytes) },
			{ k: 'stat', label: 'Indexes', value: this.size(d.indexBytes) },
			{ k: 'stat', label: 'Operations since start', value: this.ops(d.opcounters) },
			{
				k: 'card',
				title: 'Slow queries · values shown as ?',
				icon: 'tabler/hourglass',
				items: [
					{
						k: 'table',
						head: ['When', 'Collection', 'Shape', 'ms', 'Read · returned', 'Plan'],
						empty: "No slow queries recorded: they appear once the profiler is on for the shop's database.",
						rows: d.slowQueries.map((q, i) => ({
							id: String(i),
							cells: [
								{ t: q.at },
								{ t: q.ns },
								{ t: `${q.op} ${q.shape}` },
								{ t: String(q.millis) },
								{
									t: `${q.examined} · ${q.returned}`,
									pill: q.examined > q.returned * 10 && q.examined > 100 ? ('a' as const) : undefined,
								},
								{ t: q.plan },
							],
						})),
					},
				],
			},
			{
				k: 'card',
				title: 'Index use since the database started',
				icon: 'tabler/list-search',
				items: [
					{
						k: 'table',
						head: ['Collection', 'Index', 'Uses'],
						empty: 'No index figures.',
						rows: d.indexes.map((i) => ({
							id: i.collection + i.index,
							cells: [
								{ t: i.collection },
								{ t: i.index },
								{
									t: i.ops === 0 ? 'never used' : String(i.ops),
									pill: i.ops === 0 ? ('a' as const) : undefined,
								},
							],
						})),
					},
				],
			},
		];
	});
}
