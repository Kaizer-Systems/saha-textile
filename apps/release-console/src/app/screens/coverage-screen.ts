import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	computed,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import {
	COVERAGE_METRICS,
	type Counts,
	type CoverageRuns,
	type Job,
	type CoverageSource,
	coverageBand,
	metricShare,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { CoverageFile, type CoverageJump, type CoverageTab, bandTone } from './coverage-file';
import { CoverageMap } from './coverage-map';
import {
	type CoverageRow,
	countsByPath,
	deltaOf,
	foldersAbove,
	foldersWithGaps,
	shareText,
	visibleRows,
} from './coverage-view';
import { injectDefaultBranch } from './env-tag-dialog';
import { VendorState } from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitIconDirective } from '../kit/ic';
import { KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';

type Flag = 'below' | 'measured' | 'low';
interface Chosen {
	source: CoverageSource;
	run: string;
}
/** One choice of where the coverage comes from: a picker card on a desktop, a list row on the phone. */
export interface SourceChoice {
	key: string;
	title: string;
	meta: string;
	on: boolean;
	off: boolean;
	pick: () => void;
}

/** The run a screen opens first: the newest CI run that kept reports, else this Mac's. */
export function firstRun(runs: CoverageRuns | undefined): { source: CoverageSource; run: string } | null {
	const ci = runs?.ci.find((r) => r.state === 'passed' || r.state === 'failed');
	if (ci) return { source: 'ci', run: ci.id };
	return runs?.mac ? { source: 'mac', run: 'mac' } : null;
}

/**
 * Ship › Code › Coverage (brief CRmpBdP3ce62g1JoCAhh23, approved 24 Nov 2026): the committed code tree
 * with every file's and every folder's coverage up to the whole codebase, a file opened at the side, and
 * a map of the whole codebase. Reads a CI run (any commit CI ran) or this Mac's latest `pnpm coverage`.
 */
@Component({
	selector: 'rc-coverage-screen',
	imports: [
		NgTemplateOutlet,
		VendorState,
		CoverageFile,
		CoverageMap,
		KitBlocks,
		KitPanel,
		KitPickDirective,
		KitIconDirective,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	// The keys work wherever focus is on the page while this screen is open (a pressed button may be gone).
	host: { style: 'display: contents', '(document:keydown)': 'keys($event)' },
	template: `
		@let runs = runsQ.data();
		<!-- The approved frames (Ship › Code › Coverage · Tree and · Map): the four figures, then where the coverage comes from. -->
		<rc-k-blocks
			icon="tabler/chart-treemap"
			[blocks]="statBlocks()"
		/>
		@if (vp.phone()) {
			<div class="pgh">Coverage from</div>
			<div
				class="plist"
				role="radiogroup"
				aria-label="Coverage from"
			>
				@for (o of choices(); track o.key) {
					<div
						class="li"
						role="radio"
						[style]="'grid-template-columns:minmax(0,1fr) auto;' + (o.off ? 'opacity:.45' : '')"
						[attr.data-run]="o.key"
						[attr.aria-checked]="o.on"
						[attr.aria-disabled]="o.off"
						[attr.tabindex]="o.off ? -1 : 0"
						(click)="choose(o)"
						(keydown.enter)="choose(o)"
					>
						<span>
							<span
								class="clamp"
								style="-webkit-line-clamp: 2"
							>
								{{ o.title }}
							</span>
							@if (o.meta) {
								<small
									class="clamp"
									style="-webkit-line-clamp: 1"
								>
									{{ o.meta }}
								</small>
							}
						</span>
						@if (o.on) {
							<span class="chipg c">● selected</span>
						} @else {
							<span></span>
						}
					</div>
				}
			</div>
			<ng-container [ngTemplateOutlet]="moreRuns" />
		} @else {
			<rc-k-panel title="Coverage from">
				<button
					k-ch
					type="button"
					[class]="chosen()?.source === 'ci' ? 'chipg c' : 'chipg m'"
					[attr.aria-pressed]="chosen()?.source === 'ci'"
					[disabled]="!ciRuns().length"
					[title]="runs?.ciMessage ?? 'A CI run of any commit'"
					(click)="pickSource('ci')"
				>
					CI run
				</button>
				<button
					k-ch
					type="button"
					[class]="chosen()?.source === 'mac' ? 'chipg c' : 'chipg m'"
					[attr.aria-pressed]="chosen()?.source === 'mac'"
					[disabled]="!runs?.mac"
					[title]="runs?.macMessage ?? 'Your latest pnpm coverage on this Mac'"
					(click)="pickSource('mac')"
				>
					This Mac
				</button>
				<div
					role="radiogroup"
					aria-label="Coverage from"
					[style]="pickGrid"
				>
					@for (o of choices(); track o.key) {
						<button
							type="button"
							role="radio"
							[rcPick]="o.on"
							[off]="o.off"
							[disabled]="o.off"
							[attr.aria-checked]="o.on"
							[attr.data-run]="o.key"
							(click)="choose(o)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ o.title }}</b>
							@if (o.meta) {
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ o.meta }}
								</span>
							}
						</button>
					}
				</div>
				<ng-container [ngTemplateOutlet]="moreRuns" />
			</rc-k-panel>
		}
		<rc-k-blocks [blocks]="noneBlocks()" />
		@if (chosen()) {
			<rc-vendor-state
				vendor="The coverage reports"
				[answer]="treeQ.data()"
				[pending]="treeQ.isPending()"
				[failed]="treeQ.isError()"
			>
				@if (tree(); as t) {
					<rc-k-blocks [blocks]="changedBlocks()" />
					<!-- R2 "Ship › Coverage": the honeycomb with the floor pill on the default tab too (desktop). -->
					@if (tab() !== 'map' && !vp.phone()) {
						<rc-coverage-map
							[root]="t.tree"
							[focusPath]="mapFocus()"
							(focus)="mapFocus.set($event)"
							(open)="openFile($event)"
						>
							<ng-container
								[ngTemplateOutlet]="floorPills"
								[ngTemplateOutletContext]="{ $implicit: t }"
							/>
						</rc-coverage-map>
					}
					<!-- A file opens at the side (two columns); on the phone it takes the tree's place. -->
					<div
						[class]="split() ? 'g2' : ''"
						[style.display]="split() ? null : 'contents'"
					>
						@if (tab() === 'map') {
							<div
								[style]="
									split()
										? 'display:grid;gap:16px;align-content:start;min-width:0'
										: 'display:contents'
								"
							>
								<rc-coverage-map
									[root]="t.tree"
									[focusPath]="mapFocus()"
									(focus)="mapFocus.set($event)"
									(open)="openFile($event)"
								>
									<ng-container
										[ngTemplateOutlet]="floorPills"
										[ngTemplateOutletContext]="{ $implicit: t }"
									/>
								</rc-coverage-map>
							</div>
						} @else if (vp.phone()) {
							@if (!open()) {
								<div
									class="pgh row"
									style="flex-wrap: wrap"
								>
									Code tree
									<span class="grow"></span>
									<ng-container
										[ngTemplateOutlet]="testChips"
										[ngTemplateOutletContext]="{ $implicit: t.tests }"
									/>
								</div>
								<div class="pcard">
									<ng-container
										[ngTemplateOutlet]="controls"
										[ngTemplateOutletContext]="{ $implicit: t }"
									/>
								</div>
								<div
									class="plist"
									role="treegrid"
									aria-label="Code tree with coverage"
								>
									@for (row of rows(); track row.path) {
										<div
											class="li"
											role="row"
											tabindex="-1"
											style="grid-template-columns: minmax(0, 1fr) auto"
											[style.padding-left.px]="14 + row.depth * 14"
											[attr.data-path]="row.path"
											[attr.data-fresh]="fresh().has(row.path) || null"
											[attr.aria-expanded]="row.folder ? row.open : null"
											[attr.aria-level]="row.depth + 1"
											(click)="rowClick(row, $any($event).altKey || $any($event).shiftKey)"
										>
											<span>
												<span
													class="clamp"
													style="-webkit-line-clamp: 1"
												>
													{{ row.name }}
												</span>
												<small
													class="clamp"
													style="-webkit-line-clamp: 1"
												>
													{{ phoneMeta(row) }}
												</small>
											</span>
											@if (failedIn(row.path); as n) {
												<span class="chipg r">● {{ n }} failed</span>
											} @else {
												<span class="chev">{{ row.folder && row.open ? '⌄' : '›' }}</span>
											}
										</div>
									}
								</div>
							}
						} @else {
							<rc-k-panel
								title="Code tree"
								icon="tabler/folders"
							>
								<ng-container
									k-ch
									[ngTemplateOutlet]="testChips"
									[ngTemplateOutletContext]="{ $implicit: t.tests }"
								/>
								<ng-container
									[ngTemplateOutlet]="controls"
									[ngTemplateOutletContext]="{ $implicit: t }"
								/>
								<div style="overflow: hidden">
									<table
										class="tb"
										role="treegrid"
										aria-label="Code tree with coverage"
									>
										<thead>
											<tr>
												<th>Name</th>
												@if (!split()) {
													<th style="width: 140px">Statements</th>
												}
												<th>Stmts</th>
												<th>Branch</th>
												<th>Funcs</th>
												<th>Lines</th>
												@if (compared()) {
													<th
														title="Change in statements covered since the run compared with"
													>
														Δ
													</th>
												}
											</tr>
										</thead>
										<tbody>
											@for (row of rows(); track row.path) {
												<tr
													tabindex="-1"
													style="cursor: pointer"
													[class.sel]="row.path === open()"
													[attr.data-path]="row.path"
													[attr.data-fresh]="fresh().has(row.path) || null"
													[attr.aria-expanded]="row.folder ? row.open : null"
													[attr.aria-level]="row.depth + 1"
													(click)="
														rowClick(row, $any($event).altKey || $any($event).shiftKey)
													"
												>
													<td [style.padding-left.px]="12 + row.depth * 14">
														<div
															class="row"
															style="gap: 8px; flex-wrap: wrap"
														>
															<i
																[class]="row.counts ? 'ic s' : 'ic s mute'"
																[rcIc]="
																	row.folder
																		? row.open
																			? 'tabler/folder-open'
																			: 'tabler/folder'
																		: 'tabler/file'
																"
															></i>
															<b [class.m]="!row.counts">{{ row.name }}</b>
															@if (row.path === '') {
																<span class="m">whole codebase</span>
															}
															@if (failedIn(row.path); as n) {
																<span class="chipg r">
																	● {{ n }} {{ n === 1 ? 'test' : 'tests' }} failed
																</span>
															}
														</div>
													</td>
													@if (!split()) {
														<td>
															@if (cells(row)[0]; as s) {
																<div [class]="s.tone === 'g' ? 'xmeter' : 'xmeter a'">
																	<i [style.width.%]="s.share"></i>
																</div>
															}
														</td>
													}
													@for (c of cells(row); track $index) {
														<td
															class="mono"
															style="font-size: 12px"
															[title]="c?.title ?? 'not measured'"
														>
															<span [class]="c ? 't' + c.tone : 'm'">
																{{ c ? c.text : '—' }}
															</span>
														</td>
													}
													@if (compared(); as before) {
														@let d = delta(row, before);
														<td
															class="mono"
															style="font-size: 12px"
														>
															<span [class]="deltaTone(d?.band)">
																{{ d?.text ?? '' }}
															</span>
														</td>
													}
												</tr>
											}
										</tbody>
									</table>
								</div>
							</rc-k-panel>
						}
						@if (open()) {
							<rc-coverage-file
								[answer]="fileQ.data()"
								[pending]="fileQ.isPending()"
								[failed]="fileQ.isError()"
								[tab]="paneTab()"
								[line]="line()"
								[repository]="
									chosen()?.source === 'ci' ? (ctx.repo()?.sourceCode?.repository ?? null) : null
								"
								[job]="runJob()"
								[runMessage]="runMessage()"
								(closed)="close()"
								(tabChange)="paneTab.set($event)"
								(goTo)="jump($event)"
								(runSpec)="runSpec($event)"
							/>
						}
					</div>
				}
			</rc-vendor-state>
		}

		<!-- The CI runs past the frames' count, one press away. -->
		<ng-template #moreRuns>
			@if (hiddenRuns() || allRuns()) {
				<button
					type="button"
					class="btn"
					[style.justify-content]="vp.phone() ? 'center' : null"
					[style.justify-self]="vp.phone() ? null : 'start'"
					(click)="allRuns.set(!allRuns())"
				>
					{{ allRuns() ? 'Show fewer runs' : 'Show ' + hiddenRuns() + ' more runs' }}
				</button>
			}
		</ng-template>

		<!--
			The honeycomb's pill, as R2 draws it: the floor every workspace must reach and the owner's rule for changed files
			(green while every workspace passed), then the failed tests in red when there are any.
		-->
		<ng-template
			#floorPills
			let-t
		>
			<span [class]="t.workspaces.every(passed) ? 'xpill tg' : 'xpill tr'">
				{{ t.floor === null ? '' : 'FLOOR ' + t.floor + ' · ' }}OWN FILES 100
			</span>
			@if (t.tests.failed) {
				<span class="xpill tr">{{ t.tests.failed }} FAILED · {{ t.tests.passed }} PASSED</span>
			}
		</ng-template>

		<!-- The run's tests, at the right of the tree's heading. -->
		<ng-template
			#testChips
			let-tests
		>
			<span [class]="tests.failed ? 'chipg r' : 'chipg g'">● {{ tests.failed }} failed</span>
			<span class="chipg m">{{ tests.passed }} passed · {{ tests.skipped }} skipped</span>
		</ng-template>

		<!-- What the tree shows: the switches, finding a file, comparing with another run, the slowest tests. -->
		<ng-template
			#controls
			let-t
		>
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				@for (f of flags; track f.key) {
					<button
						type="button"
						[class]="flagOn(f.key) ? 'chipg c' : 'chipg m'"
						[attr.aria-pressed]="flagOn(f.key)"
						(click)="setFlag(f.key)"
					>
						{{ f.label }}
					</button>
				}
				<button
					type="button"
					[class]="base() === 'commit' ? 'chipg c' : 'chipg m'"
					[attr.aria-pressed]="base() === 'commit'"
					(click)="pickBase('commit')"
				>
					Changed in this commit
				</button>
				@if (mainBranch(); as main) {
					<button
						type="button"
						[class]="base() === main ? 'chipg c' : 'chipg m'"
						[attr.aria-pressed]="base() === main"
						(click)="pickBase(main)"
					>
						Changed since {{ main }}
					</button>
				}
				<button
					type="button"
					[class]="showSlow() ? 'chipg c' : 'chipg m'"
					[attr.aria-pressed]="showSlow()"
					(click)="showSlow.set(!showSlow())"
				>
					Slowest tests
				</button>
			</div>
			<div
				class="row"
				style="flex-wrap: wrap; align-items: end"
			>
				<div
					class="fld"
					style="flex: 1 1 200px; min-width: 0"
				>
					<label for="rc-coverage-find">Find a file · press /</label>
					<input
						#find
						id="rc-coverage-find"
						class="in"
						aria-label="Find a file"
						placeholder="Find a file"
						[value]="query()"
						(input)="query.set($any($event.target).value)"
					/>
				</div>
				<div
					class="fld"
					style="flex: 1 1 200px; min-width: 0"
				>
					<label for="rc-coverage-compare">Compare with</label>
					<select
						id="rc-coverage-compare"
						class="in"
						aria-label="Compare with"
						(change)="pickCompare($any($event.target).value)"
					>
						<option
							value=""
							[selected]="!compareWith()"
						>
							nothing
						</option>
						@for (o of compareChoices(); track o.value) {
							<option
								[value]="o.value"
								[selected]="o.value === compareWith()"
							>
								{{ o.label }}
							</option>
						}
					</select>
				</div>
				<button
					type="button"
					class="btn"
					title="Open every folder that is below 100%"
					(click)="openEveryGap()"
				>
					Open every gap
				</button>
			</div>
			@if (compareWith() && compareQ.isPending()) {
				<div
					class="t m"
					style="font-size: 13px"
				>
					Reading the run to compare with…
				</div>
			}
			@if (showSlow()) {
				<span class="lbl">Slowest test files · this run</span>
				@if (t.tests.slowest.length) {
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						@for (s of t.tests.slowest; track s.file) {
							<dt>{{ s.file }}</dt>
							<dd>{{ seconds(s.ms) }}</dd>
						}
					</dl>
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						This run kept no test times.
					</div>
				}
			}
		</ng-template>
	`,
})
export class CoverageScreen {
	/** The page's tab: the tree or the map. */
	readonly tab = input<string>('tree');

	protected readonly api = inject(ConsoleApi);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	protected readonly pickGrid = PICK_GRID;
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	protected readonly when = when;
	protected readonly runWords: Record<string, string> = {
		passed: 'tests passed',
		failed: 'tests failed',
		running: 'still running',
		'no-reports': 'no reports kept',
	};
	protected readonly flags: { key: Flag; label: string }[] = [
		{ key: 'below', label: 'Below 100%' },
		{ key: 'measured', label: 'Measured only' },
		{ key: 'low', label: 'Lowest first' },
	];

	private readonly picked = signal<{ source: CoverageSource; run: string } | null>(null);
	protected readonly base = signal<string | null>(null);
	protected readonly expanded = signal<ReadonlySet<string>>(new Set(['']));
	protected readonly fresh = signal<ReadonlySet<string>>(new Set());
	protected readonly open = signal<string | null>(this.route.snapshot?.queryParamMap.get('file') ?? null);
	protected readonly line = signal<{ n: number } | null>(lineFrom(this.route.snapshot?.queryParamMap.get('line')));
	protected readonly paneTab = signal<CoverageTab>('lines');
	protected readonly below = signal(false);
	protected readonly measured = signal(false);
	protected readonly low = signal(false);
	protected readonly query = signal('');
	protected readonly mapFocus = signal('');
	/** A workspace that reached the floor and passed its tests. */
	protected readonly passed = (w: { passed: boolean }): boolean => w.passed;
	private readonly findBox = viewChild<ElementRef<HTMLInputElement>>('find');
	private readonly fileView = viewChild(CoverageFile);
	/** The project and repository this screen reads. */
	private readonly ids = (): [string, string] => [this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''];
	private readonly branches = injectDefaultBranch();

	protected readonly runsQ = injectQuery(() => ({
		queryKey: ['coverage', 'runs', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.coverageRuns(...this.ids()),
		refetchInterval: 60_000,
	}));
	protected readonly ciRuns = computed(() =>
		(this.runsQ.data()?.ci ?? []).filter((r) => r.state === 'passed' || r.state === 'failed'),
	);
	protected readonly chosen = computed(() => this.picked() ?? firstRun(this.runsQ.data()));
	protected readonly mainBranch = computed(() => this.branches.data()?.defaultBranch ?? null);
	/** The approved frame's choices: a CI run (the newest), this Mac, then each CI run of the list. */
	protected readonly choices = computed<SourceChoice[]>(() => {
		const runs = this.runsQ.data();
		const c = this.chosen();
		const mac = runs?.mac;
		return [
			{
				key: 'ci',
				title: 'CI run',
				meta: '',
				on: c?.source === 'ci',
				off: !this.ciRuns().length,
				pick: () => this.pickSource('ci'),
			},
			{
				key: 'mac',
				title: 'This Mac',
				meta: mac
					? `${mac.ref || 'this copy'}${mac.sha ? ` · ${mac.sha.slice(0, 8)}` : ''} · measured ${when(mac.finishedAt)}${mac.uncommitted ? ' · with uncommitted changes' : ''}`
					: (runs?.macMessage ?? ''),
				on: c?.source === 'mac',
				off: !mac,
				pick: () => this.pickSource('mac'),
			},
			...this.shownRuns().map((r) => ({
				key: r.id,
				title: `${r.ref} · ${r.sha.slice(0, 8)} · ${r.title}`,
				meta: `${this.runWords[r.state]}${r.finishedAt ? ` · ${when(r.finishedAt)}` : ''}`,
				on: c?.source === 'ci' && c.run === r.id,
				off: r.state === 'running' || r.state === 'no-reports',
				pick: () => this.pickRun(r.id),
			})),
		];
	});
	/** All CI runs, or as many as the approved frames show (six on a desktop, four on the phone) and the chosen one. */
	protected readonly allRuns = signal(false);
	protected readonly shownRuns = computed(() => {
		const all = this.runsQ.data()?.ci ?? [];
		if (this.allRuns()) return all;
		const c = this.chosen();
		const count = this.vp.phone() ? 4 : 6;
		return all.filter((r, i) => i < count || (c?.source === 'ci' && c.run === r.id));
	});
	protected readonly hiddenRuns = computed(() => (this.runsQ.data()?.ci.length ?? 0) - this.shownRuns().length);
	/** A choice that can be made. */
	protected choose(o: SourceChoice): void {
		if (!o.off) o.pick();
	}
	/** Nothing to show yet: the amber banner with what each source said. */
	protected readonly noneBlocks = computed<KitBlock[]>(() => {
		const runs = this.runsQ.data();
		if (!this.runsQ.isSuccess() || this.chosen()) return [];
		const why = [runs?.ciMessage, runs?.macMessage].filter(Boolean).join(' ');
		return [{ k: 'banner', tone: 'a', t: `No coverage to show yet. ${why}`.trim() }];
	});
	/** A file is open beside the tree or the map (on the phone it takes the tree's place instead). */
	protected readonly split = computed(() => !!this.open() && !this.vp.phone());

	/* ----- slowest tests and comparing two runs ----- */
	protected readonly showSlow = signal(false);
	/** The run compared with: a CI run's id or 'mac'. */
	protected readonly compareWith = signal<string | null>(null);
	protected readonly compareChoices = computed(() => {
		const c = this.chosen();
		const runs = this.ciRuns()
			.filter((r) => !(c?.source === 'ci' && c.run === r.id))
			.map((r) => ({ value: r.id, label: `${r.ref} · ${r.sha.slice(0, 8)} · ${r.title}` }));
		return this.runsQ.data()?.mac && c?.source !== 'mac' ? [...runs, { value: 'mac', label: 'This Mac' }] : runs;
	});
	protected readonly compareQ = injectQuery(() => {
		const w = this.compareWith();
		const source = w === 'mac' ? 'mac' : 'ci';
		return {
			// the same key as the tree's own read, so a run read before answers at once
			queryKey: ['coverage', 'tree', this.ctx.projectId(), this.ctx.repoId(), source, w, null],
			queryFn: () => this.api.coverageTree(...this.ids(), { source, run: w as string, base: null }),
			enabled: !!w,
			staleTime: source === 'ci' ? Infinity : 30_000,
		};
	});
	/** Every path's counts in the run compared with, once it is read. */
	protected readonly compared = computed(() => {
		const a = this.compareQ.data();
		return this.compareWith() && a?.state === 'ok' ? countsByPath(a.data.tree) : null;
	});
	protected delta(row: CoverageRow, before: Map<string, Counts>) {
		return deltaOf(row.counts, before.get(row.path));
	}
	protected pickCompare(value: string): void {
		this.compareWith.set(value || null);
	}
	protected seconds(ms: number): string {
		return `${(ms / 1000).toFixed(1)} s`;
	}

	/* ----- Run on This Mac ----- */
	private readonly runWatch = signal<string | null>(null);
	protected readonly runMessage = signal('');
	private readonly runQ = injectQuery(() => ({
		queryKey: ['job', this.runWatch()],
		queryFn: () => this.api.job(this.runWatch() as string),
		enabled: !!this.runWatch(),
		refetchInterval: (q: { state: { data?: Job } }) => pollWhileRunning(q.state.data),
	}));
	protected readonly runJob = computed(() => this.runQ.data() ?? null);
	/** Runs one test file on this Mac after the PIN; its log shows in the file's Tests tab. */
	async runSpec(request: { spec: string; pin: string }): Promise<void> {
		this.runMessage.set('');
		try {
			const job = await this.api.runLocal('test-file', request.pin, { path: request.spec });
			this.runWatch.set(job.id);
		} catch (err) {
			this.runMessage.set((err as Error).message);
		}
	}

	protected readonly treeQ = injectQuery(() => {
		const c = this.chosen();
		return {
			queryKey: ['coverage', 'tree', this.ctx.projectId(), this.ctx.repoId(), c?.source, c?.run, this.base()],
			// runs only once a run is chosen (enabled below)
			queryFn: () => this.api.coverageTree(...this.ids(), { ...(c as Chosen), base: this.base() }),
			enabled: !!c,
			staleTime: c?.source === 'ci' ? Infinity : 30_000,
		};
	});
	protected readonly tree = computed(() => {
		const a = this.treeQ.data();
		return a?.state === 'ok' ? a.data : null;
	});
	protected readonly fileQ = injectQuery(() => {
		const c = this.chosen();
		const path = this.open();
		return {
			queryKey: [
				'coverage',
				'file',
				this.ctx.projectId(),
				this.ctx.repoId(),
				c?.source,
				c?.run,
				path,
				this.base(),
			],
			// runs only once a run is chosen and a file is open (enabled below)
			queryFn: () =>
				this.api.coverageFile(...this.ids(), { ...(c as Chosen), base: this.base(), path: path as string }),
			enabled: !!c && !!path,
			staleTime: c?.source === 'ci' ? Infinity : 30_000,
		};
	});

	protected readonly rows = computed(() => {
		const t = this.tree();
		if (!t) return [];
		return visibleRows(t.tree, {
			expanded: this.expanded(),
			below: this.below(),
			measured: this.measured(),
			low: this.low(),
			query: this.query(),
			only: t.changed ? new Set(t.changed.files.map((f) => f.path)) : null,
		});
	});
	protected readonly patch = computed(() =>
		(this.tree()?.changed?.files ?? []).reduce(
			(a, f) => ({ run: a.run + f.run.length, missed: a.missed + f.missed.length }),
			{
				run: 0,
				missed: 0,
			},
		),
	);
	/** The whole codebase's four figures (the approved frames' row of four). */
	protected readonly tiles = computed(() => {
		const t = this.tree();
		if (!t) return [];
		const c = t.tree.c ?? [0, 0, 0, 0, 0, 0, 0, 0];
		return COVERAGE_METRICS.map((metric, i) => {
			const share = metricShare(c, metric);
			return {
				label: metric.charAt(0).toUpperCase() + metric.slice(1),
				text: `${shareText(share)}%`,
				detail: `${c[i * 2]} of ${c[i * 2 + 1]} · whole codebase`,
			};
		});
	});
	/** The frames draw the four figures in cyan whatever their band (the tree colours each row's numbers). */
	protected readonly statBlocks = computed<KitBlock[]>(() =>
		this.tiles().map((m) => ({ k: 'stat', label: m.label, value: m.text, sub: m.detail })),
	);
	/** The changed lines that ran, as a banner: green when every one ran, red when some never did. */
	protected readonly changedBlocks = computed<KitBlock[]>(() => {
		const ch = this.tree()?.changed;
		if (!ch) return [];
		const p = this.patch();
		const missed = p.missed
			? ` ${p.missed} changed lines no test ran: the project's rule is that every change keeps its own code at 100%.`
			: '';
		return [
			{
				k: 'banner',
				tone: p.missed ? 'r' : 'g',
				t: `${p.run} of ${p.run + p.missed} changed lines ran (${ch.label}, ${ch.files.length} measured files).${missed}`,
			},
		];
	});
	private readonly failedByDir = computed(
		() => new Map((this.tree()?.workspaces ?? []).filter((w) => w.failed).map((w) => [w.dir, w.failed])),
	);

	/** The four numbers of a row, as shown. */
	protected cells(row: CoverageRow) {
		const c = row.counts;
		return COVERAGE_METRICS.map((metric, i) => {
			if (!c) return null;
			const share = metricShare(c, metric);
			return {
				share,
				text: shareText(share),
				tone: bandTone(coverageBand(share)),
				title: `${c[i * 2]} of ${c[i * 2 + 1]} ${metric}`,
			};
		});
	}
	/** A row's figures on the phone, one line under its name. */
	protected phoneMeta(row: CoverageRow): string {
		const c = row.counts;
		if (!c) return 'not measured';
		const before = this.compared();
		const d = before ? this.delta(row, before) : null;
		const figures = COVERAGE_METRICS.map((m) => `${m.charAt(0).toUpperCase()} ${shareText(metricShare(c, m))}`);
		return `${figures.join(' · ')}${d ? ` · Δ ${d.text}` : ''}`;
	}
	/** A change since the run compared with: up green, down red, the same muted. */
	protected deltaTone(band: 'ok' | 'red' | 'muted' | undefined): string {
		return band === 'ok' ? 'tg' : band === 'red' ? 'tr' : 'm';
	}
	protected failedIn(path: string): number {
		return this.failedByDir().get(path) ?? 0;
	}
	protected flagOn(flag: Flag): boolean {
		return this[flag]();
	}

	protected pickSource(source: CoverageSource): void {
		if (source === 'mac') this.picked.set({ source, run: 'mac' });
		else this.picked.set({ source, run: this.ciRuns()[0]?.id ?? '' });
	}
	protected pickRun(run: string): void {
		this.picked.set({ source: 'ci', run });
	}
	protected pickBase(base: string): void {
		this.base.update((b) => (b === base ? null : base));
	}
	protected setFlag(flag: Flag): void {
		this[flag].update((v) => !v);
	}

	/** Opens or closes a folder; alt- or shift-click also opens every folder below it that has a gap. */
	toggle(path: string, deep = false): void {
		const before = new Set(this.rows().map((r) => r.path));
		const ex = new Set(this.expanded());
		if (ex.has(path)) {
			for (const p of ex) if (p === path || p.startsWith(`${path}/`) || path === '') ex.delete(p);
		} else {
			ex.add(path);
			const t = this.tree();
			if (deep && t)
				for (const p of foldersWithGaps(t.tree))
					if (p === path || p.startsWith(`${path}/`) || path === '') ex.add(p);
		}
		this.expanded.set(ex);
		this.fresh.set(
			new Set(
				this.rows()
					.map((r) => r.path)
					.filter((p) => !before.has(p)),
			),
		);
	}
	protected rowClick(row: CoverageRow, deep: boolean): void {
		if (row.folder) this.toggle(row.path, deep);
		else this.openFile(row.path);
	}
	protected openEveryGap(): void {
		const t = this.tree();
		if (t) this.expanded.set(foldersWithGaps(t.tree));
	}

	/** Opens a file at the side (at a line, when given), with the folders above it open. */
	openFile(path: string, line: number | null = null, tab: CoverageTab = 'lines'): void {
		this.expanded.update((ex) => new Set([...ex, ...foldersAbove(path)]));
		this.open.set(path);
		this.paneTab.set(tab);
		this.line.set(line ? { n: line } : null);
		this.address(path, line);
	}
	protected jump(j: CoverageJump): void {
		if (j.path !== this.open()) {
			this.openFile(j.path, j.line, j.tab ?? 'lines');
			return;
		}
		this.paneTab.set(j.tab ?? this.paneTab());
		this.line.set({ n: j.line });
		this.address(j.path, j.line);
	}
	close(): void {
		this.open.set(null);
		this.line.set(null);
		this.address(null, null);
	}
	/** The open file and line in the address, so a link opens the same view. */
	private address(file: string | null, line: number | null): void {
		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: { file, line },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
	}

	/** Keys: / finds a file; Esc closes the file; n and p step through gaps; t shows its tests; arrows move in the tree. */
	keys(event: KeyboardEvent): void {
		const target = event.target as HTMLElement;
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') {
			if (event.key === 'Escape') target.blur();
			return;
		}
		if (event.key === '/') {
			event.preventDefault();
			this.findBox()?.nativeElement.focus();
		} else if (event.key === 'Escape' && this.open()) this.close();
		else if (event.key === 'n' && this.open()) this.fileView()?.step(1);
		else if (event.key === 'p' && this.open()) this.fileView()?.step(-1);
		else if (event.key === 't' && this.open()) this.paneTab.set('tests');
		else {
			const row = target.closest<HTMLElement>('[data-path]');
			if (row) this.treeKey(event, row);
		}
	}
	private treeKey(event: KeyboardEvent, row: HTMLElement): void {
		const path = row.dataset['path'] as string;
		const r = this.rows().find((x) => x.path === path);
		if (!r) return;
		const move = (el: Element | null) => (el as HTMLElement | null)?.focus();
		if (event.key === 'ArrowDown') move(row.nextElementSibling);
		else if (event.key === 'ArrowUp') move(row.previousElementSibling);
		else if (event.key === 'ArrowRight' && r.folder && !r.open) this.toggle(path);
		else if (event.key === 'ArrowLeft' && r.folder && r.open) this.toggle(path);
		else if (event.key === 'Enter' || event.key === ' ') this.rowClick(r, false);
		else return;
		event.preventDefault();
	}
}

/** A job is read again every 2 seconds until it has finished. */
export function pollWhileRunning(job: Job | undefined): number | false {
	return job && job.status !== 'running' && job.status !== 'stopping' ? false : 2000;
}

/** A line number from the address, or nothing. */
export function lineFrom(value: string | null | undefined): { n: number } | null {
	const n = Number(value);
	return Number.isInteger(n) && n > 0 ? { n } : null;
}
