import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { injectQuery } from '@tanstack/angular-query-experimental';

import {
	type FleetFigure,
	type HexMode,
	RANGES,
	type RangeKey,
	alertBeats,
	alertFigure,
	containerFigure,
	type FleetCell,
	fleetEvents,
	hexCells,
	macCard,
	orbSvg,
	requestFigures,
	thin,
} from './fleet-figures';
import { MAC_ONLY, WITH_AGENT, alertsHere, injectServerSource } from './fleet-source';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { KitArea } from '../kit/area';
import { type Beat, KitBeats } from '../kit/beats';
import { type HexGroup, KitHex } from '../kit/hex';
import { KIT_COLOURS, KitRing } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { Alert, DockerSnapshot } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;
const CONTAINER_RULES = new Set<Alert['rule']>([
	'container-down',
	'container-restarting',
	'container-unhealthy',
	'container-memory',
]);
export const HEX_MODES: [HexMode, string][] = [
	['cpu', 'CPU'],
	['memory', 'Memory'],
	['restarts', 'Restarts'],
];

/**
 * Fleet Command (Servers Anywhere brief D2.1; phone P1) for the environment on this computer: its own
 * title row with the time range, five live figures, every container on the honeycomb, this Mac as a
 * server card (it opens the Server page), its CPU over the range and the events. Servers join with
 * their agent (C2).
 */
