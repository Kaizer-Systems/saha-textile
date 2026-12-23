import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { FleetCopies, layoutOr } from './fleet-copies';
import { alertBeats, macCard, thin } from './fleet-figures';
import {
	byPart,
	diskParts,
	gigabytes,
	mapLabel,
	megabytes,
	memoryStack,
	ownLimit,
	partOf,
	perSecond,
	serviceName,
	share,
	size,
	upFor,
	valuesOf,
} from './fleet-pages';
import { FleetRestart } from './fleet-restart';
import {
	WITH_AGENT,
	alertsHere,
	diskLineOf,
	injectServerSource,
	keptStopped,
	releaseOf,
	releaseTag,
	upWords,
} from './fleet-source';
import { copiesCardWords, copiesCards, copiesTag, modeWords } from './scaling-model';
import { namedHost } from './server-restart';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { KitArea } from '../kit/area';
import { KitBars } from '../kit/bars';
import { type Beat, KitBeats } from '../kit/beats';
import { KitDonut } from '../kit/donut';
import { KIT_COLOURS } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { Alert, DockerSnapshot, Series } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;
const MIB = 1024 ** 2;

/** One container's row on this Mac: its figures now, its last ten minutes and its last 30 checks. */
export interface FleetRow {
	name: string;
	short: string;
	/** Its name short enough for a phone card (P4). */
	label: string;
	image: string;
	digest: string;
	running: boolean;
	hot: boolean;
	warn: boolean;
	cpu: number[];
	mem: string;
	memPct: number;
	sub: string;
	/** Its words while its Logs and Restart show (P4's opened row: "1.4 GB · 91%"). */
	openSub: string;
	net: string;
	restarts: number;
	beats: Beat[];
	up: string;
}

/** Every container on this Mac as a row, in the layout's order, from Docker and the console's history. */
export function fleetRows(
	docker: DockerSnapshot | null | undefined,
	lines: Series[],
	alerts: Alert[],
	now: number,
	onServer = false,
): FleetRow[] {
	// A container with no limit of its own can use the whole machine's memory: its share is of that.
	const machine = docker?.memoryTotal ?? null;
	return byPart(docker?.containers ?? []).map((c) => {
		const s = docker?.stats.find((x) => x.name === c.name);
		const kept = onServer && keptStopped(c);
		const source = `container:${c.name}`;
		const own = ownLimit(s?.memoryLimitBytes, machine);
		const memPct = share(s?.memoryBytes, own ?? machine);
		const readings = (lines.find((l) => l.source === source && l.name === 'cpu')?.points ?? []).map((p) => p[0]);
		const rx = valuesOf(lines, source, 'net_rx_rate').at(-1);
		const tx = valuesOf(lines, source, 'net_tx_rate').at(-1);
		// The image as D2.3's table writes it: without its registry path ("api:4b1c9e2a").
		const [full = c.image, tag = ''] = c.image.split('@');
		const image = full.split('/').pop() as string;
		return {
			name: c.name,
			short: serviceName(c.name),
			label: mapLabel(c.name),
			image,
			digest: tag.replace(/^sha256:/, '').slice(0, 4),
			running: c.state === 'running',
			hot: memPct >= 85,
			// A server's container stopped on purpose (keptStopped) is no warning.
			warn: (c.state !== 'running' && !kept) || c.health === 'unhealthy' || /unhealthy/i.test(c.status),
			cpu: valuesOf(lines, source, 'cpu').slice(-10),
			mem: own
				? `${megabytes(s?.memoryBytes)} / ${megabytes(own)} MB`
				: `${megabytes(s?.memoryBytes)} MB · no limit`,
			memPct,
			sub: `${image} · ${megabytes(s?.memoryBytes)} MB`,
			// Unknown memory, or a share of nothing known, reads — rather than 0%.
			openSub: s?.memoryBytes == null ? '—' : `${size(s.memoryBytes)} · ${(own ?? machine) ? `${memPct}%` : '—'}`,
			// No line read for it yet (or a server's, until its agent): no figure rather than a made-up 0.
			net: rx === undefined || tx === undefined ? '—' : `${perSecond(rx + tx)} MB/s`,
			restarts: c.restarts ?? 0,
			beats: alertBeats(alerts, readings, now, (a) => a.subject === c.name, 30, 30 * 60_000),
			up:
				c.state === 'running'
					? upFor(c.startedAt ?? null, now)
					: kept
						? partOf(c.name) === 'data'
							? 'kept stopped (old copy)'
							: 'kept stopped'
						: c.state,
		};
	});
}

