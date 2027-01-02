import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	computed,
	effect,
	inject,
	input,
	signal,
	untracked,
} from '@angular/core';
import { Router } from '@angular/router';

import {
	indiaClock,
	indiaWords,
	type CloudRequest,
	type LayoutDone,
	type LayoutFile,
	type LayoutMoveStep,
	type LayoutPlanAnswer,
	type LayoutView,
} from '@saha-textile/release-console-contracts';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';

import { checkWord } from './fleet-restart';
import { LayoutAccept, LayoutCheck, LayoutMove, LayoutMoveTo, type MoveTarget } from './layout-dialogs';
import {
	DATA_PARTS,
	acceptedLine,
	changeRows,
	checkRows,
	createLine,
	createSub,
	dataPartsOn,
	draftNote,
	firewallRows,
	layoutStats,
	linkRows,
	memoryWords,
	moveDuring,
	movePart,
	moveProgress,
	moveRefusal,
	movesOf,
	movingLine,
	openWarnings,
	placements,
	serverCards,
	sizeWords,
	stepParts,
	stepWords,
	stopsOf,
	targetOff,
	watchRows,
	watchState,
	watchWords,
	type MoveProgress,
	type PartChip,
	type WatchState,
	list,
} from './layout-model';
import { PhoneTop } from './layout-phone-top';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { ThisDevice } from '../devices/this-device';
import { KitBlocks } from '../kit/blocks';
import { KitIconDirective } from '../kit/ic';
import { usePageActions } from '../kit/page-action';
import { KitBanner } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { Loading } from '../shared/loading';

import type { TitleButton } from './screen-page';

/** A step's number box, as the approved frames colour it: done green (the kit's), under way cyan, to come grey. */
const STEP_STYLE: Record<LayoutMoveStep['state'], string> = {
	done: '',
	now: 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)',
	failed: 'background:rgba(255,79,109,.14);color:var(--r);box-shadow:inset 0 0 0 1px rgba(255,79,109,.4)',
	todo: 'background:rgba(134,167,187,.12);color:var(--m)',
};
/** The dashed amber outline of a part that moves in this release (the brief's one custom style). */
export const MOVING_STYLE = 'outline:1px dashed var(--a);outline-offset:2px';

