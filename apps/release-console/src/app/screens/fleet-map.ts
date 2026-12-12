import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { servedBy } from './agent-figures';
import { injectAccepted } from './fleet-accepted';
import { type HexMode, hexCells, thin } from './fleet-figures';
import { HEX_MODES } from './fleet-home';
import {
	ACCEPTED_PILL,
	type MapMode,
	type MapNode,
	type Part,
	edgeNow,
	groupOfPart,
	liveMap,
	liveMapOfServers,
	megabytes,
	memoryShare,
	serviceName,
	tracedAs,
	valuesOf,
} from './fleet-pages';
import { type AgentServer, WITH_AGENT, dockerOfAgent, injectServerSource, livePill, silentSince } from './fleet-source';
import { FleetWatch, injectWatchMode } from './fleet-watch';
import { dayMonth } from './layout-model';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { injectConsoleLink } from '../data/console-link';
import { KitArea } from '../kit/area';
import { type HexGroup, KitHex } from '../kit/hex';
import { KIT_COLOURS } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { DockerSnapshot } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;
type MapLinks = { from: string; to: string; connections: number }[];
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
	imports: [KitArea, KitHex, FleetWatch],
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
					<rc-fleet-watch
						[mode]="watch"
						[phone]="true"
					/>
					<rc-k-hex
						[groups]="hex()"
						[size]="23"
						[pickable]="true"
						(pick)="tapped.set($event)"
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
									(click)="openContainer(c.name, c.server)"
									(keydown.enter)="openContainer(c.name, c.server)"
								>
									{{ c.full }}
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
				@let m = map();
				<div
					class="xrow"
					style="grid-template-columns: minmax(0, 3fr) minmax(0, 1fr)"
					[style.opacity]="held()"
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
								@for (b of m.boxes; track b.key) {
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
							@for (b of m.boxes; track b.key) {
								<text
									y="60"
									[attr.x]="b.x + 14"
									[attr.fill]="b.ink"
								>
									{{ b.label }}
								</text>
								<!-- B-D3: the accepted warning's pill, drawn as the map draws its release flags (approved custom piece). -->
								@if (b.pill; as p) {
									<g
										role="button"
										tabindex="0"
										style="cursor: pointer"
										[attr.aria-label]="'Show the accepted warning on ' + b.label"
										(click)="selected.set('accepted:' + b.key)"
										(keydown.enter)="selected.set('accepted:' + b.key)"
									>
										<rect
											height="14"
											rx="7"
											fill="rgba(255,181,71,.12)"
											stroke="#ffb547"
											stroke-width=".9"
											[attr.x]="p.x"
											[attr.y]="p.y"
											[attr.width]="p.width"
										/>
										<text
											fill="#ffb547"
											[attr.x]="p.x + 5"
											[attr.y]="p.y + 10.5"
										>
											{{ acceptedPill }}
										</text>
									</g>
								}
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
							@for (n of m.nodes; track n.key) {
								<g
									role="button"
									tabindex="0"
									style="cursor: pointer"
									[attr.aria-label]="'Show ' + n.label"
									(click)="selected.set(n.key)"
									(keydown.enter)="selected.set(n.key)"
								>
									<rect
										width="150"
										height="34"
										rx="9"
										[attr.x]="n.x"
										[attr.y]="n.y"
										[attr.fill]="n.fill"
										[attr.stroke]="n.stroke"
										[attr.stroke-width]="n.key === chosen()?.key ? 2 : 1"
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
						@if (acceptedSide(); as a) {
							<div class="xh">
								{{ a.label }}
								<span class="xsp"></span>
								<span class="ta xpill">ACCEPTED WARNING</span>
							</div>
							@for (w of a.warnings; track w.check + w.warning) {
								<dl class="xkv">
									<dt>warning</dt>
									<dd>{{ w.what }}</dd>
									<dt>accepted</dt>
									<dd>{{ day(w.date) }}, in writing</dd>
									<dt>reason</dt>
									<dd>{{ w.reason }}</dd>
									<dt>ends</dt>
									<dd>{{ w.ends }}</dd>
								</dl>
							}
							<span
								class="xbtn"
								role="button"
								tabindex="0"
								(click)="openLayout()"
								(keydown.enter)="openLayout()"
							>
								Open Layout
							</span>
						} @else if (side(); as s) {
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
								(click)="openContainer(s.name, s.server)"
								(keydown.enter)="openContainer(s.name, s.server)"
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
	/** The box whose vitals show (desktop, by its key) and the cell last tapped (phone). */
	protected readonly selected = signal<string | null>(null);
	protected readonly tapped = signal<{ group: number; cell: number } | null>(null);
	/** The console's live state (round-7 brief part D) and this screen's Watch mode (Q3 A). */
	protected readonly consoleLink = injectConsoleLink();
	protected readonly watch = injectWatchMode();
	protected readonly acceptedPill = ACCEPTED_PILL;
	protected readonly day = dayMonth;

	/** The environment runs on a server: its containers and connections from its agents (else its observer). */
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	private readonly local = computed(() => this.onServer() === null);
	/** The warnings the environment's saved layout accepts in writing, by server (round-7 brief part B). */
	private readonly accepted = injectAccepted(() => this.onServer());
	/** The servers whose agents send: on several, a box a server (D2.2's WEB-1, APP-1, DB-1). */
	private readonly servers = this.source.servers;
	private readonly several = computed(() => this.servers().length > 1);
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
	/**
	 * The line under the map: why it is empty, that a server's connections need its agent (linked or not yet), or that
	 * its linked agents went silent, so the map is their last reading or nothing.
	 */
	protected readonly note = computed(() => {
		if (this.local())
			return this.map().nodes.length
				? ''
				: 'No container is running on this Mac, so nothing talks to anything yet.';
		const state = this.source.standing();
		const since = silentSince(this.source.seen());
		if (this.source.stale()) return `Its agent is ${since}: the map is its last reading.`;
		if (this.source.agent()) return '';
		if (state === 'silent') return `Its agent is ${since}: who calls whom shows again once it sends.`;
		if (state === 'waiting') return 'Its agent is linked: who calls whom shows once it sends.';
		return `Who calls whom on a server ${WITH_AGENT}.`;
	});
	/** RECONNECTING while the console does not answer (part D), else LIVE, SILENT or —. */
	protected readonly pill = computed(() => {
		const s = this.consoleLink.state();
		return s === 'live' ? this.live() : s;
	});
	/** The figures as last seen, dimmed (the kit's .45) while the console does not answer. */
	protected readonly held = computed(() => (this.consoleLink.state() === 'live' ? null : '.45'));
	/** The title row's pill: LIVE, SILENT (every linked agent stopped sending) or — (nothing answers). */
	protected readonly live = computed(() =>
		livePill(
			!this.local(),
			this.localDocker.isError(),
			this.source.standing(),
			this.source.read.data()?.containers.state === 'ok',
		),
	);
	/**
	 * The edge's last minutes: this Mac's request log, or on a server's environment its edges' figures, read by their
	 * agents (owner, 7 Dec 2026, msg 53 decision 7), once an agent is linked there.
	 */
	private readonly requests = injectQuery(() => ({
		queryKey: ['map-requests', this.onServer(), 5],
		queryFn: () => {
			const env = this.onServer();
			return env === null ? this.api.requests(5) : this.api.agentRequests(env, 5);
		},
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && (this.local() || this.source.seen().length > 0),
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
		queryKey: ['fleet-history-container', this.onServer(), this.chosen()?.key, 'cpu', 60],
		queryFn: () => {
			const n = this.chosen() as MapNode;
			return this.local()
				? this.api.history(`container:${n.name}`, ['cpu'], 60)
				: this.source.history(['cpu'], 60, n.name, n.server as string);
		},
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && !!this.chosen() && (this.local() || this.source.agent() !== null),
	}));

	private readonly traced = computed(() => {
		// This Mac's traces and request log only: a reading kept from before a switch to a server is not drawn.
		const t = this.local() ? this.traces.data() : undefined;
		return t?.state === 'ok' ? t.edges : [];
	});
	private readonly edge = computed(() => edgeNow(this.requests.data()?.series));
	/** On a server: the containers behind the edge, with their requests' p95 and errors. */
	private readonly served = computed(() =>
		this.local()
			? []
			: servedBy(
					this.servers().map((s) => s.frame),
					this.requests.data(),
				),
	);
	/** The groups of one server's map whose box carries an accepted warning: the parts each warning names (B-D3). */
	private readonly acceptedGroups = computed(() => {
		const server = this.source.agent()?.server;
		return new Set<Part>(server ? this.accepted.of(server).flatMap((a) => a.parts.map(groupOfPart)) : []);
	});
	protected readonly map = computed(() =>
		this.several()
			? liveMapOfServers(
					this.servers().map((s) => ({
						name: s.name,
						docker: dockerOfAgent(s.frame),
						links: s.frame.links,
						accepted: this.accepted.of(s.name).length > 0,
					})),
					this.mode(),
					this.edge(),
					this.served(),
				)
			: liveMap(
					this.docker.data(),
					this.links.data()?.links ?? [],
					this.mode(),
					this.edge(),
					this.traced(),
					this.machine().toUpperCase(),
					this.source.agent()?.server ?? null,
					this.served(),
					this.acceptedGroups(),
				),
	);
	/**
	 * The side panel of a box's accepted warning, once its pill is clicked (B-D3): the warning, when and why it was
	 * accepted, how it ends, and Open Layout. Only the warnings about that box's parts (one server's map) or its server.
	 */
	protected readonly acceptedSide = computed(() => {
		const want = this.selected();
		const box = this.map().boxes.find((b) => b.pill && `accepted:${b.key}` === want);
		if (!box) return null;
		const list = this.accepted.of(box.server as string);
		const warnings = this.several() ? list : list.filter((a) => a.parts.some((p) => groupOfPart(p) === box.part));
		return { label: box.label, warnings };
	});
	/** The box shown at the right: the one clicked, else the API (or the first box). */
	protected readonly chosen = computed<MapNode | null>(() => {
		const nodes = this.map().nodes;
		const want = this.selected();
		return nodes.find((n) => n.key === want) ?? nodes.find((n) => n.part === 'app') ?? nodes[0] ?? null;
	});
	/** A box's containers and connections: its server's agent's on several servers, else the environment's. */
	private placeOf(n: MapNode): { docker: DockerSnapshot | null | undefined; links: MapLinks } {
		// On several servers every box's server is one whose agent sends.
		if (!this.several()) return { docker: this.docker.data(), links: this.links.data()?.links ?? [] };
		const frame = (this.source.lookup(n.server as string) as AgentServer).frame;
		return { docker: dockerOfAgent(frame), links: frame.links };
	}
	protected readonly side = computed(() => {
		const node = this.chosen();
		if (!node) return null;
		const name = node.name;
		// A box is drawn for a running container its server's reading lists.
		const { docker, links } = this.placeOf(node);
		const d = docker as DockerSnapshot;
		const c = d.containers.find((x) => x.name === name) as DockerSnapshot['containers'][number];
		const s = d.stats.find((x) => x.name === name);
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
			server: node.server,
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
					`${megabytes(s?.memoryBytes)} MB · ${memoryShare(s, d.memoryTotal)}%`,
					memoryShare(s, d.memoryTotal) >= 85 ? 'ta' : '',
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
		thin(valuesOf(this.cpuLine.data(), `container:${this.chosen()?.name}`, 'cpu'), 40),
	);

	/** P2's cells, a group a server whose agent sends (else the machine's one), in Docker's order. */
	private readonly groups = computed(() => {
		const servers = this.servers();
		if (servers.length)
			return servers.map((s) => ({
				name: s.name,
				server: s.name,
				cells: hexCells(dockerOfAgent(s.frame), this.hexMode()),
			}));
		const d = this.docker.data();
		return d ? [{ name: this.machine(), server: null, cells: hexCells(d, this.hexMode()) }] : [];
	});
	protected readonly hex = computed<HexGroup[]>(() =>
		this.groups().map((g) => ({
			name: g.name,
			cells: g.cells.map((c) => ({ label: c.label, value: c.value, title: c.title })),
		})),
	);
	/** The tapped cell, else the hottest by memory, as P2 names one, with the server it runs on. */
	protected readonly tappedCell = computed(() => {
		const all = this.groups().flatMap((g, group) =>
			g.cells.map((c, cell) => ({ ...c, server: g.server, group, cell })),
		);
		const t = this.tapped();
		return (
			all.find((c) => c.group === t?.group && c.cell === t?.cell) ??
			[...all].sort((a, b) => b.ram - a.ram)[0] ??
			null
		);
	});

	/** A container's page, on its server (`mac`: the environment's only or first machine). */
	protected openContainer(name: string, server: string | null): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'fleet'], {
			queryParams: { server: server ?? 'mac', container: name },
		});
	}
	/** Run › Layout, where the warning was accepted. */
	protected openLayout(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'layout']);
	}
	protected openTraces(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'traces']);
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
}