/** The moment of the newest reading: the history's last point, else Docker's own reading. */
export function newest(lines: Series[], docker: DockerSnapshot | null | undefined): number {
	const last = lines.reduce((a, l) => Math.max(a, l.points.at(-1)?.[0] ?? 0), 0);
	return last || Date.parse(docker?.at ?? '') || 0;
}

/**
 * What the Server page and the Containers list read: this Mac's Docker and history every 5 seconds, or on
 * a server's environment the named server's agent's frames and history (else its containers through its
 * observer).
 */
function injectServerReads(api: ConsoleApi, named: () => string) {
	const source = injectServerSource(named);
	const { server, machine, agent } = source;
	const local = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => api.docker(),
		refetchInterval: EVERY_MS,
		enabled: server() === null,
	}));
	const NAMES = ['cpu', 'mem', 'net_rx_rate', 'net_tx_rate'];
	const alerts = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	return {
		server,
		source,
		machine,
		agent,
		docker: { data: computed(() => (server() === null ? local.data() : source.docker())) },
		lines: injectQuery(() => ({
			queryKey: ['fleet-history-containers', server(), agent()?.server, 60],
			queryFn: () =>
				server() === null ? api.containersHistory(NAMES, 60, 60) : source.containersHistory(NAMES, 60, 60),
			refetchInterval: EVERY_MS,
			enabled: server() === null || agent() !== null,
		})),
		/** This server's alerts (this environment's, through its observer), a server's named by its container alone. */
		alerts: computed(() => alertsHere(alerts.data(), server(), agent()?.server ?? null)),
	};
}

/**
 * Fleet › this Mac (Servers Anywhere brief D2.3; phone P3): the machine's four vital areas — live
 * per-core CPU, memory stacked by container against what Docker has, network and the disk — and the
 * container table with live lines, memory against each limit and 30 health checks a row. A row opens
 * its container (D2.4); on the phone, Containers (P4) lists them.
 */
