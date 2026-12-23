import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions } from '../kit/page-action';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { Loading } from '../shared/loading';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { Job, JobLine, TraceSpan, TracesList } from '@saha-textile/release-console-contracts';

/** The service map's columns, left to right: who calls whom. */
const LAYER: Record<string, number> = { shop: 0, API: 1, worker: 1, MongoDB: 2, Redis: 2, search: 2 };
/** A node on the map: 120 by 34, as the boxes of the approved Live map (D2.2). */
const NODE_W = 120;
const NODE_H = 34;
/** A log line's colour in the kit's live log: failures red, the helper's own notes muted, done green. */
const LINE_CLASS: Record<string, string> = { err: 'lv-e', dim: 'lv-i', ok: 'k4' };

type Switch = 'tracing-on' | 'tracing-off';
/** The PIN question for a tracing switch: what it does, its title, and the PIN boxes' name. */
interface Ask {
	action: Switch;
	title: string;
	pinLabel: string;
}
const ASK: Record<'on' | 'again' | 'off', Ask> = {
	on: { action: 'tracing-on', title: 'Turn tracing on', pinLabel: 'Console PIN to turn tracing on' },
	again: { action: 'tracing-on', title: 'Start it again', pinLabel: 'Console PIN to start the trace store again' },
	off: { action: 'tracing-off', title: 'Turn tracing off', pinLabel: 'Console PIN to turn tracing off' },
};

/**
 * Watch › Traces (Release Path brief Part 6, Q7 approved 23 Nov): Slowest, Errors, Waterfall with
 * Diagnose, and Service map, from the local VictoriaTraces. Spans never hold a value: addresses use
 * {{token}} placeholders and database calls show their shape with "?". Servers wait for the owner's
 * yes on DEC-TRACING-SERVERS. Drawn in the approved kit (Watch › Performance › Traces frames): the
 * switch as a banner and a card of steps, the lists as kit tables, each span as a kit meter on the
 * request's time line, the map as the approved Live map's boxes and flowing lines.
 */
