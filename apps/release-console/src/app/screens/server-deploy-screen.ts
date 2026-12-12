import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChildren } from '@angular/core';
import { Router } from '@angular/router';

import {
	BLANK_TOGETHER,
	BRANCH_PICKED_TARGETS,
	DATA_FILE_IDS,
	DATA_SECRET_LABELS,
	type RotateId,
	neverBlankReason,
	rotateRowsOf,
	serverLane,
	DeployRun,
	ServerDeployView,
	ServerTarget,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { DeployWaves } from './deploy-waves';
import { FleetWatch, injectWatchMode } from './fleet-watch';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, type Tone, chipText } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions } from '../kit/page-action';
import { KitBanner, KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { BranchPicker } from '../shared/branch-picker';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { Loading } from '../shared/loading';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/** A row still to come: the kit's cyan bullet box (the approved frames' pipeline before a run). */
const WAIT_STYLE = 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';
/** A lane row's state, as its step number box shows it: done green (the kit's), failed red, running cyan. */
const LANE_STYLE: Record<string, string> = {
	ok: '',
	red: 'background:rgba(255,79,109,.14);color:var(--r);box-shadow:inset 0 0 0 1px rgba(255,79,109,.4)',
	run: WAIT_STYLE,
	skip: 'background:rgba(134,167,187,.08);color:var(--m);box-shadow:inset 0 0 0 1px rgba(134,167,187,.25)',
};
/** A lane row's chip on the phone (a row still waiting shows the list's › instead). */
const LANE_TONE: Record<string, Tone> = { ok: 'g', red: 'r', run: 'c', skip: 'm' };

/** What a GitHub environment still needs before deploy.yml can deploy to it, in words. */
export function setupGaps(v: ServerDeployView): string[] {
	const gaps: string[] = [];
	if (!v.setup.workflowOnBranch)
		gaps.push(`deploy.yml is not on the ${v.branch} branch and the default branch yet: merge it there first.`);
	if (!v.setup.environmentExists) gaps.push(`GitHub has no environment named ${v.target}.`);
	if (v.setup.missingVariables?.length) gaps.push(`Variables to add: ${v.setup.missingVariables.join(', ')}.`);
	if (v.setup.missingSecrets?.length) gaps.push(`Secrets to add: ${v.setup.missingSecrets.join(', ')}.`);
	if (v.setup.missingVariables === null || v.setup.missingSecrets === null)
		gaps.push("The GitHub key cannot list this environment's variables or secrets, so they were not checked.");
	return gaps;
}

/** The run's state in one word, as the brief's reactor shows it. */
export function runTitle(run: DeployRun | null): string {
	if (!run) return 'No deploy yet';
	if (run.waiting.length) return 'Waiting for you';
	if (run.status !== 'completed') return run.status === 'queued' ? 'Queued' : 'Deploying';
	return run.conclusion === 'success' ? 'Live' : run.conclusion === 'cancelled' ? 'Cancelled' : 'Failed';
}

/**
 * The blank values a server deploy would stop on (required for a release, not set, in /api), split
 * into those it may go ahead without (tagged `may-deploy-blank`; a set that goes together only when
 * every one of it is blank) and the rest, each with the reason it has to be filled.
 */
export function requiredBlanks(
	folders: {
		folder: string;
		rows: { name: string; state: string; requiredForRelease?: boolean; mayDeployBlank?: boolean }[];
	}[],
): { offered: string[]; never: { name: string; reason: string }[] } {
	const blank = (folders.find((f) => f.folder === 'api')?.rows ?? []).filter(
		(r) => r.requiredForRelease && r.state !== 'set',
	);
	const offered = new Set(
		blank.filter((r) => r.mayDeployBlank && neverBlankReason(r.name) === null).map((r) => r.name),
	);
	const reasons = new Map<string, string>();
	for (const group of BLANK_TOGETHER) {
		const picked = group.filter((n) => offered.has(n));
		if (!picked.length || picked.length === group.length) continue;
		const filled = group.filter((n) => !picked.includes(n));
		for (const n of picked) {
			offered.delete(n);
			reasons.set(n, `goes with ${filled.join(', ')}, which is set: fill it too, or empty all ${group.length}`);
		}
	}
	return {
		offered: [...offered].sort(),
		never: blank
			.filter((r) => !offered.has(r.name))
			.map((r) => ({
				name: r.name,
				reason: reasons.get(r.name) ?? neverBlankReason(r.name) ?? 'every release needs it',
			}))
			.sort((a, b) => a.name.localeCompare(b.name)),
	};
}

/** The names picked or put back together with `name` (a set that goes together moves as one). */
export function togetherWith(name: string, offered: string[]): string[] {
	const group = BLANK_TOGETHER.find((g) => g.includes(name));
	return group ? group.filter((n) => offered.includes(n)) : [name];
}

/** What stops working while these values stay blank, and whether everything else still works. */
export function blankEffects(names: string[]): { stops: string[]; restWorks: boolean } {
	const groups: [RegExp, string][] = [
		[/^MSG91_/, 'sign-in codes and texts are not sent (MSG91)'],
		[/^SPACES_/, 'photo uploads are off (Spaces)'],
	];
	const stops = new Set<string>();
	let unknown = false;
	for (const n of names) {
		const g = groups.find(([re]) => re.test(n));
		if (g) stops.add(g[1]);
		else {
			stops.add(`whatever reads ${n}`);
			unknown = true;
		}
	}
	return { stops: [...stops], restWorks: !unknown };
}

/**
 * Ship › Live deploy for an environment that runs on a server (owner, 20 Nov): GitHub's deploy.yml
 * builds and checks the commit, publishes its images to GHCR, waits for the owner's approval,
 * writes the release from Infisical, signs in to the server through the Cloudflare tunnel, pulls
 * the images by digest, runs the release steps, switches the apps and checks health. The console
 * starts it with the PIN, follows each job and step, and approves or rejects the wait with the PIN.
 * Laid out as the approved Live deploy frames: pipeline and release, systems and the deploy form,
 * then the recent deploys.
 */
@Component({
	selector: 'rc-server-deploy-screen',
	imports: [
		NgTemplateOutlet,
		Loading,
		PinBoxes,
		BranchPicker,
		KitBlocks,
		KitBanner,
		KitPanel,
		KitPickDirective,
		KitDialog,
		DeployWaves,
		FleetWatch,
		CloudWaitView,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view.data(); as a) {
			@if (a.state === 'ok') {
				@let d = a.data;
				<!-- Watch mode (round-7 brief D, Q3 A): keeps this screen awake on a release night. -->
				@if (vp.phone()) {
					<rc-fleet-watch
						[mode]="watch"
						[phone]="true"
					/>
				} @else {
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<rc-fleet-watch [mode]="watch" />
					</div>
				}
				<rc-k-blocks
					icon="tabler/rocket"
					[blocks]="gapBlocks()"
				/>
				<!-- Why the newest run is not live (Release Path brief 4.1, paths F8/R2 and F12). -->
				@if (d.run?.conclusion === 'failure' && d.failure; as f) {
					@if (f.kind === 'refused-secrets') {
						<rc-k-banner
							tone="a"
							[hasAct]="true"
						>
							{{ refusedLabel(f.names) }} in Infisical
							{{ f.names.length === 1 ? 'differs' : 'differ' }} from what the server runs with. The server
							changed nothing. Rotate {{ f.names.length === 1 ? 'it' : 'them' }} in this deploy, or put
							the old value back.
							<button
								k-act
								type="button"
								class="btn p"
								(click)="rotateAgain(f.names)"
							>
								Deploy again with rotation
							</button>
							<button
								k-act
								type="button"
								class="btn"
								(click)="go('secrets', 'rotate')"
							>
								Run › Secrets
							</button>
						</rc-k-banner>
					} @else {
						<rc-k-banner
							tone="r"
							[hasAct]="true"
						>
							{{ f.step ? f.step + ' failed:' : 'The deploy stopped on the server:' }} {{ f.message }}.
							{{
								f.kind === 'release-step'
									? 'The deploy stopped before the switch; ' +
										d.target +
										' still runs the previous release.'
									: 'The previous release keeps serving.'
							}}
							<button
								k-act
								type="button"
								class="btn"
								(click)="go('steps', 'blocked')"
							>
								Release steps
							</button>
							<a
								k-act
								class="btn"
								target="_blank"
								rel="noopener"
								[href]="d.run.url"
							>
								Logs
							</a>
						</rc-k-banner>
					}
				}
				<!-- After a deploy: through Cloudflare, and the release tag it recorded (Release Path brief 2.7, F15). -->
				<div
					[class]="reachPair() && !vp.phone() ? 'g2' : ''"
					[style.display]="reachPair() && !vp.phone() ? null : 'contents'"
				>
					<rc-k-blocks
						icon="tabler/cloud"
						[blocks]="reachBlocks()"
					/>
				</div>
				<div
					[class]="vp.phone() ? '' : 'g2'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					@if (vp.phone()) {
						<div class="pgh">Pipeline</div>
						<div class="plist">
							@for (s of lane(); track s.key) {
								<div
									class="li"
									style="grid-template-columns: minmax(0, 1fr) auto"
								>
									<span>
										<span
											class="clamp"
											style="-webkit-line-clamp: 2"
										>
											{{ s.label }}
										</span>
										@if (s.cls === 'ok' || s.cls === 'skip') {
											<small
												class="clamp"
												style="-webkit-line-clamp: 1"
											>
												{{ s.time }}
											</small>
										}
									</span>
									@if (laneTone(s.cls); as t) {
										<span [class]="'chipg ' + t">{{ chipText({ t: laneWord(s), tone: t }) }}</span>
									} @else {
										<span class="chev">›</span>
									}
								</div>
							}
						</div>
						<div class="pgh">Release</div>
						<div class="plist">
							@for (line of releaseLines(); track $index) {
								<div
									class="li"
									style="grid-template-columns: minmax(0, 1fr)"
								>
									<span
										class="clamp"
										style="-webkit-line-clamp: 2"
									>
										{{ line }}
									</span>
								</div>
							}
						</div>
					} @else {
						<rc-k-panel
							title="Pipeline"
							icon="tabler/route-2"
						>
							<div>
								@for (s of lane(); track s.key) {
									<div class="step">
										<span
											class="n"
											[style]="laneStyle(s.cls)"
										>
											{{ laneMark(s.cls, $index) }}
										</span>
										<span [class.m]="s.cls === 'skip'">{{ s.label }}</span>
										<span class="mono m">{{ s.time }}</span>
									</div>
								}
							</div>
						</rc-k-panel>
						<rc-k-panel
							title="Release"
							icon="tabler/rocket"
						>
							<div
								class="row"
								style="gap: 22px"
							>
								<div style="display: grid; justify-items: center; gap: 6px">
									<span class="xring big-ring">
										<svg
											width="48"
											height="48"
											viewBox="0 0 48 48"
											aria-hidden="true"
										>
											<circle
												cx="24"
												cy="24"
												r="19"
												fill="none"
												stroke="rgba(94,214,255,.12)"
												stroke-width="5"
											/>
											<circle
												cx="24"
												cy="24"
												r="19"
												fill="none"
												stroke-width="5"
												stroke-linecap="round"
												transform="rotate(-90 24 24)"
												[attr.stroke]="colour()"
												[attr.stroke-dasharray]="ringDash()"
												[style.filter]="'drop-shadow(0 0 4px ' + colour() + ')'"
											/>
											<text
												x="24"
												y="25"
												text-anchor="middle"
												font-family="IBM Plex Mono, monospace"
												font-size="11"
												font-weight="600"
												fill="#e2f6ff"
											>
												{{ progress() }}%
											</text>
										</svg>
									</span>
									<span class="lbl">{{ runLine() }}</span>
								</div>
								<div style="display: grid; gap: 6px">
									<span [class]="d.run ? 'chipg c' : 'chipg m'">
										{{ d.run ? 'started ' + when(d.run.createdAt) : 'no run yet' }}
									</span>
									<span [class]="'chipg ' + titleTone()">{{ title().toUpperCase() }}</span>
								</div>
							</div>
						</rc-k-panel>
					}
				</div>
				<!-- A layout deploy's waves, each server's (brief A7; P9's wave card), from the deploy job's markers. -->
				<rc-deploy-waves
					[waves]="d.waves"
					[heading]="wavesHeading()"
				/>

				<div
					[class]="vp.phone() ? '' : 'g2'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					@if (vp.phone()) {
						<div class="pgh">Systems</div>
						<div class="plist">
							@for (p of systems(d); track $index) {
								<div
									class="li"
									style="grid-template-columns: minmax(0, 1fr) auto"
								>
									<span>
										<small style="margin: 0 0 2px">{{ p[0] }}</small>
										<span
											class="clamp"
											style="-webkit-line-clamp: 2"
										>
											{{ p[1] }}
										</span>
									</span>
									<span></span>
								</div>
							}
						</div>
						<!-- The phone frame lists only the systems; the run's steps follow once there are any. -->
						@if (events().length) {
							<div class="pcard">
								<ng-container [ngTemplateOutlet]="eventLog" />
							</div>
						}
					} @else {
						<rc-k-panel
							title="Systems"
							icon="tabler/server"
						>
							<dl
								class="xkv"
								style="font-size: 12.5px; gap: 8px 16px"
							>
								@for (p of systems(d); track $index) {
									<dt>{{ p[0] }}</dt>
									<dd>{{ p[1] }}</dd>
								}
							</dl>
							<ng-container [ngTemplateOutlet]="eventLog" />
						</rc-k-panel>
					}
					<form
						style="display: contents"
						(submit)="start($event)"
					>
						<rc-k-panel
							icon="tabler/cloud"
							[title]="'Deploy to ' + d.target + ' · from ' + (pickedBranch() || d.branch)"
						>
							<!-- A server environment's branch is fixed here; it changes only in the wizard or Project settings › Repositories (owner, 20 Nov). -->
							@if (!picksBranch(d.target)) {
								@if (vp.phone()) {
									<!-- The phone draws no heading chips: the same words as a note line. -->
									<div
										class="t m"
										style="font-size: 13px"
									>
										Branch {{ d.branch }}: locked · change it in Project settings › Repositories
									</div>
								} @else {
									<span
										k-ch
										class="chipg c"
									>
										locked · change it in Project settings › Repositories
									</span>
								}
							}
							@if (picksBranch(d.target)) {
								<!-- A development server may try any branch for one run (owner, 21 Nov; brief screen 12). -->
								<rc-branch-picker
									label="Branch"
									context="this deploy"
									[branches]="branches.data()?.branches ?? []"
									[defaultBranch]="branches.data()?.defaultBranch ?? null"
									[current]="branches.data()?.current ?? null"
									[value]="pickedBranch() || d.branch || ''"
									[waitingText]="branches.data()?.note || 'loading branches…'"
									[refreshing]="branches.isFetching()"
									(picked)="pickedBranch.set($event)"
									(refresh)="refreshBranches()"
								/>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Editable here: a development server can try any branch. Its saved branch stays
									{{ d.branch }}.
								</div>
							}
							<div
								class="t m"
								style="font-size: 13px"
							>
								GitHub runs the checks, publishes the images to GHCR when this commit has none, then
								waits for your approval before anything reaches the server.
							</div>
							<!-- Deploy with chosen blanks (owner, 21 Nov; brief 26gq3NbcbBESea6abRtsa3, screen 12). -->
							@if (blankCount()) {
								<div
									class="t"
									style="font-size: 13px"
								>
									{{ blankCount() }} required values are blank in {{ placeName() }} (read when this
									tab opened, names only). The deploy stops on blanks unless you allow them below.
								</div>
								<div class="fld">
									<label>Deploy even though these are blank</label>
									@if (allowed().length || offered().length) {
										<div
											class="row"
											style="flex-wrap: wrap"
										>
											@for (n of allowed(); track n) {
												<span
													class="chipg c"
													role="button"
													tabindex="0"
													[attr.aria-label]="'Put ' + n + ' back in the list'"
													(click)="unallow(n)"
													(keydown.enter)="unallow(n)"
												>
													{{ n }} ✕
												</span>
											}
											@for (n of offered(); track n) {
												<span
													class="chipg m"
													role="button"
													tabindex="0"
													[attr.aria-label]="'Allow ' + n + ' blank'"
													(click)="allow(n)"
													(keydown.enter)="allow(n)"
												>
													{{ n }}
												</span>
											}
										</div>
									}
									<input
										class="in"
										type="search"
										autocomplete="off"
										aria-label="Search blank values to allow"
										placeholder="search blank names…"
										[value]="blankQuery()"
										(input)="blankQuery.set($any($event.target).value)"
									/>
								</div>
								@for (x of neverShown(); track x.name) {
									<div
										class="t m"
										style="font-size: 13px"
									>
										<span class="mono">{{ x.name }}</span>
										cannot be blank: {{ x.reason }}
									</div>
								}
								<div
									class="row"
									style="flex-wrap: wrap"
								>
									@if (blankSplit().offered.length) {
										<button
											type="button"
											class="btn"
											(click)="allowAll()"
										>
											Allow all {{ blankSplit().offered.length }}
										</button>
									}
									<button
										type="button"
										class="btn"
										[disabled]="blanks.isFetching()"
										(click)="blanks.refetch()"
									>
										Check again
									</button>
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Opening the tab reads the environment at once and lists every blank value that would
									stop the deploy; Allow all adds the ones it may go ahead without as chips in one
									click. ✕ puts a name back in the list. Only values the release allows blank are
									offered (today the MSG91 key and the three Spaces keys, which go together); every
									other required value is listed with the reason it has to be filled. Payment keys
									never stop a deploy: payments simply answer "not configured" until they are set.
								</div>
								@if (allowed().length) {
									<div class="fld"><label>What runs</label></div>
									<div
										class="mono m"
										style="font-size: 12px"
									>
										deploy.yml · allow_blank = {{ allowed().join(',') }}
									</div>
									<div
										class="mono m"
										style="font-size: 12px"
									>
										→ release {{ d.target }}{{ allowFlags() }}
									</div>
									<div
										class="t m"
										style="font-size: 13px"
									>
										What stops working until they are filled: {{ effects().stops.join('; ') }}.
										@if (effects().restWorks) {
											The shop, admin, catalogue and browsing work.
										}
									</div>
								}
							}
							<!-- Rotate secrets in this deploy (Release Path brief 2.3 and 3.2). -->
							@if (rotateIds().length) {
								<div class="fld"><label>Rotate secrets in this deploy</label></div>
								<div
									class="t"
									style="font-size: 13px"
								>
									{{ rotateRows().length }} {{ rotateRows().length === 1 ? 'value' : 'values' }} in
									Infisical {{ rotateRows().length === 1 ? 'differs' : 'differ' }} from what the
									server runs. This deploy changes them on the server before the switch.
								</div>
								<div [style]="grid">
									@for (row of rotateRows(); track row.key) {
										<div
											role="checkbox"
											aria-checked="true"
											aria-disabled="true"
											[rcPick]="true"
										>
											<b style="font: 600 13.5px var(--f-body)">{{ row.label }}</b>
											<span
												class="mono m"
												style="font-size: 11px"
											>
												{{ row.scheduled }}
											</span>
										</div>
									}
									@if (rotateIds().includes('keyfile')) {
										<button
											type="button"
											role="checkbox"
											[rcPick]="restartDb()"
											[attr.aria-checked]="restartDb()"
											(click)="restartDb.set(!restartDb())"
										>
											<b style="font: 600 13.5px var(--f-body)">
												Restart the database now for a new keyfile
											</b>
											<span
												class="mono m"
												style="font-size: 11px"
											>
												about 20 s, back-in-a-moment page
											</span>
										</button>
									}
								</div>
								<div class="fld"><label>What runs</label></div>
								<div
									class="mono m"
									style="font-size: 12px"
								>
									deploy.yml · rotate = true{{ restartDb() ? ' · restart_database = true' : '' }}
								</div>
								<div
									class="mono m"
									style="font-size: 12px"
								>
									→ release {{ d.target }} --rotate{{ restartDb() ? ' --restart-database' : '' }}
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									If any change fails, every value goes back to the old one and the old release keeps
									serving.
								</div>
							}
							@if (rotateIds().length || (d.target === 'production' && allowed().length)) {
								<div class="fld">
									<label>Type {{ environment() }}</label>
									<input
										class="in"
										type="text"
										autocomplete="off"
										[attr.aria-label]="'Type ' + environment() + ' to confirm'"
										[value]="confirmText()"
										(input)="confirmText.set($any($event.target).value)"
									/>
								</div>
							}
							<!-- On the console's server, approving or rejecting a waiting deploy waits 5 s first (msg 62). -->
							<rc-cloud-wait [wait]="reviewWait" />
							<!-- …and so does starting one, once the PIN is typed (msg 64, "Cover them all"). -->
							<rc-cloud-wait [wait]="startWait" />
							<div class="fld">
								<label>PIN</label>
								<rc-pin-boxes
									label="Console PIN to deploy"
									[autofocus]="false"
									[disabled]="busy()"
									(changed)="pin.set($event)"
								/>
							</div>
							@if (!vp.phone()) {
								<div
									class="row"
									style="flex-wrap: wrap"
								>
									<ng-container
										[ngTemplateOutlet]="deployButtons"
										[ngTemplateOutletContext]="{ $implicit: d }"
									/>
								</div>
							}
							@if (message() && !confirming()) {
								<div
									class="t m"
									style="font-size: 13px"
								>
									{{ message() }}
								</div>
							}
						</rc-k-panel>
						@if (vp.phone()) {
							<ng-container
								[ngTemplateOutlet]="deployButtons"
								[ngTemplateOutletContext]="{ $implicit: d }"
							/>
						}
					</form>
				</div>
				<rc-k-blocks
					icon="tabler/history"
					[blocks]="recentBlocks()"
				/>

				<!-- Turn origin pulls on again, or roll back: each asks for the PIN (rollback on production also for its name). -->
				@if (confirming(); as what) {
					<rc-k-dialog
						[title]="what === 'fix' ? 'Turn origin pulls on again' : 'Roll back ' + d.target"
						(closed)="confirming.set(null)"
					>
						<form
							style="display: contents"
							(submit)="$event.preventDefault(); what === 'fix' ? fixOriginPulls() : rollback()"
						>
							<div class="t">
								@if (what === 'fix') {
									Cloudflare's origin pulls go back on for every host of {{ d.target }}, so only
									Cloudflare reaches the server again.
								} @else {
									The server swaps the previous release back in; {{ d.target }} serves it in a few
									seconds.
								}
							</div>
							@if (what === 'rollback' && d.target === 'production') {
								<div class="fld">
									<label>Type {{ environment() }}</label>
									<input
										class="in"
										type="text"
										autocomplete="off"
										[attr.aria-label]="'Type ' + environment() + ' to roll back'"
										[value]="cardConfirm()"
										(input)="cardConfirm.set($any($event.target).value)"
									/>
								</div>
							}
							<!-- On the console's server, origin pulls show what changes, then 5 seconds (round 7 Dec, A). -->
							@if (what === 'fix') {
								<rc-cloud-wait [wait]="fixWait" />
							} @else {
								<rc-cloud-wait [wait]="rollWait" />
							}
							<div class="fld">
								<label>PIN</label>
								<rc-pin-boxes
									label="Console PIN to fix or roll back"
									[disabled]="busy()"
									(changed)="cardPin.set($event)"
								/>
								@if (message(); as m) {
									<span class="err">{{ m }}</span>
								}
							</div>
							<div
								class="row"
								style="justify-content: flex-end"
							>
								<button
									type="button"
									class="btn"
									(click)="confirming.set(null)"
								>
									Cancel
								</button>
								<button
									type="submit"
									[class]="what === 'fix' ? 'btn p' : 'btn d'"
									[disabled]="
										cardPin().length !== pinLength ||
										busy() ||
										(what === 'fix' && !fixWait.ready()) ||
										(what === 'rollback' && (running() || !rollWait.ready() || !rollbackNamed(d)))
									"
								>
									{{
										what === 'fix'
											? fixWait.label('Turn origin pulls on again')
											: rollWait.label('Roll back')
									}}
								</button>
							</div>
						</form>
					</rc-k-dialog>
				}

				<!-- The run's steps, newest first, in the kit's log: failures red, running steps amber. -->
				<ng-template #eventLog>
					<div
						class="xlog"
						style="max-height: 220px"
					>
						@for (e of events(); track $index) {
							<div [class]="logClass(e.level)">
								<span class="m">{{ e.time + ' ' }}</span>
								<span class="k1">{{ e.job + ' ' }}</span>
								{{ e.text }}
							</div>
						} @empty {
							<div>— Steps of the run appear here.</div>
						}
					</div>
				</ng-template>

				<!-- The deploy form's buttons: in the card on a desktop, full width under it on the phone. -->
				<ng-template
					#deployButtons
					let-v
				>
					@if (v.run?.waiting?.length) {
						<button
							type="button"
							class="btn p"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[disabled]="reviewOff(true)"
							(click)="pick(true)"
						>
							{{ reviewLabel(true, 'Approve the deploy') }}
						</button>
						<button
							type="button"
							class="btn d"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[disabled]="reviewOff(false)"
							(click)="pick(false)"
						>
							{{ reviewLabel(false, 'Reject') }}
						</button>
					} @else {
						<button
							type="submit"
							class="btn p"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[disabled]="!pinReady() || busy() || running() || needsConfirm() || !startWait.ready()"
						>
							{{ startWait.label(startLabel()) }}
						</button>
					}
					@if (v.run; as r) {
						<a
							class="btn"
							target="_blank"
							rel="noopener"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[href]="r.url"
						>
							Open in GitHub
						</a>
					}
				</ng-template>
			} @else {
				<rc-k-blocks
					icon="tabler/rocket"
					[blocks]="stateBlocks()"
				/>
			}
		} @else if (view.isError()) {
			<rc-k-blocks
				icon="tabler/rocket"
				[blocks]="stateBlocks()"
			/>
		} @else {
			<rc-loading what="Reading the deploy runs from GitHub…" />
		}
	`,
})
export class ServerDeployScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	/** Watch mode on this screen (round-7 brief D, Q3 A). */
	protected readonly watch = injectWatchMode();
	/** Where the console runs: on its server, approving or rejecting waits 5 s first (owner msg 62, part A). */
	private readonly consoleMode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	/**
	 * Approve (true) or Reject (false). The two send different bodies, and one confirm token stands for one request, so
	 * on the console's server the choice comes first: Approve while a run waits, Reject once pressed; its 5 seconds then
	 * run, and the chosen button sends once they are over. On the Mac each button acts at once, as before.
	 */
	protected readonly reviewChoice = signal(true);
	protected readonly reviewWait = injectCloudWait(() => {
		const run = this.run();
		return run?.waiting.length
			? {
					method: 'POST',
					// A run is read only once the project and repository are known.
					path: `/api/projects/${this.ctx.projectId() as string}/repos/${this.ctx.repoId() as string}/server-deploy/${this.environment()}/review`,
					body: { runId: run.id, approve: this.reviewChoice() },
				}
			: null;
	});
	protected reviewLabel(approve: boolean, words: string): string {
		return this.reviewChoice() === approve ? this.reviewWait.label(words) : words;
	}
	protected reviewOff(approve: boolean): boolean {
		return !this.pinReady() || this.busy() || (this.reviewChoice() === approve && !this.reviewWait.ready());
	}
	/** The button pressed: on the server, the other choice first becomes the one that waits; else it is sent. */
	protected pick(approve: boolean): void {
		if (this.reviewChoice() !== approve && this.consoleMode.data()?.mode === 'server') {
			this.reviewChoice.set(approve);
			return;
		}
		void this.review(approve);
	}
	private readonly pins = viewChildren(PinBoxes);
	readonly environment = input.required<string>();
	protected readonly when = when;
	protected readonly chipText = chipText;
	protected readonly grid = PICK_GRID;
	protected readonly pin = signal('');
	/**
	 * Required values blank in this environment (owner, 21 Nov): read names-only when the tab opens.
	 * Only /api names can be allowed blank; other folders hold infrastructure the server cannot start without.
	 */
	protected readonly blanks = injectQuery(() => ({
		queryKey: ['blanks', this.ctx.projectId(), this.ctx.repoId(), this.environment()],
		queryFn: () =>
			this.api.secrets({
				projectId: this.ctx.projectId() ?? '',
				repositoryId: this.ctx.repoId() ?? '',
				environment: this.environment(),
			}),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
	}));
	protected readonly blankSplit = computed(() => requiredBlanks(this.blanks.data()?.folders ?? []));
	protected readonly blankCount = computed(() => this.blankSplit().offered.length + this.blankSplit().never.length);
	protected readonly placeName = computed(() => {
		const b = this.blanks.data();
		return b ? `${b.project} · ${b.environment}` : this.environment();
	});
	protected readonly allowed = signal<string[]>([]);
	protected readonly blankQuery = signal('');
	protected readonly confirmText = signal('');
	private readonly matches = (n: string) => n.toLowerCase().includes(this.blankQuery().trim().toLowerCase());
	protected readonly offered = computed(() =>
		this.blankSplit().offered.filter((n) => !this.allowed().includes(n) && this.matches(n)),
	);
	protected readonly neverShown = computed(() => this.blankSplit().never.filter((x) => this.matches(x.name)));
	protected readonly effects = computed(() => blankEffects(this.allowed()));
	/** The release command's flags for the allowed blanks, as deploy.yml passes them. */
	protected readonly allowFlags = computed(() =>
		this.allowed()
			.map((n) => ` --allow-blank ${n}`)
			.join(''),
	);
	/**
	 * Rotation asks for the environment's name typed (Release Path brief Q6), and production with
	 * allowed blanks does too (the API checks both).
	 */
	protected readonly needsConfirm = computed(() => {
		const a = this.view.data();
		if (a?.state !== 'ok') return false;
		const asks = this.rotateIds().length > 0 || (a.data.target === 'production' && this.allowed().length > 0);
		return asks && this.confirmText().trim() !== this.environment();
	});
	/** The environment's DigitalOcean slot, for the reachable card's address. */
	private readonly slot = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.environment())?.cloudId ?? '',
	);
	/** Reachable through Cloudflare, read once the newest run has finished (Release Path brief C8). */
	protected readonly reach = injectQuery(() => {
		const a = this.view.data();
		const run = a?.state === 'ok' ? a.data.run : null;
		return {
			queryKey: ['reachable', this.ctx.projectId(), this.ctx.repoId(), this.environment(), run?.id ?? 0],
			queryFn: () =>
				this.api.reachable(
					this.ctx.projectId() ?? '',
					this.ctx.repoId() ?? '',
					this.slot(),
					this.environment(),
				),
			enabled: !!run && run.status === 'completed' && !!this.slot(),
			staleTime: 60_000,
		};
	});
	protected readonly cardPin = signal('');
	protected readonly cardConfirm = signal('');
	/**
	 * A production rollback asks for the environment's own name typed (Release Path brief Q6), as the API checks it,
	 * whatever the environment is called (review R7 L11); others ask for none.
	 */
	protected rollbackNamed(d: ServerDeployView): boolean {
		return d.target !== 'production' || this.cardConfirm().trim() === this.environment();
	}
	/** The question open over the page: turn origin pulls on again, or roll back. */
	protected readonly confirming = signal<'fix' | 'rollback' | null>(null);
	/**
	 * deploy.yml's start route, as ConsoleApi.startServerDeploy calls it (a deploy, and a rollback, both start there).
	 * Read only once the environment's view is, so the project and repository are known.
	 */
	private readonly startPath = computed(
		() =>
			`/api/projects/${this.ctx.projectId() as string}/repos/${this.ctx.repoId() as string}/server-deploy/${this.environment()}`,
	);
	/**
	 * On the console's server, starting a deploy (with its rotation and database-restart choices) shows what it changes
	 * and waits 5 seconds (owner msg 64, "Cover them all"), bound to the request ConsoleApi sends without the PIN and
	 * the typed name. It opens once the form can be sent, PIN typed, and closes while a question is open over the page
	 * (the rollback below shares its route, and one confirm token stands for one request). On the Mac nothing waits.
	 */
	protected readonly startWait = injectCloudWait(() => {
		if (!this.pinReady() || this.running() || this.needsConfirm() || this.confirming() !== null) return null;
		const a = this.view.data();
		if (a?.state !== 'ok' || a.data.run?.waiting.length) return null;
		const branch = this.pickedBranch();
		const rotate = this.rotateIds().length
			? { rotate: true, restartDatabase: this.rotateIds().includes('keyfile') && this.restartDb() }
			: {};
		return {
			method: 'POST',
			path: this.startPath(),
			body: { allowBlank: this.allowed(), ...(branch ? { branch } : {}), ...rotate },
		};
	});
	/** Roll back waits its own 5 seconds on the console's server (msg 64), bound to the rollback it starts. */
	protected readonly rollWait = injectCloudWait(() =>
		this.confirming() === 'rollback'
			? { method: 'POST', path: this.startPath(), body: { allowBlank: [], action: 'rollback' } }
			: null,
	);
	/** On the console's server, turning origin pulls on again waits 5 s after it shows what changes (part A). */
	protected readonly fixWait = injectCloudWait(() =>
		this.confirming() === 'fix'
			? {
					method: 'POST',
					path: `/api/projects/${this.ctx.projectId() ?? ''}/repos/${this.ctx.repoId() ?? ''}/cloud/${this.slot()}/droplet-jobs/reachable/${this.environment()}/fix`,
					body: { fix: 'origin-pulls' },
				}
			: null,
	);
	protected readonly pinLength = PIN_LENGTH;
	protected allReachable(checks: { ok: boolean | null }[]): boolean {
		return checks.every((c) => c.ok === true);
	}
	protected hasFix(checks: { fix: string | null }[]): boolean {
		return checks.some((c) => c.fix === 'origin-pulls');
	}
	/** The newest release tag made at or after the newest run started. */
	protected recordedTag(d: ServerDeployView): string | null {
		if (!d.run || d.run.conclusion !== 'success') return null;
		const from = Date.parse(d.run.createdAt) - 60_000;
		return d.tags.find((t) => Date.parse(t.at) >= from)?.name ?? null;
	}
	/** Opens the PIN question for turning origin pulls on again or rolling back. */
	protected ask(what: 'fix' | 'rollback'): void {
		this.message.set('');
		this.cardPin.set('');
		this.cardConfirm.set('');
		this.confirming.set(what);
	}
	protected async fixOriginPulls(): Promise<void> {
		await this.act(async () => {
			await this.api.fixReachable(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.slot(),
				this.environment(),
				this.cardPin(),
			);
			await this.reach.refetch();
		}, 'Origin pulls are on again for every host.');
	}
	protected async rollback(): Promise<void> {
		await this.act(
			() =>
				this.api.startServerDeploy(
					this.ctx.projectId() ?? '',
					this.ctx.repoId() ?? '',
					this.environment(),
					this.cardPin(),
					[],
					this.cardConfirm().trim() || undefined,
					undefined,
					{ action: 'rollback' },
				),
			'Rolling back: the server swaps the previous release back in.',
		);
	}
	/** What rotations left waiting for a deploy with rotation (names only), read with the view. */
	protected readonly rotation = injectQuery(() => ({
		queryKey: ['rotation', this.ctx.projectId(), this.ctx.repoId(), this.environment()],
		queryFn: () => this.api.rotation(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.environment()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
	}));
	/** Values the server refused, added with "Deploy again with rotation". */
	private readonly refused = signal<RotateId[]>([]);
	protected readonly rotateIds = computed(() => [
		...new Set([...(this.rotation.data()?.state.pending ?? []), ...this.refused()]),
	]);
	protected readonly rotateRows = computed(() => rotateRowsOf(this.rotateIds()));
	protected readonly restartDb = signal(false);
	/** The refused data-service files in words ("Redis password, database keyfile"). */
	protected refusedLabel(names: string[]): string {
		const text = names.map((n) => DATA_SECRET_LABELS[n] ?? n).join(', ');
		return text.charAt(0).toUpperCase() + text.slice(1);
	}
	/** Deploy again with rotation: the refused values are ticked; the name and PIN still confirm it. */
	protected rotateAgain(names: string[]): void {
		this.refused.set(names.map((n) => DATA_FILE_IDS[n]).filter((x): x is RotateId => !!x));
		this.message.set(`Type ${this.environment()} and your PIN, then Deploy and rotate.`);
	}
	private readonly router = inject(Router);
	protected go(screen: string, tab: string): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), screen], {
			queryParams: { tab },
		});
	}
	protected allowAll(): void {
		this.allowed.set([...new Set([...this.allowed(), ...this.blankSplit().offered])]);
	}
	protected allow(name: string): void {
		const add = togetherWith(name, this.blankSplit().offered);
		this.allowed.update((a) => [...new Set([...a, ...add])]);
		this.blankQuery.set('');
	}
	protected unallow(name: string): void {
		const drop = togetherWith(name, this.blankSplit().offered);
		this.allowed.update((a) => a.filter((n) => !drop.includes(n)));
	}
	/** This run's branch on a development server; empty means its saved branch. */
	protected readonly pickedBranch = signal('');
	protected picksBranch(target: string | null): boolean {
		return !!target && BRANCH_PICKED_TARGETS.includes(target as ServerTarget);
	}
	private readonly refreshNext = signal(false);
	protected readonly branches = injectQuery(() => {
		const a = this.view.data();
		const repository = this.ctx.repo()?.sourceCode.repository ?? '';
		return {
			queryKey: ['server-branches', repository],
			queryFn: () => this.api.repositoryBranches(repository, this.refreshNext()),
			enabled: a?.state === 'ok' && this.picksBranch(a.data.target) && !!repository,
			staleTime: 60_000,
		};
	});
	protected async refreshBranches(): Promise<void> {
		this.refreshNext.set(true);
		await this.branches.refetch();
		this.refreshNext.set(false);
	}
	protected readonly busy = signal(false);
	protected readonly message = signal('');

	protected readonly view = injectQuery(() => ({
		queryKey: ['server-deploy', this.ctx.projectId(), this.ctx.repoId(), this.environment()],
		queryFn: () => this.api.serverDeploy(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.environment()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		// Follow a live run closely; a quiet environment is read again every half minute.
		refetchInterval: (q: { state: { data?: unknown } }) => {
			const a = q.state.data as { state?: string; data?: ServerDeployView } | undefined;
			const run = a?.state === 'ok' ? a.data?.run : null;
			return run && run.status !== 'completed' ? 5000 : 30_000;
		},
	}));
	private readonly run = computed(() => {
		const a = this.view.data();
		return a?.state === 'ok' ? a.data.run : null;
	});
	protected readonly lane = computed(() => serverLane(this.run()));
	protected readonly running = computed(() => {
		const r = this.run();
		return !!r && r.status !== 'completed';
	});
	protected readonly title = computed(() => runTitle(this.run()));
	/**
	 * P9's wave heading, "Staging · live now", while the run goes on; after it, "Staging · live" or "Staging · put back"
	 * (deploy-layout.sh's own word for a failed wave).
	 */
	protected readonly wavesHeading = computed(() => {
		const label =
			this.ctx.repo()?.environments.find((e) => e.name === this.environment())?.label ?? this.environment();
		const run = this.run();
		const state = run?.status !== 'completed' ? 'live now' : run.conclusion === 'success' ? 'live' : 'put back';
		return `${label} · ${state}`;
	});
	protected readonly progress = computed(() => {
		const rows = this.lane().filter((r) => r.cls !== 'skip');
		return rows.length ? Math.round((100 * rows.filter((r) => r.cls === 'ok').length) / rows.length) : 0;
	});
	/** The release ring's colour, in the kit's own: violet before any run, then by the run's state. */
	protected readonly colour = computed(() => {
		const t = this.title();
		if (!this.run()) return '#9b7bff';
		if (t === 'Failed' || t === 'Cancelled') return '#ff4f6d';
		if (t === 'Live') return '#5dffa8';
		return t === 'Waiting for you' ? '#ffb547' : '#5ed6ff';
	});
	/** The release state's chip: muted before any run, green live, red failed, amber waiting, cyan moving. */
	protected readonly titleTone = computed((): Tone => {
		const t = this.title();
		if (!this.run()) return 'm';
		if (t === 'Failed' || t === 'Cancelled') return 'r';
		if (t === 'Live') return 'g';
		return t === 'Waiting for you' ? 'a' : 'c';
	});
	/** The ring's arc: its share of the circle (r 19), as the approved frames draw it. */
	protected readonly ringDash = computed(() => {
		const c = 2 * Math.PI * 19;
		return `${((c * this.progress()) / 100).toFixed(1)} ${c.toFixed(1)}`;
	});
	protected readonly runLine = computed(() => {
		const r = this.run();
		return r ? `${r.branch} · ${r.commit}` : 'no run yet';
	});
	/** The release card on the phone: its percent, its run and its state, a line each. */
	protected readonly releaseLines = computed(() => [
		`${this.progress()}%`,
		this.runLine(),
		this.title().toUpperCase(),
	]);
	/** Finished and running steps of the run, newest first. */
	protected readonly events = computed(() => {
		const run = this.run();
		if (!run) return [];
		const out: { at: string; time: string; job: string; text: string; level: string }[] = [];
		for (const j of run.jobs) {
			const jobAt = j.completedAt ?? j.startedAt;
			if (jobAt && j.conclusion !== 'skipped')
				out.push({
					at: jobAt,
					time: new Date(jobAt).toLocaleTimeString('en-IN', { hour12: false }),
					job: 'job',
					text: j.status === 'completed' ? `${j.name}: ${j.conclusion}` : `${j.name}…`,
					level: j.conclusion === 'failure' ? 'err' : j.status !== 'completed' ? 'note' : 'dim',
				});
			for (const s of j.steps) {
				const at = s.completedAt ?? s.startedAt;
				if (!at || s.conclusion === 'skipped') continue;
				out.push({
					at,
					time: new Date(at).toLocaleTimeString('en-IN', { hour12: false }),
					job: j.name
						.replace(/^Deploy to .*/, 'deploy')
						.replace(/^Roll back .*/, 'rollback')
						.replace(/^Publish \/ /, '')
						.slice(0, 18),
					text: s.status === 'completed' ? `${s.name}: ${s.conclusion}` : `${s.name}…`,
					level: s.conclusion === 'failure' ? 'err' : s.status !== 'completed' ? 'note' : '',
				});
			}
		}
		return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 60);
	});
	protected readonly pinReady = computed(() => this.pin().length === PIN_LENGTH);
	protected readonly startLabel = computed(() =>
		this.rotateIds().length ? 'Deploy and rotate' : 'Start the deploy',
	);

	/** An event line in the kit's log: a failure on red, a step still running on amber, a job line muted. */
	protected logClass(level: string): string {
		return level === 'err' ? 'e' : level === 'note' ? 'w' : level === 'dim' ? 'm' : '';
	}
	/** A pipeline row's number box: ✓ done, ! failed, its number while running, – skipped, • still to come. */
	protected laneMark(cls: string, i: number): string {
		return cls === 'ok' ? '✓' : cls === 'red' ? '!' : cls === 'run' ? String(i + 1) : cls === 'skip' ? '–' : '•';
	}
	protected laneStyle(cls: string): string {
		return LANE_STYLE[cls] ?? WAIT_STYLE;
	}
	protected laneTone(cls: string): Tone | null {
		return LANE_TONE[cls] ?? null;
	}
	/** A pipeline row's chip on the phone: done, running, skipped, or why it failed. */
	protected laneWord(s: { cls: string; time: string }): string {
		return s.cls === 'ok' ? 'done' : s.cls === 'run' ? 'running' : s.cls === 'skip' ? 'skipped' : s.time;
	}
	/** The systems card, as the approved frame draws it: environment and branch, then commit and start. */
	protected systems(d: ServerDeployView): [string, string][] {
		return [
			[`GitHub environment ${d.target}`, `Branch ${d.branch ?? '—'}`],
			[`Commit ${d.run?.commit ?? '—'}`, `Started ${d.run ? when(d.run.createdAt) : '—'}`],
		];
	}

	/** The setup the GitHub environment still needs, as the frame's amber banner. */
	protected readonly gapBlocks = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (a?.state !== 'ok') return [];
		const gaps = setupGaps(a.data);
		if (!gaps.length) return [];
		return [
			{
				k: 'banner',
				tone: 'a',
				t: `Before the first deploy to ${a.data.target}, set up its GitHub environment. ${gaps.join(' ')} The server itself comes from pnpm server:create and the steps in docker/production/README.md, "A new server".`,
			},
		];
	});
	/** Why there is nothing to show: GitHub not connected or refusing, or the console API down. */
	protected readonly stateBlocks = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (!a || a.state === 'ok') return [{ k: 'banner', tone: 'r', t: 'The console API is not answering.' }];
		const message = 'message' in a ? a.message : '';
		return [
			{
				k: 'banner',
				tone: a.state === 'error' ? 'r' : a.state === 'not-connected' ? 'a' : 'c',
				t: `${a.state === 'error' ? 'GitHub answered with an error.' : 'No server deploy here yet.'} ${message}`,
			},
		];
	});
	/** After a finished run: reachable (and the tag it recorded), or each check with the fix and rollback. */
	protected readonly reachBlocks = computed<KitBlock[]>(() => {
		const a = this.view.data();
		const rc = this.reach.data();
		if (a?.state !== 'ok' || a.data.run?.status !== 'completed' || !rc) return [];
		if (this.allReachable(rc.checks)) {
			const tag = this.recordedTag(a.data);
			return [
				{ k: 'banner', tone: 'g', t: `Through Cloudflare: reachable · ${rc.checks.length} checks passed.` },
				...(tag
					? [
							{
								k: 'banner' as const,
								tone: 'c' as const,
								t: `Recorded: tag ${tag} · the version Rollback can return to.`,
							},
						]
					: []),
			];
		}
		const buttons: KitButton[] = [];
		if (this.hasFix(rc.checks))
			buttons.push({ t: 'Turn origin pulls on again', primary: true, run: () => this.ask('fix') });
		buttons.push(
			{ t: 'Roll back', tone: 'd', disabled: this.running(), run: () => this.ask('rollback') },
			{ t: 'Check again', disabled: this.reach.isFetching(), run: () => void this.reach.refetch() },
		);
		return [
			{
				k: 'card',
				title: 'Through Cloudflare · not reachable',
				icon: 'tabler/cloud',
				items: [
					{
						k: 'table',
						head: ['Check', 'Result', 'Detail'],
						rows: rc.checks.map((c) => ({
							id: c.key,
							cells: [
								{ t: c.label },
								c.ok === true
									? { t: 'passed', pill: 'g' as const }
									: c.ok === false
										? { t: 'failed', pill: 'r' as const }
										: { t: 'not checked', pill: 'a' as const },
								{ t: c.detail },
							],
						})),
					},
					{ k: 'note', t: 'Both ask for the PIN.' },
				],
				buttons,
			},
		];
	});
	/** Two banners side by side, as before the redesign; a card or one banner takes the width. */
	protected readonly reachPair = computed(() => this.reachBlocks().filter((b) => b.k === 'banner').length === 2);
	/** The recent deploys of this environment, newest first, each opening its run on GitHub. */
	protected readonly recentBlocks = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (a?.state !== 'ok') return [];
		const d = a.data;
		return [
			{
				k: 'card',
				title: 'Recent deploys',
				icon: 'tabler/history',
				items: [
					{
						k: 'table',
						head: ['Commit', 'Started', 'State', ''],
						empty: `No deploy to ${d.target} yet.`,
						rows: this.runs(d).map((r) => ({
							id: String(r.id),
							cells: [
								{ t: r.commit },
								{ t: when(r.createdAt) },
								{
									t: r.status === 'completed' ? (r.conclusion ?? 'done') : r.status.replace('_', ' '),
									pill:
										r.status !== 'completed'
											? ('c' as const)
											: r.conclusion === 'success'
												? ('g' as const)
												: r.conclusion === 'failure'
													? ('r' as const)
													: ('m' as const),
								},
								{ t: 'Open', href: r.url },
							],
						})),
						// The phone's list rows have no link of their own: a tap opens the run on GitHub.
						open: (row) => this.openRun(d, row.id),
					},
				],
			},
		];
	});

	constructor() {
		// The approved frames repeat the deploy form's main button by the title.
		usePageActions(() => {
			const a = this.view.data();
			if (a?.state !== 'ok') return [];
			if (a.data.run?.waiting.length)
				return [
					{
						t: this.reviewLabel(true, 'Approve the deploy'),
						primary: true,
						disabled: this.reviewOff(true),
						run: () => this.pick(true),
					},
				];
			return [
				{
					t: this.startWait.label(this.startLabel()),
					primary: true,
					disabled:
						!this.pinReady() ||
						this.busy() ||
						this.running() ||
						this.needsConfirm() ||
						!this.startWait.ready(),
					run: () => void this.start(new Event('submit')),
				},
			];
		});
	}

	/** Opens a deploy run on GitHub in a new tab. */
	protected openRun(d: ServerDeployView, id: string): void {
		const run = this.runs(d).find((r) => String(r.id) === id);
		if (run) window.open(run.url, '_blank', 'noopener');
	}

	protected runs(d: ServerDeployView) {
		return [...(d.run ? [d.run] : []), ...d.recent];
	}

	protected async start(e: Event): Promise<void> {
		e.preventDefault();
		await this.act(
			() =>
				this.api.startServerDeploy(
					this.ctx.projectId() ?? '',
					this.ctx.repoId() ?? '',
					this.environment(),
					this.pin(),
					this.allowed(),
					this.confirmText() || undefined,
					this.pickedBranch() || undefined,
					this.rotateIds().length
						? { rotate: true, restartDatabase: this.rotateIds().includes('keyfile') && this.restartDb() }
						: {},
				),
			'Started. GitHub shows the run in a few seconds; the deploy job then waits for your approval here.',
		);
		this.refused.set([]);
		void this.rotation.refetch();
	}

	protected async review(approve: boolean): Promise<void> {
		const run = this.run();
		if (!run) return;
		await this.act(
			() =>
				this.api.reviewServerDeploy(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.environment(), {
					pin: this.pin(),
					runId: run.id,
					approve,
				}),
			approve ? 'Approved: the deploy job starts now.' : 'Rejected: nothing reaches the server.',
		);
	}

	private async act(call: () => Promise<unknown>, done: string): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await call();
			this.message.set(done);
			this.confirming.set(null);
			setTimeout(() => void this.view.refetch(), 3000);
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.busy.set(false);
			for (const p of this.pins()) p.clear();
		}
	}
}
