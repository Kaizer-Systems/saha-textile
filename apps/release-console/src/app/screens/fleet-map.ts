import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { type HexMode, hexCells, thin } from './fleet-figures';
import { HEX_MODES } from './fleet-home';
import { type MapMode, edgeNow, liveMap, megabytes, serviceName, share, tracedAs, valuesOf } from './fleet-pages';
import { WITH_AGENT, injectServerSource } from './fleet-source';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { KitArea } from '../kit/area';
import { type HexGroup, KitHex } from '../kit/hex';
import { KIT_COLOURS } from '../kit/ring';
import { Viewport } from '../kit/viewport';

const EVERY_MS = 5000;
const MODES: [MapMode, string][] = [
	['traffic', 'Traffic'],
	['latency', 'Latency'],
	['errors', 'Errors'],
];

/**
 * Run › Servers › Live map (Servers Anywhere brief D2.2; phone P2) for the environment on this
 * computer: every running container in its group's box, a flowing line for each open connection
 * between two of them (read from their own TCP tables, so "who talks to whom, right now" is true),
 * the visitors' line into the edge from its request log, and the traces' time per call when tracing
 * is on. A box shows its vitals at the right. The phone draws the container honeycomb instead.
 */
@Component({
	selector: 'rc-fleet-map',
	imports: [KitArea, KitHex],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- The approved P pictures draw a 276-pixel D3 phone at 1.41305 times: so does the page. -->
			<div style="margin: -6px -18px 0">
				<div
					class="xpb"
					style="zoom: 1.41305"
				>
					<h1
						class="xlt"
						style="margin: 0"
					>
						Map
					</h1>
					<div
						class="xseg js"
						role="tablist"
						aria-label="What the colour means"
						style="display: grid; grid-template-columns: repeat(3, 1fr); text-align: center"
					>
						@for (m of hexModes; track m[0]) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="hexMode() === m[0]"
								[attr.aria-selected]="hexMode() === m[0]"
								(click)="hexMode.set(m[0])"
								(keydown.enter)="hexMode.set(m[0])"
							>
								{{ m[1] }}
							</span>
						}
					</div>
					<rc-k-hex
						[groups]="hex()"
						[size]="23"
						[pickable]="true"
						(pick)="tapped.set($event.cell)"
					/>
					<div class="xp">
						@if (tappedCell(); as c) {
							<span class="xm">
								Tap a cell:
								<b
									role="link"
									tabindex="0"
									style="cursor: pointer"
									[class]="c.hot ? 'ta' : ''"
									(click)="openContainer(c.name)"
									(keydown.enter)="openContainer(c.name)"
								>
									{{ c.label }}
								</b>
								· CPU {{ c.cpu }}% · RAM {{ c.ram }}% · {{ c.restarts }} restart{{
									c.restarts === 1 ? '' : 's'
								}}
							</span>
						} @else {
							<span class="xm">Tap a cell for its figures.</span>
						}
					</div>
				</div>
			</div>
		} @else {
			<div
				class="xmain"
				style="padding: 0"
			>
				<div class="xtop">
					<h1
						class="xtitle"
						style="margin: 0"
					>
						Live map
						<small>who talks to whom, right now</small>
					</h1>
					<span class="xsp"></span>
					<span
						class="xseg js"
						role="tablist"
						aria-label="What the lines say"
					>
						@for (m of modes; track m[0]) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="mode() === m[0]"
								[attr.aria-selected]="mode() === m[0]"
								(click)="mode.set(m[0])"
								(keydown.enter)="mode.set(m[0])"
							>
								{{ m[1] }}
							</span>
						}
					</span>
					<span class="xlive">LIVE</span>
				</div>
				@let m = map();
				<div
					class="xrow"
					style="grid-template-columns: minmax(0, 3fr) minmax(0, 1fr)"
				>
					<div
						class="xp"
						style="padding: 6px"
					>
						<svg
							class="xsvg"
							role="img"
							aria-label="Live traffic map"
							style="width: 100%; height: auto; display: block"
							[attr.viewBox]="'0 0 ' + m.width + ' ' + m.height"
						>
							<defs>
								<radialGradient
									id="tglow"
									cx="50%"
									cy="50%"
									r="50%"
								>
									<stop
										offset="0"
										stop-color="#5ed6ff"
										stop-opacity=".35"
									/>
									<stop
										offset="1"
										stop-color="#5ed6ff"
										stop-opacity="0"
									/>
								</radialGradient>
							</defs>
							<g
								fill="none"
								stroke-width="1.4"
							>
								@for (b of m.boxes; track b.part) {
									<rect
										y="40"
										rx="14"
										[attr.x]="b.x"
										[attr.width]="b.width"
										[attr.height]="b.height"
										[attr.stroke]="b.stroke"
										[attr.fill]="b.fill"
									/>
								}
							</g>
							@for (b of m.boxes; track b.part) {
								<text
									y="60"
									[attr.x]="b.x + 14"
									[attr.fill]="b.ink"
								>
									{{ b.label }}
								</text>
							}
							<circle
								cx="60"
								r="34"
								fill="url(#tglow)"
								[attr.cy]="m.entry.y"
							/>
							<circle
								cx="60"
								r="22"
								fill="#0b2233"
								stroke="#5ed6ff"
								[attr.cy]="m.entry.y"
							/>
							<text
								x="60"
								text-anchor="middle"
								fill="#e2f6ff"
								[attr.y]="m.entry.y + 3"
							>
								IN
							</text>
							<text
								x="60"
								text-anchor="middle"
								fill="#86a7bb"
								[attr.y]="m.entry.y + 42"
							>
								Visitors
							</text>
							@for (n of m.nodes; track n.name) {
								<g
									role="button"
									tabindex="0"
									style="cursor: pointer"
									[attr.aria-label]="'Show ' + n.label"
									(click)="selected.set(n.name)"
									(keydown.enter)="selected.set(n.name)"
								>
									<rect
										width="150"
										height="34"
										rx="9"
										[attr.x]="n.x"
										[attr.y]="n.y"
										[attr.fill]="n.fill"
										[attr.stroke]="n.stroke"
										[attr.stroke-width]="n.name === chosen() ? 2 : 1"
									/>
									<text
										[attr.x]="n.x + 14"
										[attr.y]="n.y + 21"
										[attr.fill]="n.ink"
									>
										{{ n.label }}
									</text>
									<text
										text-anchor="end"
										[attr.x]="n.x + 136"
										[attr.y]="n.y + 21"
										[attr.fill]="n.rightInk"
									>
										{{ n.right }}
									</text>
								</g>
							}
							<g
								fill="none"
								stroke-linecap="round"
							>
								@for (p of m.paths; track p.key) {
									<path
										[attr.class]="p.slow ? 'xflow slow' : 'xflow'"
										[attr.d]="p.d"
										[attr.stroke]="p.colour"
										[attr.stroke-width]="p.width"
									/>
								}
							</g>
							@for (p of m.paths; track p.key) {
								@if (p.label) {
									<text
										[attr.x]="p.lx"
										[attr.y]="p.ly"
										[attr.fill]="p.colour"
										[attr.text-anchor]="p.anchor"
									>
										{{ p.label }}
									</text>
								}
							}
						</svg>
						@if (note(); as n) {
							<div
								class="xm tm"
								style="padding: 0 8px 8px"
							>
								{{ n }}
							</div>
						}
					</div>
					<div class="xp">
						@if (side(); as s) {
							<div class="xh">
								{{ s.label }}
								<span class="xsp"></span>
								<span [class]="'xpill ' + s.tone">{{ s.state }}</span>
							</div>
							<dl class="xkv">
								@for (f of s.facts; track f[0]) {
									<dt>{{ f[0] }}</dt>
									<dd [class]="f[2]">{{ f[1] }}</dd>
								}
							</dl>
							<rc-k-area
								[series]="[{ colour: colour('c'), values: sideCpu() }]"
								[height]="60"
								[max]="100"
							/>
							<span
								class="xbtn"
								role="button"
								tabindex="0"
								(click)="openContainer(s.name)"
								(keydown.enter)="openContainer(s.name)"
							>
								Open container
							</span>
							<span
								class="xbtn"
								role="button"
								tabindex="0"
								(click)="openTraces()"
								(keydown.enter)="openTraces()"
							>
								Open traces
							</span>
						} @else {
							<div class="xh">Nothing to show</div>
							<div class="xm tm">Click a box for its vitals.</div>
						}
					</div>
				</div>
			</div>
		}
	`,
})
export class FleetMap {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	protected readonly modes = MODES;
	protected readonly mode = signal<MapMode>('traffic');
	protected readonly hexModes = HEX_MODES;
	protected readonly hexMode = signal<HexMode>('cpu');
	/** The box whose vitals show (desktop) and the cell last tapped (phone). */
	protected readonly selected = signal<string | null>(null);
	protected readonly tapped = signal<number | null>(null);

	/** The environment runs on a server: its containers and connections from its agent (else its observer). */
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	private readonly local = computed(() => this.onServer() === null);
	private readonly localDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	private readonly docker = {
		data: computed(() => (this.local() ? this.localDocker.data() : this.source.docker())),
	};
	/** The machine the boxes sit on: this Mac, or the environment's server. */
	protected readonly machine = this.source.machine;
	private readonly localLinks = injectQuery(() => ({
		queryKey: ['local-links'],
		queryFn: () => this.api.links(),
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && this.local(),
	}));
	/** Who calls whom: this Mac's containers' TCP tables, or the server's agent's latest frame. */
	private readonly links = {
		data: computed(() => (this.local() ? this.localLinks.data() : { links: this.source.agent()?.links ?? [] })),
	};
	/** The line under the map: why it is empty, or that a server's connections need its agent. */
	protected readonly note = computed(() => {
		if (this.local())
			return this.map().nodes.length
				? ''
				: 'No container is running on this Mac, so nothing talks to anything yet.';
		return this.source.agent() ? '' : `Who calls whom on a server ${WITH_AGENT}.`;
	});
	private readonly requests = injectQuery(() => ({
		queryKey: ['local-requests', 5],
		queryFn: () => this.api.requests(5),
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && this.local(),
	}));
	/** The traces' time per call, only while Latency is shown; tracing that is off says so and draws none. */
	private readonly traces = injectQuery(() => ({
		queryKey: ['traces', 'slowest'],
		queryFn: () => this.api.traces('slowest'),
		refetchInterval: 30_000,
		retry: false,
		enabled: !this.vp.phone() && this.mode() === 'latency' && this.local(),
	}));
	private readonly cpuLine = injectQuery(() => ({
		queryKey: ['fleet-history-container', this.onServer(), this.chosen(), 'cpu', 60],
		queryFn: () =>
			this.local()
				? this.api.history(`container:${this.chosen()}`, ['cpu'], 60)
				: this.source.history(['cpu'], 60, this.chosen()),
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && !!this.chosen() && (this.local() || this.source.agent() !== null),
	}));

	private readonly traced = computed(() => {
		// This Mac's traces and request log only: a reading kept from before a switch to a server is not drawn.
		const t = this.local() ? this.traces.data() : undefined;
		return t?.state === 'ok' ? t.edges : [];
	});
	private readonly edge = computed(() => edgeNow(this.local() ? this.requests.data()?.series : undefined));
	protected readonly map = computed(() =>
		liveMap(
			this.docker.data(),
			this.links.data()?.links ?? [],
			this.mode(),
			this.edge(),
			this.traced(),
			this.machine().toUpperCase(),
		),
	);
	/** The box shown at the right: the one clicked, else the API (or the first box). */
	protected readonly chosen = computed(() => {
		const nodes = this.map().nodes;
		const want = this.selected();
		if (want && nodes.some((n) => n.name === want)) return want;
		return (nodes.find((n) => n.part === 'app') ?? nodes[0])?.name ?? null;
	});
	protected readonly side = computed(() => {
		const name = this.chosen();
		const d = this.docker.data();
		const c = d?.containers.find((x) => x.name === name);
		if (!name || !c) return null;
		const s = d?.stats.find((x) => x.name === name);
		const links = this.links.data()?.links ?? [];
		const into = links.filter((l) => l.to === name).reduce((a, l) => a + l.connections, 0);
		const latency = this.mode() === 'latency';
		const out = links
			.filter((l) => l.from === name)
			.map((l): [string, string, string] => {
				const ms = this.traced().find((e) => e.from === tracedAs(l.from) && e.to === tracedAs(l.to))?.ms;
				return [
					`to ${serviceName(l.to)}`,
					latency && ms !== undefined ? `${Math.round(ms)} ms a call` : `${l.connections} open`,
					'',
				];
			});
		const edge = /edge|nginx/.test(name) ? this.edge() : null;
		const unhealthy = c.health === 'unhealthy' || /unhealthy/i.test(c.status);
		return {
			name,
			label: serviceName(name),
			// The map draws running containers only.
			state: unhealthy ? 'UNHEALTHY' : c.health === 'healthy' ? 'HEALTHY' : 'RUNNING',
			tone: unhealthy ? 'tr' : 'tg',
			facts: [
				['image', c.image, ''],
				['calls in', `${into} open`, ''],
				...out,
				['CPU', `${Math.round(s?.cpuPercent ?? 0)}%`, ''],
				[
					'memory',
					`${megabytes(s?.memoryBytes)} MB · ${share(s?.memoryBytes, s?.memoryLimitBytes)}%`,
					share(s?.memoryBytes, s?.memoryLimitBytes) >= 85 ? 'ta' : '',
				],
				...(edge
					? [
							['errors', `${edge.errors.toFixed(2)}%`, edge.errors > 1 ? 'tr' : 'tg'] as [
								string,
								string,
								string,
							],
						]
					: []),
			] as [string, string, string][],
		};
	});
	protected readonly sideCpu = computed(() =>
		thin(valuesOf(this.cpuLine.data(), `container:${this.chosen()}`, 'cpu'), 40),
	);

	/** P2's cells, in Docker's order, with the figures the tapped one names. */
	private readonly cells = computed(() => {
		const d = this.docker.data();
		return d ? hexCells(d, this.hexMode()) : [];
	});
	protected readonly hex = computed<HexGroup[]>(() =>
		this.docker.data()
			? [
					{
						name: this.machine(),
						cells: this.cells().map((c) => ({ label: c.label, value: c.value, title: c.title })),
					},
				]
			: [],
	);
	/** The tapped cell, else the hottest by memory, as P2 names one. */
	protected readonly tappedCell = computed(() => {
		const cells = this.cells();
		const t = this.tapped();
		return (t !== null ? cells[t] : undefined) ?? [...cells].sort((a, b) => b.ram - a.ram)[0] ?? null;
	});

	protected openContainer(name: string): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'fleet'], {
			queryParams: { server: 'mac', container: name },
		});
	}
	protected openTraces(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'traces']);
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
}
