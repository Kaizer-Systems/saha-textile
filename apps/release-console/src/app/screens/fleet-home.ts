import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { AgentLink } from './agent-link';
import { acceptedEvent, acceptedHover, injectAccepted } from './fleet-accepted';
import {
	type FleetFigure,
	type HexMode,
	RANGES,
	type RangeKey,
	alertBeats,
	alertFigure,
	containerFigure,
	dockerEvents,
	type FleetCell,
	fleetEvents,
	markAt,
	hexCells,
	macCard,
	orbSvg,
	requestFigures,
	thin,
} from './fleet-figures';
import {
	type AgentServer,
	WITH_AGENT,
	agentCard,
	agentEvents,
	alertsHere,
	dockerOfAgent,
	dockersOf,
	environmentNamed,
	injectServerSource,
	injectToolsLinked,
	livePill,
	releaseTag,
	silentSince,
	withTools,
} from './fleet-source';
import { FleetWatch, injectWatchMode } from './fleet-watch';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { injectConsoleLink } from '../data/console-link';
import { ConsoleState } from '../data/console-state';
import { type AreaMark, KitArea } from '../kit/area';
import { type Beat, KitBeats } from '../kit/beats';
import { type HexGroup, KitHex } from '../kit/hex';
import { KIT_COLOURS, KitRing } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { AgentSeen, Alert, DockerSnapshot, Series } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;
const CONTAINER_RULES = new Set<Alert['rule']>([
	'container-down',
	'container-restarting',
	'container-unhealthy',
	'container-memory',
]);
/** Each server's own colour in CPU by server (D2.1); amber and red stay for warnings. */
const SERVER_TONES = ['c', 'v', 'p', 'g'];
export const HEX_MODES: [HexMode, string][] = [
	['cpu', 'CPU'],
	['memory', 'Memory'],
	['restarts', 'Restarts'],
];

/** One server's card (D2.1's Servers, P1): what opens it, its ring, its words, its line and its state's pill. */
export interface ServerCardView {
	key: string;
	name: string;
	/** What `?server=` opens; none while its agent has not sent (nothing of it to open yet). */
	route: string | null;
	ram: number;
	hot: boolean;
	/** The dot's tone class after `xdot`: '', ' a' (hot), ' r' (silent) or ' m' (waiting). */
	dot: string;
	sub: string;
	phoneSub: string;
	cpu: number[];
	beats: Beat[];
	/** NO AGENT, WAITING or SILENT (agent linking brief), with its pill's tone. */
	pill: { t: string; tone: string } | null;
	/** ACCEPTED WARNING (round-7 brief B-D2, B-P1): its hover says which warning and when; none without one. */
	accepted: string | null;
}

/** The words of a server's card on the phone (P1): its containers running and its CPU. */
export function phoneWords(docker: DockerSnapshot | null | undefined, cpu: number): string {
	const n = (docker?.containers ?? []).filter((c) => c.state === 'running').length;
	return `${n} container${n === 1 ? '' : 's'} · CPU ${cpu}%`;
}

/**
 * Fleet Command (Servers Anywhere brief D2.1; phone P1): its own title row with the time range, five live
 * figures, every container on the honeycomb (grouped by server), a card a server (each opens its Server
 * page), CPU over the range (a line a server) and the events. On a server's environment the agents arrive
 * live; a server whose agent is not linked says so and offers to link it (agent linking brief D1, P-a),
 * one linked but silent or not yet sending says that too.
 */
