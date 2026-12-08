import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { byPart, mapLabel, serviceName } from './fleet-pages';
import { type LogLine, lineLevel, readLogLine } from './local-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type LogBin, KitLogHist } from '../kit/loghist';
import { Viewport } from '../kit/viewport';

const EVERY_MS = 3000;
const KEYS = ['k1', 'k2', 'k3', 'k4'] as const;
const TONES = ['c', 'v', 'p', 'g'] as const;
const VIEWS_KEY = 'rc-log-views';

/** One line of the merged stream: whose it is, its colour, when, its level and its words. */
export interface StreamLine extends LogLine {
	stream: string;
	label: string;
	key: (typeof KEYS)[number];
	at: number | null;
}
/** A saved view: words to find and which levels show. */
export interface LogView {
	name: string;
	find: string;
	levels: ('err' | 'warn' | 'info')[];
}
/** The three views every console starts with (D2.5's "Saved views"). */
export const STARTER_VIEWS: LogView[] = [
	{ name: 'Errors and warnings', find: '', levels: ['err', 'warn'] },
	{ name: 'Payments', find: 'payment', levels: ['err', 'warn', 'info'] },
	{ name: 'Slow requests over 1 s', find: '/· [1-9][0-9]*(\\.[0-9]+)?s$/', levels: ['err', 'warn', 'info'] },
];
const ALL: LogView['levels'] = ['err', 'warn', 'info'];

/** A line's level as the filter counts it: errors, warnings, or everything else. */
export function levelOf(l: LogLine): 'err' | 'warn' | 'info' {
	return l.level === 'err' ? 'err' : l.level === 'warn' ? 'warn' : 'info';
}

/**
 * Several streams merged into one, oldest first by their own time (Dozzle-style, D2.5); a line without
 * a time keeps its place after the line before it in its stream.
 */
export function mergeLines(streams: { name: string; lines: string[] }[]): StreamLine[] {
	const out: (StreamLine & { order: number })[] = [];
	streams.forEach((s, i) => {
		let last = 0;
		s.lines.forEach((raw, j) => {
			const l = readLogLine(raw);
			const stamp = /^(\d{4}-\d\d-\d\dT[\d:.]+Z?)\s/.exec(raw)?.[1];
			const at = stamp ? Date.parse(stamp) : null;
			if (at !== null) last = at;
			out.push({
				...l,
				stream: s.name,
				label: mapLabel(s.name).padEnd(6),
				key: KEYS[i % KEYS.length] as StreamLine['key'],
				at,
				order: (at ?? last) * 10_000 + j,
			});
		});
	});
	return out.sort((a, b) => a.order - b.order).map(({ order: _order, ...l }) => l);
}

/**
 * Whether a line matches the Find box: a request id exactly, `/a regex/`, or words anywhere. A regex
 * that does not compile matches its words instead.
 */
export function matches(l: StreamLine, find: string): boolean {
	const f = find.trim();
	if (!f) return true;
	if (l.requestId && l.requestId === f) return true;
	const re = /^\/(.+)\/$/.exec(f);
	const text = `${l.stream} ${l.source} ${l.message} ${l.requestId}`;
	if (re)
		try {
			return new RegExp(re[1] as string, 'i').test(l.message) || new RegExp(re[1] as string, 'i').test(text);
		} catch {
			return text.toLowerCase().includes(f.toLowerCase());
		}
	return text.toLowerCase().includes(f.toLowerCase());
}

/** Lines per minute over the last hour ending `now`, with how many were errors. */
export function logBins(lines: StreamLine[], now: number, minutes = 60): LogBin[] {
	const bins: LogBin[] = Array.from({ length: minutes }, () => ({ lines: 0, errors: 0 }));
	const start = now - minutes * 60_000;
	for (const l of lines) {
		if (l.at === null || l.at < start || l.at >= now) continue;
		const b = bins[Math.floor((l.at - start) / 60_000)] as LogBin;
		b.lines++;
		if (l.level === 'err') b.errors++;
	}
	return bins;
}

