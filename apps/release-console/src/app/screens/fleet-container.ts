import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';

import { indiaClock } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { type ListedProcess, processesOfAgent } from './agent-figures';
import { type FleetEvent, alertBeats, fleetEvents, thin } from './fleet-figures';
import { clockSeconds, megabytes, ownLimit, perSecond, serviceName, share, size, upFor, valuesOf } from './fleet-pages';
import { FleetRestart, checkWord } from './fleet-restart';
import { WITH_AGENT, alertsHere, injectServerSource } from './fleet-source';
import { lineLevel, readLogLine } from './local-screens';
import { namedHost } from './server-restart';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ThisDevice } from '../devices/this-device';
import { KitArea } from '../kit/area';
import { type Beat, KitBeats } from '../kit/beats';
import { KIT_COLOURS } from '../kit/ring';
import { Viewport } from '../kit/viewport';

const EVERY_MS = 5000;

/** Words cut to one line of a D2 table cell, ending with "…" when cut. */
export function short(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
/** D2.4's mounts line: where each is mounted (read only marked), two of them, then how many more. */
export function mounts(list: string[]): string {
	if (!list.length) return 'none';
	const where = list.map((m) => m.replace(/^\S+ /, ''));
	return [...where.slice(0, 2), ...(where.length > 2 ? [`+${where.length - 2}`] : [])].join(' · ');
}
const NAMES = ['cpu', 'mem', 'net_rx_rate', 'net_tx_rate', 'block_read_rate', 'block_write_rate'];

/**
 * Fleet › a container (Servers Anywhere brief D2.4; phone P5; tablet D3b's detail) on this computer: four big live figures
 * with the memory limit drawn in red, the processes inside, health checks and its life, facts with
 * setting names only (values never leave the Mac helper), and its log's tail. Restart asks for the
 * console PIN, the device check until passkeys (D4).
 */
@Component({
	selector: 'rc-fleet-container',
	imports: [KitArea, KitBeats, FleetRestart],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.tablet()) {
			<!-- The tablet split view's detail (D3b): the title row, memory and CPU side by side, the live log, at the
			     frame's spacing (the phone body around it has 6 px above and 18 px at the sides). -->
			<div style="display: grid; gap: 10px; align-content: start; min-width: 0; margin: 6px -4px 0">
				<div class="xtop">
					<h1
						style="margin: 0"
						[class]="hot() ? 'xtitle ta' : 'xtitle'"
					>
						{{ short() }}
					</h1>
					<span [class]="'xpill ' + pillTone()">MEMORY {{ memPill() }}</span>
					<span class="xsp"></span>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						(click)="openLogs()"
						(keydown.enter)="openLogs()"
					>
						Logs
					</span>
					<!-- On a server too (owner, 7 Dec 2026), once its own reading is there: through the Deploy workflow. -->
					@if (canRestart()) {
						<span
							class="xbtn w"
							role="button"
							tabindex="0"
							(click)="restarting.set(true)"
							(keydown.enter)="restarting.set(true)"
						>
							↻ Restart · {{ checkWord() }}
						</span>
					}
				</div>
				<div class="xrow c11">
					<div [class]="hot() ? 'xp hot' : 'xp'">
						<div class="xh">Memory</div>
						<rc-k-area
							[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: memLine() }]"
							[height]="110"
							[max]="100"
							[limit]="{ at: 100, label: capLabel() }"
						/>
					</div>
					<div class="xp">
						<div class="xh">CPU</div>
						<rc-k-area
							[series]="[{ colour: colour('c'), values: cpuLine() }]"
							[height]="110"
							[max]="100"
						/>
					</div>
				</div>
				<div class="xp">
					<div class="xh">Logs · live</div>
					<div
						class="xlog"
						style="max-height: 120px"
					>
						@for (l of logLines(); track $index) {
							<div [class]="l.row">
								<span [class]="l.cls">{{ l.word }}</span>
								{{ l.text }}
							</div>
						} @empty {
							<div>
								<span class="lv-i">INFO</span>
								nothing logged in the last hour
							</div>
						}
					</div>
				</div>
			</div>
		} @else if (vp.phone()) {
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
						‹ Containers
					</span>
					<div style="display: flex; justify-content: space-between; align-items: end">
						<h1
							style="margin: 0"
							[class]="hot() ? 'xlt ta' : 'xlt'"
						>
							{{ short() }}
						</h1>
						<span [class]="'xpill ' + pillTone()">{{ memPill() }}</span>
					</div>
					<div [class]="hot() ? 'xp hot' : 'xp'">
						<div class="xk">
							<span class="l">Memory MB</span>
							<span [class]="'n ' + (hot() ? 'ta' : 'tc')">{{ memMb() }}</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: memLine() }]"
							[height]="70"
							[max]="100"
							[limit]="{ at: 100, label: capLabel() }"
						/>
					</div>
					<div
						class="xrow c11"
						style="gap: 8px"
					>
						<div class="xp">
							<div class="xk">
								<span class="l">CPU</span>
								<span
									class="n tc"
									style="font-size: 20px"
								>
									{{ cpuNow() }}
								</span>
							</div>
						</div>
						<div class="xp">
							<div class="xk">
								<span class="l">Restarts</span>
								<span
									style="font-size: 20px"
									[class]="'n ' + (restarts() ? 'ta' : 'tc')"
								>
									{{ restarts() }}
								</span>
							</div>
						</div>
					</div>
					<div class="xp">
						<div class="xh">Health · 30 checks</div>
						<rc-k-beats
							[beats]="beats30()"
							[seed]="105"
						/>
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
						style="margin: 0"
						[class]="hot() ? 'xtitle ta' : 'xtitle'"
					>
						{{ short() }}
						<small
							role="link"
							tabindex="0"
							style="cursor: pointer"
							(click)="back.emit()"
							(keydown.enter)="back.emit()"
						>
							‹ {{ machine() }}
						</small>
					</h1>
					@for (p of pills(); track p.t) {
						<span [class]="'xpill ' + p.tone">{{ p.t }}</span>
					}
					<span class="xsp"></span>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						(click)="openLogs()"
						(keydown.enter)="openLogs()"
					>
						Logs
					</span>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						(click)="openTraces()"
						(keydown.enter)="openTraces()"
					>
						Traces
					</span>
					@if (canRestart()) {
						<span
							class="xbtn w"
							role="button"
							tabindex="0"
							(click)="restarting.set(true)"
							(keydown.enter)="restarting.set(true)"
						>
							↻ Restart · device check
						</span>
					}
				</div>
				<div class="xrow c4">
					<div [class]="hot() ? 'xp hot' : 'xp'">
						<div class="xh">
							Memory
							<small>MB</small>
						</div>
						<div class="xk">
							<span [class]="'n ' + (hot() ? 'ta' : 'tc')">{{ memMb() }}</span>
							<span [class]="'d ' + (hot() ? 'ta' : 'tm')">{{ capWords() }}</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: memLine() }]"
							[height]="70"
							[max]="100"
							[limit]="{ at: 100, label: capLabel() }"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							CPU
							<small>% of {{ cores() }} cores</small>
						</div>
						<div class="xk">
							<span class="n tc">{{ cpuNow() }}</span>
							<span class="d tm">{{ cpuWords() }}</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour('c'), values: cpuLine() }]"
							[height]="70"
							[max]="100"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Network
							<small>MB/s</small>
						</div>
						<div class="xk">
							<span class="n tp">{{ netIn() }}</span>
							<span class="d tm">out {{ netOut() }}</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour('p'), values: netLine() }]"
							[height]="70"
							[max]="top(netLine())"
						/>
					</div>
					<div class="xp">
						<div class="xh">
							Disk
							<small>write MB/s</small>
						</div>
						<div class="xk">
							<span class="n tv">{{ diskWrite() }}</span>
							<span class="d tm">read {{ diskRead() }}</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour('v'), values: diskLine() }]"
							[height]="70"
							[max]="top(diskLine())"
						/>
					</div>
				</div>
				<div class="xrow c3">
					<div class="xp">
						<div class="xh">
							Inside the container
							<small>top processes</small>
						</div>
						@if (processes().length) {
							<table class="xtbl">
								<tbody>
									@for (p of processes(); track p.pid) {
										<tr>
											<td class="xm">{{ p.what }}</td>
											<td
												style="white-space: nowrap"
												[class]="'xm ' + (p.hot ? 'ta' : 'tc')"
											>
												{{ p.cpu }}
											</td>
											<td
												class="xm"
												style="white-space: nowrap"
											>
												{{ p.mem }}
											</td>
										</tr>
									}
								</tbody>
							</table>
						} @else {
							<div class="xm tm">{{ agentNote() || 'No processes: it is not running.' }}</div>
						}
						<div class="xh">
							Health and life
							<small>last 60 checks</small>
						</div>
						<rc-k-beats
							[beats]="beats60()"
							[seed]="105"
						/>
						@for (e of life(); track $index) {
							<div class="xev">
								<time>{{ clock(e.at) }}</time>
								<span [class]="e.tone === 'a' || e.tone === 'r' ? 'xdot ' + e.tone : 'xdot'"></span>
								<span>{{ e.text }}</span>
							</div>
						}
					</div>
					<div class="xp">
						<div class="xh">Facts</div>
						<dl class="xkv">
							@for (f of facts(); track f[0]) {
								<dt>{{ f[0] }}</dt>
								<dd>{{ f[1] }}</dd>
							}
						</dl>
						@if (settings().shown.length) {
							<div class="xtags">
								@for (n of settings().shown; track n) {
									<span class="xtag c">{{ n }}</span>
								}
								@if (settings().more) {
									<span class="xtag">+{{ settings().more }}</span>
								}
							</div>
						}
					</div>
					<div class="xp">
						<div class="xh">
							Logs
							<small>live · errors and warnings</small>
						</div>
						<div
							class="xlog"
							style="max-height: 230px"
						>
							@for (l of logLines(); track $index) {
								<div [class]="l.row">
									<span [class]="l.cls">{{ l.word }}</span>
									{{ l.text }}
								</div>
							} @empty {
								<div>
									<span class="lv-i">INFO</span>
									nothing logged in the last hour
								</div>
							}
						</div>
					</div>
				</div>
			</div>
		}
		@if (restarting()) {
			<rc-fleet-restart
				[name]="name()"
				[server]="machine()"
				[host]="host()"
				(closed)="restarting.set(false)"
			/>
		}
	`,
})
export class FleetContainer {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	readonly name = input.required<string>();
	/** The server it runs on, by its agent's name (`mac`: this Mac, or the environment's only or first server). */
	readonly server = input('mac');
	/** Back to this Mac (the phone: to its Containers list). */
	readonly back = output();
	protected readonly restarting = signal(false);
	private readonly device = inject(ThisDevice);
	/** The tablet's Restart names this device's own check (D3b "↻ Restart · Face ID"). */
	protected readonly checkWord = computed(() => checkWord(this.device));

	/** The environment runs on a server: its container from its agent (else through its observer). */
	private readonly source = injectServerSource(() => this.server());
	protected readonly onServer = this.source.server;
	private readonly local = computed(() => this.onServer() === null);
	/** Where a restart goes on a server: the server the address names, once its own reading is there (review R3 #3). */
	protected readonly host = computed(() =>
		namedHost(this.onServer(), this.server(), this.source.agent()?.server ?? null),
	);
	/** This Mac's containers, or a server's once its host is known: never another server's, never a guessed name. */
	protected readonly canRestart = computed(() => this.onServer() === null || this.host() !== null);
	private readonly remote = this.source.read;
	/** This container in the server's agent's latest frame, with the machine's memory beside it. */
	private readonly box = computed(() => {
		const a = this.source.agent();
		const c = a?.containers.find((x) => x.name === this.name());
		return a && c ? { ...c, hostMemory: a.host.memTotal } : null;
	});
	private readonly localDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	private readonly docker = {
		data: computed(() => (this.local() ? this.localDocker.data() : this.source.docker())),
	};
	private readonly view = injectQuery(() => ({
		queryKey: ['local-container', this.name()],
		queryFn: () => this.api.container(this.name()),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	/** Its facts and processes, read on this Mac only: a reading kept from before a switch to a server is not shown. */
	private readonly viewData = computed(() => (this.local() ? this.view.data() : undefined));
	/** Its lines: this Mac's history, or the server's agent's (both name them `container:<name>`). */
	private readonly history = injectQuery(() => ({
		queryKey: [
			'fleet-history-container',
			this.onServer(),
			this.source.agent()?.server,
			this.name(),
			NAMES.join(),
			60,
		],
		queryFn: () =>
			this.local()
				? this.api.history(`container:${this.name()}`, NAMES, 60)
				: this.source.history(NAMES, 60, this.name()),
		refetchInterval: EVERY_MS,
		enabled: this.local() || this.source.agent() !== null,
	}));
	private readonly alertsRead = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	/** This environment's alerts about this container (on its server, once its agent sends). */
	private readonly alerts = computed(() =>
		alertsHere(this.alertsRead.data(), this.onServer(), this.source.agent()?.server ?? null).filter(
			(a) => a.subject === this.name(),
		),
	);
	/** The service a server's container runs (its observer reads logs by service). */
	private readonly service = computed(
		() => this.remote.data()?.containers.items.find((c) => c.name === this.name())?.service ?? '',
	);
	private readonly logs = injectQuery(() => ({
		queryKey: ['logs', this.onServer(), this.name(), 60],
		queryFn: async () => (this.local() ? this.api.logs(this.name(), 60, '1h') : this.source.logs(this.service())),
		refetchInterval: EVERY_MS,
		enabled: (!this.vp.phone() || this.vp.tablet()) && (this.local() || !!this.service()),
	}));
	/** Back to the machine it runs on: this Mac, or the environment's server. */
	protected readonly machine = this.source.machine;
	/**
	 * Why a server's container lists no processes: no agent is linked, or its agent sends none for it while it runs (an
	 * agent from before processes were read, owner msg 53 decision 7). A stopped container says it is not running.
	 */
	protected readonly agentNote = computed(() => {
		if (this.local()) return '';
		if (!this.source.agent()) return WITH_AGENT;
		return this.row()?.state === 'running' ? `Processes: ${WITH_AGENT}.` : '';
	});

	protected readonly short = computed(() => serviceName(this.name()));
	private readonly row = computed(() => this.docker.data()?.containers.find((c) => c.name === this.name()));
	private readonly stat = computed(() => this.docker.data()?.stats.find((s) => s.name === this.name()));
	/**
	 * Its own memory limit: on this Mac the one Docker's inspect reads (none is null), else its figures' limit unless it
	 * is the whole machine's memory, which Docker gives a container with no limit.
	 */
	private readonly limitBytes = computed(() => {
		const facts = this.viewData()?.facts;
		return facts ? facts.memoryLimit : ownLimit(this.stat()?.memoryLimitBytes, this.docker.data()?.memoryTotal);
	});
	/**
	 * What its memory is a share of: its own limit, else the whole machine's memory (a container with no limit can
	 * use all of it), else nothing known.
	 */
	private readonly capBytes = computed(() => this.limitBytes() ?? this.docker.data()?.memoryTotal ?? null);
	protected readonly memPct = computed(() => share(this.stat()?.memoryBytes, this.capBytes()));
	protected readonly memPill = computed(() => (this.capBytes() ? `${this.memPct()}%` : '—'));
	/** The red line: its own limit, or the machine's memory when it has none. */
	protected readonly capLabel = computed(() => (this.limitBytes() ? 'limit' : 'machine'));
	protected readonly capWords = computed(() => {
		if (this.limitBytes()) return `of ${this.limitMb()} limit`;
		const cap = this.capBytes();
		return cap ? `of ${megabytes(cap)} on ${this.machine()} · no limit` : 'no limit';
	});
	protected readonly hot = computed(() => this.memPct() >= 85);
	protected readonly memMb = computed(() => megabytes(this.stat()?.memoryBytes));
	protected readonly limitMb = computed(() => megabytes(this.limitBytes()));
	protected readonly restarts = computed(() => this.viewData()?.facts.restarts ?? this.row()?.restarts ?? 0);
	protected readonly pillTone = computed(() =>
		this.hot() ? 'ta' : (this.viewData()?.facts.health ?? this.row()?.health) === 'unhealthy' ? 'tr' : 'tg',
	);
	/** D2.4's pills: its state and memory, restarts, and a last stop by the memory limit. */
	protected readonly pills = computed(() => {
		const out = [
			{
				t: `${(this.row()?.state ?? 'unknown').toUpperCase()} · MEMORY ${this.memPill()}`,
				tone: this.pillTone(),
			},
		];
		const n = this.restarts();
		if (n) out.push({ t: `${n} RESTART${n === 1 ? '' : 'S'}`, tone: 'ta' });
		if (this.viewData()?.facts.oomKilled) out.push({ t: 'LAST STOP: OUT OF MEMORY', tone: 'tr' });
		return out;
	});
	/** The cores the figure is a share of: the container's own cap, else every core Docker has. */
	protected readonly cores = computed(() => this.viewData()?.facts.cpuLimit ?? this.docker.data()?.cpus ?? 1);
	protected readonly cpuNow = computed(() => Math.round((this.stat()?.cpuPercent ?? 0) / Math.max(1, this.cores())));
	protected readonly cpuWords = computed(() =>
		this.viewData()?.facts.cpuLimit ? `capped at ${this.cores()} cores` : 'no cap',
	);
	private readonly lines = computed(() => this.history.data() ?? []);
	private line(name: string): number[] {
		return thin(valuesOf(this.lines(), `container:${this.name()}`, name), 60);
	}
	protected readonly memLine = computed(() => {
		const cap = this.capBytes();
		return cap ? this.line('mem').map((v) => (v / cap) * 100) : [];
	});
	protected readonly cpuLine = computed(() => this.line('cpu').map((v) => v / Math.max(1, this.cores())));
	protected readonly netLine = computed(() => this.line('net_rx_rate').map((v) => v / 1024 ** 2));
	protected readonly diskLine = computed(() => this.line('block_write_rate').map((v) => v / 1024 ** 2));
	private last(name: string): number | null {
		return valuesOf(this.lines(), `container:${this.name()}`, name).at(-1) ?? null;
	}
	protected readonly netIn = computed(() => perSecond(this.last('net_rx_rate')));
	protected readonly netOut = computed(() => perSecond(this.last('net_tx_rate')));
	protected readonly diskWrite = computed(() => perSecond(this.last('block_write_rate')));
	protected readonly diskRead = computed(() => perSecond(this.last('block_read_rate')));

	/** Its processes: this Mac's helper lists them, a server's agent sends them in its frame (msg 53, decision 7). */
	private readonly listed = computed<ListedProcess[]>(() =>
		this.local()
			? (this.viewData()?.processes ?? [])
			: processesOfAgent(this.source.agent()?.containers.find((c) => c.name === this.name())?.processes),
	);
	/** The five busiest processes inside, as D2.4's table lists them. */
	protected readonly processes = computed(() =>
		[...this.listed()]
			.sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1))
			.slice(0, 5)
			.map((p) => ({
				pid: p.pid,
				what: short(p.args || p.command, 30),
				// A figure not read yet reads —, never 0.
				cpu: p.cpu === null ? '—' : `${Math.round(p.cpu)}%`,
				hot: (p.cpu ?? 0) >= 80,
				mem: p.rssKb === null ? '—' : size(p.rssKb * 1024),
			})),
	);
	private readonly readings = computed(() =>
		(this.lines().find((l) => l.name === 'cpu')?.points ?? []).map((p) => p[0]),
	);
	private beats(slices: number, minutes: number): Beat[] {
		const r = this.readings();
		return alertBeats(this.alerts(), r, r.at(-1) ?? 0, undefined, slices, minutes * 60_000);
	}
	protected readonly beats60 = computed(() => this.beats(60, 60));
	protected readonly beats30 = computed(() => this.beats(30, 30));
	/** Its life: when it started, a stop by the memory limit or otherwise, and its alerts. */
	protected readonly life = computed<FleetEvent[]>(() => {
		const b = this.box();
		const f =
			this.viewData()?.facts ??
			(b ? { started: b.startedAt, finished: null, oomKilled: b.oomKilled, restarts: b.restarts } : undefined);
		const out = fleetEvents(this.alerts(), [], 4);
		if (f?.finished)
			out.push({
				at: f.finished,
				tone: f.oomKilled ? 'r' : 'a',
				text: f.oomKilled ? 'killed · out of memory' : 'stopped',
			});
		if (f?.started)
			out.push({
				at: f.started,
				tone: 'g',
				text: f.restarts ? `started again · restart ${f.restarts}` : 'started',
			});
		return out.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 4);
	});
	/** D2.4's facts, with setting names only: values are never shown. */
	protected readonly facts = computed<[string, string][]>(() => {
		const f = this.viewData()?.facts;
		const b = this.box();
		// On a server its agent sends the image, digest, release, start and memory limit (not mounts, ports or settings).
		if (!f && b) {
			const id = b.digest.replace(/^sha256:/, '');
			const own = ownLimit(b.memLimit, b.hostMemory);
			return [
				['image', b.image],
				['digest', id ? `sha256:${id.slice(0, 8)}…${id.slice(-2)}` : '—'],
				...(b.release ? [['release', b.release] as [string, string]] : []),
				['started', b.startedAt ? `${clockSeconds(b.startedAt)} (${upFor(b.startedAt, Date.now())})` : '—'],
				['limits', own ? `${megabytes(own)} MB memory` : 'no memory cap'],
			];
		}
		if (!f) return [];
		const published = f.ports.filter((p) => !p.endsWith('not published'));
		const id = f.imageId.replace(/^sha256:/, '');
		return [
			['image', f.image],
			['digest', id ? `sha256:${id.slice(0, 8)}…${id.slice(-2)}` : '—'],
			['started', f.started ? `${clockSeconds(f.started)} (${upFor(f.started, Date.now())})` : '—'],
			[
				'limits',
				`${f.cpuLimit ? `${f.cpuLimit} CPUs` : 'every CPU'} · ${f.memoryLimit ? `${megabytes(f.memoryLimit)} MB` : 'no memory cap'}`,
			],
			[
				'network',
				`${f.networks.map((n) => n.split(' ')[0]).join(', ') || 'none'} · ${published.length ? published.join(', ') : 'no ports open'}`,
			],
			['mounts', mounts(f.mounts)],
			['settings', `${f.envNames.length} names · values never shown`],
		];
	});
	protected readonly settings = computed(() => {
		const names = this.viewData()?.facts.envNames ?? [];
		return { shown: names.slice(0, 3), more: Math.max(0, names.length - 3) };
	});
	/** The log's last lines, newest last, with their level as D2.5 writes it. */
	protected readonly logLines = computed(() =>
		(this.logs.data()?.lines ?? []).slice(-12).map((raw) => {
			const l = readLogLine(raw);
			const lv = lineLevel(l.level);
			return { row: lv.row, cls: lv.cls, word: lv.word.padEnd(4), text: `${l.time} ${l.message}`.trim() };
		}),
	);

	protected openLogs(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'tail'], {
			queryParams: { tab: 'follow', container: this.name() },
		});
	}
	protected openTraces(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'traces']);
	}
	protected clock(iso: string): string {
		return indiaClock(iso);
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(0.05, ...values) * 1.15;
	}
}
