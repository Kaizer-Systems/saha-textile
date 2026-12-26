import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import {
	indiaClock,
	PIPELINE_STAGES,
	type Branches,
	type ContainerStat,
	type DockerSnapshot,
	type Job,
	type JobLine,
	type LocalAction,
	type PipelineStage,
	type Series,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { HealthBeats } from './families/health-beats';
import { ServerCores } from './families/server-cores';
import { formatBytes } from './format';
import { KIT_COLOUR, LocalGate, Ring, formatRate, levelTone, percent } from './local-parts';
import { TROUBLE_STEPS, type Trouble, TroubleSteps, troubleFor } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, type KitButton, type KitItem, type KitRow, KitBlocks, type Tone } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { BranchPicker } from '../shared/branch-picker';

const WINDOWS: [number, string][] = [
	[15, '15 min'],
	[60, '1 hour'],
	[1440, '24 hours'],
	[10080, '7 days'],
];

/** Rates per second between two Docker readings, by container. */
export function containerRates(
	prev: DockerSnapshot | null,
	now: DockerSnapshot,
): Map<string, { rx: number | null; tx: number | null; read: number | null; write: number | null }> {
	const seconds = prev ? (Date.parse(now.at) - Date.parse(prev.at)) / 1000 : 0;
	const before = new Map((prev?.stats ?? []).map((s) => [s.name, s]));
	const r = (a: number | null | undefined, b: number | null | undefined) =>
		seconds > 0 && typeof a === 'number' && typeof b === 'number' && b >= a ? (b - a) / seconds : null;
	return new Map(
		now.stats.map((s) => {
			const p = before.get(s.name);
			return [
				s.name,
				{
					rx: r(p?.netRxBytes, s.netRxBytes),
					tx: r(p?.netTxBytes, s.netTxBytes),
					read: r(p?.blockReadBytes, s.blockReadBytes),
					write: r(p?.blockWriteBytes, s.blockWriteBytes),
				},
			];
		}),
	);
}

/** A history series' first and last times, as the kit's chart writes them under the line. */
export function seriesSpan(points: Series['points']): { from: string; to: string } {
	const at = (p: Series['points'][number] | undefined) => (p ? when(new Date(p[0]).toISOString()) : '');
	return { from: at(points[0]), to: at(points[points.length - 1]) };
}

/** A container's short name, as the honeycomb and the switch chips show it. */
const short = (name: string) => name.replace(/^saha-textile-/, '');

/* ======================================================================= Server */

/** One history chart of the Server screen: its name, line, top and the figure now. */
interface Chart {
	label: string;
	values: number[];
	colour: string;
	max: number;
	now: string;
	tone: Tone;
	from: string;
	to: string;
}

/**
 * Run › Server, Metrics tab, for an environment on this computer: the Mac itself, as the approved
 * frame draws it: rings and load side by side, Docker and the history's window chips, then a chart
 * per figure.
 */
