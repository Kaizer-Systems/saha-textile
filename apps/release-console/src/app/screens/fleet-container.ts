import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { type FleetEvent, alertBeats, fleetEvents, thin } from './fleet-figures';
import { clockSeconds, megabytes, perSecond, serviceName, share, size, upFor, valuesOf } from './fleet-pages';
import { FleetRestart } from './fleet-restart';
import { WITH_AGENT, dockerOfServer, injectServerSource } from './fleet-source';
import { lineLevel, readLogLine } from './local-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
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
 * Fleet › a container (Servers Anywhere brief D2.4; phone P5) on this computer: four big live figures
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
						‹ Containers
					</span>
					<div style="display: flex; justify-content: space-between; align-items: end">
						<h1
							style="margin: 0"
							[class]="hot() ? 'xlt ta' : 'xlt'"
						>
							{{ short() }}
						</h1>
						<span [class]="'xpill ' + pillTone()">{{ memPct() }}%</span>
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
							[limit]="{ at: 100, label: 'limit' }"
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
					@if (!onServer()) {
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
							<span [class]="'d ' + (hot() ? 'ta' : 'tm')">of {{ limitMb() }} limit</span>
						</div>
						<rc-k-area
							[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: memLine() }]"
							[height]="70"
							[max]="100"
							[limit]="{ at: 100, label: 'limit' }"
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
												[class]="'xm ' + (p.cpu >= 80 ? 'ta' : 'tc')"
											>
												{{ p.cpu }}%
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
	/** Back to this Mac (the phone: to its Containers list). */
	readonly back = output();
	protected readonly restarting = signal(false);

	/** The environment runs on a server: its container through its observer; facts and lines come with its agent. */
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	private readonly local = computed(() => this.onServer() === null);
	private readonly remote = this.source.read;
	private readonly localDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	private readonly docker = {
		data: computed(() => (this.local() ? this.localDocker.data() : dockerOfServer(this.remote.data()))),
	};
	private readonly view = injectQuery(() => ({
		queryKey: ['local-container', this.name()],
		queryFn: () => this.api.container(this.name()),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	private readonly history = injectQuery(() => ({
		queryKey: ['local-history', `container:${this.name()}`, NAMES.join(), 60],
		queryFn: () => this.api.history(`container:${this.name()}`, NAMES, 60),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	private readonly alerts = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
		enabled: this.local(),
	}));
	/** The service a server's container runs (its observer reads logs by service). */
	private readonly service = computed(
		() => this.remote.data()?.containers.items.find((c) => c.name === this.name())?.service ?? '',
	);
	private readonly logs = injectQuery(() => ({
		queryKey: ['logs', this.onServer(), this.name(), 60],
		queryFn: async () => (this.local() ? this.api.logs(this.name(), 60, '1h') : this.source.logs(this.service())),
		refetchInterval: EVERY_MS,
		enabled: !this.vp.phone() && (this.local() || !!this.service()),
	}));
	/** Back to the machine it runs on: this Mac, or the environment's server. */
	protected readonly machine = this.source.machine;
	protected readonly agentNote = computed(() => (this.local() ? '' : WITH_AGENT));

	protected readonly short = computed(() => serviceName(this.name()));
	private readonly row = computed(() => this.docker.data()?.containers.find((c) => c.name === this.name()));
	private readonly stat = computed(() => this.docker.data()?.stats.find((s) => s.name === this.name()));
	private readonly limitBytes = computed(
		() => this.view.data()?.facts.memoryLimit ?? this.stat()?.memoryLimitBytes ?? null,
	);
	protected readonly memPct = computed(() => share(this.stat()?.memoryBytes, this.limitBytes()));
	protected readonly hot = computed(() => this.memPct() >= 85);
	protected readonly memMb = computed(() => megabytes(this.stat()?.memoryBytes));
	protected readonly limitMb = computed(() => megabytes(this.limitBytes()));
	protected readonly restarts = computed(() => this.view.data()?.facts.restarts ?? this.row()?.restarts ?? 0);
	protected readonly pillTone = computed(() =>
		this.hot() ? 'ta' : (this.view.data()?.facts.health ?? this.row()?.health) === 'unhealthy' ? 'tr' : 'tg',
	);
	/** D2.4's pills: its state and memory, restarts, and a last stop by the memory limit. */
	protected readonly pills = computed(() => {
		const out = [
			{
				t: `${(this.row()?.state ?? 'unknown').toUpperCase()} · MEMORY ${this.memPct()}%`,
				tone: this.pillTone(),
			},
		];
		const n = this.restarts();
		if (n) out.push({ t: `${n} RESTART${n === 1 ? '' : 'S'}`, tone: 'ta' });
		if (this.view.data()?.facts.oomKilled) out.push({ t: 'LAST STOP: OUT OF MEMORY', tone: 'tr' });
		return out;
	});
	/** The cores the figure is a share of: the container's own cap, else every core Docker has. */
	protected readonly cores = computed(() => this.view.data()?.facts.cpuLimit ?? this.docker.data()?.cpus ?? 1);
	protected readonly cpuNow = computed(() => Math.round((this.stat()?.cpuPercent ?? 0) / Math.max(1, this.cores())));
	protected readonly cpuWords = computed(() =>
		this.view.data()?.facts.cpuLimit ? `capped at ${this.cores()} cores` : 'no cap',
	);
	private readonly lines = computed(() => this.history.data() ?? []);
	private line(name: string): number[] {
		return thin(valuesOf(this.lines(), `container:${this.name()}`, name), 60);
	}
	protected readonly memLine = computed(() => {
		const limit = this.limitBytes();
		return limit ? this.line('mem').map((v) => (v / limit) * 100) : [];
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

	/** The five busiest processes inside, as D2.4's table lists them. */
	protected readonly processes = computed(() =>
		[...(this.view.data()?.processes ?? [])]
			.sort((a, b) => b.cpu - a.cpu)
			.slice(0, 5)
			.map((p) => ({
				pid: p.pid,
				what: short(p.args || p.command, 30),
				cpu: Math.round(p.cpu),
				mem: size(p.rssKb * 1024),
			})),
	);
	private readonly readings = computed(() =>
		(this.lines().find((l) => l.name === 'cpu')?.points ?? []).map((p) => p[0]),
	);
	private beats(slices: number, minutes: number): Beat[] {
		const r = this.readings();
		return alertBeats(
			[...(this.alerts.data()?.firing ?? []), ...(this.alerts.data()?.recent ?? [])],
			r,
			r.at(-1) ?? 0,
			(a) => a.subject === this.name(),
			slices,
			minutes * 60_000,
		);
	}
	protected readonly beats60 = computed(() => this.beats(60, 60));
	protected readonly beats30 = computed(() => this.beats(30, 30));
	/** Its life: when it started, a stop by the memory limit or otherwise, and its alerts. */
	protected readonly life = computed<FleetEvent[]>(() => {
		const f = this.view.data()?.facts;
		const mine = [...(this.alerts.data()?.firing ?? []), ...(this.alerts.data()?.recent ?? [])].filter(
			(a) => a.subject === this.name(),
		);
		const out = fleetEvents(mine, [], 4);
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
		const f = this.view.data()?.facts;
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
		const names = this.view.data()?.facts.envNames ?? [];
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
		return new Date(iso).toTimeString().slice(0, 5);
	}
	protected colour(tone: string): string {
		// Only the kit's own tone letters reach here.
		return KIT_COLOURS[tone] as string;
	}
	protected top(values: number[]): number {
		return Math.max(0.05, ...values) * 1.15;
	}
}
