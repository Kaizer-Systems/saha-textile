import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	computed,
	effect,
	input,
	output,
	signal,
	viewChild,
} from '@angular/core';

import {
	COVERAGE_METRICS,
	type CoverageFileAnswer,
	type Job,
	type LineClass,
	type VendorAnswer,
	coverageBand,
	metricShare,
} from '@saha-textile/release-console-contracts';

import { highlightedLines, kitColours, lineBeats, shareText } from './coverage-view';
import { VendorState } from './vendor-screens';
import { KitPanel } from '../kit/panel';

import type { Tone } from '../kit/blocks';

export type CoverageTab = 'lines' | 'gaps' | 'tests';
/** Where the pane asks to go: a file (this one or another) at a line. */
export interface CoverageJump {
	path: string;
	line: number;
	tab?: CoverageTab;
}

/** A coverage band in the kit's tones: green only at 100%, amber from 80%, red below. */
export const bandTone = (band: 'ok' | 'amber' | 'red'): Tone => (band === 'ok' ? 'g' : band === 'amber' ? 'a' : 'r');
/** A line's tint in the kit log: red never ran, amber partly ran. */
const TINT: Record<LineClass, string> = { miss: 'e', part: 'w', run: '', none: '' };
/** The colour of a line's run count: green ran, amber partly, red never, muted nothing to run. */
const HITS: Record<LineClass, string> = { run: 'k4', part: 'lv-w', miss: 'lv-e', none: 'lv-i' };
/** A job's state as a kit chip. */
export function jobChip(status: Job['status']): { t: string; tone: Tone } {
	if (status === 'passed') return { t: '● passed', tone: 'g' };
	if (status === 'running' || status === 'stopping') return { t: status, tone: 'c' };
	return { t: `● ${status}`, tone: 'r' };
}

/**
 * Ship › Code › Coverage, the file at the side (brief CRmpBdP3ce62g1JoCAhh23): its four numbers, its
 * lines with run counts, tints and gap words, the gap list, and the tests beside it with any failure,
 * expected against received, and each line the failure went through as a link. Drawn in the kit: a card
 * with its chips and tabs, the lines as the kit's log, where the gaps are as its heartbeat bars.
 */
