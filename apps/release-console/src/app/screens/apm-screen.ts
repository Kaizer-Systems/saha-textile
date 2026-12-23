import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { LATENCY_BUCKETS_MS, type RequestRoute, type RequestsView } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { Loading } from '../shared/loading';
import { ApmFlags, injectReleaseFlags } from './families/apm-flags';
import { releaseMarks } from './families/screen-family-figures';

const WINDOWS: [number, string][] = [
	[15, '15 min'],
	[60, '1 hour'],
	[1440, '24 hours'],
	[10080, '7 days'],
];

/** “64 ms” or “1.3 s”; “—” when unknown. */
export const duration = (ms: number | null | undefined): string =>
	ms === null || ms === undefined ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
/** A share as a percentage with one decimal. */
export const share = (v: number): string => `${(Math.round(v * 1000) / 10).toFixed(1)}%`;
const routeKey = (r: RequestRoute) => `${r.service} ${r.method} ${r.route}`;

/**
 * Watch › APM: each service's speed, traffic and errors, and any route's latency spread, read from
 * the local stack edge's request log (the time each request took at the edge). Where the time went
 * inside a request comes with tracing.
 */
@Component({
	selector: 'rc-apm-screen',
	imports: [Loading, KitBlocks, ApmFlags],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data() && !view.isError()) {
			<rc-loading what="Reading the request log…" />
		}
		@if (tab() === 'services') {
			<!-- G-05 (round of 7 Dec): the environment's last 24 hours with its releases' violet flags. -->
			<rc-apm-flags />
		}
		<rc-k-blocks
			icon="tabler/activity"
			[blocks]="blocks()"
		/>
	`,
})
export class ApmScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	readonly tab = input('services');
	/** This computer's releases (its passed local pipelines): the flags on this request log's own charts (G-05). */
	private readonly localFlags = injectReleaseFlags(
		() => this.ctx.repo()?.environments.find((e) => e.cloudId === null)?.name ?? '',
	);
	/** The flags of the releases inside a chart's minutes. */
	private marks(series: RequestsView['series']) {
		return releaseMarks(
			this.localFlags(),
			series.map(([t]) => t),
		);
	}
	protected readonly windows = WINDOWS;
	protected readonly minutes = signal(60);
	protected readonly choice = signal<string | null>(null);
	protected readonly duration = duration;
	protected readonly share = share;
	protected readonly routeKey = routeKey;
	protected readonly view = injectQuery(() => ({
		queryKey: ['requests', this.minutes()],
		queryFn: () => this.api.requests(this.minutes()),
		refetchInterval: 30_000,
	}));
	protected readonly windowLabel = computed(() => WINDOWS.find((w) => w[0] === this.minutes())?.[1] ?? '');
	protected readonly picked = computed(() => {
		const routes = this.view.data()?.routes ?? [];
		return routes.find((r) => routeKey(r) === this.choice()) ?? routes[0] ?? null;
	});
	protected readonly p95Values = computed(() => (this.view.data()?.series ?? []).map(([, p95]) => p95 ?? 0));
	protected readonly errorValues = computed(() => (this.view.data()?.series ?? []).map(([, , e]) => e * 100));
	protected readonly lastP95 = computed(() => this.view.data()?.series.at(-1)?.[1] ?? null);
	protected readonly lastErrors = computed(() => this.view.data()?.series.at(-1)?.[2] ?? 0);

	protected bucketLabel(i: number): string {
		const upper = LATENCY_BUCKETS_MS[i];
		const lower = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1];
		return upper === undefined ? `over ${duration(lower)}` : `${duration(lower)} to ${duration(upper)}`;
	}
	/** The window chips, the services' speed and errors, and the routes; or one route's figures and spread. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const windows: KitBlock = {
			k: 'card',
			title: 'From the local stack edge’s request log',
			icon: 'tabler/world-bolt',
			wide: true,
			chips: this.windows.map((w) => ({
				t: w[1],
				tone: this.minutes() === w[0] ? ('c' as const) : ('m' as const),
				run: () => this.minutes.set(w[0]),
			})),
		};
		const v = this.view.data();
		if (!v)
			return this.view.isError()
				? [windows, { k: 'banner', tone: 'r', t: 'The console API is not answering.' }]
				: [windows];
		if (v.note)
			return [
				windows,
				{
					k: 'banner',
					tone: 'a',
					t: `No requests yet. ${v.note} Start the stack on Ship › Live deploy, then open the shop at https://local.saha-textile.localhost.`,
				},
			];
		const pct = (x: number) => (x > 0.01 ? ('r' as const) : undefined);
		if (this.tab() === 'endpoint') {
			const r = this.picked();
			const route: KitBlock[] = r
				? [
						{ k: 'stat', label: 'Calls', value: String(r.count), sub: `${r.perMinute} a minute` },
						{ k: 'stat', label: 'p50', value: duration(r.p50), sub: 'half of the calls were faster' },
						{
							k: 'stat',
							label: 'p95',
							value: duration(r.p95),
							tone: (r.p95 ?? 0) > 1000 ? 'a' : 'c',
							sub: `p99 ${duration(r.p99)}`,
						},
						{
							k: 'stat',
							label: 'Errors',
							value: share(r.errorRate),
							tone: r.errorRate > 0.01 ? 'r' : r.errorRate === 0 ? 'g' : 'c',
							sub: `4xx ${share(r.clientErrorRate)}`,
						},
						{
							k: 'card',
							title: `How long calls took · ${r.method} ${r.route} · ${r.service} · last ${this.windowLabel()}`,
							icon: 'tabler/chart-bar',
							items: [
								{
									k: 'hist',
									values: r.buckets,
									titles: r.buckets.map((n, i) => `${this.bucketLabel(i)}: ${n} calls`),
									labels: ['0 ms', '500 ms', '8 s and more'],
								},
							],
						},
						{
							k: 'card',
							title: 'Time inside this endpoint',
							icon: 'tabler/timeline',
							items: [
								{
									k: 'note',
									t: 'Which calls inside the request took the time (database, Shiprocket, search) shows here once tracing runs on the local stack. The edge’s log gives each request’s total time only.',
								},
							],
						},
					]
				: [];
			return [
				windows,
				...route,
				{
					k: 'card',
					title: 'Choose a route · slowest first',
					icon: 'tabler/route',
					wide: true,
					items: [
						{
							k: 'chips',
							chips: v.routes.map((x) => ({
								t: `${x.method} ${x.route} · ${duration(x.p95)}`,
								tone: this.picked() === x ? ('c' as const) : ('m' as const),
								run: () => this.choice.set(routeKey(x)),
							})),
						},
					],
				},
			];
		}
		return [
			windows,
			{
				k: 'card',
				title: `Latency p95, all services · now ${duration(this.lastP95())}`,
				icon: 'tabler/gauge',
				items: [
					{
						k: 'chart',
						series: [{ colour: '#5ed6ff', values: this.p95Values() }],
						max: Math.max(1, ...this.p95Values()) * 1.15,
						marks: this.marks(v.series),
					},
				],
			},
			{
				k: 'card',
				title: `Server errors · now ${share(this.lastErrors())}`,
				icon: 'tabler/alert-triangle',
				items: [
					{
						k: 'chart',
						series: [{ colour: '#ff4f6d', values: this.errorValues() }],
						max: Math.max(1, ...this.errorValues()) * 1.15,
						marks: this.marks(v.series),
					},
				],
			},
			{
				k: 'card',
				title: 'Services',
				icon: 'tabler/apps',
				items: [
					{
						k: 'table',
						head: ['Service', 'Req / min', 'p50', 'p95', 'p99', 'Errors', 'Apdex'],
						rows: v.services.map((s) => ({
							id: s.service,
							cells: [
								{ t: s.service, pill: (s.apdex ?? 1) < 0.9 ? ('a' as const) : undefined },
								{ t: String(s.perMinute) },
								{ t: duration(s.p50) },
								{ t: duration(s.p95) },
								{ t: duration(s.p99) },
								{ t: share(s.errorRate), pill: pct(s.errorRate) },
								{ t: String(s.apdex ?? '—') },
							],
						})),
					},
				],
			},
			{
				k: 'card',
				title: 'Slowest routes',
				icon: 'tabler/route',
				items: [
					{
						k: 'table',
						head: ['Route', 'Calls', 'p50', 'p95', 'p99', 'Errors'],
						rows: v.routes.slice(0, 12).map((r) => ({
							id: routeKey(r),
							cells: [
								{ t: `${r.method} ${r.route}` },
								{ t: String(r.count) },
								{ t: duration(r.p50) },
								{ t: duration(r.p95) },
								{ t: duration(r.p99) },
								{ t: share(r.errorRate), pill: pct(r.errorRate) },
							],
						})),
					},
					{
						k: 'note',
						t: 'APM means watching each service’s speed, traffic and errors. Apdex is a 0 to 1 score of how many requests felt fast (under 0.5 s). Times are each request’s total at the edge; routes drop query strings and IDs, and the console keeps minute summaries for 7 days, never the requests themselves.',
					},
				],
			},
		];
	});
}