@Component({
	selector: 'rc-fleet-server',
	imports: [KitArea, KitBars, KitBeats, KitDonut, FleetCopies],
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
					<span
						class="xback"
						role="link"
						tabindex="0"
						(click)="back.emit()"
						(keydown.enter)="back.emit()"
					>
						‹ Fleet
					</span>
					<h1
						class="xlt"
						style="margin: 0"
					>
						{{ machine() }}
					</h1>
					<div class="xtags">
						<span class="xtag c">{{ place() }}</span>
						@if (memoryGb(); as gb) {
							<span class="xtag c">{{ gb }} GB</span>
						}
						<span class="xtag">{{ up() ?? running() + ' running' }}</span>
					</div>
					<div [class]="hot() ? 'xp hot' : 'xp'">
						<div class="xh">
							Memory
							<small>{{ agentNote() || 'stacked by container' }}</small>
						</div>
						<rc-k-area
							[series]="stack().series"
							[height]="86"
							[max]="memoryTop"
							[stack]="true"
							[limit]="limit()"
						/>
					</div>
					<div class="xp">
						<div class="xh">CPU</div>
						<rc-k-area
							[series]="[{ colour: colour('c'), values: macCpu() }]"
							[height]="56"
							[max]="100"
						/>
					</div>
					@if (disk(); as d) {
						<div class="xp">
							<div class="xh">Disk</div>
							<div class="xmeter">
								<i [style.width.%]="d.used"></i>
							</div>
							<span class="xm tm">{{ d.line }}</span>
						</div>
					}
					<!-- On a tablet the containers are the split view's list already (D3b). -->
					@if (!vp.tablet()) {
						<div
							role="link"
							tabindex="0"
							style="cursor: pointer"
							[class]="warnings() ? 'xcard hot' : 'xcard'"
							(click)="list.emit()"
							(keydown.enter)="list.emit()"
						>
							<span [class]="warnings() ? 'xdot a' : 'xdot'"></span>
							<div>
								<div class="nm">Containers</div>
								<div class="sub">{{ listWords() }}</div>
							</div>
						</div>
					}
					<!-- The Copies card (droplet brief Part 8, picture 1): every part on this server, on its own page. -->
					@if (copiesCard(); as k) {
						<div
							role="link"
							tabindex="0"
							style="cursor: pointer"
							[class]="k.hot ? 'xcard hot' : 'xcard'"
							(click)="copies.emit()"
							(keydown.enter)="copies.emit()"
						>
							<span [class]="k.hot ? 'xdot a' : 'xdot'"></span>
							<div>
								<div class="nm">Copies</div>
								<div class="sub">{{ k.words }}</div>
							</div>
						</div>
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
						{{ machine() }}
						<small
							role="link"
							tabindex="0"
							style="cursor: pointer"
							(click)="back.emit()"
							(keydown.enter)="back.emit()"
						>
							‹ Fleet
						</small>
					</h1>
					@if (hot()) {
						<span class="xpill ta">RAM HIGH</span>
					}
					<span class="xsp"></span>
					<span class="xtags">
						<span class="xtag c">{{ place() }}</span>
						<span class="xtag c">{{ machineWords() }}</span>
						@if (os(); as o) {
							<span class="xtag c">{{ o }}</span>
						}
						@if (docker.data()?.version; as v) {
							<span class="xtag c">Docker {{ major(v) }}</span>
						}
						@if (release(); as r) {
							<span class="xtag">release {{ r }}</span>
						}
						<!-- D2.3 ends with how long the server has been up; this Mac, whose uptime is not read, its counts. -->
						@if (up(); as u) {
							<span class="xtag">{{ u }}</span>
							@if (copiesTag(); as t) {
								<!-- The parts running more than one copy (round 2, picture 2, callout 6). -->
								<span class="xtag c">{{ t }}</span>
							}
						} @else {
							<span class="xtag">{{ runningWords() }}</span>
							@if (load(); as l) {
								<span class="xtag">load {{ l }}</span>
							}
						}
					</span>
				</div>
				<div class="xrow c4">
					<div class="xp">
						<div class="xh">
							CPU
							<small>{{ agentNote() || 'per core now' }}</small>
						</div>
						<rc-k-bars
							[values]="coreValues()"
							[height]="46"
						/>
						<rc-k-area
							[series]="[{ colour: colour('c'), values: macCpu() }]"
							[height]="58"
							[max]="100"
						/>
					</div>
					<div [class]="hot() ? 'xp hot' : 'xp'">
						<div class="xh">
							Memory
							<small>{{ agentNote() || 'by container' }}</small>
						</div>
						<rc-k-area
							[series]="stack().series"
							[height]="104"
							[max]="memoryTop"
							[stack]="true"
							[limit]="limit()"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Network
							<small>{{ agentNote() || 'in · out MB/s' }}</small>
						</div>
						<rc-k-area
							[series]="network()"
							[height]="104"
							[max]="networkTop()"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Disk
							<small>what fills it</small>
						</div>
						@if (disk(); as d) {
							<rc-k-donut
								[parts]="d.parts"
								[centre]="d.centre"
								[under]="d.under"
							/>
						}
					</div>
				</div>
				@if (onServer(); as env) {
					@if (agent(); as a) {
						<!-- The Copies panel (droplet brief round 2, picture 2): every part on this server, scaled through GitHub. -->
						<rc-fleet-copies
							[environment]="env"
							[server]="a.server"
							[frame]="a"
							[silent]="!!reads.source.lookup(a.server)?.silent"
						/>
					}
				}
				<div class="xp">
					<div class="xh">
						Containers on {{ machine() }}
						<small>grouped by part, like a Compose stack</small>
						<span class="xsp"></span>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							(click)="logsForAll()"
							(keydown.enter)="logsForAll()"
						>
							Logs for all
						</span>
					</div>
					<table class="xtbl">
						<thead>
							<tr>
								<th></th>
								<th>Container</th>
								<th>Image · digest</th>
								<th>CPU · 10 min</th>
								<th>Memory</th>
								<th>Net</th>
								<th>Restarts</th>
								<th>Health · 30 checks</th>
								<th>Up</th>
							</tr>
						</thead>
						<tbody>
							@for (r of rows(); track r.name) {
								<tr
									tabindex="0"
									style="cursor: pointer"
									[class]="r.hot ? 'hot' : ''"
									[attr.aria-label]="'Open ' + r.short"
									(click)="container.emit(r.name)"
									(keydown.enter)="container.emit(r.name)"
								>
									<td><span [class]="r.warn || r.hot ? 'xdot a' : 'xdot'"></span></td>
									<td [class]="r.hot ? 'xm ta' : 'xm'">{{ r.short }}</td>
									<td [class]="r.digest ? 'xm' : 'xm tm'">
										{{ r.image }}
										@if (r.digest) {
											<span class="tm">{{ r.digest }}…</span>
										}
									</td>
									<td>
										<rc-k-area
											style="width: 90px"
											[series]="[{ colour: colour(r.hot ? 'a' : 'c'), values: r.cpu }]"
											[height]="22"
											[max]="top(r.cpu)"
											[bare]="true"
										/>
									</td>
									<td [class]="r.hot ? 'xm ta' : 'xm'">
										{{ r.mem }}
										<div [class]="r.hot ? 'xmeter a' : 'xmeter'">
											<i [style.width.%]="r.memPct"></i>
										</div>
									</td>
									<td class="xm">{{ r.net }}</td>
									<td [class]="r.restarts ? 'xm ta' : 'xm'">{{ r.restarts }}</td>
									<td>
										<rc-k-beats
											style="height: 12px; width: 110px"
											[beats]="r.beats"
											[seed]="91 + $index"
										/>
									</td>
									<td class="xm">{{ r.up }}</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
			</div>
		}
	`,
})
export class FleetServer {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** The server, by its agent's name (`mac`: this Mac, or the environment's only or first server). */
	readonly server = input('mac');
	/** Back to Fleet; a row opens its container; the phone's Containers card opens the list (P4). */
	readonly back = output();
	readonly container = output<string>();
	readonly list = output();
	/** The phone's Copies card opens the server's Copies page (droplet brief Part 8). */
	readonly copies = output();
	protected readonly reads = injectServerReads(this.api, () => this.server());
	protected readonly docker = this.reads.docker;
	private readonly lines = this.reads.lines;
	/** The environment runs on a server (its agent's figures, else its observer's and DigitalOcean's); else this Mac. */
	protected readonly onServer = this.reads.server;
	protected readonly machine = this.reads.machine;
	protected readonly agent = this.reads.agent;
	/** The title row's tag of the parts running more than one copy (droplet brief round 2, picture 2, callout 6). */
	protected readonly copiesTag = computed(() => {
		const a = this.agent();
		return a ? copiesTag(copiesCards(a, layoutOr(this.onServer() as string, null))) : null;
	});
	private readonly scaling = injectQuery(() => ({
		queryKey: ['scaling', this.ctx.projectId(), this.ctx.repoId(), this.onServer()],
		queryFn: () =>
			this.api.scaling(this.ctx.projectId() as string, this.ctx.repoId() as string, this.onServer() as string),
		enabled: this.vp.phone() && this.onServer() !== null,
		staleTime: 60_000,
	}));
	/** The phone's Copies card: the shop's and the API's counts, the busy parts and the auto-scaling mode. */
	protected readonly copiesCard = computed(() => {
		const a = this.agent();
		const env = this.onServer();
		if (!a || env === null) return null;
		const answer = this.scaling.data();
		const layout = layoutOr(env, answer?.state === 'ok' ? answer.data.layout : null);
		const cards = copiesCards(a, layout);
		return { words: copiesCardWords(cards, modeWords(layout)), hot: cards.some((c) => c.pill.tone === 'a') };
	});
	/** Where a figure comes only with the server agent and it does not send yet, the page says so. */
	protected readonly agentNote = computed(() =>
		this.onServer() === null || this.agent() !== null ? '' : WITH_AGENT,
	);
	private readonly mac = injectQuery(() => ({
		queryKey: ['local-mac'],
		queryFn: () => this.api.mac(),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	/** The machine's lines: this Mac's history (`mac`), or its agent's (`server`). */
	private readonly macLines = injectQuery(() => ({
		queryKey: ['fleet-history-machine', this.onServer(), this.agent()?.server, 60],
		queryFn: () =>
			this.onServer() === null
				? this.api.history('mac', ['cpu', 'net_rx_rate', 'net_tx_rate'], 60)
				: this.reads.source.history(['cpu', 'net_rx_rate', 'net_tx_rate'], 60),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null || this.agent() !== null,
	}));
	private readonly lineSource = computed(() => (this.onServer() === null ? 'mac' : 'server'));
	protected readonly cores = injectQuery(() => ({
		queryKey: ['local-cores'],
		queryFn: () => this.api.cores(),
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && this.onServer() === null,
	}));
	private readonly diskRead = injectQuery(() => ({
		queryKey: ['local-disk'],
		queryFn: () => this.api.disk(),
		refetchInterval: 30_000,
		enabled: this.onServer() === null,
	}));
	/** The memory line's top: Docker's memory sits at nine tenths of the height, as D2.3 draws its limit. */
	protected readonly memoryTop = 100 / 0.9;

	private readonly card = computed(() =>
		this.onServer() === null ? macCard(this.mac.data()) : this.reads.source.card(),
	);
	/** Each core's busy share now: this Mac's Docker, or the server's agent. */
	protected readonly coreValues = computed(
		() => (this.onServer() === null ? this.cores.data()?.cores : this.agent()?.host.cores) ?? [],
	);
	protected readonly hot = computed(() => this.card().ram >= 85);
	/** Docker's memory: what the containers share. */
	private readonly dockerMemory = computed(() => this.docker.data()?.memoryTotal ?? null);
	/** The machine's memory in GB: this Mac's, or the server's from its agent; none from the observer. */
	protected readonly memoryGb = computed(() => {
		const total = this.onServer() === null ? this.mac.data()?.memory.total : this.agent()?.host.memTotal;
		return total ? gigabytes(total) : null;
	});
	protected readonly machineWords = computed(() => {
		const f = this.agent();
		if (this.onServer() === null) {
			const m = this.mac.data();
			return `${m?.cpus ?? '—'} cores · ${gigabytes(m?.memory.total ?? 0)} GB`;
		}
		if (f) return `${f.host.cores.length} cores · ${this.memoryGb() ?? '—'} GB`;
		return this.card().trouble ?? `RAM ${this.card().ram}% · CPU ${this.card().cpu}%`;
	});
	/**
	 * The server's droplet in DigitalOcean's list (the Droplets screen's own read, round-7 brief Q7 A), matched by its
	 * name: the region D2.3's first tag names. The agent does not change for it.
	 */
	private readonly droplets = injectQuery(() => {
		const slot = this.ctx.repo()?.cloud.find((c) => c.vendor === 'digitalocean')?.id ?? '';
		return {
			queryKey: ['vendor', 'droplets', this.ctx.projectId(), this.ctx.repoId()],
			queryFn: () => this.api.droplets(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', slot),
			refetchInterval: 300_000,
			enabled: this.onServer() !== null && !!slot,
		};
	});
	private readonly region = computed(() => {
		const f = this.agent();
		const a = this.droplets.data();
		if (!f || a?.state !== 'ok') return null;
		return a.data.find((d) => d.name === f.server)?.region ?? null;
	});
	/** The first tag: this computer, or the server's region ("blr1", Q7 A), else its cloud. */
	protected readonly place = computed(() =>
		this.onServer() === null ? 'this computer' : (this.region() ?? 'DigitalOcean'),
	);
	/** D2.3's system tag ("Ubuntu 24.04"), from its agent (Q6 A); none on this Mac or from older agents. */
	protected readonly os = computed(() => this.agent()?.host.os ?? null);
	/** D2.3's "Docker 29": Docker's major version. */
	protected major(version: string): string {
		return version.split('.')[0] as string;
	}
	protected readonly load = computed(() => {
		const one = this.onServer() === null ? this.mac.data()?.load?.one : this.agent()?.host.load1;
		return typeof one === 'number' ? one.toFixed(2) : null;
	});
	/** D2.3's "release 0912": the last part of the release its containers run from (servers only). */
	protected readonly release = computed(() => {
		const f = this.agent();
		const release = f ? releaseOf(f) : null;
		return release ? releaseTag(release) : null;
	});
	/** D2.3's and P3's "up 12 d", from the server's agent. */
	protected readonly up = computed(() => {
		const f = this.agent();
		return f ? upWords(f) : null;
	});
	protected readonly running = computed(
		() => (this.docker.data()?.containers ?? []).filter((c) => c.state === 'running').length,
	);
	protected readonly runningWords = computed(
		() => `${this.running()} of ${this.docker.data()?.containers.length ?? 0} running`,
	);
	protected readonly stack = computed(() => memoryStack(this.lines.data() ?? [], this.dockerMemory()));
	protected readonly limit = computed(() => {
		const total = this.dockerMemory();
		return total ? { at: 100, label: `${gigabytes(total)} GB` } : null;
	});
	protected readonly macCpu = computed(() => thin(valuesOf(this.macLines.data(), this.lineSource(), 'cpu'), 60));
	protected readonly network = computed(() => [
		{
			colour: KIT_COLOURS['c'] as string,
			values: thin(valuesOf(this.macLines.data(), this.lineSource(), 'net_rx_rate'), 60).map((v) => v / MIB),
		},
		{
			colour: KIT_COLOURS['p'] as string,
			values: thin(valuesOf(this.macLines.data(), this.lineSource(), 'net_tx_rate'), 60).map((v) => v / MIB),
		},
	]);
	protected readonly networkTop = computed(() => this.top(this.network().flatMap((s) => s.values)));
	/** What fills the disk on this Mac; on a server, its share used from DigitalOcean's monitoring. */
	protected readonly disk = computed(() => {
		if (this.onServer() === null) return diskParts(this.mac.data(), this.diskRead.data());
		const used = this.card().disk;
		const f = this.agent();
		return {
			parts: [
				{ label: 'Used', pct: used, tone: 'c' },
				{ label: 'Free', pct: 100 - used, tone: 'm' },
			],
			centre: `${used}%`,
			under: 'of its disk',
			line: (f && diskLineOf(f)) ?? `${used}% of its disk used`,
			used,
		};
	});
	private readonly alertList = this.reads.alerts;
	protected readonly rows = computed(() => {
		const lines = this.lines.data() ?? [];
		return fleetRows(
			this.docker.data(),
			lines,
			this.alertList(),
			newest(lines, this.docker.data()),
			!!this.onServer(),
		);
	});
	protected readonly warnings = computed(() => this.rows().filter((r) => r.warn || r.hot).length);
	protected readonly listWords = computed(() => {
		const w = this.warnings();
		return `${this.runningWords()}${w ? ` · ${w} warning${w === 1 ? '' : 's'}` : ''}`;
	});

	protected logsForAll(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'tail'], {
			queryParams: { tab: 'follow' },
		});
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(0.05, ...values) * 1.15;
	}
}

/**
 * Fleet › this Mac › Containers on the phone (P4): a card a container with its live line and memory;
 * swipe one left (or press ←) for Logs and Restart, tap it for its page (P5).
 */
@Component({
	selector: 'rc-fleet-containers',
	imports: [KitArea, FleetRestart],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<!-- The approved P pictures draw a 276-pixel D3 phone at 1.41305 times: so does the page. -->
		<div style="margin: -6px -18px 0">
			<div
				class="xpb"
				style="zoom: 1.41305"
			>
				<span
					class="xback"
					role="link"
					tabindex="0"
					(click)="back.emit()"
					(keydown.enter)="back.emit()"
				>
					‹ {{ reads.machine() }}
				</span>
				<h1
					class="xlt"
					style="margin: 0"
				>
					Containers
				</h1>
				@for (r of rows(); track r.name) {
					<div
						style="border-radius: 14px; overflow: hidden; display: grid; transition: grid-template-columns 0.2s ease"
						[style.grid-template-columns]="
							open() === r.name ? 'minmax(0, 1fr) 62px 70px' : 'minmax(0, 1fr) 0 0'
						"
						(pointerdown)="press($event)"
						(pointerup)="release($event, r.name)"
					>
						<div
							role="link"
							tabindex="0"
							style="cursor: pointer; touch-action: pan-y"
							[class]="r.hot ? 'xcard hot' : 'xcard'"
							[style.border-radius]="open() === r.name ? '0' : null"
							[attr.aria-label]="'Open ' + r.short + '; press the left arrow for Logs and Restart'"
							(click)="tap(r.name)"
							(keydown.enter)="tap(r.name)"
							(keydown.arrowleft)="open.set(r.name)"
							(keydown.arrowright)="open.set(null)"
						>
							<span [class]="r.warn || r.hot ? 'xdot a' : 'xdot'"></span>
							<div>
								<div [class]="r.hot ? 'nm ta' : 'nm'">{{ r.label }}</div>
								<div class="sub">{{ open() === r.name ? r.openSub : r.sub }}</div>
							</div>
							<!-- P4: the opened row gives its line's room to its name, beside Logs and Restart. -->
							@if (open() !== r.name) {
								<rc-k-area
									style="width: 56px"
									[series]="[{ colour: colour(r.hot ? 'a' : 'c'), values: r.cpu }]"
									[height]="24"
									[max]="top(r.cpu)"
									[bare]="true"
								/>
							}
						</div>
						<span
							role="button"
							style="display: grid; place-items: center; background: #123049; color: var(--c); font: 600 10px var(--f-mono); text-align: center; cursor: pointer; white-space: nowrap; overflow: hidden"
							[attr.tabindex]="open() === r.name ? 0 : -1"
							(click)="logs(r.name)"
							(keydown.enter)="logs(r.name)"
						>
							≡
							<br />
							Logs
						</span>
						<!-- On a server too (owner, 7 Dec 2026): through the Deploy workflow's restart. -->
						@if (canRestart()) {
							<span
								role="button"
								style="display: grid; place-items: center; background: linear-gradient(135deg, #6b4208, #8a2f3d); color: #ffd9a0; font: 600 10px var(--f-mono); text-align: center; cursor: pointer; white-space: nowrap; overflow: hidden"
								[attr.tabindex]="open() === r.name ? 0 : -1"
								(click)="restarting.set(r.name)"
								(keydown.enter)="restarting.set(r.name)"
							>
								↻
								<br />
								Restart
							</span>
						}
					</div>
				}
				<span
					class="xm tm"
					style="text-align: center"
				>
					← swipe a row for actions
				</span>
			</div>
		</div>
		@if (restarting(); as name) {
			<rc-fleet-restart
				[name]="name"
				[server]="reads.machine()"
				[host]="host()"
				(closed)="restarting.set(null)"
			/>
		}
	`,
})
export class FleetContainers {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	/** The server, by its agent's name (`mac`: this Mac, or the environment's only or first server). */
	readonly server = input('mac');
	readonly back = output();
	readonly container = output<string>();
	/** The row whose actions show, and the one whose restart is being asked. */
	protected readonly open = signal<string | null>(null);
	protected readonly restarting = signal<string | null>(null);
	protected readonly reads = injectServerReads(this.api, () => this.server());
	/** Where a restart goes on a server (restartHost); none on this Mac. */
	protected readonly host = computed(() =>
		namedHost(this.reads.server(), this.server(), this.reads.agent()?.server ?? null),
	);
	/** This Mac's containers, or a server's once its own reading is there (review R3 #3). */
	protected readonly canRestart = computed(() => this.reads.server() === null || this.host() !== null);
	private startX: number | null = null;
	private swiped = false;

	protected readonly rows = computed(() => {
		const lines = this.reads.lines.data() ?? [];
		return fleetRows(
			this.reads.docker.data(),
			lines,
			this.reads.alerts(),
			newest(lines, this.reads.docker.data()),
		).filter((r) => r.running);
	});

	/** A swipe of 40 pixels opens a row's actions (left) or closes them (right). */
	protected press(e: PointerEvent): void {
		this.startX = e.clientX;
		this.swiped = false;
	}
	protected release(e: PointerEvent, name: string): void {
		if (this.startX === null) return;
		const dx = e.clientX - this.startX;
		this.startX = null;
		if (Math.abs(dx) < 40) return;
		this.swiped = true;
		this.open.set(dx < 0 ? name : null);
	}
	/** A tap opens the container's page, unless it ended a swipe or its actions are showing. */
	protected tap(name: string): void {
		if (this.swiped) {
			this.swiped = false;
			return;
		}
		if (this.open() === name) this.open.set(null);
		else this.container.emit(name);
	}
	protected logs(name: string): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'tail'], {
			queryParams: { tab: 'follow', container: name },
		});
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(1, ...values) * 1.15;
	}
}