@Component({
	selector: 'rc-coverage-file',
	imports: [VendorState, KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="The coverage report"
			[answer]="answer()"
			[pending]="pending()"
			[failed]="failed()"
		>
			@if (data(); as d) {
				<rc-k-panel
					icon="tabler/file-text"
					[title]="name()"
				>
					<button
						k-ch
						type="button"
						class="btn"
						title="Close (Esc)"
						aria-label="Close the file"
						(click)="closed.emit()"
					>
						×
					</button>
					<span
						class="mono m"
						style="font-size: 11px"
					>
						{{ d.path }}
					</span>
					<div
						class="row"
						style="flex-wrap: wrap"
						data-figures
					>
						@for (s of shares(); track s.label) {
							<span
								[class]="'chipg ' + s.tone"
								[title]="s.title"
							>
								● {{ s.label }} {{ s.text }}%
							</span>
						} @empty {
							<span class="chipg m">not measured</span>
						}
						<span [class]="d.gaps.length ? 'chipg a' : 'chipg g'">● {{ d.gaps.length }} gaps</span>
						@if (d.failures.length) {
							<span class="chipg r">● {{ d.failures.length }} failed</span>
						}
						@if (d.changed.length) {
							<span class="chipg c">{{ d.changed.length }} changed lines</span>
						}
					</div>
					@if (d.note) {
						<div
							class="t m"
							style="font-size: 13px"
						>
							{{ d.note }}
						</div>
					}
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						<span
							class="tabsr"
							role="tablist"
							style="max-width: 100%; overflow-x: auto"
						>
							@for (t of tabs; track t.key) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="t.key === tab()"
									[attr.aria-selected]="t.key === tab()"
									(click)="tabChange.emit(t.key)"
									(keydown.enter)="tabChange.emit(t.key)"
								>
									{{ t.label }}
									@if (t.key === 'gaps') {
										<i class="n">{{ d.gaps.length }}</i>
									}
									@if (t.key === 'tests' && d.failures.length) {
										<i class="n">{{ d.failures.length }} failed</i>
									}
								</span>
							}
						</span>
						<span class="grow"></span>
						<button
							type="button"
							class="btn"
							title="Previous gap (p)"
							[disabled]="!d.gaps.length"
							(click)="step(-1)"
						>
							◀ p
						</button>
						<button
							type="button"
							class="btn"
							title="Next gap (n)"
							[disabled]="!d.gaps.length"
							(click)="step(1)"
						>
							n ▶
						</button>
						@if (githubAt(); as url) {
							<a
								class="btn"
								target="_blank"
								rel="noopener"
								[href]="url"
							>
								GitHub ↗
							</a>
						}
					</div>
					@if (tab() === 'lines') {
						<button
							type="button"
							class="xbeats"
							title="Where the gaps are: press to jump there"
							aria-label="Where the gaps are"
							(click)="stripAt($event)"
						>
							@for (b of beats(); track $index) {
								<i [class]="b.tone"></i>
							}
						</button>
						<!-- The kit log, scrolling (its rows keep their height, as the phone body's do in kit.css section 6),
						     without its top fade so a file's first lines can be read. -->
						<div
							#box
							class="xlog"
							tabindex="0"
							aria-label="The file's lines"
							style="
								max-height: 560px;
								overflow: auto;
								grid-auto-rows: max-content;
								-webkit-mask-image: none;
								mask-image: none;
							"
						>
							@for (row of rows(); track row.n) {
								<div
									[class]="row.tint"
									[attr.data-ln]="row.n"
									style="white-space: pre; tab-size: 4"
								>
									@if (row.n === at()) {
										<b class="k1">{{ row.num }}</b>
									} @else {
										<span class="lv-i">{{ row.num }}</span>
									}
									<span [class]="row.hitsTone">{{ row.hits }}</span>
									<span [innerHTML]="row.html"></span>
								</div>
								@if (row.notes.length || row.changed) {
									<div
										[class]="row.tint"
										style="white-space: normal"
										[attr.data-notes]="row.n"
									>
										@if (row.changed) {
											<span class="k1">changed</span>
										}
										@for (note of row.notes; track $index) {
											<span [class]="row.noteTone">{{ note }}</span>
										}
									</div>
								}
							}
						</div>
					} @else if (tab() === 'gaps') {
						<div style="overflow: hidden">
							<table class="tb">
								<thead>
									<tr>
										<th>Gap</th>
										<th>Code</th>
										<th>Where</th>
									</tr>
								</thead>
								<tbody>
									@for (g of d.gaps; track $index) {
										<tr
											role="button"
											tabindex="0"
											style="cursor: pointer"
											(click)="goTo.emit({ path: d.path, line: g.from, tab: 'lines' })"
											(keydown.enter)="goTo.emit({ path: d.path, line: g.from, tab: 'lines' })"
										>
											<td>
												<div class="clamp">
													<span [class]="g.kind === 'miss' ? 'chipg r' : 'chipg a'">
														● {{ g.say }}
													</span>
												</div>
											</td>
											<td
												class="mono"
												style="font-size: 12px"
											>
												<div class="clamp">{{ g.code ?? '—' }}</div>
											</td>
											<td
												class="mono"
												style="font-size: 12px"
											>
												<div class="clamp">
													{{
														g.from === g.to
															? 'line ' + g.from
															: 'lines ' + g.from + '–' + g.to
													}}
												</div>
											</td>
										</tr>
									} @empty {
										<tr>
											<td colspan="3">
												<div class="clamp">
													<b>No gaps: every line, branch and function of this file ran.</b>
												</div>
											</td>
										</tr>
									}
								</tbody>
							</table>
						</div>
					} @else {
						@if (runnable().length) {
							<div class="fld">
								<label for="rc-coverage-run-pin">PIN</label>
								<input
									#runPin
									id="rc-coverage-run-pin"
									class="in"
									type="password"
									inputmode="numeric"
									maxlength="6"
									autocomplete="off"
									aria-label="Console PIN to run a test file on this Mac"
								/>
								@if (runMessage()) {
									<span class="err">{{ runMessage() }}</span>
								}
							</div>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								@for (spec of runnable(); track spec) {
									<button
										type="button"
										class="btn"
										[disabled]="running()"
										(click)="runSpec.emit({ spec, pin: runPin.value }); runPin.value = ''"
									>
										▶ Run {{ spec.split('/').pop() }} on This Mac
									</button>
								}
							</div>
						}
						@if (job(); as j) {
							@let chip = jobChip(j.status);
							<div class="row">
								<span class="lbl">Output · {{ j.label }}</span>
								<span class="grow"></span>
								<span
									data-job
									[class]="'chipg ' + chip.tone"
								>
									{{ chip.t }}
								</span>
							</div>
							<div
								#out
								class="xlog"
								data-output
								style="overflow-y: auto; grid-auto-rows: max-content"
							>
								@for (l of j.lines.slice(-300); track l.seq) {
									<div [class]="l.stream === 'err' ? 'w' : ''">{{ l.text }}</div>
								}
							</div>
						}
						@for (f of d.failures; track $index) {
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<span class="chipg r">● failed</span>
								<b class="t">{{ f.name }}</b>
							</div>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ f.file }}
							</span>
							<div class="xlog">
								<div
									class="e"
									style="white-space: normal"
								>
									<span class="lv-e">{{ f.error.message }}</span>
								</div>
							</div>
							@if (f.error.expected !== undefined || f.error.actual !== undefined) {
								<dl
									class="xkv"
									style="font-size: 12.5px; gap: 8px 16px"
								>
									<dt>Expected</dt>
									<dd class="tg">{{ f.error.expected ?? '—' }}</dd>
									<dt>Received</dt>
									<dd class="tr">{{ f.error.actual ?? '—' }}</dd>
								</dl>
							}
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<span class="lbl">Where it went</span>
								@for (fr of f.error.frames; track $index) {
									<button
										type="button"
										class="btn"
										data-frame
										(click)="goTo.emit({ path: fr.file, line: fr.line, tab: 'lines' })"
									>
										{{ fr.file }}:{{ fr.line }}
									</button>
								} @empty {
									<span
										class="t m"
										style="font-size: 13px"
									>
										The report names no lines for this failure.
									</span>
								}
							</div>
						}
						@for (s of d.specs; track s.file) {
							<span class="lbl">{{ s.file }} · {{ s.tests.length }} tests</span>
							<div style="overflow: hidden">
								<table class="tb">
									<thead>
										<tr>
											<th>Test</th>
											<th>State</th>
											<th>Time</th>
										</tr>
									</thead>
									<tbody>
										@for (t of s.tests; track $index) {
											<tr>
												<td>
													<div class="clamp">
														<b>{{ t.name }}</b>
													</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">
														<span [class]="'chipg ' + testTone(t.state)">
															● {{ t.state }}
														</span>
													</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ t.ms }} ms</div>
												</td>
											</tr>
										}
									</tbody>
								</table>
							</div>
						} @empty {
							@if (!d.failures.length) {
								<div
									class="t m"
									style="font-size: 13px"
								>
									No test file sits beside this file. Its lines may still be run by tests elsewhere:
									the Lines tab shows which ran.
								</div>
							}
						}
					}
				</rc-k-panel>
			}
		</rc-vendor-state>
	`,
})
export class CoverageFile {
	readonly answer = input<VendorAnswer<CoverageFileAnswer> | undefined>(undefined);
	readonly pending = input(false);
	readonly failed = input(false);
	readonly tab = input<CoverageTab>('lines');
	/** The line to bring into view and mark; a new object each time, so the same line can be shown again. */
	readonly line = input<{ n: number } | null>(null);
	/** The repository on GitHub (owner/name), for a link to the file at the run's commit. */
	readonly repository = input<string | null>(null);
	readonly closed = output<void>();
	readonly tabChange = output<CoverageTab>();
	readonly goTo = output<CoverageJump>();
	/** Run on This Mac: the job started from here, a refusal to show, and the request to start one. */
	readonly job = input<Job | null>(null);
	readonly runMessage = input('');
	readonly runSpec = output<{ spec: string; pin: string }>();

	protected readonly jobChip = jobChip;
	protected readonly tabs: { key: CoverageTab; label: string }[] = [
		{ key: 'lines', label: 'Lines' },
		{ key: 'gaps', label: 'Gaps' },
		{ key: 'tests', label: 'Tests' },
	];
	protected readonly data = computed(() => {
		const a = this.answer();
		return a?.state === 'ok' ? a.data : null;
	});
	/** The test files beside this file or holding a failure through it, each runnable on this Mac. */
	protected readonly runnable = computed(() => [
		...new Set([
			...(this.data()?.specs ?? []).map((s) => s.file),
			...(this.data()?.failures ?? []).map((f) => f.file),
		]),
	]);
	protected readonly running = computed(() => this.job()?.status === 'running' || this.job()?.status === 'stopping');
	protected readonly name = computed(() => this.data()?.path.split('/').pop() ?? '');
	protected readonly shares = computed(() => {
		const c = this.data()?.counts;
		if (!c) return [];
		return COVERAGE_METRICS.map((metric, i) => {
			const share = metricShare(c, metric);
			return {
				label: metric.charAt(0).toUpperCase(),
				text: shareText(share),
				tone: bandTone(coverageBand(share)),
				title: `${c[i * 2]} of ${c[i * 2 + 1]} ${metric}`,
			};
		});
	});
	protected readonly rows = computed(() => {
		const d = this.data();
		if (!d) return [];
		const html = highlightedLines(d.text, d.path);
		const changed = new Set(d.changed);
		const width = String(d.lines.length).length;
		return d.lines.map((l, i) => ({
			n: i + 1,
			// the number and the run count keep their columns: the line is drawn as written (white-space: pre)
			num: `${String(i + 1).padStart(width)} `,
			hits: `${(l.h === null ? '' : `${l.h}×`).padStart(6)} `,
			tint: TINT[l.c],
			hitsTone: HITS[l.c],
			noteTone: l.c === 'miss' ? 'lv-e' : 'lv-w',
			// the API sends one entry per line of text, so every line has its colours
			html: kitColours(html[i] as string),
			notes: l.notes.map((n) => (n.code ? `${n.say}: ${n.code}` : n.say)),
			changed: changed.has(i + 1),
		}));
	});
	/** Where the gaps are, as the kit's heartbeat bars. */
	protected readonly beats = computed(() => lineBeats(this.data()?.lines ?? []));
	protected readonly githubAt = computed(() => {
		const d = this.data();
		const repo = this.repository();
		return d && repo && d.sha ? `https://github.com/${repo}/blob/${d.sha}/${d.path}` : null;
	});
	/** The line last brought into view: its number is lit. */
	protected readonly at = signal<number | null>(null);
	private readonly box = viewChild<ElementRef<HTMLElement>>('box');
	private readonly out = viewChild<ElementRef<HTMLElement>>('out');
	private gap = -1;

	constructor() {
		effect(() => {
			const line = this.line();
			const box = this.box();
			if (line && box && this.rows().length) queueMicrotask(() => this.show(line.n));
		});
		// A run's output follows its newest line: each new reading of the job scrolls it to the end.
		effect(() => {
			this.job();
			const out = this.out()?.nativeElement;
			if (out) queueMicrotask(() => (out.scrollTop = out.scrollHeight));
		});
	}

	protected testTone(state: string): Tone {
		return state === 'passed' ? 'g' : state === 'failed' ? 'r' : 'm';
	}

	/** Brings a line into view and lights its number. */
	show(line: number): void {
		const box = this.box()?.nativeElement;
		const el = box?.querySelector<HTMLElement>(`[data-ln="${line}"]`);
		if (!box || !el) return;
		// measured from the box itself: the kit log is not positioned, so offsetTop counts from the page
		const below = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
		box.scrollTop = Math.max(box.scrollTop + below - box.clientHeight * 0.3, 0);
		this.at.set(line);
	}

	/** The next (1) or previous (-1) gap, round the file. */
	step(direction: 1 | -1): void {
		const d = this.data();
		if (!d?.gaps.length) return;
		this.gap = (this.gap + direction + d.gaps.length) % d.gaps.length;
		this.goTo.emit({ path: d.path, line: (d.gaps[this.gap] as { from: number }).from, tab: 'lines' });
	}

	/** A press on the gap bars: the line at that point across. */
	protected stripAt(event: MouseEvent): void {
		const d = this.data();
		const strip = event.currentTarget as HTMLElement;
		const r = strip.getBoundingClientRect();
		if (!d || !r.width) return;
		const line = Math.min(
			d.lines.length,
			Math.max(1, Math.round(((event.clientX - r.left) / r.width) * d.lines.length)),
		);
		this.goTo.emit({ path: d.path, line, tab: 'lines' });
	}
}