/** "2 Dec 09:12", in India's time. */
export function shortWhen(iso: string): string {
	return `${indiaWords(iso, { day: 'numeric', month: 'short' })} ${indiaClock(iso)}`;
}
/** A step's time on the right: when a finished step began, or how long the one under way has run. */
export function stepTime(state: LayoutMoveStep['state'], at: string | null, now: number): string {
	if (!at) return '';
	if (state !== 'now') return indiaClock(at);
	const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What one change said, for the banner over the screen. */
interface Said {
	tone: 'g' | 'r';
	t: string;
	url: string | null;
}
/** The device check open now, and what it does. */
interface Check {
	title: string;
	text: string;
	confirm: string;
	danger: boolean;
	run: (pin: string) => Promise<LayoutDone>;
	/** A change of servers that waits 5 seconds on the console's server (round-7 brief part A): its request. */
	cloud?: CloudRequest;
}

/**
 * Run › Layout (layouts brief 5NGCqfNLH7MksmZhHbceXP, approved 7 Dec 2026; frames D1–D7, P1–P3). One environment's
 * servers and their parts: drag a part's chip onto another server (on a phone, tap it: Move to…), see the plan, the
 * guideline checks and the Cloud Firewalls, accept a warning in writing (A10), save the layout with the device
 * check, and move the database, Redis or search with Move… (A6), following its seven steps.
 */
@Component({
	selector: 'rc-layout-screen',
	imports: [
		NgTemplateOutlet,
		KitBlocks,
		KitBanner,
		KitIconDirective,
		Loading,
		LayoutAccept,
		LayoutCheck,
		LayoutMove,
		LayoutMoveTo,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view.data(); as a) {
			@if (a.state !== 'ok') {
				<rc-k-blocks [blocks]="[{ k: 'banner', tone: a.state === 'error' ? 'r' : 'a', t: a.message }]" />
			} @else {
				@let v = a.data;
				@let ans = answer();
				@if (!vp.phone()) {
					<div
						class="legend m mono"
						style="font-size: 11px; margin-top: -6px"
					>
						{{ note() }}
					</div>
					<!-- E-D3: on the console's server, a new server's keys and names are made on the Mac. -->
					@if (macOnly()) {
						<rc-k-banner tone="c">
							<b class="tc">On the Mac only:</b>
							{{ macOnly() }}
						</rc-k-banner>
					}
				}
				@if (said(); as s) {
					<rc-k-banner
						[tone]="s.tone"
						[hasAct]="!!s.url"
					>
						{{ s.t }}
						@if (s.url) {
							<button
								k-act
								type="button"
								class="btn"
								(click)="openLink(s.url)"
							>
								Open ↗
							</button>
						}
					</rc-k-banner>
				}
				@for (p of ans?.problems ?? []; track $index) {
					<rc-k-banner tone="r">{{ p }}</rc-k-banner>
				}
				@if (tab() === 'plan') {
					@if (vp.phone()) {
						<div class="pgh">What this release changes</div>
						<div class="plist">
							@for (c of changes(); track $index) {
								<div
									class="li"
									style="grid-template-columns: minmax(0px, 1fr) auto"
								>
									<span>
										<span class="clamp">{{ c }}</span>
									</span>
									<span></span>
								</div>
							}
						</div>
						<div class="pgh">Checks</div>
						<div class="plist">
							@for (r of checks(); track $index) {
								<div
									class="li"
									style="grid-template-columns: minmax(0px, 1fr) auto"
								>
									<span>
										<span class="clamp">{{ r.what }}</span>
										@if (r.why) {
											<small class="clamp">{{ r.why }}</small>
										}
									</span>
									<span [class]="'chipg ' + r.tone">{{ r.result }}</span>
								</div>
							}
						</div>
					} @else {
						<div class="g2">
							<div class="card">
								<div class="ch">
									<i
										class="ic s"
										rcIc="tabler/git-compare"
									></i>
									What this release changes
									<span class="sp"></span>
									<span [class]="'chipg ' + (moveCount() ? 'a' : 'm')">{{ moveChip() }}</span>
								</div>
								<div>
									@for (c of changes(); track $index) {
										<div class="step">
											<span
												class="n"
												[style]="stepStyle.now"
											>
												•
											</span>
											<span>{{ c }}</span>
											<span class="xm tm"></span>
										</div>
									}
								</div>
							</div>
							<div class="card">
								<div class="ch">
									<i
										class="ic s"
										rcIc="tabler/shield-check"
									></i>
									Checks
									<span class="sp"></span>
									<span [class]="'chipg ' + checksChip().tone">{{ checksChip().t }}</span>
								</div>
								<div style="overflow: hidden">
									<table class="tb">
										<thead>
											<tr>
												<th>Check</th>
												<th>Result</th>
												<th>Why</th>
											</tr>
										</thead>
										<tbody>
											@for (r of checks(); track $index) {
												<tr>
													<td>
														<div class="clamp">
															<b>{{ r.what }}</b>
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">
															<span [class]="'chipg ' + r.tone">{{ r.result }}</span>
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">{{ r.why }}</div>
													</td>
												</tr>
											}
										</tbody>
									</table>
								</div>
							</div>
						</div>
					}
					<ng-container [ngTemplateOutlet]="linksCard" />
				} @else if (tab() === 'firewall') {
					@if (vp.phone()) {
						<div class="pgh">Cloud Firewalls · from the layout</div>
						<div class="plist">
							@for (f of firewalls(); track f.server) {
								<div
									class="li"
									style="grid-template-columns: minmax(0px, 1fr) auto"
								>
									<span>
										<span class="clamp">{{ f.server }}</span>
										<small class="clamp">{{ f.ports }} · {{ f.from }}</small>
									</span>
									<span></span>
								</div>
							}
						</div>
						<div class="pcard">
							<span class="t m">{{ sshWords }}</span>
						</div>
					} @else {
						<div class="card">
							<div class="ch">
								<i
									class="ic s"
									rcIc="tabler/wall"
								></i>
								Cloud Firewalls · from the layout
								<span class="sp"></span>
								<span class="chipg m">applied with your device check</span>
							</div>
							<div style="overflow: hidden">
								<table class="tb">
									<thead>
										<tr>
											<th>Server</th>
											<th>In</th>
											<th>From</th>
										</tr>
									</thead>
									<tbody>
										@for (f of firewalls(); track f.server) {
											<tr>
												<td>
													<div class="clamp">
														<b>{{ f.server }}</b>
													</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ f.ports }}</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ f.from }}</div>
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
								{{ sshWords }}
							</div>
						</div>
					}
					<ng-container [ngTemplateOutlet]="linksCard" />
				} @else {
					@if (progress(); as m) {
						@let w = watching();
						@let shopLine = movingLine(v.shop, during().words, vp.phone() ? m.safe : undefined);
						@if (vp.phone()) {
							<div class="pgh">
								Moving {{ m.part }} → {{ m.to }}{{ w ? '' : ' · step ' + (m.at + 1) + ' of 7' }}
							</div>
							<div class="plist">
								<!-- C-P1: in the watch, the switch, the watch and what is kept. -->
								@for (s of w ? m.run.steps.slice(4) : m.run.steps; track s.key) {
									@let parts = stepParts(s.words || wordsOf(s.key, m.part, m.from, m.to));
									@let failed = s.state === 'failed' || (s.key === 'watch' && !!w?.worse);
									<div
										class="li"
										style="grid-template-columns: minmax(0px, 1fr) auto"
									>
										<span>
											<span class="clamp">
												{{
													s.state === 'done'
														? '✓ '
														: failed
															? '✗ '
															: s.state === 'now'
																? '◐ '
																: ''
												}}{{ parts.name }}
											</span>
											<small class="clamp">
												{{ s.key === 'watch' && w ? watchDetail(w) : parts.detail }}
											</small>
										</span>
										@if (failed) {
											<span class="chipg r">failed</span>
										} @else if (s.state === 'done') {
											<span class="chipg g">done</span>
										} @else if (s.state === 'now') {
											<span class="chipg c">now</span>
										} @else {
											<span class="m">›</span>
										}
									</div>
								}
							</div>
							@if (w) {
								<div class="pgh">Since the switch, against the hour before</div>
								<div class="plist">
									@for (r of rows(); track r.name) {
										<div
											class="li"
											style="grid-template-columns: minmax(0px, 1fr) auto"
											[attr.title]="r.hover"
										>
											<span>
												<span class="clamp">{{ r.name }}</span>
												<small class="clamp">{{ r.since }} · before {{ r.before }}</small>
											</span>
											<span [class]="'chipg ' + r.chip.tone">{{ r.chip.t }}</span>
										</div>
									}
								</div>
								<div class="pcard">
									<span
										class="t"
										style="font-size: 13.5px"
									>
										{{ watchWords(m, w, true) }}
									</span>
								</div>
								@if (!w.worse) {
									<button
										type="button"
										class="btn"
										style="width: 100%; justify-content: center"
										(click)="openUndoWatch()"
									>
										Undo move · {{ method() }}
									</button>
								}
							} @else {
								<div
									class="pcard"
									style="grid-template-columns: auto minmax(0, 1fr); align-items: center"
								>
									<i
										[class]="shopLine.down ? 'ic r' : 'ic g'"
										[rcIc]="shopLine.down ? 'tabler/alert-circle' : 'tabler/circle-check'"
									></i>
									<span class="t">{{ shopLine.text }}</span>
								</div>
							}
							@if (m.safe) {
								<button
									type="button"
									class="btn d"
									style="width: 100%; justify-content: center"
									(click)="openStop()"
								>
									Stop and put back
								</button>
							}
						} @else {
							<div
								class="card"
								style="border-color: rgba(94, 214, 255, 0.5)"
							>
								<div class="ch">
									<i
										class="ic s"
										rcIc="tabler/arrows-exchange"
									></i>
									Moving {{ m.part }} → {{ m.to }}
									<span class="sp"></span>
									@if (w?.worse) {
										<span class="chipg r">putting it back</span>
									} @else {
										@if (m.run.waiting) {
											<span class="chipg a">waiting for your approval</span>
										}
										<span class="chipg c">step {{ m.at + 1 }} of 7</span>
										@if (w) {
											<span class="chipg c">watching · {{ w.left }} min left</span>
										}
										@if (m.safe) {
											<span class="chipg g">safe until step 5</span>
										}
									}
								</div>
								<div>
									@for (s of m.run.steps; track s.key; let i = $index) {
										@let failed = s.state === 'failed' || (s.key === 'watch' && !!w?.worse);
										<div class="step">
											<span
												class="n"
												[style]="stepStyle[failed ? 'failed' : s.state]"
											>
												{{
													failed
														? '✗'
														: s.state === 'done'
															? '✓'
															: s.state === 'now'
																? '◐'
																: i + 1
												}}
											</span>
											<span>
												{{
													s.key === 'watch' && w
														? watchStep(w)
														: s.words || wordsOf(s.key, m.part, m.from, m.to)
												}}
											</span>
											<span class="xm tm">
												{{ s.key === 'watch' && w ? watchTime(w) : timeOf(s.state, s.at) }}
											</span>
										</div>
									}
								</div>
								<div
									class="xmeter"
									[class.a]="!!w?.worse"
								>
									<i [style.width.%]="m.percent"></i>
								</div>
								@if (w) {
									<div
										class="t m"
										style="font-size: 13px; font-weight: 600"
									>
										{{ watchWords(m, w, false) }}
									</div>
									<table class="tb">
										<thead>
											<tr>
												<th></th>
												<th>Since the switch</th>
												<th>The hour before</th>
												<th></th>
											</tr>
										</thead>
										<tbody>
											@for (r of rows(); track r.name) {
												<tr [attr.title]="r.hover">
													<td>
														<div class="clamp">
															<b>{{ r.name }}</b>
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">{{ r.since }}</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">{{ r.before }}</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">
															<span [class]="'chipg ' + r.chip.tone">{{ r.chip.t }}</span>
														</div>
													</td>
												</tr>
											}
										</tbody>
									</table>
								}
								<div
									class="card"
									style="grid-template-columns: auto minmax(0, 1fr); align-items: center; padding: 10px 14px"
								>
									<i
										[class]="during().alert || shopLine.down ? 'ic r' : 'ic g'"
										[rcIc]="
											during().alert || shopLine.down
												? 'tabler/alert-circle'
												: 'tabler/circle-check'
										"
									></i>
									<span class="t">{{ shopLine.text }}</span>
								</div>
								@if (m.safe) {
									<div
										class="row"
										style="justify-content: flex-end"
									>
										<button
											type="button"
											class="btn d"
											(click)="openStop()"
										>
											Stop and put back
										</button>
									</div>
								} @else if (w && !w.worse) {
									<div
										class="row"
										style="justify-content: flex-end"
									>
										<button
											type="button"
											class="btn"
											(click)="openUndoWatch()"
										>
											Undo move · {{ method() }}
										</button>
									</div>
								}
							</div>
						}
					} @else if (!vp.phone()) {
						<div class="g4">
							@for (s of stats(); track s.label) {
								<div class="card">
									<div class="xk">
										<span class="l">{{ s.label }}</span>
										<span [class]="'n t' + s.tone">{{ s.value }}</span>
										<span class="d tm">{{ s.sub }}</span>
									</div>
								</div>
							}
						</div>
					}
					@if (refused(); as r) {
						<rc-k-banner tone="r">{{ r }}</rc-k-banner>
					}
					@for (f of stops(); track f.wording) {
						<rc-k-banner tone="r">{{ f.wording }} The plan stops here: change the layout.</rc-k-banner>
					}
					@if (!progress() || !vp.phone()) {
						@if (warnings()[0]; as w) {
							@if (vp.phone()) {
								<rc-k-banner tone="a">
									{{ warnings().length }} {{ warnings().length > 1 ? 'warnings' : 'warning' }}:
									{{ w.wording }}
								</rc-k-banner>
							} @else if (!progress()) {
								<rc-k-banner
									tone="a"
									[hasAct]="true"
								>
									{{ w.wording }} The layout works, but worse than recommended.
									<button
										k-act
										type="button"
										class="btn"
										(click)="accepting.set(true)"
									>
										Accept…
									</button>
								</rc-k-banner>
							}
						}
					}
					@if (vp.phone()) {
						@if (!progress()) {
							@for (c of cards(); track c.name) {
								<div class="pgh">
									{{ c.name }}{{ c.isNew ? ' · new' : '' }}
									<small
										class="m"
										style="font-weight: 400"
									>
										{{ c.summary }}
									</small>
								</div>
								<div class="plist">
									@for (chip of phoneChips(c.chips); track chip.text) {
										<div
											class="li"
											style="grid-template-columns: minmax(0px, 1fr) auto"
											[attr.role]="chip.kind !== 'plan' ? 'button' : null"
											[attr.tabindex]="chip.kind !== 'plan' ? 0 : null"
											(click)="tap(chip, c.name)"
											(keydown.enter)="tap(chip, c.name)"
										>
											<span>
												<span class="clamp">{{ chip.text }}</span>
												<small class="clamp">
													{{
														chip.kind === 'plan'
															? 'added by the plan'
															: chip.kind === 'part'
																? 'tap · Move to…'
																: 'moves in this release'
													}}
												</small>
											</span>
											@if (chip.kind === 'plan') {
												<span></span>
											} @else if (chip.kind === 'part') {
												<span class="m">›</span>
											} @else {
												<span class="chipg a">moving</span>
											}
										</div>
									}
									<!-- Layout-server brief P3: a server of the branch's layout with no droplet yet. -->
									@if (c.create; as cr) {
										<div
											class="li"
											style="grid-template-columns: minmax(0px, 1fr) auto"
											role="button"
											tabindex="0"
											(click)="createServer(c.name)"
											(keydown.enter)="createServer(c.name)"
										>
											<span>
												<span class="clamp">Create this server</span>
												<small class="clamp">{{ createSub(cr) }}</small>
											</span>
											<span class="m">›</span>
										</div>
									}
								</div>
							}
							@if (macOnly()) {
								<div
									class="pcard"
									style="grid-template-columns: auto minmax(0, 1fr); align-items: start"
								>
									<span class="chipg m">On the Mac only</span>
									<span
										class="t"
										style="font-size: 13.5px"
									>
										{{ macOnly() }}
									</span>
								</div>
							}
							<button
								type="button"
								class="btn p"
								style="width: 100%; justify-content: center"
								[disabled]="!canSave() || !!macOnly()"
								(click)="startSave()"
							>
								Save layout · device check
							</button>
						}
					} @else {
						<div class="g2">
							@for (c of cards(); track c.name) {
								<div
									class="card"
									[class.hot]="c.hot"
									(dragover)="$event.preventDefault()"
									(drop)="drop($event, c.name)"
								>
									<div class="ch">
										<i
											class="ic s"
											rcIc="tabler/server-2"
										></i>
										{{ c.name }}
										<span class="sp"></span>
										@for (t of c.tags; track t.t) {
											<span
												[class]="'chipg ' + t.tone"
												[attr.title]="t.title ?? null"
											>
												{{ t.t }}
											</span>
										}
									</div>
									<div
										class="row"
										style="flex-wrap: wrap; gap: 6px"
									>
										@for (chip of c.chips; track chip.text) {
											@if (chip.kind === 'plan') {
												<span
													class="chipg m"
													title="added by the plan"
												>
													{{ chip.text }}
												</span>
											} @else if (chip.kind === 'part') {
												<span
													class="chipg c"
													draggable="true"
													style="cursor: grab"
													(dragstart)="dragStart($event, chip.part, c.name)"
												>
													<i
														class="ic s"
														rcIc="tabler/grip-vertical"
													></i>
													{{ chip.text }}
												</span>
											} @else {
												<span
													class="chipg a"
													[style]="movingStyle"
													[attr.draggable]="chip.kind === 'moving' ? 'true' : null"
													(dragstart)="dragStart($event, chip.part, c.name)"
												>
													{{ chip.text }}
												</span>
											}
										}
									</div>
									@if (c.facts && c.facts.cpu !== null) {
										<div
											style="display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 6px 10px; align-items: center; font: 11px var(--f-mono)"
										>
											<span class="m">CPU</span>
											<div class="xmeter"><i [style.width.%]="c.facts.cpu"></i></div>
											<span>{{ c.facts.cpu }}%</span>
											<span class="m">RAM</span>
											<div
												class="xmeter"
												[class.a]="(c.facts.ram ?? 0) > 80"
											>
												<i [style.width.%]="c.facts.ram ?? 0"></i>
											</div>
											<span>{{ c.facts.ram ?? 0 }}%</span>
										</div>
									} @else if (c.create || !c.accepted.length) {
										<div
											class="t m"
											style="font-size: 13px"
										>
											{{
												c.create
													? createLine(c.create)
													: c.isNew
														? 'New: its first part arrives with this release. Its figures start once its agent sends.'
														: 'Its figures start once its agent sends.'
											}}
										</div>
									}
									<!-- B-D1: each warning accepted in writing, with its date, reason and how it ends. -->
									@for (a of c.accepted; track a.warning) {
										<div
											class="t m"
											style="font-size: 13px"
										>
											{{ acceptedLine(a) }}
										</div>
									}
									<!-- Layout-server brief L2: Create this server takes Move a part…'s place. -->
									@if (c.canMove && !c.create) {
										<div
											class="row"
											style="justify-content: flex-end"
										>
											<button
												type="button"
												class="btn"
												(click)="openMove(c.name)"
											>
												<i
													class="ic s"
													rcIc="tabler/arrows-exchange"
												></i>
												Move a part…
											</button>
										</div>
									}
									<!-- Layout-server brief L2: Create droplet opens with this server's chip chosen. -->
									@if (c.create) {
										<div
											class="row"
											style="justify-content: flex-end"
										>
											<button
												type="button"
												class="btn"
												(click)="createServer(c.name)"
											>
												<i
													class="ic s"
													rcIc="tabler/plus"
												></i>
												Create this server
											</button>
										</div>
									}
								</div>
							}
						</div>
						<div class="row">
							<button
								type="button"
								class="btn"
								(click)="createServer()"
							>
								<i
									class="ic s"
									rcIc="tabler/plus"
								></i>
								Create a server
							</button>
							<span
								class="legend m mono"
								style="font-size: 11px"
							>
								Drag a part's chip onto another server. A dashed amber outline marks a part that moves
								in this release. The database, Redis and search move only with Move….
							</span>
						</div>
					}
					@if (v.kept.length) {
						@if (vp.phone()) {
							<div class="pgh">Old copies kept</div>
							<div class="plist">
								@for (k of v.kept; track k.part) {
									<div
										class="li"
										style="grid-template-columns: minmax(0px, 1fr) auto"
									>
										<span>
											<span class="clamp">{{ k.part }}</span>
											<small class="clamp">
												{{ k.from }} → {{ k.to }} · {{ when(k.movedAt) }} ·
												{{ k.sizeGb === null ? '' : sizeWords(k.sizeGb) + ' · '
												}}{{ removable(k.removableAt) }}
											</small>
										</span>
										<button
											type="button"
											[class]="ripe(k.removableAt) ? 'btn d' : 'btn'"
											(click)="openCopy(k.part, ripe(k.removableAt))"
										>
											{{ ripe(k.removableAt) ? 'Remove old copy · PIN' : 'Undo move · PIN' }}
										</button>
									</div>
								}
							</div>
						} @else {
							<div class="card">
								<div class="ch">
									<i
										class="ic s"
										rcIc="tabler/archive"
									></i>
									Old copies kept
									<span class="sp"></span>
									<span class="chipg m">7 days each</span>
								</div>
								<div style="overflow: hidden">
									<table class="tb">
										<thead>
											<tr>
												<th>Part</th>
												<th>Moved</th>
												<th>Old copy</th>
												<th>Removable</th>
												<th></th>
											</tr>
										</thead>
										<tbody>
											@for (k of v.kept; track k.part) {
												<tr>
													<td>
														<div class="clamp">
															<b>{{ k.part }}</b>
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">
															{{ k.from }} → {{ k.to }} · {{ when(k.movedAt) }}
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">
															{{ k.from }} · stopped{{
																k.sizeGb === null ? '' : ' · ' + sizeWords(k.sizeGb)
															}}
														</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">{{ removable(k.removableAt) }}</div>
													</td>
													<td
														class="mono"
														style="font-size: 12px"
													>
														<div class="clamp">
															<button
																type="button"
																[class]="ripe(k.removableAt) ? 'btn d' : 'btn'"
																(click)="openCopy(k.part, ripe(k.removableAt))"
															>
																{{
																	ripe(k.removableAt)
																		? 'Remove old copy · PIN'
																		: 'Undo move · PIN'
																}}
															</button>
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
									Undo after the watch starts the old copy as it was when the move was kept: what was
									written since is only on the new server. The console asks before removing, with your
									device check.
								</div>
							</div>
						}
					}
				}
				<ng-template #linksCard>
					@if (vp.phone()) {
						<div class="pgh">Links between servers</div>
						<div class="plist">
							@for (l of links(); track $index) {
								<div
									class="li"
									style="grid-template-columns: minmax(0px, 1fr) auto"
								>
									<span>
										<span class="clamp">{{ l.from }} → {{ l.reaches }}</span>
										<small class="clamp">{{ l.as }} · {{ l.port }}</small>
									</span>
									<span></span>
								</div>
							} @empty {
								<div
									class="li"
									style="grid-template-columns: minmax(0px, 1fr) auto"
								>
									<span>
										<span class="clamp">{{ oneServer }}</span>
									</span>
									<span></span>
								</div>
							}
						</div>
					} @else {
						<div class="card">
							<div class="ch">
								<i
									class="ic s"
									rcIc="tabler/route"
								></i>
								Links between servers
								<span class="sp"></span>
								<span class="chipg m">TLS both ways · private network</span>
							</div>
							<div style="overflow: hidden">
								<table class="tb">
									<thead>
										<tr>
											<th>From</th>
											<th>Reaches</th>
											<th>As</th>
											<th>Port</th>
											<th>Firewall</th>
										</tr>
									</thead>
									<tbody>
										@for (l of links(); track $index) {
											<tr>
												<td>
													<div class="clamp">
														<b>{{ l.from }}</b>
													</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ l.reaches }}</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ l.as }}</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ l.port }}</div>
												</td>
												<td
													class="mono"
													style="font-size: 12px"
												>
													<div class="clamp">{{ l.firewall }}</div>
												</td>
											</tr>
										} @empty {
											<tr>
												<td colspan="5">
													<div class="clamp">
														<b>{{ oneServer }}</b>
													</div>
												</td>
											</tr>
										}
									</tbody>
								</table>
							</div>
						</div>
					}
				</ng-template>
				@if (accepting() && warnings().length) {
					<rc-layout-accept
						[label]="v.label"
						[warnings]="warnings()"
						[layout]="ans?.layout ?? null"
						[base]="base()"
						[save]="acceptAndSave"
						(closed)="accepting.set(false)"
					/>
				}
				@if (moving(); as mv) {
					<rc-layout-move
						[phone]="vp.phone()"
						[server]="mv.server"
						[environment]="v.target"
						[parts]="partsOn(mv.server)"
						[first]="mv.part"
						[targetsOf]="targetsOf"
						[refusalOf]="refusalOf"
						[sizes]="v.dataGb"
						[quiet]="v.quiet"
						[base]="base()"
						[run]="startMove"
						(closed)="moving.set(null)"
					/>
				}
				@if (movingTo(); as mt) {
					<rc-layout-move-to
						[part]="mt.part"
						[from]="mt.server"
						[servers]="serverChoices()"
						(moved)="movingTo.set(null); place(mt.part, $event, mt.server)"
						(closed)="movingTo.set(null)"
					/>
				}
				@if (check(); as ch) {
					<rc-layout-check
						[title]="ch.title"
						[text]="ch.text"
						[confirm]="ch.confirm"
						[danger]="ch.danger"
						[cloud]="ch.cloud ?? null"
						[run]="runCheck"
						(closed)="check.set(null)"
					/>
				}
			}
		} @else {
			<rc-loading what="Reading the layout, its plan and the servers…" />
		}
	`,
})
export class LayoutScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	private readonly queries = inject(QueryClient);
	/** The screen page's phone top: P3 draws only the title over a move under way. */
	private readonly phoneTop = inject(PhoneTop, { optional: true });
	private readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	/** The open tab: servers, plan or firewall. */
	readonly tab = input('servers');
	protected readonly stepStyle = STEP_STYLE;
	protected readonly movingStyle = MOVING_STYLE;
	protected readonly stepParts = stepParts;
	protected readonly when = shortWhen;
	protected readonly sshWords = "SSH stays closed: it goes through each server's Cloudflare tunnel. Out: everything.";
	protected readonly oneServer = "Every part on one server: they reach each other inside Docker's own network.";
	/** Now, for the step under way's running time; ticks with each read. */
	private readonly now = signal(Date.now());

	protected readonly view = injectQuery(() => ({
		queryKey: ['layout', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () => {
			this.now.set(Date.now());
			return this.api.layout(this.p(), this.r(), this.env());
		},
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		// A move under way is followed closely; otherwise the servers' figures are read every half minute.
		refetchInterval: (q: { state: { data?: unknown } }) => {
			const a = q.state.data as { state?: string; data?: LayoutView } | undefined;
			return a?.state === 'ok' && a.data && moveProgress(a.data) ? 5000 : 30_000;
		},
	}));
	private readonly data = computed(() => {
		const a = this.view.data();
		return a?.state === 'ok' ? a.data : null;
	});
	/** The rearranged layout and its plan, while the owner rearranges; null shows the branch's layout. */
	protected readonly draft = signal<LayoutPlanAnswer | null>(null);
	protected readonly answer = computed(() => this.draft() ?? this.data()?.plan ?? null);
	protected readonly said = signal<Said | null>(null);
	protected readonly planning = signal(false);
	protected readonly refused = signal<string | null>(null);
	protected readonly accepting = signal(false);
	protected readonly moving = signal<{ server: string; part: string | null } | null>(null);
	protected readonly movingTo = signal<{ part: string; server: string } | null>(null);
	protected readonly check = signal<Check | null>(null);
	private dragged: { part: string; from: string } | null = null;

	protected readonly note = computed(() => {
		const v = this.data();
		return v ? draftNote(v) : '';
	});
	protected readonly stats = computed(() => {
		const a = this.answer();
		return a ? layoutStats(a) : [];
	});
	protected readonly createLine = createLine;
	protected readonly createSub = createSub;
	protected readonly cards = computed(() => {
		const v = this.data();
		const a = this.answer();
		return v && a ? serverCards(v, a) : [];
	});
	protected readonly warnings = computed(() => openWarnings(this.answer()));
	protected readonly stops = computed(() => stopsOf(this.answer()));
	protected readonly progress = computed(() => {
		const v = this.data();
		return v ? moveProgress(v) : null;
	});
	protected readonly checks = computed(() => {
		const a = this.answer();
		return a ? checkRows(a, this.data()) : [];
	});
	protected readonly links = computed(() => linkRows(this.answer()?.plan ?? null));
	protected readonly firewalls = computed(() => firewallRows(this.answer()?.firewall ?? []));
	protected readonly moveCount = computed(() => {
		const a = this.answer();
		return movesOf(a?.layout ?? null, a?.previous ?? null).length;
	});
	protected readonly moveChip = computed(() => {
		const n = this.moveCount();
		return n ? `${n} ${n > 1 ? 'moves' : 'move'}` : 'no move';
	});
	protected readonly checksChip = computed(() => {
		const stops = this.stops().length;
		const warns = this.warnings().length;
		if (stops) return { t: `${stops} ${stops > 1 ? 'stops' : 'stop'}`, tone: 'r' };
		if (warns) return { t: `${warns} ${warns > 1 ? 'warnings' : 'warning'}`, tone: 'a' };
		return { t: 'all met', tone: 'g' };
	});
	/** What this release changes: each move and what follows from it, then the plan's other changes. */
	protected readonly changes = computed(() => {
		const a = this.answer();
		const words = a ? changeRows(a) : [];
		if (words.length) return words;
		return [
			a?.previous ? 'Nothing changes from the live release.' : 'No live release yet: the whole layout is new.',
		];
	});
	protected readonly canSave = computed(() => !!this.answer()?.layout && this.stops().length === 0);
	/** Where the console runs: on its server, writes to /servers wait for the Mac (round-7 brief E). */
	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	/**
	 * E-D3: on the console's server (which cannot write /servers in Infisical), saving a layout with a new server waits
	 * for the Mac, which makes its SSH keys and its four names; moves between servers that exist still save here. The
	 * words, or null where saving is open.
	 */
	protected readonly macOnly = computed(() => {
		const m = this.mode.data();
		const fresh = this.cards()
			.filter((c) => c.isNew)
			.map((c) => c.name);
		if (m?.mode !== 'server' || m.infisicalWrites || !fresh.length) return null;
		const one = fresh.length === 1;
		return `${list(fresh)} ${one ? 'is' : 'are'} new. ${one ? 'Its' : 'Their'} SSH keys and ${one ? 'its' : 'their'} four names in Infisical (SSH_HOST, SSH_KNOWN_HOSTS, PRIVATE_IP, DEPLOY_SSH_KEY) are made on the Mac. Moving parts between servers that already exist saves from here, with your device check.`;
	});
	/** The move's 30-minute watch (C-D1, C-D2), or null outside it. */
	protected readonly watching = computed((): WatchState | null => {
		const m = this.progress();
		return m ? watchState(m, this.data()?.watch ?? null, this.now()) : null;
	});
	protected readonly rows = computed(() => watchRows(this.data()?.watch ?? null));
	/** What the part does now, for the move card's state line. */
	protected readonly during = computed(() => {
		const m = this.progress();
		return m ? moveDuring(m, this.watching(), this.now()) : { words: '', alert: false };
	});
	/** How this device makes the check: "PIN", or its passkey's word ("Face ID"). */
	protected readonly method = computed(() => checkWord(this.device));
	protected readonly watchWords = watchWords;
	protected readonly acceptedLine = acceptedLine;
	/** The layout's routes, for the 5-second wait on the console's server. */
	protected readonly base = computed(() => `/api/projects/${this.p()}/repos/${this.r()}/layout/${this.env()}`);

	constructor() {
		effect(() => this.phoneTop?.bare.set(this.vp.phone() && this.tab() === 'servers' && !!this.progress()));
		inject(DestroyRef).onDestroy(() => this.phoneTop?.bare.set(false));
		// A new environment starts from its own branch's layout.
		effect(() => {
			this.state.environment();
			untracked(() => {
				this.draft.set(null);
				this.said.set(null);
				this.refused.set(null);
			});
		});
		usePageActions((): TitleButton[] =>
			this.data()
				? [
						{
							t: 'Plan only',
							icon: 'tabler/list-check',
							title: true,
							disabled: this.planning(),
							run: () => void this.planOnly(),
						},
						{
							t: 'Save layout · device check',
							primary: true,
							title: true,
							disabled: !this.canSave() || !!this.macOnly(),
							...(this.macOnly() ? { mark: 'On the Mac only' } : {}),
							run: () => this.startSave(),
						},
					]
				: [],
		);
	}

	protected wordsOf(key: LayoutMoveStep['key'], part: string, from: string, to: string): string {
		return stepWords(key, part, from, to, this.data()?.target ?? '');
	}
	protected timeOf(state: LayoutMoveStep['state'], at: string | null): string {
		return stepTime(state, at, this.now());
	}
	/** Step 6's words and time in the watch (C-D1, C-D2), and its line on the phone (C-P1). */
	protected watchStep(w: WatchState): string {
		return w.worse ? `Watch 30 minutes: ${w.worse} · putting it back` : 'Watch 30 minutes';
	}
	protected watchTime(w: WatchState): string {
		return w.worse ? stepTime('done', w.putBackAt, this.now()) : `${w.done} of 30 min`;
	}
	protected watchDetail(w: WatchState): string {
		return w.worse ? `${w.worse} · putting it back` : `30 minutes · ${w.done} done, ${w.left} left`;
	}
	protected readonly movingLine = movingLine;
	protected readonly sizeWords = sizeWords;
	/** The phone lists a server's parts and its edge (P1); the link is the plan's own. */
	protected phoneChips(chips: PartChip[]): PartChip[] {
		return chips.filter((c) => c.part !== 'link');
	}
	protected ripe(removableAt: string): boolean {
		return Date.parse(removableAt) <= Date.now();
	}
	protected removable(removableAt: string): string {
		return this.ripe(removableAt) ? 'now' : `from ${indiaWords(removableAt, { day: 'numeric', month: 'short' })}`;
	}
	protected openLink(url: string): void {
		window.open(url, '_blank', 'noopener');
	}
	/**
	 * Create droplet, with a layout server's chip chosen (layout-server brief LS1 A): the one asked for, or for
	 * Create a server the first of the layout's servers with no droplet, else the page as it opens.
	 */
	protected createServer(server?: string): void {
		const one = server ?? this.cards().find((c) => c.create)?.name;
		void this.router.navigate(['/p', this.p(), 'r', this.r(), 'droplets'], {
			queryParams: { tab: 'region', ...(one ? { layout: `${this.env()}:${one}` } : {}) },
		});
	}

	/** The data parts Move… offers on a server. */
	protected partsOn(server: string): string[] {
		const a = this.answer();
		return a ? dataPartsOn(server, a) : [];
	}
	/** The layout's other servers for a part: free disk, region and version, greyed without room. */
	protected readonly targetsOf = (part: string): MoveTarget[] => {
		const v = this.data();
		const a = this.answer();
		const holder = this.moving()?.server ?? '';
		const target = placements(a?.committed ?? null).get(part);
		return Object.entries(a?.layout?.servers ?? {})
			.filter(([name]) => name !== holder)
			.sort(([x], [y]) => Number(y === target) - Number(x === target))
			.map(([name, s]) => {
				const facts = v?.servers.find((x) => x.name === name);
				const free = facts?.diskFreeGb ?? null;
				const size = v?.dataGb[part];
				const version = target === name ? (v?.versions[part] ?? null) : null;
				return {
					name,
					sub: [free === null ? null : `${free} GB free`, s.region, version].filter(Boolean).join(' · '),
					// Greyed without room, or running the part on another version (brief #10), with the reason.
					off: targetOff(facts, part, size, v?.versions[part]),
				};
			});
	};
	protected readonly refusalOf = (part: string, to: string): string | null => {
		const v = this.data();
		return v ? moveRefusal(v, part, to) : null;
	};
	protected readonly startMove = async (part: string, to: string, when: 'now' | 'quiet', pin: string) => {
		const done = await this.api.layoutAction(this.p(), this.r(), this.env(), 'move', {
			pin,
			part: part as 'mongo' | 'redis' | 'search',
			to,
			when,
		});
		this.moving.set(null);
		await this.done(done);
	};
	/** The layout's servers to move an app part to (P1's Move to…). */
	protected readonly serverChoices = computed(() =>
		Object.entries(this.answer()?.layout?.servers ?? {}).map(([name, s]) => ({
			name,
			sub: [s.region, memoryWords(s.size) ?? s.size, s.parts.join(', ')].join(' · '),
		})),
	);

	/** A tap on a part on the phone: data parts open Move…, app parts Move to…. */
	protected tap(chip: PartChip, server: string): void {
		if (chip.kind === 'plan') return;
		if (DATA_PARTS.includes(chip.part)) {
			const a = this.answer();
			const holder = placements(a?.previous ?? a?.layout ?? null).get(chip.part) ?? server;
			this.moving.set({ server: holder, part: chip.part });
		} else if (chip.kind === 'part') this.movingTo.set({ part: chip.part, server });
	}
	/** Move a part… on a server opens on the data part this release moves off it, else its first. */
	protected openMove(server: string): void {
		const a = this.answer();
		const leaving = movesOf(a?.layout ?? null, a?.previous ?? null).find(
			(m) => m.from === server && DATA_PARTS.includes(m.part),
		);
		this.moving.set({ server, part: leaving?.part ?? null });
	}
	/** A chip picked up from its server (a part on several servers leaves only that one). */
	protected dragStart(event: DragEvent, part: string, from: string): void {
		this.dragged = { part, from };
		event.dataTransfer?.setData('text/plain', part);
	}
	protected drop(event: DragEvent, server: string): void {
		event.preventDefault();
		const dragged = this.dragged;
		const part = event.dataTransfer?.getData('text/plain') || dragged?.part;
		const from = dragged && dragged.part === part ? dragged.from : undefined;
		this.dragged = null;
		if (part) void this.place(part, server, from);
	}

	/**
	 * A part placed on another server: a data part is refused (it moves with Move…); an app or web part leaves the
	 * server it came from (its first, when that is not known) and joins the draft, which is planned again, and a move
	 * that would stop the plan is refused with the check's own words. A part already on that server stays as it is.
	 */
	protected async place(part: string, server: string, from?: string): Promise<void> {
		const a = this.answer();
		const layout = a?.layout;
		if (!layout || (layout.servers[server]?.parts as string[] | undefined)?.includes(part)) return;
		this.refused.set(null);
		if (DATA_PARTS.includes(part)) {
			this.refused.set(
				`${part} holds data, so it moves only with Move a part… on ${placements(a.previous ?? layout).get(part) ?? 'its server'}.`,
			);
			return;
		}
		try {
			const next = await this.api.planLayout(
				this.p(),
				this.r(),
				this.env(),
				movePart(layout, part, server, from ?? (placements(layout).get(part) as string)),
			);
			const before = new Set(stopsOf(a).map((f) => f.wording));
			const stop = stopsOf(next).find((f) => !before.has(f.wording));
			if (stop || !next.layout) {
				this.refused.set(stop ? stop.wording : next.problems.join(' '));
				return;
			}
			this.draft.set(next);
		} catch (err) {
			this.refused.set((err as Error).message);
		}
	}

	protected startSave(): void {
		if (!this.canSave() || this.macOnly()) return;
		if (this.warnings().length) {
			this.accepting.set(true);
			return;
		}
		const v = this.data() as LayoutView;
		this.check.set({
			title: `Save layout · ${v.label}`,
			text: `Writes each new server's names to Infisical (/servers/<name>) and opens the layout's pull request into ${v.branch}. Each server's Cloud Firewall gains the new allowances now; nothing is closed until that layout's deploy has finished. It never deploys: Ship › Live deploy does.`,
			confirm: 'Save layout',
			danger: false,
			run: (pin) => this.api.saveLayout(this.p(), this.r(), this.env(), pin, this.answer()?.layout as LayoutFile),
			// It tags droplets and adds Cloud Firewall allowances: on the console's server, the 5-second wait (msg 64).
			cloud: { method: 'POST', path: `${this.base()}/save`, body: { layout: this.answer()?.layout } },
		});
	}
	/** Save with the warnings accepted in the sheet (D4): the sheet sends the layout with each acceptance written in. */
	protected readonly acceptAndSave = async (layout: LayoutFile, pin: string) => {
		const done = await this.api.saveLayout(this.p(), this.r(), this.env(), pin, layout);
		this.accepting.set(false);
		await this.done(done);
	};
	protected openStop(): void {
		const m = this.progress();
		if (!m) return;
		this.check.set({
			title: `Stop and put back · ${m.part}`,
			text: `Stops the move before the switch: ${m.part} serves from ${m.from} as before, and the copy on ${m.to} is not used.`,
			confirm: 'Stop and put back',
			danger: true,
			run: (pin) => this.api.layoutAction(this.p(), this.r(), this.env(), 'stop', { pin, runId: m.run.id }),
		});
	}
	protected openCopy(part: string, remove: boolean): void {
		const k = this.data()?.kept.find((x) => x.part === part);
		if (!k) return;
		this.check.set(
			remove
				? {
						title: `Remove old copy · ${part}`,
						text: `Removes the stopped ${part} copy on ${k.from} and its data. The move to ${k.to} can no longer be undone.`,
						confirm: 'Remove old copy',
						danger: true,
						run: (pin) =>
							this.api.layoutAction(this.p(), this.r(), this.env(), 'remove-old', { pin, part }),
						cloud: { method: 'POST', path: `${this.base()}/remove-old`, body: { part } },
					}
				: {
						title: `Undo move · ${part}`,
						text: `Starts the old ${part} copy on ${k.from} as it was when the move was kept and points its name back: what was written since is only on ${k.to}.`,
						confirm: 'Undo move',
						danger: false,
						run: (pin) => this.api.layoutAction(this.p(), this.r(), this.env(), 'undo', { pin, part }),
						cloud: { method: 'POST', path: `${this.base()}/undo`, body: { part } },
					},
		);
	}
	/** Undo move · PIN during the watch (C-D1): the move stops and its Put back step puts the part back. */
	protected openUndoWatch(): void {
		const m = this.progress() as MoveProgress;
		this.check.set({
			title: `Undo move · ${m.part}`,
			text: `Stops the move during its watch: ${m.part} goes back on ${m.from} as it was, losing nothing, and the copy on ${m.to} is stopped.`,
			confirm: 'Undo move',
			danger: false,
			run: (pin) => this.api.layoutAction(this.p(), this.r(), this.env(), 'undo', { pin, part: m.part }),
			cloud: { method: 'POST', path: `${this.base()}/undo`, body: { part: m.part } },
		});
	}
	protected readonly runCheck = async (pin: string) => {
		const ch = this.check() as Check;
		const done = await ch.run(pin);
		this.check.set(null);
		await this.done(done);
	};

	protected async planOnly(): Promise<void> {
		// Each request starts a run of its own on GitHub.
		if (this.planning()) return;
		this.planning.set(true);
		try {
			await this.done(await this.api.planOnlyLayout(this.p(), this.r(), this.env()));
		} catch (err) {
			this.said.set({ tone: 'r', t: (err as Error).message, url: null });
		} finally {
			this.planning.set(false);
		}
	}

	/** A change went through: say so with its link, start again from the branch, and read again. */
	private async done(done: LayoutDone): Promise<void> {
		this.said.set({ tone: 'g', t: done.message, url: done.url });
		this.draft.set(null);
		this.refused.set(null);
		await this.queries.invalidateQueries({ queryKey: ['layout'] });
	}

	private p(): string {
		return this.ctx.projectId() ?? '';
	}
	private r(): string {
		return this.ctx.repoId() ?? '';
	}
	private env(): string {
		return this.state.environment();
	}
}