@Component({
	selector: 'rc-fleet-home',
	imports: [KitArea, KitBeats, KitHex, KitRing],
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
					<div style="display: flex; justify-content: space-between; align-items: end">
						<h1
							class="xlt"
							style="margin: 0"
						>
							Fleet
						</h1>
						<span class="xlive">LIVE</span>
					</div>
					@if (envs().length > 1) {
						<div
							class="xseg"
							role="tablist"
							aria-label="Environment"
							[style]="
								'display:grid;grid-template-columns:repeat(' + envs().length + ',1fr);text-align:center'
							"
						>
							@for (e of envs(); track e.name) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="state.environment() === e.name"
									[attr.aria-selected]="state.environment() === e.name"
									(click)="state.setEnvironment(e.name)"
									(keydown.enter)="state.setEnvironment(e.name)"
								>
									{{ short(e.label) }}
								</span>
							}
						</div>
					}
					<div
						class="xp"
						style="justify-items: center; padding: 14px"
					>
						<span [innerHTML]="orb()"></span>
						<div
							style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; width: 100%; text-align: center"
						>
							@for (f of phoneFigures(); track f[0]) {
								<div class="xk">
									<span class="l">{{ f[0] }}</span>
									<span
										style="font-size: 18px"
										[class]="'n t' + f[2]"
									>
										{{ f[1] }}
									</span>
								</div>
							}
						</div>
					</div>
					<div
						role="link"
						tabindex="0"
						style="cursor: pointer"
						[class]="hot() ? 'xcard hot' : 'xcard'"
						(click)="server.emit()"
						(keydown.enter)="server.emit()"
					>
						<rc-k-ring
							[pct]="card().ram"
							[tone]="hot() ? 'a' : 'c'"
							label="RAM"
						/>
						<div>
							<div class="nm">{{ machine() }}</div>
							<div [class]="hot() ? 'sub ta' : 'sub'">{{ phoneSub() }}</div>
						</div>
						<span [class]="hot() ? 'xdot a' : 'xdot'"></span>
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
						Fleet
						<small>{{ where() }}</small>
					</h1>
					<span class="xsp"></span>
					<span
						class="xseg js"
						role="tablist"
						aria-label="Time range"
					>
						@for (r of ranges; track r.key) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="range() === r.key"
								[attr.aria-selected]="range() === r.key"
								(click)="range.set(r.key)"
								(keydown.enter)="range.set(r.key)"
							>
								{{ r.key }}
							</span>
						}
					</span>
					<span class="xlive">LIVE · {{ pace().every }}</span>
				</div>
				<div class="xrow c5">
					@for (f of figures(); track f.label) {
						<div [class]="f.tone === 'a' || f.tone === 'r' ? 'xp hot' : 'xp'">
							<div class="xk">
								<span class="l">{{ f.label }}</span>
								<span [class]="'n t' + f.tone">
									{{ f.value }}
									@if (f.unit) {
										<small>{{ f.unit }}</small>
									}
								</span>
								<span [class]="'d t' + f.subTone">{{ f.sub }}</span>
							</div>
							@if (!f.beats) {
								<rc-k-area
									[series]="[{ colour: colour(f.tone), values: f.line }]"
									[height]="34"
									[max]="top(f.line)"
									[bare]="true"
								/>
							} @else {
								<rc-k-beats
									[beats]="f.label === 'Containers' ? containerBeats() : allBeats()"
									[seed]="f.label === 'Containers' ? 21 : 22"
								/>
							}
						</div>
					}
				</div>
				<div class="xrow c2">
					<div class="xp">
						<div class="xh">
							Container map
							<small>every container on {{ machine() }} · colour = load</small>
							<span class="xsp"></span>
							<span class="xseg js">
								@for (m of modes; track m[0]) {
									<span
										role="button"
										tabindex="0"
										[class.on]="mode() === m[0]"
										(click)="mode.set(m[0])"
										(keydown.enter)="mode.set(m[0])"
									>
										{{ m[1] }}
									</span>
								}
							</span>
						</div>
						<rc-k-hex
							[groups]="hex()"
							[size]="23"
							[pickable]="true"
							(pick)="pickCell($event.cell)"
						/>
						<div
							class="legend"
							style="color: var(--m)"
						>
							<span>low</span>
							<span
								style="width: 120px; height: 6px; border-radius: 3px; background: linear-gradient(90deg, #0f3b52, #5ed6ff, #9b7bff, #ffb547, #ff4f6d)"
							></span>
							<span>high</span>
							<span>· hover a cell for its figures</span>
						</div>
					</div>
					<div class="xp">
						<div class="xh">
							Servers
							<span class="xsp"></span>
							<small>{{ pace().from }} · every {{ pace().every }}</small>
						</div>
						<div
							role="link"
							tabindex="0"
							style="cursor: pointer"
							[attr.aria-label]="'Open ' + machine()"
							[class]="hot() ? 'xcard hot' : 'xcard'"
							(click)="server.emit()"
							(keydown.enter)="server.emit()"
						>
							<rc-k-ring
								[pct]="card().ram"
								[tone]="hot() ? 'a' : 'c'"
								label="RAM"
							/>
							<div>
								<div class="nm">
									{{ machine() }}
									<span [class]="hot() ? 'xdot a' : 'xdot'"></span>
								</div>
								<div [class]="hot() ? 'sub ta' : 'sub'">{{ card().sub }}</div>
								<rc-k-beats
									style="height: 10px; margin-top: 5px"
									[beats]="allBeats()"
									[seed]="31"
								/>
							</div>
							<rc-k-area
								style="width: 60px"
								[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: cpu() }]"
								[height]="30"
								[max]="100"
								[bare]="true"
							/>
						</div>
					</div>
				</div>
				<div class="xrow c2">
					<div class="xp">
						<div class="xh">
							CPU
							<small>% · {{ machine() }}, {{ rangeWords() }}</small>
						</div>
						<rc-k-area
							[series]="[{ colour: colour('c'), values: cpu() }]"
							[height]="150"
							[max]="100"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Events
							<small>alerts and runs</small>
						</div>
						@for (e of events(); track $index) {
							<div class="xev">
								<time>{{ clock(e.at) }}</time>
								<span
									[class]="e.tone === 'a' || e.tone === 'r' ? 'xdot ' + e.tone : 'xdot'"
									[style]="dotStyle(e.tone)"
								></span>
								<span>{{ e.text }}</span>
							</div>
						} @empty {
							<div
								class="t m"
								style="font-size: 13px"
							>
								Nothing has happened yet.
							</div>
						}
					</div>
				</div>
			</div>
		}
	`,
})
export class FleetHome {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly state = inject(ConsoleState);
	private readonly sanitizer = inject(DomSanitizer);
	protected readonly vp = inject(Viewport);
	/** This Mac's card opens the Server page; a honeycomb cell opens its container. */
	readonly server = output();
	readonly container = output<string>();
	protected readonly modes = HEX_MODES;
	protected readonly mode = signal<HexMode>('cpu');
	protected readonly ranges = RANGES;
	protected readonly range = signal<RangeKey>('1h');
	// A range that is not one of the chips (a value set from outside the page) reads the last hour.
	private readonly span = computed(() => RANGES.find((r) => r.key === this.range()) ?? RANGES[1]);
	protected readonly rangeWords = computed(() => `the last ${this.span().span}`);
	/** The environment runs on a server: its figures from its agent, else its observer and DigitalOcean. */
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	private readonly requests = injectQuery(() => ({
		queryKey: ['local-requests', this.span().minutes],
		queryFn: () => this.api.requests(this.span().minutes),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	private readonly localDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	private readonly mac = injectQuery(() => ({
		queryKey: ['local-mac'],
		queryFn: () => this.api.mac(),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	/** The containers: this Mac's Docker, or the server's (its agent, else its observer), in one shape. */
	private readonly docker = {
		data: computed(() => (this.onServer() === null ? this.localDocker.data() : this.source.docker())),
	};
	/** The console's alerts: this Mac's rules here, a server's agent's rules on its environment. */
	private readonly alerts = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	private readonly jobs = injectQuery(() => ({
		queryKey: ['local-jobs'],
		queryFn: () => this.api.jobs(),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	/** The machine's CPU over the range: this Mac's history, or the server's agent's. */
	private readonly history = injectQuery(() => ({
		queryKey: ['fleet-cpu', this.onServer(), this.source.agent()?.server, this.span().minutes],
		queryFn: () =>
			this.onServer() === null
				? this.api.history('mac', ['cpu'], this.span().minutes)
				: this.source.history(['cpu'], this.span().minutes),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null || this.source.agent() !== null,
	}));

	protected readonly machine = this.source.machine;
	/** Where the figures come from and how often: this computer, the server's agent, or its observer. */
	protected readonly pace = computed(() => {
		if (this.onServer() === null) return { from: 'this computer', every: '5 s' };
		return this.source.agent() ? { from: 'its agent', every: '2 s' } : { from: 'its observer', every: '15 s' };
	});
	/** "Saha Textile · Local · this Mac" under the title (D2.1's "Saha Textile · production · blr1"). */
	protected readonly where = computed(() => {
		const env = this.ctx.environments().find((e) => e.name === this.state.environment());
		return [this.ctx.project()?.name, env?.label, this.machine()].filter(Boolean).join(' · ');
	});
	protected readonly envs = computed(() => this.ctx.environments());
	protected readonly figures = computed<FleetFigure[]>(() => {
		const figures = [
			...requestFigures(this.requests.data(), this.span().span),
			containerFigure(this.docker.data()),
			alertFigure(this.alertList().filter((a) => a.resolvedAt === null)),
		];
		if (this.onServer() === null) return figures;
		// On a server the edge's request log is not read; its alerts come with its agent (brief D1).
		const agent = this.source.agent() !== null;
		return figures.map((f, i) =>
			i === 3 || (i === 4 && agent)
				? f
				: { ...f, value: '—', unit: '', sub: agent ? MAC_ONLY : WITH_AGENT, tone: 'm', subTone: 'm' },
		);
	});
	/** The phone's three small figures (P1): requests a second, p95 and errors. */
	protected readonly phoneFigures = computed(() =>
		this.figures()
			.slice(0, 3)
			.map((f, i) => [['req/s', 'p95 ms', 'errors'][i], `${f.value}${i === 2 && f.unit ? f.unit : ''}`, f.tone]),
	);
	protected readonly card = computed(() =>
		this.onServer() === null ? macCard(this.mac.data()) : this.source.card(),
	);
	/** Amber: the machine is near its memory, or (a server) could not be read. */
	protected readonly hot = computed(() => this.card().ram >= 85 || this.card().trouble !== null);
	/** P1's card words: how many containers run here, and the CPU. */
	protected readonly phoneSub = computed(() => {
		const trouble = this.card().trouble;
		if (trouble) return trouble;
		const n = (this.docker.data()?.containers ?? []).filter((c) => c.state === 'running').length;
		return `${n} container${n === 1 ? '' : 's'} · CPU ${this.card().cpu}%`;
	});
	private readonly points = computed(() => this.history.data()?.[0]?.points ?? []);
	protected readonly cpu = computed(() => thin(this.points().map((p) => p[1])));
	private readonly alertList = computed(() => alertsHere(this.alerts.data(), this.onServer()));
	private readonly now = computed(() => this.points().at(-1)?.[0] ?? 0);
	private beatsFor(only?: (a: Alert) => boolean): Beat[] {
		return alertBeats(
			this.alertList(),
			this.points().map((p) => p[0]),
			this.now(),
			only,
			40,
			this.span().minutes * 60_000,
		);
	}
	protected readonly allBeats = computed<Beat[]>(() => this.beatsFor());
	protected readonly containerBeats = computed<Beat[]>(() => this.beatsFor((a) => CONTAINER_RULES.has(a.rule)));
	/** Alerts and, on this computer's environment, its local runs (never a reading kept from before a switch). */
	protected readonly events = computed(() =>
		fleetEvents(this.alertList(), this.onServer() === null ? (this.jobs.data() ?? []) : []),
	);
	protected readonly orb = computed(() => {
		const d = this.docker.data();
		const all = d?.containers ?? [];
		const up = all.filter((c) => c.state === 'running').length;
		const warn = all.filter((c) => c.state !== 'running' || /unhealthy/i.test(c.status)).length;
		// Drawn from three counts only.
		return this.sanitizer.bypassSecurityTrustHtml(orbSvg(up, all.length, warn, !!d && !d.reachable));
	});
	protected readonly hex = computed<HexGroup[]>(() => {
		const d = this.docker.data();
		return d
			? [
					{
						name: this.machine(),
						cells: hexCells(d, this.mode()).map((c) => ({
							label: c.label,
							value: c.value,
							title: c.title,
						})),
					},
				]
			: [];
	});

	/** P1's environment switch words: "Prod", "Staging", "Dev". */
	protected short(label: string): string {
		return label === 'Production' ? 'Prod' : label === 'Development' ? 'Dev' : label;
	}
	/** A honeycomb cell opens its container's page (D2.4). */
	protected pickCell(cell: number): void {
		// A cell is drawn only once Docker answered, one per container it measures.
		const cells = hexCells(this.docker.data() as DockerSnapshot, this.mode());
		this.container.emit((cells[cell] as FleetCell).name);
	}
	/** The Events dots as D2.1 draws them: green by default, violet (and cyan) by an inline colour. */
	protected dotStyle(tone: string): string | null {
		return tone === 'v' || tone === 'c' ? `background:var(--${tone});box-shadow:0 0 10px var(--${tone})` : null;
	}
	/** An event's local time, hours and minutes. */
	protected clock(iso: string): string {
		return new Date(iso).toTimeString().slice(0, 5);
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(1, ...values) * 1.15;
	}
}