@Component({
	selector: 'rc-server-screen',
	imports: [NgTemplateOutlet, LocalGate, KitBlocks, KitPanel, Ring, ServerCores],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-local-gate>
			<!-- R2 (G-13): per-core bars and the start-up disk, above the Mac's rings. -->
			<rc-server-cores where="mac" />
			@if (mac.data(); as m) {
				@if (vp.phone()) {
					<rc-k-panel title="This Mac · now">
						<ng-container *ngTemplateOutlet="rings" />
					</rc-k-panel>
					<rc-k-blocks [blocks]="loadBlocks()" />
				} @else {
					<div class="g2">
						<rc-k-panel title="This Mac · now">
							<ng-container *ngTemplateOutlet="rings" />
						</rc-k-panel>
						<rc-k-blocks [blocks]="loadBlocks()" />
					</div>
				}
				<ng-template #rings>
					<div
						class="row"
						style="gap: 30px; flex-wrap: wrap; justify-content: space-around"
					>
						<rc-ring
							label="CPU"
							[value]="m.cpu?.used ?? 0"
						/>
						<rc-ring
							label="Memory"
							[value]="memPct()"
						/>
						<rc-ring
							label="Start-up disk"
							[value]="diskPct()"
						/>
					</div>
				</ng-template>
				<rc-k-blocks
					icon="tabler/device-desktop"
					[blocks]="blocks()"
				/>
			} @else if (mac.isError()) {
				<rc-k-blocks [blocks]="failed()" />
			}
		</rc-local-gate>
	`,
})
export class ServerScreen {
	protected readonly vp = inject(Viewport);
	/** A history chart's icon. */
	protected chartIcon(label: string): string {
		if (label === 'CPU') return 'tabler/cpu';
		if (label === 'Memory') return 'tabler/device-sd-card';
		return label.endsWith('out') ? 'tabler/upload' : 'tabler/download';
	}
	private readonly api = inject(ConsoleApi);
	protected readonly windows = WINDOWS;
	protected readonly minutes = signal(60);
	protected readonly bytes = formatBytes;
	protected readonly mac = injectQuery(() => ({
		queryKey: ['mac'],
		queryFn: () => this.api.mac(),
		refetchInterval: 5000,
	}));
	protected readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 5000,
	}));
	private readonly hist = injectQuery(() => ({
		queryKey: ['history', 'mac', this.minutes()],
		queryFn: () => this.api.history('mac', ['cpu', 'mem_used', 'net_rx_rate', 'net_tx_rate'], this.minutes()),
		refetchInterval: this.minutes() <= 60 ? 5000 : 60_000,
	}));
	protected readonly memPct = computed(() => percent(this.mac.data()?.memory.used, this.mac.data()?.memory.total));
	protected readonly diskPct = computed(() => percent(this.mac.data()?.disk?.used, this.mac.data()?.disk?.total));
	protected readonly charts = computed<Chart[]>(() => {
		const series = this.hist.data() ?? [];
		const points = (name: string) => series.find((s) => s.name === name)?.points ?? [];
		const pick = (name: string) => points(name).map(([, v]) => v);
		const last = (v: number[]) => v[v.length - 1];
		const top = (v: number[]) => Math.max(1, ...v) * 1.15;
		const cpu = pick('cpu');
		const mem = pick('mem_used');
		const rx = pick('net_rx_rate');
		const tx = pick('net_tx_rate');
		const cpuTone = levelTone(last(cpu) ?? 0);
		return [
			{
				label: 'CPU',
				values: cpu,
				colour: KIT_COLOUR[cpuTone],
				max: 100,
				now: `${(last(cpu) ?? 0).toFixed(1)}%`,
				tone: cpuTone,
				...seriesSpan(points('cpu')),
			},
			{
				label: 'Memory',
				values: mem,
				colour: KIT_COLOUR.a,
				max: this.mac.data()?.memory.total ?? top(mem),
				now: formatBytes(last(mem) ?? null),
				tone: 'c',
				...seriesSpan(points('mem_used')),
			},
			{
				label: 'Network in',
				values: rx,
				colour: KIT_COLOUR.g,
				max: top(rx),
				now: formatRate(last(rx)),
				tone: 'c',
				...seriesSpan(points('net_rx_rate')),
			},
			{
				label: 'Network out',
				values: tx,
				colour: KIT_COLOUR.v,
				max: top(tx),
				now: formatRate(last(tx)),
				tone: 'c',
				...seriesSpan(points('net_tx_rate')),
			},
		];
	});
	protected running(d: DockerSnapshot): number {
		return d.containers.filter((c) => c.state === 'running').length;
	}
	protected sum(stats: ContainerStat[], key: 'memoryBytes' | 'cpuPercent'): number {
		return stats.reduce((n, s) => n + (s[key] ?? 0), 0);
	}
	/** Shown in the template only when this Mac could not be read. */
	protected readonly failed = computed<KitBlock[]>(() => [
		{ k: 'banner', tone: 'r', t: (this.mac.error() as Error).message },
	]);
	/** Load and memory: the frame's key-value card beside the rings. */
	protected readonly loadBlocks = computed<KitBlock[]>(() => {
		const m = this.mac.data();
		if (!m) return [];
		return [
			{
				k: 'card',
				title: 'Load and memory',
				icon: 'tabler/gauge',
				items: [
					{
						k: 'kv',
						pairs: [
							[
								'Load (1, 5, 15 min)',
								m.load ? `${m.load.one} · ${m.load.five} · ${m.load.fifteen}` : '—',
							],
							['CPU cores', String(m.cpus ?? '—')],
							['Memory in use', `${formatBytes(m.memory.used)} of ${formatBytes(m.memory.total)}`],
							[
								'Compressed · wired',
								`${formatBytes(m.memory.compressed)} · ${formatBytes(m.memory.wired)}`,
							],
							['Swap in use', formatBytes(m.swapUsed)],
							[
								'Disk free',
								`${formatBytes(m.disk?.free ?? null)} of ${formatBytes(m.disk?.total ?? null)}`,
							],
						],
					},
				],
			},
		];
	});
	/** Docker and the history beside it, then a chart per figure (the approved monitor cards). */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const d = this.docker.data();
		const charts = this.charts();
		const filled = charts.some((c) => c.values.length);
		const chips = this.windows.map(([n, t]) => ({
			t,
			tone: n === this.minutes() ? ('c' as const) : ('m' as const),
			run: () => this.minutes.set(n),
		}));
		const history: KitItem[] = filled
			? charts.map((c) => ({ k: 'stat', label: c.label, value: c.now, tone: c.tone }))
			: [
					{
						k: 'note',
						t: 'The history fills as the console runs; the first points appear within seconds.',
					},
				];
		return [
			{
				k: 'card',
				title: 'Docker on this Mac',
				items: d
					? [
							{
								k: 'kv',
								pairs: [
									['Docker', d.reachable ? `running · ${d.version}` : 'not running'],
									['Its virtual machine', `${d.cpus ?? '—'} CPUs · ${formatBytes(d.memoryTotal)}`],
									['Saha Textile containers', `${this.running(d)} running of ${d.containers.length}`],
									['Their memory', formatBytes(this.sum(d.stats, 'memoryBytes'))],
									['Their CPU', `${this.sum(d.stats, 'cpuPercent').toFixed(1)}%`],
								],
							},
						]
					: [{ k: 'note', t: 'Reading Docker…' }],
			},
			{
				k: 'card',
				title: 'History · every 5 seconds, minute averages beyond 2 hours',
				icon: 'tabler/chart-line',
				// The phone draws no chips in a card's heading, so there they are a row of their own.
				chips: this.vp.phone() ? [] : chips,
				items: this.vp.phone() ? [{ k: 'chips', chips }, ...history] : history,
			},
			...charts
				.filter((c) => c.values.length)
				.map<KitBlock>((c) => ({
					k: 'card',
					title: c.label,
					icon: this.chartIcon(c.label),
					items: [
						{
							k: 'chart',
							series: [{ colour: c.colour, values: c.values }],
							max: c.max,
							from: c.from,
							to: c.to,
						},
					],
				})),
		];
	});
}

/* ======================================================================= Infrastructure */

/** Run › Infrastructure: every Saha Textile container on this Mac with its live figures and history. */
@Component({
	selector: 'rc-infra-screen',
	imports: [LocalGate, KitBlocks, ServerCores],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-local-gate>
			<!-- R2 (G-13, also on Infrastructure): per-core bars and the start-up disk. -->
			<rc-server-cores where="mac" />
			<rc-k-blocks
				icon="tabler/topology-star-3"
				[blocks]="blocks()"
			/>
		</rc-local-gate>
	`,
})
export class InfraScreen {
	private readonly api = inject(ConsoleApi);
	protected readonly when = when;
	protected readonly bytes = formatBytes;
	protected readonly rate = formatRate;
	protected readonly pct = percent;
	protected readonly open = signal<string | null>(null);
	private readonly prev = signal<DockerSnapshot | null>(null);
	protected readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 5000,
	}));
	private last: DockerSnapshot | null = null;
	protected readonly rates = computed(() => {
		const now = this.docker.data();
		return now ? containerRates(this.prev(), now) : new Map();
	});
	private readonly hist = injectQuery(() => ({
		queryKey: ['history', this.open()],
		queryFn: () =>
			this.api.history(`container:${this.open()}`, ['cpu', 'mem', 'net_rx_rate', 'block_write_rate'], 60),
		enabled: !!this.open(),
		refetchInterval: 5000,
	}));

	constructor() {
		effect(() => {
			const now = this.docker.data();
			if (now && now !== this.last) {
				this.prev.set(this.last);
				this.last = now;
			}
		});
	}

	protected stat(name: string): ContainerStat | undefined {
		return this.docker.data()?.stats.find((s) => s.name === name);
	}
	protected series(name: string): number[] {
		return (
			this.hist
				.data()
				?.find((s) => s.name === name)
				?.points.map(([, v]) => v) ?? []
		);
	}
	/** Click a container for its last hour; click it again to close it. */
	protected toggle(name: string): void {
		this.open.set(this.open() === name ? null : name);
	}

	/** The approved frame: one card with the honeycomb, the table and its note; then the open container's last hour. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const d = this.docker.data();
		if (!d)
			return this.docker.isError() ? [{ k: 'banner', tone: 'r', t: (this.docker.error() as Error).message }] : [];
		const rows: KitRow[] = d.containers.map((c) => {
			const s = this.stat(c.name);
			const r = this.rates().get(c.name);
			const ok = c.state === 'running' && !c.status.includes('unhealthy');
			return {
				id: c.name,
				sel: this.open() === c.name,
				cells: [
					{ t: `${c.name} ${c.image}`, pill: ok ? 'g' : 'r' },
					{ t: c.status },
					{ t: s?.cpuPercent === null || s?.cpuPercent === undefined ? '—' : `${s.cpuPercent}%` },
					{ t: formatBytes(s?.memoryBytes ?? null) },
					{ t: `${formatRate(r?.rx)} · ${formatRate(r?.tx)}` },
					{ t: `${formatRate(r?.read)} · ${formatRate(r?.write)}` },
					{ t: String(s?.pids ?? '—') },
				],
			};
		});
		const out: KitBlock[] = [
			{
				k: 'card',
				title: `Containers on this Mac · read ${when(d.at)} · every 5 s`,
				items: [
					{
						k: 'hex',
						groups: [
							{
								name: 'this computer',
								cells: d.containers.map((c) => {
									const s = this.stat(c.name);
									return {
										label: short(c.name).slice(0, 14),
										value: Math.round(s?.cpuPercent ?? 0),
										title: `${c.name} · CPU ${s?.cpuPercent ?? 0}% · memory ${formatBytes(s?.memoryBytes ?? null)}`,
									};
								}),
							},
						],
					},
					{
						k: 'table',
						head: [
							'Container',
							'State',
							'CPU',
							'Memory',
							'Network in · out',
							'Disk read · write',
							'Processes',
						],
						rows,
						empty: 'No Saha Textile containers on this Mac.',
						open: (row) => this.toggle(row.id),
					},
					{ k: 'note', t: 'Click a container for its last hour.' },
				],
			},
		];
		const name = this.open();
		if (name) {
			const charts: [string, string, string, (v: number | undefined) => string][] = [
				['CPU %', 'cpu', KIT_COLOUR.c, (v) => (v === undefined ? '—' : `${v}%`)],
				['Memory', 'mem', KIT_COLOUR.a, (v) => formatBytes(v ?? null)],
				['Network in', 'net_rx_rate', KIT_COLOUR.g, formatRate],
				['Disk write', 'block_write_rate', KIT_COLOUR.v, formatRate],
			];
			const icons: Record<string, string> = {
				cpu: 'tabler/cpu',
				mem: 'tabler/device-sd-card',
				net_rx_rate: 'tabler/download',
				block_write_rate: 'tabler/device-floppy',
			};
			for (const [label, key, colour, fmt] of charts) {
				const values = this.series(key);
				const points = this.hist.data()?.find((s) => s.name === key)?.points ?? [];
				out.push({
					k: 'card',
					title: `${short(name)} · ${label} · last hour`,
					icon: icons[key],
					chips: [{ t: `now ${fmt(values[values.length - 1])}` }],
					items: values.length
						? [
								{
									k: 'chart',
									series: [{ colour, values }],
									max: key === 'cpu' ? 100 : Math.max(1, ...values) * 1.15,
									...seriesSpan(points),
								},
							]
						: [
								{
									k: 'note',
									t: 'The history fills as the console runs; the first points appear within seconds.',
								},
							],
				});
			}
		}
		return out;
	});
}

/* ======================================================================= Live logs */

