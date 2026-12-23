import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import {
	type ReleaseFlags,
	type RequestsView,
	releaseFlagsAnswerSchema,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { dayLine, p95Line, releaseMarks } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { KitArea } from '../../kit/area';
import { KitPanel } from '../../kit/panel';
import { KIT_COLOURS } from '../../kit/ring';

/**
 * An environment's releases of the last seven days (round of 7 Dec, G-05): a server environment's release tags, this
 * computer's passed local pipelines, each with what it brought. One read every five minutes, shared by every chart
 * that carries the violet flags.
 */
export function injectReleaseFlags(environment: () => string) {
	const api = inject(ConsoleApi);
	const ctx = inject(ConsoleContext);
	const q = injectQuery(() => ({
		queryKey: ['families', 'releases', ctx.projectId(), ctx.repoId(), environment()],
		queryFn: () =>
			api.familyRead(
				ctx.projectId() as string,
				ctx.repoId() as string,
				'releases',
				releaseFlagsAnswerSchema,
				`?env=${encodeURIComponent(environment())}`,
			),
		enabled: !!ctx.projectId() && !!ctx.repoId() && !!environment(),
		staleTime: 5 * 60_000,
		refetchInterval: 5 * 60_000,
	}));
	return computed<ReleaseFlags['flags']>(() => {
		const a = q.data();
		return a?.state === 'ok' ? a.data.flags : [];
	});
}

/**
 * Watch › APM (round of 7 Dec, G-05): the environment's p95 and its requests a minute over the last 24 hours, each
 * chart carrying a violet flag at every release (hover it for what changed). This computer's from its stack edge's
 * request log; a server environment's from its agents' edge figures.
 */
@Component({
	selector: 'rc-apm-flags',
	imports: [KitPanel, KitArea],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@for (c of charts(); track c.title) {
			<rc-k-panel
				icon="tabler/chart-area"
				[title]="c.title"
			>
				<span
					k-ch
					class="chipg v"
				>
					{{ c.releases }}
				</span>
				<rc-k-area
					[series]="c.series"
					[height]="120"
					[max]="c.max"
					[marks]="c.marks"
				/>
				<div class="xm tm">{{ c.words }}</div>
			</rc-k-panel>
		}
	`,
})
export class ApmFlags {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly env = computed(() =>
		this.ctx.repo()?.environments.find((e) => e.name === this.state.environment()),
	);
	private readonly flags = injectReleaseFlags(() => this.state.environment());
	private readonly onServer = computed(() => !!this.env()?.cloudId);
	protected readonly day = injectQuery(() => ({
		queryKey: ['families', 'apm-day', this.state.environment(), this.onServer()],
		queryFn: (): Promise<RequestsView> =>
			this.onServer() ? this.api.agentRequests(this.state.environment(), 1440) : this.api.requests(1440),
		enabled: !!this.env(),
		refetchInterval: 60_000,
	}));
	protected readonly charts = computed(() => {
		const env = this.env();
		const series = this.day.data()?.series ?? [];
		if (!env || !series.length) return [];
		const label = env.label;
		const flags = this.flags();
		const releases = `${flags.length} release${flags.length === 1 ? '' : 's'}`;
		const words = (unit: string) =>
			`${unit} · the last 24 hours · a violet flag marks a release; hover it for its changes`;
		const p95 = p95Line(series);
		const requests = dayLine(series, (m) => m[3]);
		return [
			{
				title: `p95 response · ${label}`,
				releases,
				series: [{ colour: KIT_COLOURS['v'] as string, values: p95.values }],
				max: Math.max(1, ...p95.values) * 1.15,
				marks: releaseMarks(flags, p95.times),
				words: words('ms'),
			},
			{
				title: `Requests a minute · ${label}`,
				releases,
				series: [{ colour: KIT_COLOURS['c'] as string, values: requests.values }],
				max: Math.max(1, ...requests.values) * 1.15,
				marks: releaseMarks(flags, requests.times),
				words: words('requests'),
			},
		];
	});
}