/**
 * Fleet's containers in the tablet split view's list (brief D3b, approved desktop carousel frame 8): a card a running
 * container, with the server it runs on, its memory and its live line; the open one ringed in its colour. A card
 * opens its container on the right.
 */
@Component({
	selector: 'rc-fleet-side',
	imports: [KitArea],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@for (r of rows(); track r.name) {
			<div
				role="link"
				tabindex="0"
				style="cursor: pointer"
				[class]="r.hot ? 'xcard hot' : 'xcard'"
				[style.box-shadow]="r.name === open() ? ring(r.hot) : null"
				[attr.aria-current]="r.name === open() ? 'page' : null"
				(click)="container.emit(r.name)"
				(keydown.enter)="container.emit(r.name)"
			>
				<span [class]="r.warn || r.hot ? 'xdot a' : 'xdot'"></span>
				<div>
					<div [class]="r.hot ? 'nm ta' : 'nm'">{{ r.label }}</div>
					<!-- The kit's own .xcard .sub, as the desktop frame draws it: the tablet shell is also the phone app's
					     box (.papp), whose small-line rule (the phone pictures' .ph .sub) must not reach this list. -->
					<div
						class="sub"
						style="font: 10.5px/1.3 var(--f-mono)"
					>
						{{ r.sub }}
					</div>
				</div>
				<rc-k-area
					style="width: 50px"
					[series]="[{ colour: colour(r.tone), values: r.cpu }]"
					[height]="22"
					[max]="top(r.cpu)"
					[bare]="true"
				/>
			</div>
		}
	`,
})
export class FleetSide {
	private readonly api = inject(ConsoleApi);
	/** The server, by its agent's name (`mac`: this Mac, or the environment's only or first server). */
	readonly server = input('mac');
	/** The container open on the right, if one is. */
	readonly open = input<string | null>(null);
	readonly container = output<string>();
	protected readonly reads = injectServerReads(this.api, () => this.server());

	protected readonly rows = computed(() => {
		const docker = this.reads.docker.data();
		const lines = this.reads.lines.data() ?? [];
		const memory = new Map((docker?.stats ?? []).map((x) => [x.name, x.memoryBytes]));
		return fleetRows(docker, lines, this.reads.alerts(), newest(lines, docker))
			.filter((r) => r.running)
			.map((r) => ({
				...r,
				// D3b's words: the server it runs on and its memory ("app-1 · 412 MB"); its line in its group's colour.
				sub: `${this.reads.machine()} · ${size(memory.get(r.name))}`,
				tone: r.hot ? 'a' : partOf(r.name) === 'data' ? 'v' : 'c',
			}));
	});

	/** The open card's ring: amber on a container running hot (as D3b's worker), else cyan. */
	protected ring(hot: boolean): string {
		return hot
			? '0 0 0 1px var(--a), 0 12px 30px -18px rgba(255, 181, 71, 0.7)'
			: '0 0 0 1px var(--c), 0 12px 30px -18px var(--c)';
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(1, ...values) * 1.15;
	}
}