@Component({
	selector: 'rc-fleet-home',
	imports: [KitArea, KitBeats, KitHex, KitRing, AgentLink, FleetWatch],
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
						@switch (pill()) {
							@case ('reconnecting') {
								<span
									class="ta xpill"
									style="padding: 6px 9px; font-size: 10.5px"
								>
									RECONNECTING
								</span>
							}
							@case ('signin') {
								<span
									class="ta xpill"
									style="padding: 6px 9px; font-size: 10.5px"
								>
									SIGN IN AGAIN
								</span>
							}
							@case ('live') {
								<span class="xlive">LIVE</span>
							}
							@case ('silent') {
								<span class="xpill tr">SILENT</span>
							}
							@default {
								<span class="xpill tm">—</span>
							}
						}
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
								<!-- Four entries (Tools, Q11-A2) sit closer, each on one line. -->
								<span
									role="tab"
									tabindex="0"
									[style]="envs().length > 3 ? 'white-space: nowrap; padding-inline: 2px' : null"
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
					@if (pill() === 'reconnecting') {
						<div
							class="xm ta"
							style="text-align: center"
						>
							Reconnecting · last seen {{ consoleLink.lastSeenWords() }} · figures held, not stored
						</div>
					} @else if (pill() === 'signin') {
						<!-- Review R7 L5: an ended Access sign-in does not come back by itself. -->
						<div
							class="xm ta"
							style="text-align: center"
						>
							Signed out of the console’s server · last seen {{ consoleLink.lastSeenWords() }} · figures
							held, not stored
						</div>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							style="justify-content: center"
							(click)="consoleLink.reload()"
							(keydown.enter)="consoleLink.reload()"
						>
							Reload to sign in again
						</span>
					} @else {
						<rc-fleet-watch
							[mode]="watch"
							[phone]="true"
						/>
					}
					<div
						class="xp"
						style="justify-items: center; padding: 14px"
						[style.opacity]="held()"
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
					@for (c of cards(); track c.key) {
						<div
							[attr.role]="c.route ? 'link' : null"
							[attr.tabindex]="c.route ? 0 : null"
							[style.cursor]="c.route ? 'pointer' : null"
							[style.opacity]="held()"
							[class]="c.hot ? 'xcard hot' : 'xcard'"
							(click)="open(c)"
							(keydown.enter)="open(c)"
						>
							<rc-k-ring
								[pct]="c.ram"
								[tone]="c.hot ? 'a' : 'c'"
								label="RAM"
							/>
							<div>
								<div class="nm">
									{{ c.name }}
									@if (c.pill; as p) {
										<span
											style="margin-left: 4px"
											[class]="'xpill ' + p.tone"
										>
											{{ p.t }}
										</span>
									}
									@if (c.accepted; as why) {
										<span
											class="ta xpill"
											style="margin-left: 4px"
											[attr.title]="why"
										>
											ACCEPTED WARNING
										</span>
									}
								</div>
								<div [class]="c.hot ? 'sub ta' : 'sub'">{{ c.phoneSub }}</div>
							</div>
							<span [class]="'xdot' + c.dot"></span>
						</div>
					}
					@if (link() === 'none') {
						<span class="xm tm">
							Lines over time, cores, connections and its own alerts start once its agent sends.
						</span>
						<span
							class="xbtn p"
							role="button"
							tabindex="0"
							style="justify-content: center"
							(click)="linking.set(true)"
							(keydown.enter)="linking.set(true)"
						>
							Link its agent
						</span>
					} @else if (link() === 'waiting') {
						<span class="xm tm">{{ waitingWords() }}</span>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							style="justify-content: center"
							(click)="openDeploy()"
							(keydown.enter)="openDeploy()"
						>
							Open Live deploy
						</span>
					}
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
					<rc-fleet-watch [mode]="watch" />
					@switch (pill()) {
						@case ('reconnecting') {
							<span
								class="ta xpill"
								style="padding: 6px 9px; font-size: 10.5px"
							>
								RECONNECTING · LAST SEEN {{ consoleLink.lastSeenWords() }}
							</span>
						}
						@case ('signin') {
							<span
								class="ta xpill"
								style="padding: 6px 9px; font-size: 10.5px"
							>
								SIGN IN AGAIN · LAST SEEN {{ consoleLink.lastSeenWords() }}
							</span>
						}
						@case ('live') {
							<span class="xlive">LIVE · {{ pace().every }}</span>
						}
						@case ('silent') {
							<span class="xpill tr">SILENT</span>
						}
						@default {
							<span class="xpill tm">—</span>
						}
					}
				</div>
				@if (pill() === 'reconnecting') {
					<div class="xm ta">
						The console stopped answering at {{ consoleLink.lastSeenWords() }}. These are the figures as
						they were then; nothing is stored on this device. It tries again by itself.
					</div>
				}
				@if (pill() === 'signin') {
					<div
						class="row"
						style="justify-content: space-between; align-items: center"
					>
						<span class="xm ta">
							Your sign-in to the console’s server (Cloudflare Access) has ended: the console stopped
							answering at
							{{ consoleLink.lastSeenWords() }}. These are the figures as they were then; nothing is
							stored on this device.
						</span>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							(click)="consoleLink.reload()"
							(keydown.enter)="consoleLink.reload()"
						>
							Reload to sign in again
						</span>
					</div>
				}
				<div
					class="xrow c5"
					[style.opacity]="held()"
				>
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
				<div
					class="xrow c2"
					[style.opacity]="held()"
				>
					<div class="xp">
						<div class="xh">
							Container map
							<small>{{ mapWords() }}</small>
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
							(pick)="pickCell($event)"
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
						@for (c of cards(); track c.key) {
							<div
								[attr.role]="c.route ? 'link' : null"
								[attr.tabindex]="c.route ? 0 : null"
								[style.cursor]="c.route ? 'pointer' : null"
								[attr.aria-label]="c.route ? 'Open ' + c.name : null"
								[class]="c.hot ? 'xcard hot' : 'xcard'"
								(click)="open(c)"
								(keydown.enter)="open(c)"
							>
								<rc-k-ring
									[pct]="c.ram"
									[tone]="c.hot ? 'a' : 'c'"
									label="RAM"
								/>
								<div>
									<div class="nm">
										{{ c.name }}
										<span [class]="'xdot' + c.dot"></span>
										@if (c.pill; as p) {
											<span
												style="margin-left: 6px"
												[class]="'xpill ' + p.tone"
											>
												{{ p.t }}
											</span>
										}
										@if (c.accepted; as why) {
											<span
												class="ta xpill"
												style="margin-left: 6px"
												[attr.title]="why"
											>
												ACCEPTED WARNING
											</span>
										}
									</div>
									<div [class]="c.hot ? 'sub ta' : 'sub'">{{ c.sub }}</div>
									<rc-k-beats
										style="height: 10px; margin-top: 5px"
										[beats]="c.beats"
										[seed]="31 + $index"
									/>
								</div>
								<rc-k-area
									style="width: 60px"
									[series]="[{ colour: colour(c.hot ? 'a' : 'c'), values: c.cpu }]"
									[height]="30"
									[max]="100"
									[bare]="true"
								/>
							</div>
						}
						@if (link() === 'none') {
							<div style="display: grid; gap: 8px; margin-top: 10px">
								<span class="xm tm">
									Its agent is not linked: lines over time, cores, connections and its own alerts
									start once it sends.
								</span>
								<span style="display: flex; justify-content: flex-end">
									<span
										class="xbtn p"
										role="button"
										tabindex="0"
										(click)="linking.set(true)"
										(keydown.enter)="linking.set(true)"
									>
										Link its agent
									</span>
								</span>
							</div>
						} @else if (link() === 'waiting') {
							<div style="display: grid; gap: 8px; margin-top: 10px">
								<span class="xm tm">{{ waitingWords() }}</span>
								<span style="display: flex; justify-content: flex-end">
									<span
										class="xbtn p"
										role="button"
										tabindex="0"
										(click)="openDeploy()"
										(keydown.enter)="openDeploy()"
									>
										Open Live deploy
									</span>
								</span>
							</div>
						}
					</div>
				</div>
				<div
					class="xrow c2"
					[style.opacity]="held()"
				>
					<div class="xp">
						@if (byServer().length > 1) {
							<div class="xh">
								CPU by server
								<small>% · {{ rangeWords() }}</small>
								<span class="xsp"></span>
								@for (b of byServer(); track b.name) {
									<span [class]="'t' + b.tone + ' xm'">● {{ b.name }}</span>
								}
							</div>
						} @else {
							<div class="xh">
								CPU
								<small>% · {{ machine() }}, {{ rangeWords() }}</small>
							</div>
						}
						<rc-k-area
							[series]="cpuSeries()"
							[height]="150"
							[max]="100"
							[marks]="marks()"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Events
							<small>Docker and releases</small>
						</div>
						@for (e of events(); track $index) {
							<div class="xev">
								<time>{{ e.day ?? clock(e.at) }}</time>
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
		@if (linking() && onServer(); as env) {
			<rc-agent-link
				[environment]="env"
				(closed)="linking.set(false)"
			/>
		}
	`,
})
export class FleetHome {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly state = inject(ConsoleState);
	private readonly sanitizer = inject(DomSanitizer);
	protected readonly vp = inject(Viewport);
	/** The console's live state (round-7 brief part D): RECONNECTING with the time last seen, figures held. */
	protected readonly consoleLink = injectConsoleLink();
	/** Watch mode on this screen (D-P2, D-D1; Q3 A). */
	protected readonly watch = injectWatchMode();
	/** The tools server's agent is linked: Tools joins the switch (Q11 A). */
	private readonly toolsLinked = injectToolsLinked();
	/** A server's card opens its Server page (`mac` for this Mac); a honeycomb cell opens its container. */
	readonly server = output<string>();
	readonly container = output<{ server: string; name: string }>();
	protected readonly modes = HEX_MODES;
	protected readonly mode = signal<HexMode>('cpu');
	protected readonly ranges = RANGES;
	protected readonly range = signal<RangeKey>('1h');
	/** The Link dialog is open (agent linking brief D2). */
	protected readonly linking = signal(false);
	// A range that is not one of the chips (a value set from outside the page) reads the last hour.
	private readonly span = computed(() => RANGES.find((r) => r.key === this.range()) ?? RANGES[1]);
	protected readonly rangeWords = computed(() => `the last ${this.span().span}`);
	/** The environment runs on a server: its figures from its agents, else its observer and DigitalOcean. */
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	/** The warnings the environment's saved layout accepts in writing, by server (round-7 brief part B). */
	private readonly accepted = injectAccepted(() => this.onServer());
	/** The servers whose agents send, by name (an environment may run on several, D2.1). */
	private readonly servers = this.source.servers;
	/**
	 * Requests, p95 and errors: this Mac's edge log, or on a server's environment its edges' figures, read by their
	 * agents (owner, 7 Dec 2026, msg 53 decision 7), once an agent is linked there.
	 */
	private readonly requests = injectQuery(() => ({
		queryKey: ['fleet-requests', this.onServer(), this.span().minutes],
		queryFn: () => {
			const env = this.onServer();
			return env === null
				? this.api.requests(this.span().minutes)
				: this.api.agentRequests(env, this.span().minutes);
		},
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null || this.source.seen().length > 0,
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
	/** The containers: this Mac's Docker, every server's (their agents), else the observer's, in one shape. */
	private readonly docker = {
		data: computed(() => {
			if (this.onServer() === null) return this.localDocker.data();
			return dockersOf(this.servers()) ?? this.source.docker();
		}),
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
	private readonly names = computed(() => this.servers().map((s) => s.name));
	/** CPU over the range, a line a machine: this Mac's history, or each server's agent's. */
	private readonly history = injectQuery(() => ({
		queryKey: ['fleet-cpu', this.onServer(), this.names().join(), this.span().minutes],
		queryFn: (): Promise<Series[][]> =>
			this.onServer() === null
				? this.api.history('mac', ['cpu'], this.span().minutes).then((l) => [l])
				: Promise.all(this.names().map((n) => this.source.history(['cpu'], this.span().minutes, null, n))),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null || this.names().length > 0,
	}));

	protected readonly machine = this.source.machine;
	/** Where the figures come from and how often: this computer, the servers' agents, or the observer. */
	protected readonly pace = computed(() => {
		if (this.onServer() === null) return { from: 'this computer', every: '5 s' };
		const n = this.servers().length;
		if (!n) return { from: 'its observer', every: '15 s' };
		// Servers that sent came in the agents' answer, which says how often they send.
		return { from: n > 1 ? 'their agents' : 'its agent', every: `${(this.source.everyMs() as number) / 1000} s` };
	});
	/** "Saha Textile · Local · this Mac" under the title (D2.1's "Saha Textile · production · blr1"). */
	protected readonly where = computed(() => {
		const env = environmentNamed(this.ctx.environments(), this.state.environment());
		const n = this.servers().length;
		return [this.ctx.project()?.name, env?.label, n > 1 ? `${n} servers` : this.machine()]
			.filter(Boolean)
			.join(' · ');
	});
	protected readonly mapWords = computed(() =>
		this.servers().length > 1
			? 'every container, grouped by server · colour = load'
			: `every container on ${this.machine()} · colour = load`,
	);
	protected readonly envs = computed(() => withTools(this.ctx.environments(), this.toolsLinked()));
	protected readonly figures = computed<FleetFigure[]>(() => {
		const containers = containerFigure(this.docker.data());
		// B-D2: "1 accepted warning" where the containers are otherwise all healthy.
		const n = this.accepted.all().length;
		const figures = [
			...requestFigures(this.requests.data(), this.span().span),
			n && containers.sub === 'all healthy'
				? { ...containers, sub: `${n} accepted warning${n === 1 ? '' : 's'}`, subTone: 'm' as const }
				: containers,
			alertFigure(this.alertList().filter((a) => a.resolvedAt === null)),
		];
		if (this.onServer() === null) return figures;
		// On a server its requests (its edges' log, read by their agents) and its alerts come once an agent is linked
		// (brief D1), and stay while it is silent (its silence is one). Containers drawn from silent agents' last frames
		// say so.
		const linked = this.source.seen().length > 0;
		const silent = this.quiet() ? silentSince(this.source.seen()) : null;
		return figures.map((f, i) => {
			if (i === 3) return silent ? { ...f, sub: silent, subTone: 'a' as const } : f;
			if (linked) return f;
			return { ...f, value: '—', unit: '', sub: WITH_AGENT, tone: 'm', subTone: 'm' };
		});
	});
	/** The phone's three small figures (P1): requests a second, p95 and errors. */
	protected readonly phoneFigures = computed(() =>
		this.figures()
			.slice(0, 3)
			.map((f, i) => [['req/s', 'p95 ms', 'errors'][i], `${f.value}${i === 2 && f.unit ? f.unit : ''}`, f.tone]),
	);
	/** Each machine's CPU line over the range, in the servers' order. */
	// Each machine's answer holds its one CPU line, or none while it has not been read.
	private readonly lines = computed(() => (this.history.data() ?? []).map((l) => l.flatMap((s) => s.points)));
	private readonly points = computed(() => this.lines()[0] ?? []);
	protected readonly cpu = computed(() => thin(this.points().map((p) => p[1])));
	private cpuOf(i: number): number[] {
		return thin((this.lines()[i] ?? []).map((p) => p[1]));
	}
	/** CPU by server (D2.1): a line a server in its own colour, named in the heading. */
	protected readonly byServer = computed(() =>
		this.servers().map((s, i) => ({
			name: s.name,
			tone: SERVER_TONES[i % SERVER_TONES.length] as string,
			values: this.cpuOf(i),
		})),
	);
	protected readonly cpuSeries = computed(() =>
		this.byServer().length
			? this.byServer().map((b) => ({ colour: this.colour(b.tone), values: b.values }))
			: [{ colour: this.colour('c'), values: this.cpu() }],
	);
	private readonly alertList = computed(() => alertsHere(this.alerts.data(), this.onServer()));
	private readonly now = computed(() => this.points().at(-1)?.[0] ?? 0);
	private beatsFor(only?: (a: Alert) => boolean, alerts = this.alertList(), points = this.points()): Beat[] {
		return alertBeats(
			alerts,
			points.map((p) => p[0]),
			this.now(),
			only,
			40,
			this.span().minutes * 60_000,
		);
	}
	protected readonly allBeats = computed<Beat[]>(() => this.beatsFor());
	protected readonly containerBeats = computed<Beat[]>(() => this.beatsFor((a) => CONTAINER_RULES.has(a.rule)));

	/**
	 * A card a server: this Mac; the environment's server through its observer while no agent is linked
	 * (NO AGENT); else each linked server, drawn from its agent (WAITING before its first frame, SILENT
	 * after two minutes without one).
	 */
	protected readonly cards = computed<ServerCardView[]>(() => {
		const env = this.onServer();
		if (env === null) {
			const c = macCard(this.mac.data());
			return [this.single(c, 'mac', null)];
		}
		const seen = this.source.seen();
		if (!seen.length)
			return [this.single(this.source.card(), 'mac', this.known() ? { t: 'NO AGENT', tone: 'tm' } : null)];
		return seen.map((a): ServerCardView => {
			const frame = this.source.lookup(a.server);
			return frame ? this.agentView(frame, this.servers().indexOf(frame)) : this.waitingView(a);
		});
	});
	/** The agents of the environment have been read (until then, nothing is said about them). */
	private readonly known = this.source.known;
	/** The ACCEPTED WARNING pill's hover for a server, or none (B-D2). */
	private acceptedOn(server: string): string | null {
		const list = this.accepted.of(server);
		return list.length ? acceptedHover(list) : null;
	}
	/** What the Servers card offers under its cards: linking (no agent), or how a linked one starts. */
	protected readonly link = computed<'none' | 'waiting' | null>(() => {
		if (this.onServer() === null || !this.known()) return null;
		const seen = this.source.seen();
		if (!seen.length) return 'none';
		return seen.some((a) => a.lastAt === null) ? 'waiting' : null;
	});
	protected readonly waitingWords = computed(() => {
		// A server's environment is one of the repository's, by definition.
		// A server's environment is the repository's, or Tools.
		const env = environmentNamed(this.ctx.environments(), this.onServer());
		return `It starts with ${env?.label}’s next deploy, which reads the key from Infisical.`;
	});

	/** This Mac's card, or the environment's server read through its observer. */
	private single(
		c: { ram: number; cpu: number; sub: string; trouble: string | null },
		route: string,
		pill: ServerCardView['pill'],
	): ServerCardView {
		const hot = c.ram >= 85 || c.trouble !== null;
		return {
			key: route,
			name: this.machine(),
			route,
			ram: c.ram,
			hot,
			dot: hot ? ' a' : '',
			sub: c.sub,
			phoneSub: c.trouble ?? phoneWords(this.docker.data(), c.cpu),
			cpu: this.cpu(),
			beats: this.allBeats(),
			pill,
			accepted: null,
		};
	}
	/** A server drawn from its agent's latest frame; trouble on it (P1's "worker near limit") makes it hot. */
	private agentView(s: AgentServer, i: number): ServerCardView {
		const c = agentCard(s.frame);
		const hot = c.ram >= 85 || c.trouble !== null;
		const alerts = alertsHere(this.alerts.data(), this.onServer(), s.name);
		return {
			key: s.name,
			name: s.name,
			route: s.name,
			ram: c.ram,
			hot,
			dot: s.silent ? ' r' : hot ? ' a' : '',
			sub: c.sub,
			phoneSub: c.trouble ?? phoneWords(dockerOfAgent(s.frame), c.cpu),
			cpu: this.cpuOf(i),
			beats: this.beatsFor(undefined, alerts, this.lines()[i] ?? []),
			pill: s.silent ? { t: 'SILENT', tone: 'tr' } : null,
			accepted: this.acceptedOn(s.name),
		};
	}
	/**
	 * A server linked but with no frame here: not sending yet (WAITING), or silent for over two minutes
	 * (SILENT). Nothing of it to draw or open until a frame arrives.
	 */
	private waitingView(a: AgentSeen): ServerCardView {
		const since = a.lastAt ? new Date(a.lastAt).toTimeString().slice(0, 8) : null;
		const words = a.silent
			? `Silent since ${since}.`
			: `Linked: waiting for its ${since ? 'next' : 'first'} frame.`;
		return {
			key: a.server,
			name: a.server,
			route: null,
			ram: 0,
			hot: false,
			dot: a.silent ? ' r' : ' m',
			sub: words,
			phoneSub: words,
			cpu: [],
			beats: Array<Beat>(40).fill('none'),
			pill: a.silent ? { t: 'SILENT', tone: 'tr' } : { t: 'WAITING', tone: 'tc' },
			accepted: this.acceptedOn(a.server),
		};
	}

	/**
	 * Alerts, Docker's events (each container's last start), and on a server its releases and backups (its agents), or
	 * on this computer's environment its local runs (never a reading kept from before a switch).
	 */
	private readonly releaseEvents = computed(() => agentEvents(this.servers().map((s) => s.frame)));
	protected readonly events = computed(() => {
		const local = this.onServer() === null;
		const more = [
			...dockerEvents(this.docker.data()),
			...(local ? [] : this.releaseEvents()),
			// B-D2: each warning accepted in writing, on its day.
			...this.accepted.all().map(acceptedEvent),
		];
		return fleetEvents(this.alertList(), local ? (this.jobs.data() ?? []) : [], 6, more);
	});
	/**
	 * D2.1's violet flags on CPU: each release that went live inside the range, at its reading: a server's (its
	 * containers' release, "release 0912"), or on this computer a local pipeline that passed (when it finished).
	 */
	protected readonly marks = computed<AreaMark[]>(() => {
		const times = thin(this.points().map((p) => p[0]));
		const releases =
			this.onServer() === null
				? (this.jobs.data() ?? [])
						.filter((j) => j.kind === 'pipeline' && j.status === 'passed' && j.finishedAt)
						.map((j) => ({
							at: j.finishedAt as string,
							name: this.clock(j.finishedAt as string).replace(':', ''),
						}))
				: this.releaseEvents()
						.filter((e) => e.tone === 'v')
						.map((e) => ({ at: e.at, name: releaseTag(e.text.split(' ')[1] as string) }));
		return releases.flatMap((r) => {
			const at = markAt(times, Date.parse(r.at));
			return at === null ? [] : [{ at, label: `release ${r.name}` }];
		});
	});
	protected readonly orb = computed(() => {
		const d = this.docker.data();
		const all = d?.containers ?? [];
		const up = all.filter((c) => c.state === 'running').length;
		const warn = all.filter((c) => c.state !== 'running' || /unhealthy/i.test(c.status)).length;
		// A server whose linked agents went silent says so: its last reading, or none at all.
		const silent = this.quiet();
		const unread = d ? !d.reachable : silent;
		// B-P1: "1 accepted" in amber where nothing else is wrong.
		const n = this.accepted.all().length;
		const note = silent ? 'agent silent' : !warn && !unread && n ? `${n} accepted` : null;
		// Drawn from three counts only.
		return this.sanitizer.bypassSecurityTrustHtml(orbSvg(up, all.length, warn, unread, note));
	});
	/**
	 * The containers on screen are silent agents' last reading, or nothing read while every linked agent is silent (an
	 * observer that answers reads them live instead).
	 */
	private readonly quiet = computed(() => {
		const d = this.docker.data();
		return this.source.stale() || (this.source.standing() === 'silent' && (!d || !d.reachable));
	});
	/** The title row's pill: LIVE, SILENT (every linked agent stopped sending) or — (nothing answers). */
	protected readonly live = computed(() =>
		livePill(
			this.onServer() !== null,
			this.localDocker.isError(),
			this.source.standing(),
			this.source.read.data()?.containers.state === 'ok',
		),
	);
	/** The title row's pill: RECONNECTING while the console does not answer (part D), else LIVE, SILENT or —. */
	protected readonly pill = computed(() => {
		const s = this.consoleLink.state();
		return s === 'live' ? this.live() : s;
	});
	/** The figures as they were last seen, dimmed (the kit's .45) while the console does not answer. */
	protected readonly held = computed(() => (this.consoleLink.state() === 'live' ? null : '.45'));
	private cells(d: DockerSnapshot) {
		return hexCells(d, this.mode()).map((c) => ({ label: c.label, value: c.value, title: c.title }));
	}
	/** The honeycomb: a group a server whose agent sends (D2.1), else this machine's one. */
	protected readonly hex = computed<HexGroup[]>(() => {
		const servers = this.servers();
		if (servers.length) return servers.map((s) => ({ name: s.name, cells: this.cells(dockerOfAgent(s.frame)) }));
		const d = this.docker.data();
		return d ? [{ name: this.machine(), cells: this.cells(d) }] : [];
	});

	/** P1's environment switch words: "Prod", "Staging", "Dev". */
	protected short(label: string): string {
		return label === 'Production' ? 'Prod' : label === 'Development' ? 'Dev' : label;
	}
	/** A card opens its server's page; one whose agent has not sent yet has nothing to open. */
	protected open(c: ServerCardView): void {
		if (c.route) this.server.emit(c.route);
	}
	/** A honeycomb cell opens its container's page (D2.4), on its server. */
	protected pickCell(at: { group: number; cell: number }): void {
		const s = this.servers()[at.group];
		// A cell is drawn only once its containers were read, one per container measured.
		const d = s ? dockerOfAgent(s.frame) : (this.docker.data() as DockerSnapshot);
		const cell = hexCells(d, this.mode())[at.cell] as FleetCell;
		this.container.emit({ server: s?.name ?? 'mac', name: cell.name });
	}
	/** Live deploy for this environment: its next deploy starts a linked agent (E2 A). */
	protected openDeploy(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'deploy'], {
			queryParams: { tab: this.onServer() },
		});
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