/** The views this viewer saved on this device, or the starters. Never fails: storage may be closed. */
export function readViews(): LogView[] {
	try {
		const raw = localStorage.getItem(VIEWS_KEY);
		const saved = raw ? (JSON.parse(raw) as unknown) : null;
		return Array.isArray(saved) && saved.length ? (saved as LogView[]) : STARTER_VIEWS;
	} catch {
		return STARTER_VIEWS;
	}
}
function writeViews(views: LogView[]): void {
	try {
		localStorage.setItem(VIEWS_KEY, JSON.stringify(views));
	} catch {
		// A closed storage keeps the view for this visit only.
	}
}

/**
 * Run › Logs › Live logs (Servers Anywhere brief D2.5; phone P6): several containers merged into one
 * stream, each in its own colour, with the level counters, Find (a request id, words or /regex/), pause
 * with the count of new lines, lines per minute with errors in red, the streams and saved views. On
 * this computer the lines come from the Mac helper; on a server, through its read-only observer login,
 * masked on the server. `?container=` opens with that container's stream; `?tab=errors` with errors and
 * warnings; `?tab=request&request=` with one request's lines.
 */
@Component({
	selector: 'rc-fleet-logs',
	imports: [KitLogHist],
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
						Logs
					</h1>
					<div class="xtags">
						@for (s of streams(); track s.name) {
							<span
								role="button"
								tabindex="0"
								style="cursor: pointer"
								[class]="s.on ? 'xtag c' : 'xtag'"
								[attr.aria-pressed]="s.on"
								(click)="toggle(s.name)"
								(keydown.enter)="toggle(s.name)"
							>
								{{ s.label }}
							</span>
						}
						<span
							class="xtag"
							role="button"
							tabindex="0"
							style="cursor: pointer"
							[style]="errorsOnly() ? errorChip : ''"
							[attr.aria-pressed]="errorsOnly()"
							(click)="toggleErrors()"
							(keydown.enter)="toggleErrors()"
						>
							errors
						</span>
					</div>
					<div
						class="xlog"
						style="max-height: 330px"
					>
						@for (l of shown(); track $index) {
							<div
								role="button"
								tabindex="0"
								[class]="row(l)"
								[style.white-space]="opened() === $index ? 'normal' : null"
								(click)="opened.set(opened() === $index ? null : $index)"
								(keydown.enter)="opened.set(opened() === $index ? null : $index)"
							>
								<b [class]="l.key">{{ l.label.trim() }}</b>
								@if (l.level === 'err' || l.level === 'warn') {
									<span [class]="lv(l).cls">{{ lv(l).word }}</span>
								}
								{{ l.message }}
								@if (opened() === $index) {
									<span class="tm">{{ l.time }}</span>
									@if (l.requestId) {
										<span
											class="tc"
											role="link"
											tabindex="0"
											(click)="$event.stopPropagation(); openRequest(l.requestId)"
											(keydown.enter)="openRequest(l.requestId)"
										>
											req {{ l.requestId.slice(0, 4) }}…
										</span>
									}
								}
							</div>
						} @empty {
							<div class="tm">{{ emptyWords() }}</div>
						}
					</div>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center; cursor: pointer"
						(click)="togglePause()"
						(keydown.enter)="togglePause()"
					>
						{{ paused() ? '▶ Resume' : '❚❚ Pause' }} · {{ waiting() }} new
					</span>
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
						Live logs
						<small>{{ where() }}</small>
					</h1>
					<span class="xsp"></span>
					@for (p of pills(); track p.level) {
						<span
							role="button"
							tabindex="0"
							style="cursor: pointer"
							[class]="'xpill ' + p.tone"
							[style.opacity]="levels().includes(p.level) ? null : 0.45"
							[attr.aria-pressed]="levels().includes(p.level)"
							(click)="toggleLevel(p.level)"
							(keydown.enter)="toggleLevel(p.level)"
						>
							{{ p.word }} {{ p.count }}
						</span>
					}
					<label class="xbtn">
						Find:
						<input
							class="tm"
							aria-label="Find a request id, words or /regex/"
							placeholder="request id, text or /regex/"
							style="background: none; border: 0; outline: none; color: var(--t); font: inherit; width: 24ch; padding: 0"
							[value]="find()"
							(input)="find.set($any($event.target).value)"
						/>
					</label>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="cursor: pointer"
						(click)="togglePause()"
						(keydown.enter)="togglePause()"
					>
						{{ paused() ? '▶ Resume · ' + waiting() + ' new' : '❚❚ Pause' }}
					</span>
				</div>
				<div
					class="xp"
					style="padding: 8px 12px"
				>
					<div class="xh">
						Lines per minute
						<small>errors in red</small>
					</div>
					<rc-k-loghist
						[bins]="bins()"
						[height]="44"
					/>
				</div>
				<div
					class="xrow"
					style="grid-template-columns: 200px minmax(0, 1fr)"
				>
					<div class="xp">
						<div class="xh">Streams</div>
						@for (s of onStreams(); track s.name) {
							<span
								class="xm"
								role="button"
								tabindex="0"
								style="cursor: pointer"
								aria-pressed="true"
								(click)="toggle(s.name)"
								(keydown.enter)="toggle(s.name)"
							>
								<span
									class="xdot"
									[style]="dot(s.tone)"
								></span>
								{{ s.label }}
							</span>
						}
						@if (offStreams().length) {
							<span class="xm tm">
								<span class="xdot m"></span>
								@for (s of offStreams(); track s.name; let last = $last) {
									<span
										role="button"
										tabindex="0"
										style="cursor: pointer"
										aria-pressed="false"
										(click)="toggle(s.name)"
										(keydown.enter)="toggle(s.name)"
									>
										{{ s.label }}
									</span>
									@if (!last) {
										·
									}
								}
							</span>
						}
						<div
							class="xh"
							style="margin-top: 6px"
						>
							Saved views
						</div>
						@for (v of views(); track v.name) {
							<span
								role="button"
								tabindex="0"
								style="cursor: pointer"
								[class]="isView(v) ? 'xm' : 'xm tm'"
								(click)="apply(v)"
								(keydown.enter)="apply(v)"
							>
								{{ v.name }}
							</span>
						}
						@if (canSave()) {
							<span
								class="xm tc"
								role="button"
								tabindex="0"
								style="cursor: pointer"
								(click)="save()"
								(keydown.enter)="save()"
							>
								+ Save this view
							</span>
						}
					</div>
					<div class="xp">
						<div
							class="xlog"
							style="max-height: 330px"
						>
							@for (l of shown(); track $index) {
								<div [class]="row(l)">
									<b [class]="l.key">{{ l.label }}</b>
									<span [class]="lv(l).cls">{{ lv(l).word.padEnd(4) }}</span>
									{{ l.time }} {{ l.message }}
									@if (l.requestId) {
										<span
											class="tm"
											role="link"
											tabindex="0"
											style="cursor: pointer"
											[attr.aria-label]="'Open the trace of request ' + l.requestId"
											(click)="openRequest(l.requestId)"
											(keydown.enter)="openRequest(l.requestId)"
										>
											req {{ l.requestId.slice(0, 4) }}…
										</span>
									}
								</div>
							} @empty {
								<div class="tm">{{ emptyWords() }}</div>
							}
						</div>
						<span class="xm tm">{{ note() }}</span>
					</div>
				</div>
			</div>
		}
	`,
})
export class FleetLogs {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** The screen's tab: follow (everything), errors (errors and warnings) or request (one request's lines). */
	readonly mode = input('follow');
	private readonly query = inject(ActivatedRoute, { optional: true })?.snapshot.queryParamMap;
	protected readonly errorChip =
		'color: var(--r); border-color: rgba(255, 79, 109, 0.4); background: rgba(255, 79, 109, 0.1)';

	protected readonly find = signal(this.query?.get('request') ?? '');
	protected readonly levels = signal<LogView['levels']>([...ALL]);
	protected readonly paused = signal(false);
	/** The lines on screen while paused; the count of lines that arrived since. */
	private readonly frozen = signal<StreamLine[] | null>(null);
	protected readonly opened = signal<number | null>(null);
	protected readonly views = signal<LogView[]>(readViews());
	/** Streams switched by the viewer; the rest follow the default (front ends and the API on). */
	private readonly picked = signal<Record<string, boolean>>({});

	/** The environment runs on a server: its lines come through its read-only observer. */
	private readonly server = computed(() => {
		const env = this.ctx.environments().find((e) => e.name === this.state.environment());
		return env?.cloudId ? env.name : null;
	});
	private readonly docker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 15_000,
		enabled: this.server() === null,
	}));
	private readonly serverState = injectQuery(() => ({
		queryKey: ['server-state', this.ctx.projectId(), this.ctx.repoId(), this.server()],
		queryFn: () =>
			this.api.serverState(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.server() as string),
		refetchInterval: 15_000,
		enabled: this.server() !== null,
	}));
	/** Every container the environment runs, in the layout's order. */
	private readonly names = computed(() => {
		if (this.server() !== null)
			return byPart(
				(this.serverState.data()?.containers.items ?? []).map((c) => ({ name: c.service, state: c.state })),
			)
				.filter((c) => c.state === 'running')
				.map((c) => c.name);
		return byPart(this.docker.data()?.containers ?? [])
			.filter((c) => c.state === 'running')
			.map((c) => c.name);
	});
	/** Each stream with whether it shows: the viewer's choice, else the address's container, else front ends and the API. */
	protected readonly streams = computed(() => {
		const names = this.names();
		const wanted = this.query?.get('container') ?? '';
		const busy = names.filter((n) => /edge|nginx|storefront|shop|admin|api|worker/.test(serviceName(n)));
		const start = names.includes(wanted) ? [wanted] : (busy.length ? busy : names).slice(0, 4);
		const picked = this.picked();
		return names.map((name) => ({ name, label: mapLabel(name), on: picked[name] ?? start.includes(name) }));
	});
	protected readonly onStreams = computed(() =>
		this.streams()
			.filter((s) => s.on)
			.map((s, i) => ({ ...s, tone: TONES[i % TONES.length] as string })),
	);
	protected readonly offStreams = computed(() => this.streams().filter((s) => !s.on));
	private readonly logs = injectQuery(() => ({
		queryKey: ['merged-logs', this.server(), this.onStreams().map((s) => s.name)],
		queryFn: async () => {
			const env = this.server();
			const on = this.onStreams();
			return Promise.all(
				on.map(async (s) => ({
					name: s.name,
					lines:
						env === null
							? (await this.api.logs(s.name, 300, '1h')).lines
							: (
									await this.api.serverLogs(
										this.ctx.projectId() ?? '',
										this.ctx.repoId() ?? '',
										env,
										s.name,
									)
								).lines,
				})),
			);
		},
		refetchInterval: EVERY_MS,
		enabled: this.onStreams().length > 0,
	}));
	/**
	 * The hour's lines for the per-minute chart and the level counters, read every 30 seconds (on a
	 * server, as many as its observer gives, at most 500 a stream).
	 */
	private readonly hour = injectQuery(() => ({
		queryKey: ['merged-logs-hour', this.server(), this.onStreams().map((s) => s.name)],
		queryFn: async () => {
			const env = this.server();
			return Promise.all(
				this.onStreams().map(async (s) => ({
					name: s.name,
					lines:
						env === null
							? (await this.api.logs(s.name, 5000, '1h')).lines
							: (
									await this.api.serverLogs(
										this.ctx.projectId() ?? '',
										this.ctx.repoId() ?? '',
										env,
										s.name,
									)
								).lines,
				})),
			);
		},
		refetchInterval: 30_000,
		enabled: this.onStreams().length > 0,
	}));
	private readonly hourLines = computed(() => mergeLines(this.hour.data() ?? []));
	private readonly merged = computed(() => mergeLines(this.logs.data() ?? []));
	/** On screen: the frozen lines while paused, else the live ones; then the levels and Find. */
	protected readonly shown = computed(() => {
		const levels = this.levels();
		const find = this.find();
		return (this.frozen() ?? this.merged())
			.filter((l) => levels.includes(levelOf(l)) && matches(l, find))
			.slice(-200);
	});
	/** Lines that arrived after the pause (the "12 new lines" catch-up). */
	protected readonly waiting = computed(() => {
		const f = this.frozen();
		return f ? Math.max(0, this.merged().length - f.length) : 0;
	});
	protected readonly bins = computed(() => logBins(this.hourLines(), Date.now()));
	protected readonly pills = computed(() => {
		const all = this.hourLines();
		const n = (level: 'err' | 'warn' | 'info') =>
			all.filter((l) => levelOf(l) === level).length.toLocaleString('en-IN');
		return [
			{ level: 'err' as const, word: 'ERR', tone: 'tr', count: n('err') },
			{ level: 'warn' as const, word: 'WARN', tone: 'ta', count: n('warn') },
			{ level: 'info' as const, word: 'INFO', tone: 'tm', count: n('info') },
		];
	});
	protected readonly errorsOnly = computed(() => !this.levels().includes('info'));
	protected readonly where = computed(() =>
		this.server() === null ? 'this Mac' : `${this.server()} · through its read-only observer`,
	);
	protected readonly note = computed(() =>
		this.server() === null
			? 'Payment links and request queries are masked before a line leaves the Mac helper; click a request id to open its trace.'
			: 'Lines are masked on the server by its read-only observer; click a request id to see only its lines.',
	);
	protected readonly emptyWords = computed(() =>
		this.onStreams().length ? 'No line matches.' : 'Choose a stream to follow.',
	);
	protected readonly canSave = computed(
		() => (!!this.find().trim() || this.levels().length < 3) && !this.views().some((v) => this.isView(v)),
	);

	constructor() {
		// The address's tab picks the levels: errors shows errors and warnings.
		effect(() => {
			if (this.mode() === 'errors') untracked(() => this.levels.set(['err', 'warn']));
		});
	}

	protected toggle(name: string): void {
		const s = this.streams().find((x) => x.name === name);
		this.picked.update((p) => ({ ...p, [name]: !s?.on }));
	}
	protected toggleLevel(level: 'err' | 'warn' | 'info'): void {
		this.levels.update((ls) => (ls.includes(level) ? ls.filter((l) => l !== level) : [...ls, level]));
	}
	protected toggleErrors(): void {
		this.levels.set(this.errorsOnly() ? [...ALL] : ['err', 'warn']);
	}
	protected togglePause(): void {
		this.paused.update((p) => !p);
		this.frozen.set(this.paused() ? this.merged() : null);
	}
	/** A request id shows only that request's lines (clicked again, everything). */
	protected only(id: string): void {
		this.find.set(this.find() === id ? '' : id);
	}
	/**
	 * A request id opens its trace (D2.5) where this computer keeps traces; a server's, or one no trace carries (tracing
	 * off, or older than a day), shows only that request's lines instead.
	 */
	protected async openRequest(id: string): Promise<void> {
		const trace = this.server() === null ? await this.api.traceOfRequest(id).catch(() => null) : null;
		if (!trace?.id) return this.only(id);
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'traces'], {
			queryParams: { tab: 'waterfall', trace: trace.id },
		});
	}
	protected isView(v: LogView): boolean {
		return (
			v.find === this.find() &&
			v.levels.length === this.levels().length &&
			v.levels.every((l) => this.levels().includes(l))
		);
	}
	protected apply(v: LogView): void {
		this.find.set(v.find);
		this.levels.set([...v.levels]);
	}
	/** Saves Find and the levels as a view on this device, named by its words or its levels ("Errors"). */
	protected save(): void {
		const find = this.find().trim();
		const words = this.levels().map((l) => ({ err: 'errors', warn: 'warnings', info: 'info' })[l]);
		const levels = words.join(' and ');
		const name = find || levels.charAt(0).toUpperCase() + levels.slice(1);
		const views = [...this.views(), { name, find, levels: [...this.levels()] }];
		this.views.set(views);
		writeViews(views);
	}
	protected row(l: StreamLine): string {
		return lineLevel(l.level).row;
	}
	protected lv(l: StreamLine): { cls: string; word: string } {
		return lineLevel(l.level);
	}
	protected dot(tone: string): string {
		return `background: var(--${tone}); box-shadow: 0 0 8px var(--${tone})`;
	}
}