export interface LogLine {
	time: string;
	level: 'err' | 'warn' | 'ok' | 'dim' | '';
	source: string;
	message: string;
	requestId: string;
}

/** One `docker logs --timestamps` line, reading the apps' JSON log lines where it can. */
export function readLogLine(raw: string): LogLine {
	const space = raw.indexOf(' ');
	const stamp = space > 0 ? raw.slice(0, space) : '';
	const rest = space > 0 ? raw.slice(space + 1) : raw;
	// Docker writes UTC; the console shows India's clock, as in every figure beside the log.
	const time = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(stamp) ? indiaClock(stamp, true) : '';
	let level: LogLine['level'] = /\b(error|err|fatal|exception)\b/i.test(rest)
		? 'err'
		: /\bwarn(ing)?\b/i.test(rest)
			? 'warn'
			: '';
	let message = rest;
	let source = '';
	let requestId =
		/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})\b/.exec(rest)?.[1] ?? '';
	if (rest.startsWith('{')) {
		try {
			const j = JSON.parse(rest) as Record<string, unknown>;
			const lvl = String(j['level'] ?? j['severity'] ?? '').toLowerCase();
			level = /error|fatal/.test(lvl)
				? 'err'
				: /warn/.test(lvl)
					? 'warn'
					: /debug|verbose/.test(lvl)
						? 'dim'
						: '';
			message = String(j['message'] ?? j['msg'] ?? rest);
			source = String(j['context'] ?? j['kind'] ?? '');
			requestId = String(j['requestId'] ?? j['request_id'] ?? requestId);
			const status = Number(j['status']);
			if (Number.isFinite(status) && j['uri']) {
				message = `${String(j['method'] ?? '')} ${String(j['uri'])} → ${status} · ${String(j['request_time'] ?? '')}s`;
				source = 'edge';
				level = status >= 500 ? 'err' : status >= 400 ? 'warn' : '';
			}
		} catch {
			/* not JSON: keep the line as it is */
		}
	}
	return { time, level, source, message, requestId };
}

/** A log line's level as the approved live logs (D2.5) write it: its row tint, its word and the word's colour. */
export function lineLevel(level: LogLine['level']): { row: string; cls: string; word: string } {
	if (level === 'err') return { row: 'e', cls: 'lv-e', word: 'ERR' };
	if (level === 'warn') return { row: 'w', cls: 'lv-w', word: 'WARN' };
	return { row: '', cls: 'lv-i', word: level === 'dim' ? 'DEBUG' : 'INFO' };
}