@Component({
	selector: 'rc-traces-screen',
	imports: [Loading, PinBoxes, KitBlocks, KitPanel, KitDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<!-- The tracing switch on this Mac (brief 8UmNaHHAuiGLez47McHkj8, approved 23 Nov): Live deploy's Output panel. -->
		@if (!onServer() && job(); as j) {
			<rc-k-panel
				icon="tabler/terminal-2"
				[title]="'Output · ' + j.label"
			>
				<span
					k-ch
					role="button"
					tabindex="0"
					[class]="raw() ? 'chipg m' : 'chipg c'"
					(click)="raw.set(false)"
					(keydown.enter)="raw.set(false)"
				>
					Events only
				</span>
				<span
					k-ch
					role="button"
					tabindex="0"
					[class]="raw() ? 'chipg c' : 'chipg m'"
					(click)="raw.set(true)"
					(keydown.enter)="raw.set(true)"
				>
					Every line
				</span>
				<div
					class="xlog"
					style="max-height: 300px"
				>
					@for (l of output(); track l.seq) {
						<div [class]="lineTone(l) === 'err' ? 'e' : ''">
							<span class="lv-i">{{ lineTime(l) }}</span>
							<span [class]="lineClass(l)">{{ lineText(l) }}</span>
						</div>
					}
				</div>
			</rc-k-panel>
		}
		<rc-k-blocks
			icon="tabler/timeline"
			[blocks]="top()"
		/>
		<rc-k-blocks
			icon="tabler/timeline"
			[blocks]="body()"
		/>
		@if (waterfall(); as t) {
			@if (vp.phone()) {
				<div class="pgh">Spans · {{ t.spans.length }}</div>
				<div class="plist">
					@for (s of t.spans; track s.id) {
						<div
							class="li"
							style="grid-template-columns: minmax(0, 1fr) auto"
							[attr.title]="s.query ?? s.name"
						>
							<span>
								<span
									class="clamp"
									style="-webkit-line-clamp: 2"
								>
									{{ s.name }}
								</span>
								<small
									class="clamp"
									style="-webkit-line-clamp: 1"
								>
									{{ s.where }} · from {{ ms(s.startMs) }}
								</small>
							</span>
							@if (spanTone(s, t.ms); as tone) {
								<span [class]="'chipg ' + tone">● {{ ms(s.ms) }}</span>
							} @else {
								<span class="mono m">{{ ms(s.ms) }}</span>
							}
							<div
								style="grid-column: 1 / -1"
								[class]="spanTone(s, t.ms) ? 'xmeter a' : 'xmeter'"
							>
								<i
									[style.margin-left.%]="(s.startMs / t.ms) * 100"
									[style.width.%]="bar(s, t.ms)"
								></i>
							</div>
						</div>
					}
				</div>
				<div class="pcard">
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ privacy }}
					</div>
				</div>
			} @else {
				<rc-k-panel
					icon="tabler/chart-bar"
					[title]="'Spans · ' + t.spans.length"
				>
					<div style="overflow: hidden">
						<table class="tb">
							<thead>
								<tr>
									<th>Span</th>
									<th>Time line</th>
									<th>Where</th>
									<th>Took</th>
								</tr>
							</thead>
							<tbody>
								@for (s of t.spans; track s.id) {
									<tr>
										<td [attr.title]="s.query ?? s.name">
											<div
												class="clamp"
												[style.padding-left.px]="s.depth * 14"
											>
												<b>{{ s.name }}</b>
											</div>
										</td>
										<td style="width: 42%">
											<div [class]="spanTone(s, t.ms) ? 'xmeter a' : 'xmeter'">
												<i
													[style.margin-left.%]="(s.startMs / t.ms) * 100"
													[style.width.%]="bar(s, t.ms)"
												></i>
											</div>
										</td>
										<td
											class="mono"
											style="font-size: 12px"
										>
											<div class="clamp">{{ s.where }}</div>
										</td>
										<td
											class="mono"
											style="font-size: 12px"
										>
											<div class="clamp">
												@if (spanTone(s, t.ms); as tone) {
													<span [class]="'chipg ' + tone">● {{ ms(s.ms) }}</span>
												} @else {
													{{ ms(s.ms) }}
												}
											</div>
										</td>
									</tr>
								}
							</tbody>
						</table>
					</div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ privacy }}
					</div>
				</rc-k-panel>
			}
		}
		@if (serviceMap(); as l) {
			<rc-k-panel
				icon="tabler/topology-star-3"
				title="Service map · the last hour, average time per call"
			>
				<svg
					class="xsvg"
					role="img"
					aria-label="Which service calls which, with the number of calls and their average time"
					[style]="'max-width: 100%; height: auto; display: block; width: ' + mapWidth(l) + 'px'"
					[attr.viewBox]="'0 0 ' + mapWidth(l) + ' ' + mapHeight(l)"
				>
					<g
						fill="none"
						stroke-linecap="round"
					>
						@for (e of l.edges; track e.from + e.to) {
							<path
								stroke-width="1.8"
								[attr.class]="e.ms >= 100 ? 'xflow slow' : 'xflow'"
								[attr.stroke]="e.ms >= 100 ? '#ffb547' : '#5ed6ff'"
								[attr.d]="edgePath(l, e.from, e.to)"
							/>
						}
					</g>
					@for (e of l.edges; track e.from + e.to) {
						<text
							text-anchor="end"
							[attr.fill]="e.ms >= 100 ? '#ffb547' : '#5ed6ff'"
							[attr.x]="nodeX(e.to) - 6"
							[attr.y]="labelY(l, e.from, e.to)"
						>
							{{ e.calls }} · {{ e.ms }} ms
						</text>
					}
					@for (n of nodes(l); track n) {
						<rect
							rx="9"
							[attr.x]="nodeX(n)"
							[attr.y]="nodeY(l, n)"
							[attr.width]="nodeW"
							[attr.height]="nodeH"
							[attr.fill]="isStoreName(n) ? '#170f2e' : '#0b2233'"
							[attr.stroke]="isStoreName(n) ? '#9b7bff' : '#5ed6ff'"
						/>
						<text
							fill="#e2f6ff"
							[attr.x]="nodeX(n) + 14"
							[attr.y]="nodeY(l, n) + 21"
						>
							{{ n }}
						</text>
					}
				</svg>
			</rc-k-panel>
		}
		<rc-k-blocks
			icon="tabler/timeline"
			[blocks]="foot()"
		/>
		@if (reading(); as what) {
			<rc-loading [what]="what" />
		}
		@if (asking(); as a) {
			<rc-k-dialog
				[title]="a.title"
				(closed)="asking.set(null)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); turn()"
				>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="a.pinLabel"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="asking.set(null)"
						>
							Cancel
						</button>
						<button
							type="submit"
							[class]="a.action === 'tracing-off' ? 'btn d' : 'btn p'"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ busy() ? 'Sending…' : a.title }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class TracesScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	private readonly queries = inject(QueryClient);
	protected readonly vp = inject(Viewport);
	private readonly pins = viewChild(PinBoxes);
	readonly tab = input('list');
	protected readonly when = when;
	protected readonly pinLength = PIN_LENGTH;
	protected readonly nodeW = NODE_W;
	protected readonly nodeH = NODE_H;
	protected readonly privacy =
		'Never in a span: query values, request bodies, headers, cookies or tokens. Shoppers’ browsers are not traced until the privacy policy rewrite (Chunk K).';
	private readonly envName = computed(() => this.state.environment());
	protected readonly envLabel = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.label ?? this.envName(),
	);
	protected readonly onServer = computed(
		() => (this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.cloudId ?? null) !== null,
	);
	protected readonly traceId = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('trace') ?? '')), {
		initialValue: '',
	});
	/** Waterfall and Diagnose show one trace; the other tabs read the list. */
	private readonly oneTrace = computed(() => this.tab() === 'waterfall' || this.tab() === 'diagnose');
	protected readonly list = injectQuery(() => ({
		queryKey: ['traces', this.tab() === 'errors' ? 'errors' : 'slowest'],
		queryFn: () => this.api.traces(this.tab() === 'errors' ? 'errors' : 'slowest'),
		enabled: !this.onServer(),
		staleTime: 30_000,
	}));
	/** The trace the waterfall shows: the one opened, else the slowest of the last hour. */
	private readonly picked = computed(() => this.traceId() || this.list.data()?.traces[0]?.id || '');
	protected readonly one = injectQuery(() => ({
		queryKey: ['trace', this.picked()],
		queryFn: () => this.api.trace(this.picked()),
		enabled: !this.onServer() && !!this.picked() && this.oneTrace(),
		staleTime: 300_000,
	}));

	/* ----- the tracing switch on this Mac ----- */
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly raw = signal(false);
	protected readonly pin = signal('');
	/** The PIN question open now, if any. */
	protected readonly asking = signal<Ask | null>(null);
	/** The run started here, or a tracing run already going when the screen opened. */
	private readonly watching = signal<string | null>(null);
	private readonly jobs = injectQuery(() => ({
		queryKey: ['jobs'],
		queryFn: () => this.api.jobs(),
		enabled: !this.onServer(),
		refetchInterval: 5000,
	}));
	private readonly jobId = computed(
		() =>
			this.watching() ??
			this.jobs.data()?.find((j) => j.status === 'running' && j.label.includes('tracing'))?.id ??
			null,
	);
	private readonly detail = injectQuery(() => ({
		queryKey: ['job', this.jobId()],
		queryFn: () => this.api.job(String(this.jobId())),
		enabled: !!this.jobId(),
		refetchInterval: (q: { state: { data?: Job } }) =>
			q.state.data && q.state.data.status !== 'running' && q.state.data.status !== 'stopping' ? false : 2000,
	}));
	protected readonly job = computed<Job | null>(() => this.detail.data() ?? null);
	protected readonly running = computed(() => this.job()?.status === 'running' || this.job()?.status === 'stopping');
	protected readonly output = computed(() =>
		(this.raw()
			? (this.job()?.lines ?? [])
			: (this.job()?.lines ?? []).filter((l) => l.stream === 'out' || /error|fail/i.test(l.text))
		).slice(-500),
	);
	protected readonly sw = injectQuery(() => ({
		queryKey: ['tracing'],
		queryFn: () => this.api.localTracing(),
		enabled: !this.onServer(),
		refetchInterval: this.running() ? 3000 : 15_000,
	}));
	/** The apps not sending yet, which put the Sending list on screen. */
	protected readonly quiet = computed(() => (this.sw.data()?.apps ?? []).filter((a) => !a.sending));
	protected readonly sendingWords = computed(() => {
		const on = (this.sw.data()?.apps ?? []).filter((a) => a.sending).map((a) => a.label);
		return on.length ? `${on.join(', ')} sending` : 'no app sending in the last hour';
	});
	/** Server tabs show only their banner; on this Mac the traces show once tracing is on. */
	protected readonly showsTraces = computed(
		() => !this.onServer() && (this.sw.data()?.state === 'on' || this.sw.isError()),
	);

	constructor() {
		// When a tracing run ends, read the switch and the traces again.
		let was = false;
		effect(() => {
			const now = this.running();
			if (was && !now) {
				void this.queries.invalidateQueries({ queryKey: ['tracing'] });
				void this.queries.invalidateQueries({ queryKey: ['traces'] });
			}
			was = now;
		});
		// The approved frames repeat the switch's main button by the title.
		usePageActions(() => {
			const s = this.onServer() ? undefined : this.sw.data()?.state;
			const ask = s === 'off' ? ASK.on : s === 'stopped' ? ASK.again : null;
			return ask
				? [{ t: ask.title, primary: true, disabled: this.busy() || this.running(), run: () => this.ask(ask) }]
				: [];
		});
	}

	/** The switch: a server's wait, Docker off, the store stopped, or tracing off with its steps; and who sends. */
	protected readonly top = computed<KitBlock[]>(() => {
		if (this.onServer())
			return [
				{
					k: 'banner',
					tone: 'c',
					t: `Tracing on ${this.envLabel()} waits for your yes. It is built and measured on this computer first; switching it on for staging and production is DEC-TRACING-SERVERS. The Local tab shows this computer's traces.`,
				},
			];
		const failed = this.sw.error();
		if (failed) return [{ k: 'banner', tone: 'r', t: failed.message }];
		const s = this.sw.data();
		if (!s) return [];
		const blocked = this.busy() || this.running();
		if (s.state === 'no-docker')
			return [
				{
					k: 'banner',
					tone: 'r',
					t: 'Docker is not running on this Mac. Start Docker Desktop, then press the button again.',
				},
			];
		if (s.state === 'stopped')
			return [
				{
					k: 'banner',
					tone: 'a',
					t: 'The trace store has stopped, for example after Docker or the Mac restarted. The apps still have its address, so nothing else needs changing.',
					act: { t: ASK.again.title, disabled: blocked, run: () => this.ask(ASK.again) },
				},
			];
		if (s.state === 'off')
			return [
				{ k: 'banner', tone: 'a', t: 'Tracing is off on this Mac. Nothing is recorded until you turn it on.' },
				{
					k: 'card',
					title: 'Turn tracing on for this Mac',
					icon: 'tabler/route',
					items: [
						{
							k: 'list',
							ordered: true,
							items: [
								`Start the trace store · VictoriaTraces in Docker · keeps 7 days, at most 2 GiB${s.store ? ' · already running' : ''}`,
								'Give the API on this Mac the address',
								'Give the local stack the address, and restart its API, worker and shop if they run (about 20 s)',
								'Wait for the first traces and say which apps send',
							],
						},
						{
							k: 'note',
							t: 'Address the apps send to: http://127.0.0.1:10428/insert/opentelemetry/v1/traces · this Mac only · no account · not a secret',
						},
					],
					// The approved phone frame draws this button plain, the desktop frame as the main one.
					buttons: [
						{ t: ASK.on.title, primary: !this.vp.phone(), disabled: blocked, run: () => this.ask(ASK.on) },
					],
				},
			];
		return this.quiet().length
			? [
					{
						k: 'card',
						title: 'Sending · the last hour',
						icon: 'tabler/send',
						items: [{ k: 'kv', pairs: s.apps.map((a): [string, string] => [a.label, a.note]) }],
					},
				]
			: [];
	});

	/** The open trace's figures and Diagnose; or the list of the last hour, or why there is none. */
	protected readonly body = computed<KitBlock[]>(() => {
		if (!this.showsTraces()) return [];
		if (this.oneTrace()) {
			const t = this.one.data();
			if (t)
				return [
					{
						k: 'card',
						title: t.name,
						icon: 'tabler/timeline',
						chips: [{ t: String(t.status ?? '—'), tone: t.error ? 'r' : 'g' }],
						items: [
							{
								k: 'kv',
								pairs: [
									['Service', t.service],
									['Took', this.ms(t.ms)],
									['When', when(t.at)],
									...(t.requestId ? [['Request id', t.requestId] as [string, string]] : []),
									...(t.build ? [['Build', t.build] as [string, string]] : []),
								],
							},
						],
						buttons: [{ t: 'Slowest', run: () => this.go('list') }],
					},
					...t.diagnose.map((d): KitBlock => ({
						k: 'banner',
						tone: 'a',
						t: `Diagnose: ${d.text}`,
						act:
							d.rule === 'slow-database'
								? { t: 'Open in Database monitor', run: () => this.openDatabase() }
								: undefined,
					})),
					...(!t.diagnose.length && this.tab() === 'diagnose'
						? [
								{
									k: 'banner' as const,
									tone: 'g' as const,
									t: 'Nothing stands out in this request: no span over half its time, no repeated call.',
								},
							]
						: []),
				];
			const unread = this.one.error();
			if (unread) return [{ k: 'banner', tone: 'a', t: unread.message }];
			if (!this.traceId() && this.list.data()?.traces.length === 0)
				return [
					{
						k: 'card',
						title: 'Traces · the last hour',
						icon: 'tabler/timeline',
						empty: {
							title: 'No traces in the last hour',
							text: 'Use the shop on this computer (traces appear within half a minute), then open the slowest one.',
						},
					},
				];
			return [];
		}
		const l = this.list.data();
		const unlisted = this.list.error();
		if (unlisted) return [{ k: 'banner', tone: 'r', t: unlisted.message }];
		if (!l) return [];
		if (l.state === 'off') return [{ k: 'banner', tone: 'a', t: `No traces to read yet. ${l.message}` }];
		if (this.tab() === 'map') return [];
		const errors = this.tab() === 'errors';
		return [
			{
				k: 'card',
				title: errors ? 'Failed requests · the last hour' : 'Slowest requests · the last hour',
				icon: errors ? 'tabler/alert-triangle' : 'tabler/timeline',
				items: [
					{
						k: 'table',
						head: ['Request', 'Where', 'ms', 'Status', 'When', ''],
						rows: l.traces.map((t) => ({
							id: t.id,
							cells: [
								{ t: t.name },
								{ t: t.service },
								{ t: this.ms(t.ms) },
								{
									t: String(t.status ?? (t.error ? 'error' : '—')),
									pill: t.error ? ('r' as const) : undefined,
								},
								{ t: when(t.at) },
								{ t: 'Waterfall', act: () => this.open(t.id) },
							],
						})),
						open: (row) => this.open(row.id),
						empty: errors
							? 'No failed requests in the last hour.'
							: 'No traces in the last hour: use the shop on this computer; traces appear within half a minute.',
					},
					{ k: 'note', t: `${l.message} · ${l.services.join(', ') || 'no services yet'}` },
				],
			},
		];
	});

	/** The Waterfall tab's trace, drawn span by span. */
	protected readonly waterfall = computed(() =>
		this.showsTraces() && this.tab() === 'waterfall' ? (this.one.data() ?? null) : null,
	);
	/** The Service map tab's calls between services. */
	protected readonly serviceMap = computed(() => {
		const l = this.list.data();
		return this.showsTraces() && this.tab() === 'map' && l?.state === 'ok' ? l : null;
	});

	/** While tracing is on: who sends, how long traces are kept, and the switch to turn it off. */
	protected readonly foot = computed<KitBlock[]>(() =>
		!this.onServer() && this.sw.data()?.state === 'on'
			? [
					{
						k: 'card',
						title: 'Tracing on this Mac',
						icon: 'tabler/route',
						items: [{ k: 'note', t: `${this.sendingWords()} · traces kept 7 days` }],
						buttons: [
							{
								t: ASK.off.title,
								tone: 'd',
								disabled: this.busy() || this.running(),
								run: () => this.ask(ASK.off),
							},
						],
					},
				]
			: [],
	);

	/** What is being read now, for the screen readers' line (the page's own loader shows it). */
	protected readonly reading = computed(() => {
		if (this.onServer()) return '';
		if (!this.sw.data() && !this.sw.isError()) return 'Reading tracing on this Mac…';
		if (!this.showsTraces()) return '';
		if (this.oneTrace())
			return this.one.data() || this.one.isError() || (!this.traceId() && this.list.data()?.traces.length === 0)
				? ''
				: 'Reading the trace from VictoriaTraces…';
		return this.list.data() || this.list.isError() ? '' : 'Reading the last hour of traces…';
	});

	protected ask(a: Ask): void {
		this.message.set('');
		this.pin.set('');
		this.asking.set(a);
	}
	protected async turn(): Promise<void> {
		const a = this.asking();
		if (!a) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const job = await this.api.runLocal(a.action, this.pin());
			this.watching.set(job.id);
			this.asking.set(null);
			await this.queries.invalidateQueries({ queryKey: ['jobs'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
	/** The script starts each line with its time; the log's first column shows it. */
	protected lineTime(l: JobLine): string {
		return /^(\d\d:\d\d:\d\d) /.exec(l.text)?.[1] ?? String(l.seq);
	}
	protected lineText(l: JobLine): string {
		return l.text.replace(/^\d\d:\d\d:\d\d /, '');
	}
	protected lineTone(l: JobLine): string {
		const text = this.lineText(l);
		if (/^Failed\b/.test(text) || l.stream === 'err') return /^Failed\b/.test(text) ? 'err' : 'dim';
		return text.endsWith('…') ? '' : 'ok';
	}
	protected lineClass(l: JobLine): string {
		return LINE_CLASS[this.lineTone(l)] ?? '';
	}

	protected ms(v: number): string {
		return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
	}
	protected bar(s: TraceSpan, total: number): number {
		return Math.max(0.6, Math.min(100 - (s.startMs / total) * 100, (s.ms / total) * 100));
	}
	protected isSlow(s: TraceSpan, total: number): boolean {
		return s.parentId !== null && s.ms / total >= 0.4;
	}
	/** A span's chip: red when it failed, amber when it took 40% of the request or more; none otherwise. */
	protected spanTone(s: TraceSpan, total: number): 'r' | 'a' | '' {
		return s.error ? 'r' : this.isSlow(s, total) ? 'a' : '';
	}
	/** The data stores, drawn in the Live map's violet like its database server's boxes. */
	protected isStoreName(where: string): boolean {
		return where === 'MongoDB' || where === 'Redis' || where === 'search';
	}
	protected nodes(l: TracesList): string[] {
		return [...new Set(l.edges.flatMap((e) => [e.from, e.to]))].sort(
			(a, b) => (LAYER[a] ?? 3) - (LAYER[b] ?? 3) || a.localeCompare(b),
		);
	}
	protected nodeX(n: string): number {
		return 20 + (LAYER[n] ?? 3) * 190;
	}
	protected nodeY(l: TracesList, n: string): number {
		const same = this.nodes(l).filter((x) => (LAYER[x] ?? 3) === (LAYER[n] ?? 3));
		return 20 + same.indexOf(n) * 64;
	}
	/** As wide as its columns, so the map is drawn at the Live map's own scale. */
	protected mapWidth(l: TracesList): number {
		return Math.max(...this.nodes(l).map((n) => this.nodeX(n)), 20) + NODE_W + 20;
	}
	/**
	 * A call's label sits just before the box it reaches, over the line's end; a box reached from
	 * several places stacks their labels upwards, so none covers another.
	 */
	protected labelY(l: TracesList, from: string, to: string): number {
		const into = l.edges.filter((e) => e.to === to).map((e) => e.from);
		return this.nodeY(l, to) + NODE_H / 2 - 6 - into.indexOf(from) * 12;
	}
	protected mapHeight(l: TracesList): number {
		const counts = [0, 1, 2, 3].map((k) => this.nodes(l).filter((x) => (LAYER[x] ?? 3) === k).length);
		return Math.max(120, 40 + Math.max(...counts) * 64);
	}
	protected edgePath(l: TracesList, from: string, to: string): string {
		const x1 = this.nodeX(from) + NODE_W;
		const y1 = this.nodeY(l, from) + NODE_H / 2;
		const x2 = this.nodeX(to);
		const y2 = this.nodeY(l, to) + NODE_H / 2;
		const mid = (x1 + x2) / 2;
		return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
	}
	protected open(id: string): void {
		void this.router.navigate([], { queryParams: { tab: 'waterfall', trace: id }, queryParamsHandling: 'merge' });
	}
	protected go(tab: string): void {
		void this.router.navigate([], { queryParams: { tab, trace: null }, queryParamsHandling: 'merge' });
	}
	protected openDatabase(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'queries'], {
			queryParams: { tab: 'top' },
		});
	}
}