/** Run › Live logs: one container's log, followed live, filtered by words, errors or one request. */
@Component({
	selector: 'rc-tail-screen',
	imports: [LocalGate, KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-local-gate>
			<rc-k-panel
				title="Live logs · this Mac's containers"
				icon="tabler/logs"
			>
				<span
					k-ch
					style="display: contents"
				>
					@for (n of tails; track n) {
						<span
							role="button"
							tabindex="0"
							[class]="tail() === n ? 'chipg c' : 'chipg m'"
							[attr.aria-pressed]="tail() === n"
							(click)="tail.set(n)"
							(keydown.enter)="tail.set(n)"
						>
							{{ n }} lines
						</span>
					}
				</span>
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					@for (c of containers(); track c) {
						<span
							role="button"
							tabindex="0"
							[class]="container() === c ? 'chipg c' : 'chipg m'"
							[attr.aria-pressed]="container() === c"
							(click)="container.set(c)"
							(keydown.enter)="container.set(c)"
						>
							{{ short(c) }}
						</span>
					}
				</div>
				<div class="fld">
					<label for="rc-tail-find">Find</label>
					<input
						id="rc-tail-find"
						class="in"
						type="search"
						autocomplete="off"
						placeholder="words in the line"
						[value]="find()"
						(input)="find.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label for="rc-tail-request">Request</label>
					<input
						id="rc-tail-request"
						class="in"
						type="search"
						autocomplete="off"
						placeholder="request id"
						[value]="request()"
						(input)="request.set($any($event.target).value.trim())"
					/>
				</div>
				@if (logs.isError()) {
					<div
						class="t tr"
						style="font-size: 13px"
					>
						{{ logs.error().message }}
					</div>
				} @else if (logs.isPending() && container()) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						Reading the log of {{ container() }}…
					</div>
				} @else if (container()) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ shown().length }} of {{ lines().length }} lines{{
							mode() === 'follow' ? ' · following, every 3 s' : ''
						}}. Personal data is masked by the apps before it is logged.
					</div>
					<div
						class="xlog"
						style="max-height: 330px; overflow-y: auto; grid-auto-rows: max-content"
					>
						@for (l of shown(); track $index) {
							@let lv = level(l.level);
							<div
								style="white-space: normal"
								[class]="lv.row"
							>
								@if (l.source) {
									<b class="k1">{{ l.source }}</b>
								}
								<span [class]="lv.cls">{{ lv.word }}</span>
								{{ l.time }} {{ l.message }}
								@if (l.requestId) {
									<span
										class="k2"
										role="button"
										tabindex="0"
										[attr.title]="'Show request ' + l.requestId"
										(click)="request.set(l.requestId)"
										(keydown.enter)="request.set(l.requestId)"
									>
										req {{ l.requestId.slice(0, 4) }}…
									</span>
								}
							</div>
						}
					</div>
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						Choose a container.
					</div>
				}
			</rc-k-panel>
		</rc-local-gate>
	`,
})
export class TailScreen {
	private readonly api = inject(ConsoleApi);
	readonly mode = input('follow');
	protected readonly tails = [100, 300, 1000];
	protected readonly short = short;
	protected readonly level = lineLevel;
	protected readonly container = signal<string>('');
	/** The container an address names (`?container=`, from Fleet's Logs buttons), first if it runs. */
	private readonly wanted = inject(ActivatedRoute, { optional: true })?.snapshot.queryParamMap.get('container') ?? '';
	protected readonly tail = signal(300);
	protected readonly find = signal('');
	protected readonly request = signal('');
	private readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 15_000,
	}));
	protected readonly containers = computed(() => (this.docker.data()?.containers ?? []).map((c) => c.name));
	protected readonly logs = injectQuery(() => ({
		queryKey: ['logs', this.container(), this.tail()],
		queryFn: () => this.api.logs(this.container(), this.tail(), ''),
		enabled: !!this.container(),
		refetchInterval: this.mode() === 'follow' || this.mode() === 'errors' ? 3000 : false,
	}));
	protected readonly lines = computed(() => (this.logs.data()?.lines ?? []).map(readLogLine));
	protected readonly shown = computed(() => {
		const words = this.find().toLowerCase();
		const req = this.request();
		return this.lines().filter(
			(l) =>
				(this.mode() !== 'errors' || l.level === 'err' || l.level === 'warn') &&
				(!words || `${l.source} ${l.message}`.toLowerCase().includes(words)) &&
				(!req || l.requestId === req),
		);
	});

	constructor() {
		effect(() => {
			const names = this.containers();
			if (!this.container() && names.length)
				// names is not empty here, so the first name is always there.
				this.container.set(
					names.includes(this.wanted)
						? this.wanted
						: (names.find((n) => n.includes('api')) ?? (names[0] as string)),
				);
		});
	}
}

/* ======================================================================= Health */

/** Watch › Health for this Mac: one tile per part, green, amber or red. */
@Component({
	selector: 'rc-health-screen',
	imports: [LocalGate, KitBlocks, HealthBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-local-gate>
			<!-- R2 (G-07, and Health): each part's last 60 checks. -->
			<rc-health-beats />
			<rc-k-blocks
				icon="tabler/heartbeat"
				[blocks]="blocks()"
			/>
		</rc-local-gate>
	`,
})
export class HealthScreen {
	private readonly vp = inject(Viewport);
	/** Nothing read yet: the tiles would be empty, so the screen says it is reading. */
	protected readonly dockerPending = computed(() => this.docker.isPending() || this.shop.isPending());
	/** Docker down, or the stack not answering: the steps to bring it back. */
	protected readonly trouble = computed<Trouble | null>(() => {
		const d = this.docker.data();
		if (d && !d.reachable) return 'docker';
		const stack = d?.containers.filter((c) => c.name.startsWith('saha-textile-stack-')) ?? [];
		if (d && (!stack.length || stack.some((c) => c.state !== 'running'))) return 'stack-down';
		const api = this.shop.data()?.stack;
		if (stack.length && this.shop.data() && (!api || (api.status ?? 500) >= 400)) return 'stack-down';
		return null;
	});
	private readonly api = inject(ConsoleApi);
	private readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 10_000,
	}));
	private readonly shop = injectQuery(() => ({
		queryKey: ['shop-health'],
		queryFn: () => this.api.shopHealth(),
		refetchInterval: 10_000,
	}));
	protected readonly tiles = computed(() => {
		const tiles: { name: string; state: string; cls: 'g' | 'a' | 'r' }[] = [];
		const d = this.docker.data();
		tiles.push({
			name: 'Docker',
			state: d?.reachable ? `running · ${d.version}` : 'not running',
			cls: d?.reachable ? 'g' : 'r',
		});
		for (const c of d?.containers ?? [])
			tiles.push({
				name: short(c.name),
				state: c.status,
				cls:
					c.state !== 'running' || c.status.includes('unhealthy')
						? 'r'
						: c.status.includes('starting')
							? 'a'
							: 'g',
			});
		const s = this.shop.data();
		const ready = (label: string, a: { status?: number; body: unknown } | null | undefined) => {
			const body = a?.body && typeof a.body === 'object' ? (a.body as Record<string, unknown>) : {};
			const st = String(body['status'] ?? '');
			tiles.push({
				name: label,
				state: !a ? 'not running' : (a.status ?? 500) >= 400 ? `answered ${a.status}` : st || 'ok',
				cls: !a ? 'r' : (a.status ?? 500) >= 400 ? 'r' : st === 'degraded' ? 'a' : 'g',
			});
		};
		if (s) {
			ready('Shop API · pnpm dev', s.dev);
			ready(`Shop API · stack (:${s.stackPort})`, s.stack);
		}
		return tiles;
	});
	/**
	 * The approved frame: one card, a figure per part (its name lit in its tone, what it says above
	 * it), the legend, then what to do when something is down. The phone lists the parts as rows.
	 */
	protected readonly blocks = computed<KitBlock[]>(() => {
		if (this.dockerPending()) return [];
		const t = this.trouble();
		const tiles = this.tiles();
		const parts: KitItem[] = this.vp.phone()
			? [
					{
						k: 'table',
						head: [],
						rows: tiles.map((x) => ({
							id: x.name,
							cells: [{ t: x.name }, { t: x.state, pill: x.cls }],
						})),
					},
				]
			: tiles.map((x) => ({ k: 'stat', label: x.state, value: x.name, tone: x.cls }));
		return [
			{
				k: 'card',
				title: 'Everything on this Mac · every 10 s',
				icon: 'tabler/heartbeat',
				items: [
					...parts,
					{
						k: 'note',
						t: 'Green: answering. Amber: running but not fully ready. Red: down or failing its check.',
					},
					...(t ? [{ k: 'list' as const, items: TROUBLE_STEPS[t].map((s) => s.replace(/`/g, '')) }] : []),
				],
			},
		];
	});
}

/* ======================================================================= Live deploy */

interface StageView {
	stage: PipelineStage;
	cls: 'ok' | 'red' | 'run' | 'wait' | 'skip';
	time: string;
}

/** The lane of pipeline stages from a job's JSON events, in the brief's lane states. */
export function stageLane(
	job: Job | null,
	lines: JobLine[],
	plan: { from?: PipelineStage; only?: PipelineStage },
): StageView[] {
	const wanted = (s: PipelineStage) =>
		plan.only
			? s === plan.only
			: plan.from
				? PIPELINE_STAGES.indexOf(s) >= PIPELINE_STAGES.indexOf(plan.from)
				: true;
	const state = new Map<string, { status: string; seconds?: number }>();
	for (const l of lines) {
		const e = l.event;
		if (!e || typeof e['stage'] !== 'string' || typeof e['status'] !== 'string' || e['stage'] === 'run') continue;
		state.set(e['stage'], {
			status: e['status'],
			seconds: typeof e['seconds'] === 'number' ? e['seconds'] : undefined,
		});
	}
	return PIPELINE_STAGES.map((stage) => {
		const s = state.get(stage);
		const time = s?.seconds !== undefined ? `${Math.round(s.seconds)}s` : '';
		if (!wanted(stage)) return { stage, cls: 'skip', time: 'not in this run' };
		if (!s) return { stage, cls: 'wait', time: job?.status === 'running' ? 'waiting' : '' };
		if (s.status === 'passed') return { stage, cls: 'ok', time };
		if (s.status === 'failed') return { stage, cls: 'red', time: time || 'failed' };
		return {
			stage,
			cls: job?.status === 'running' ? 'run' : 'red',
			time: job?.status === 'running' ? 'running…' : 'stopped',
		};
	});
}

const STAGE_NAMES: Record<PipelineStage, string> = {
	checks: 'Checks (lint, tests, builds)',
	proof: 'Production proof (made-up keys)',
	images: 'Images to the local registry',
	release: 'Release folder from dev values',
	deploy: 'Deploy the local stack',
	record: 'Record the run',
};

/**
 * A lane stage's number box: the kit's green tick when passed, red when failed, and otherwise the cyan
 * dot every approved frame draws for a step (one left out of the run included).
 */
export function stageMark(cls: StageView['cls']): { style: string; mark: string } {
	if (cls === 'ok') return { style: '', mark: '✓' };
	if (cls === 'red')
		return {
			style: 'background:rgba(255,79,109,.14);color:var(--r);box-shadow:inset 0 0 0 1px rgba(255,79,109,.4)',
			mark: '!',
		};
	return {
		style: 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)',
		mark: '•',
	};
}

/** A local job's state as a kit tone: passed green, failed red, running cyan, stopped muted. */
const jobTone = (status: Job['status']): Tone =>
	status === 'passed' ? 'g' : status === 'failed' ? 'r' : status === 'stopped' ? 'm' : 'c';

/** Ship › Live deploy, Local tab: run the local pipeline and the stack from here, and watch it. */
@Component({
	selector: 'rc-deploy-screen',
	imports: [NgTemplateOutlet, LocalGate, TroubleSteps, BranchPicker, KitBlocks, KitPanel, Ring],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-local-gate>
			@if (vp.phone()) {
				<rc-k-blocks [blocks]="phonePipeline()" />
				<div class="pgh">Release</div>
				<div class="plist">
					@for (t of releaseLines(); track $index) {
						<div
							class="li"
							style="grid-template-columns: minmax(0, 1fr)"
						>
							<span
								class="clamp"
								style="-webkit-line-clamp: 2"
							>
								{{ t }}
							</span>
						</div>
					}
				</div>
			} @else {
				<div class="g2">
					<rc-k-panel
						title="Pipeline"
						icon="tabler/route-2"
					>
						<div>
							@for (s of laneView(); track s.stage) {
								@let mk = mark(s.cls);
								<div class="step">
									<span
										class="n"
										[style]="mk.style"
									>
										{{ mk.mark }}
									</span>
									<!-- The approved frames write a step's state after its name, the last column empty. -->
									<span>{{ s.time ? stageNames[s.stage] + ' ' + s.time : stageNames[s.stage] }}</span>
									<span></span>
								</div>
							}
						</div>
					</rc-k-panel>
					<rc-k-panel
						title="Release"
						icon="tabler/rocket"
					>
						<div
							class="row"
							style="gap: 22px"
						>
							<rc-ring
								[value]="progress()"
								[label]="runLabel()"
								[tone]="releaseTone()"
							/>
							<div style="display: grid; gap: 6px">
								<span class="chipg m">{{ runLabel() }}</span>
								<span [class]="'chipg ' + titleTone()">{{ releaseLines()[2] }}</span>
							</div>
						</div>
					</rc-k-panel>
				</div>
			}
			<rc-k-blocks [blocks]="systemsBlocks()" />
			<form
				style="display: contents"
				(submit)="start($event)"
			>
				<rc-k-panel
					title="Deploy to local · the same stages as GitHub"
					icon="tabler/device-laptop"
				>
					<span
						k-ch
						style="display: contents"
					>
						<span
							role="button"
							tabindex="0"
							[class]="!plan().from && !plan().only ? 'chipg c' : 'chipg m'"
							(click)="plan.set({})"
							(keydown.enter)="plan.set({})"
						>
							All stages
						</span>
						@for (s of stages; track s) {
							<span
								role="button"
								tabindex="0"
								[class]="plan().from === s ? 'chipg c' : 'chipg m'"
								(click)="plan.set({ from: s })"
								(keydown.enter)="plan.set({ from: s })"
							>
								From {{ s }}
							</span>
						}
					</span>
					<!-- On this computer the branch can change for one run (owner, 20 Nov); the run starts with git pull. -->
					@if (repository(); as repo) {
						<rc-branch-picker
							label="Branch"
							context="this run"
							[branches]="branchList()?.branches ?? []"
							[defaultBranch]="branchList()?.defaultBranch ?? null"
							[current]="branchList()?.current ?? null"
							[value]="branch()"
							[waitingText]="branchList()?.note || 'loading branches…'"
							[refreshing]="fetchingBranches()"
							(picked)="chosenBranch.set($event)"
							(refresh)="readBranches(repo, true)"
						/>
						<div
							class="t m"
							style="font-size: 13px"
						>
							The run starts with a git pull of {{ branch() || 'this folder’s branch' }}: it fetches
							GitHub and fast-forwards when GitHub's copy is ahead. It never switches this folder's
							branch.
						</div>
					}
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						@for (s of stages; track s) {
							<span
								role="button"
								tabindex="0"
								[class]="plan().only === s ? 'chipg c' : 'chipg m'"
								(click)="plan.set({ only: s })"
								(keydown.enter)="plan.set({ only: s })"
							>
								Only {{ s }}
							</span>
						}
					</div>
					@if (checksBlocked()) {
						<div
							class="t ta"
							style="font-size: 13px"
						>
							Checks would rebuild under your running dev servers ({{ busyServers() }}). Stop them, or
							start from the proof stage.
						</div>
					}
					<div class="fld">
						<label for="rc-deploy-pin">PIN</label>
						<input
							id="rc-deploy-pin"
							class="in"
							type="password"
							inputmode="numeric"
							maxlength="6"
							autocomplete="off"
							aria-label="Console PIN"
							placeholder="—"
							[value]="pin()"
							(input)="pin.set($any($event.target).value)"
						/>
					</div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						One run at a time. Proof uses made-up keys on purpose; the release and deploy stages use the
						real dev values from Infisical.
					</div>
					@if (!vp.phone()) {
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<ng-container *ngTemplateOutlet="runButtons" />
						</div>
					}
					@if (message()) {
						<div
							class="t m"
							style="font-size: 13px"
						>
							{{ message() }}
						</div>
					}
				</rc-k-panel>
				@if (vp.phone()) {
					<ng-container *ngTemplateOutlet="runButtons" />
				}
				<ng-template #runButtons>
					<button
						type="submit"
						class="btn"
						[style.justify-content]="vp.phone() ? 'center' : null"
						[disabled]="busy() || running()"
					>
						Start the run
					</button>
					@if (running()) {
						<button
							type="button"
							class="btn d"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[disabled]="busy()"
							(click)="stop()"
						>
							Stop the run
						</button>
					}
				</ng-template>
			</form>
			<rc-trouble-steps [trouble]="troubleFor(message())" />
			<rc-k-blocks [blocks]="stackBlocks()" />
			@if (current(); as j) {
				<rc-k-panel
					icon="tabler/terminal-2"
					[title]="'Output · ' + j.label"
				>
					<span
						k-ch
						style="display: contents"
					>
						<span
							role="button"
							tabindex="0"
							[class]="raw() ? 'chipg m' : 'chipg c'"
							(click)="raw.set(false)"
							(keydown.enter)="raw.set(false)"
						>
							Events only
						</span>
						<span
							role="button"
							tabindex="0"
							[class]="raw() ? 'chipg c' : 'chipg m'"
							(click)="raw.set(true)"
							(keydown.enter)="raw.set(true)"
						>
							Every line
						</span>
					</span>
					<div
						class="xlog"
						style="max-height: 330px; overflow-y: auto; grid-auto-rows: max-content"
					>
						@for (l of output(); track l.seq) {
							<div
								style="white-space: normal"
								[class.m]="l.stream === 'err'"
							>
								<span class="lv-i">{{ l.seq }}</span>
								{{ l.text }}
							</div>
						}
					</div>
				</rc-k-panel>
				@if (j.status === 'failed') {
					<rc-trouble-steps [trouble]="failedTrouble(j)" />
				}
			}
		</rc-local-gate>
	`,
})
export class DeployScreen {
	protected readonly vp = inject(Viewport);
	protected readonly troubleFor = troubleFor;
	protected readonly mark = stageMark;
	/** A failed run's steps: from what its last lines say, or the general ones. */
	protected failedTrouble(j: Job): Trouble {
		return (
			troubleFor(
				j.lines
					.slice(-40)
					.map((l) => l.text)
					.join('\n'),
			) ?? 'run-failed'
		);
	}
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	protected readonly when = when;
	protected readonly stages = PIPELINE_STAGES;
	protected readonly stageNames = STAGE_NAMES;
	protected readonly stackActions: [LocalAction, string][] = [
		['stack-env', 'Write stack files'],
		['stack-up', 'Start the stack'],
		['stack-start-apps', 'Start shop containers'],
		['stack-stop-apps', 'Stop shop containers'],
	];
	protected readonly plan = signal<{ from?: PipelineStage; only?: PipelineStage }>({ from: 'proof' });
	private readonly ctx = inject(ConsoleContext);
	/** The Live deploy tab: an environment on this computer. */
	readonly environment = input('');
	protected readonly repository = computed(() => {
		const repo = this.ctx.repo();
		return repo?.sourceCode.vendor === 'github' ? repo.sourceCode.repository : null;
	});
	protected readonly branchList = signal<Branches | null>(null);
	protected readonly fetchingBranches = signal(false);
	/** A branch chosen for this run only; the environment's own until then. */
	protected readonly chosenBranch = signal('');
	protected readonly branch = computed(
		() =>
			this.chosenBranch() ||
			this.ctx.repo()?.environments.find((e) => e.name === this.environment())?.branch ||
			this.branchList()?.current ||
			'',
	);
	private readonly loadsBranches = effect(() => {
		const repo = this.repository();
		if (repo) void this.readBranches(repo);
	});
	protected async readBranches(repository: string, refresh = false): Promise<void> {
		this.fetchingBranches.set(true);
		try {
			this.branchList.set(await this.api.repositoryBranches(repository, refresh));
		} catch (err) {
			this.branchList.set({ defaultBranch: null, current: null, branches: [], note: (err as Error).message });
		} finally {
			this.fetchingBranches.set(false);
		}
	}
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly raw = signal(false);
	protected readonly watching = signal<string | null>(null);
	/** The PIN typed for a run (and to stop it), and the one typed for the stack's actions. */
	protected readonly pin = signal('');
	protected readonly stackPin = signal('');
	private readonly lines = signal<JobLine[]>([]);
	private readonly lineJob = signal<string | null>(null);

	protected readonly jobs = injectQuery(() => ({
		queryKey: ['jobs'],
		queryFn: () => this.api.jobs(),
		refetchInterval: 5000,
	}));
	private readonly helper = injectQuery(() => ({
		queryKey: ['helper'],
		queryFn: () => this.api.helper(),
		refetchInterval: 10_000,
	}));
	private readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 10_000,
	}));
	private readonly shop = injectQuery(() => ({
		queryKey: ['shop-health'],
		queryFn: () => this.api.shopHealth(),
		refetchInterval: 10_000,
	}));

	protected readonly currentId = computed(() => {
		const list = this.jobs.data() ?? [];
		return this.watching() ?? list.find((j) => j.status === 'running')?.id ?? list[list.length - 1]?.id ?? null;
	});
	private readonly detail = injectQuery(() => ({
		queryKey: ['job', this.currentId(), this.lines().length],
		queryFn: () =>
			this.api.job(
				this.currentId() ?? '',
				this.lineJob() === this.currentId() ? (this.lines().at(-1)?.seq ?? 0) : 0,
			),
		enabled: !!this.currentId(),
		refetchInterval: 2000,
	}));
	protected readonly current = computed<Job | null>(() => this.detail.data() ?? null);
	protected readonly running = computed(
		() => this.current()?.status === 'running' || this.current()?.status === 'stopping',
	);

	/** The approved frame repeats the run's main button by the title. */
	protected readonly startAction = computed<KitButton>(() => ({
		t: 'Start the run',
		primary: true,
		disabled: this.busy() || this.running(),
		run: () => void this.start(),
	}));

	constructor() {
		usePageActions(() => [this.startAction()]);
		effect(() => {
			const d = this.detail.data();
			if (!d) return;
			if (this.lineJob() !== d.id) {
				this.lineJob.set(d.id);
				this.lines.set(d.lines);
			} else if (d.lines.length) {
				const last = this.lines().at(-1)?.seq ?? 0;
				const fresh = d.lines.filter((l) => l.seq > last);
				if (fresh.length) this.lines.set([...this.lines(), ...fresh].slice(-5000));
			}
		});
	}

	private readonly runPlan = computed(() => {
		const label = this.current()?.label ?? '';
		const only = /\(only (\w+)\)/.exec(label)?.[1] as PipelineStage | undefined;
		const from = /\(from (\w+)\)/.exec(label)?.[1] as PipelineStage | undefined;
		return this.current()?.kind === 'pipeline' ? { only, from } : this.plan();
	});
	protected readonly laneView = computed(() =>
		stageLane(this.current()?.kind === 'pipeline' ? this.current() : null, this.lines(), this.runPlan()),
	);
	protected readonly progress = computed(() => {
		const lane = this.laneView().filter((s) => s.cls !== 'skip');
		return lane.length ? Math.round((lane.filter((s) => s.cls === 'ok').length / lane.length) * 100) : 0;
	});
	protected readonly title = computed(() => {
		const j = this.current();
		if (!j) return 'Ready';
		return { running: 'Running', stopping: 'Stopping', passed: 'Passed', failed: 'Failed', stopped: 'Stopped' }[
			j.status
		];
	});
	/** What the ring names under it (and the first chip beside it): the open run, or none yet. */
	protected readonly runLabel = computed(() => this.current()?.label ?? 'no run yet');
	/** The ring as the frame draws a run's progress: violet, green once passed, red once failed. */
	protected readonly releaseTone = computed<Tone>(() =>
		this.current()?.status === 'failed' ? 'r' : this.current()?.status === 'passed' ? 'g' : 'v',
	);
	/** The phone's Release list (the frame's three lines): the progress, the run, its state in capitals. */
	protected readonly releaseLines = computed(() => [
		`${this.progress()}%`,
		this.runLabel(),
		this.title().toUpperCase(),
	]);
	protected readonly titleTone = computed<Tone>(() => {
		const j = this.current();
		return j && j.status !== 'stopped' ? jobTone(j.status) : 'm';
	});
	protected readonly events = computed(() =>
		this.lines()
			.filter((l) => l.event && (l.event['note'] || l.event['step'] || l.event['status']))
			.slice(-60)
			.map((l) => {
				// The filter above keeps only lines with an event.
				const e = l.event as Record<string, unknown>;
				const time = typeof e['time'] === 'string' ? indiaClock(e['time'], true) : '';
				const status = String(e['status'] ?? '');
				const text = String(
					e['note'] ??
						e['step'] ??
						`${status}${e['reason'] ? ` · ${String(e['reason'])}` : ''}${typeof e['seconds'] === 'number' ? ` in ${Math.round(e['seconds'])}s` : ''}`,
				);
				return {
					time,
					stage: String(e['stage'] ?? ''),
					text,
					level: status === 'failed' ? 'err' : status === 'passed' ? 'ok' : '',
				};
			}),
	);
	protected readonly output = computed(() =>
		(this.raw()
			? this.lines()
			: this.lines().filter((l) => l.stream === 'out' || /error|fail/i.test(l.text))
		).slice(-1500),
	);
	protected readonly busyServers = computed(() =>
		Object.entries(this.helper.data()?.devServers ?? {})
			.filter(([, up]) => up)
			.map(([n]) => n)
			.join(', '),
	);
	protected readonly checksBlocked = computed(() => {
		const p = this.plan();
		const runsChecks = p.only ? p.only === 'checks' : !p.from || p.from === 'checks';
		return runsChecks && !!this.busyServers();
	});
	protected readonly systems = computed<[string, string, string][]>(() => {
		const h = this.helper.data();
		const d = this.docker.data();
		const s = this.shop.data();
		const up = (d?.containers ?? []).filter((c) => c.name.startsWith('saha-textile-stack-'));
		const ready = (a: { status?: number; body: unknown } | null | undefined): [string, string] => {
			const body = a?.body && typeof a.body === 'object' ? (a.body as Record<string, unknown>) : {};
			if (!a) return ['not running', 'muted'];
			if ((a.status ?? 500) >= 400) return [`answered ${a.status}`, 'red'];
			return [String(body['status'] ?? 'ok'), body['status'] === 'degraded' ? 'amber' : 'ok'];
		};
		return [
			['Mac helper', h?.reachable ? 'answering' : 'not answering', h?.reachable ? 'ok' : 'red'],
			['Docker', d?.reachable ? `running · ${d.version}` : 'not running', d?.reachable ? 'ok' : 'red'],
			[
				'Stack containers',
				`${up.filter((c) => c.state === 'running').length} running of ${up.length}`,
				up.length && up.every((c) => c.state === 'running') ? 'ok' : 'amber',
			],
			['Shop API · stack', ...ready(s?.stack)],
			['Shop API · pnpm dev', ...ready(s?.dev)],
			['Dev servers', this.busyServers() || 'none running', this.busyServers() ? 'amber' : 'ok'],
		];
	});

	/** The phone's Pipeline: the frame's list, a line per stage with its time. */
	protected readonly phonePipeline = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: 'Pipeline',
			items: [
				{
					k: 'list',
					items: this.laneView().map((s) =>
						s.time ? `${STAGE_NAMES[s.stage]} ${s.time}` : STAGE_NAMES[s.stage],
					),
				},
			],
		},
	]);
	/** Systems: the frame's key-value card, then the run's events as a log. */
	protected readonly systemsBlocks = computed<KitBlock[]>(() => {
		const events = this.events();
		return [
			{
				k: 'card',
				title: 'Systems',
				icon: 'tabler/server',
				items: [
					{ k: 'kv', pairs: this.systems().map(([k, v]) => [k, v] as [string, string]) },
					{
						k: 'log',
						text: events.length
							? events.map((e) => [e.time, e.stage, e.text].filter(Boolean).join(' ')).join('\n')
							: '— Events of the run appear here.',
					},
				],
			},
		];
	});
	/** The local stack: its PIN, its note, the recent runs and its four actions. */
	protected readonly stackBlocks = computed<KitBlock[]>(() => {
		const phone = this.vp.phone();
		const off = this.busy() || this.running();
		return [
			{
				k: 'card',
				title: 'The local stack',
				items: [
					{
						k: 'field',
						field: {
							label: 'PIN',
							type: 'password',
							placeholder: '—',
							value: this.stackPin(),
							set: (v) => this.stackPin.set(v),
						},
					},
					{
						k: 'note',
						t: "Stopping touches only the stack's own services; the search server that pnpm dev also uses keeps running.",
					},
					{
						k: 'table',
						head: ['Run', 'Started', 'State', ''],
						empty: this.jobs.isPending()
							? 'Reading the runs on this Mac…'
							: 'No runs since the helper started.',
						open: (row) => this.watch(row.id),
						rows: (this.jobs.data() ?? []).map((j) => ({
							id: j.id,
							sel: j.id === this.currentId(),
							cells: [
								{ t: j.label },
								{ t: when(j.startedAt) },
								{ t: j.status, pill: jobTone(j.status) },
								...(phone ? [] : [{ t: 'Show', act: () => this.watch(j.id) }]),
							],
						})),
					},
				],
				buttons: this.stackActions.map(([action, t], i) => ({
					t,
					primary: i === 0,
					disabled: off,
					run: () => void this.stackAction(action),
				})),
			},
		];
	});

	protected watch(id: string): void {
		this.watching.set(id);
	}

	protected async start(e?: Event): Promise<void> {
		e?.preventDefault();
		const branch = this.branch();
		const pin = this.pin();
		await this.act(
			() => this.api.runLocal('pipeline', pin, { ...this.plan(), ...(branch ? { branch } : {}) }),
			this.pin,
		);
	}

	protected async stackAction(action: LocalAction): Promise<void> {
		const pin = this.stackPin();
		await this.act(() => this.api.runLocal(action, pin), this.stackPin);
	}

	protected async stop(): Promise<void> {
		const id = this.currentId();
		const pin = this.pin();
		if (id) await this.act(() => this.api.stopJob(id, pin));
	}

	private async act(work: () => Promise<Job>, pin?: { set(value: string): void }): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			const job = await work();
			this.watching.set(job.id);
			this.message.set(`${job.label}: ${job.status}.`);
			pin?.set('');
			await this.queries.invalidateQueries({ queryKey: ['jobs'] });
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}
}
