import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { PullChecksTab } from './pull-checks';
import { PullCommitsTab } from './pull-commits';
import { PullFilesTab } from './pull-files';
import { PullOverview } from './pull-overview';
import { mergeStatus } from './pull-view';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitDialog } from '../../kit/dialog';
import { KitIconDirective } from '../../kit/ic';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { BranchPicker } from '../../shared/branch-picker';
import { ProductFormPart } from '../product-parts';
import { VendorState } from '../vendor-screens';

import type { ProductForm, PullPage as Pull } from '@saha-textile/release-console-contracts';

export type PullTab = 'overview' | 'commits' | 'checks' | 'files';
export const PULL_TABS: readonly PullTab[] = ['overview', 'commits', 'checks', 'files'];
const FORM_TITLES: Record<string, string> = {
	merge: 'Merge',
	review: 'Review',
	prstate: 'Close, reopen or update',
	comment: 'Comment',
	automerge: 'Merge when ready',
	base: 'Change the base branch',
};

/** The ring colours of the kit (round 1's checks ring). */
const RING_COLOUR: Record<string, string> = { g: '#5dffa8', a: '#ffb547', r: '#ff4f6d', c: '#5ed6ff' };
const RING_R = 19;
const RING_C = 2 * Math.PI * RING_R;
/** A tone word of the console as a kit chip's tone. */
const CHIP: Record<string, string> = { ok: 'g', amber: 'a', red: 'r', cy: 'c', muted: 'm' };

/**
 * One pull request's page (brief E5WE6RSF2AJvpxDyDA1EJt), drawn as round 1's pull request (d-pulls, p-pulls): the
 * figures four across (desktop), a card with its number and where it stands, its title, the checks ring, its size,
 * its branches and its buttons; the merge status card at the top of every tab as GitHub's new page has it; then the
 * kit's tabs Overview, Commits, Checks and Files changed. The address keeps the number and the tab
 * (`?pr=7&tab=files`), so a link opens the same view.
 */
@Component({
	selector: 'rc-pull-page',
	imports: [
		NgTemplateOutlet,
		VendorState,
		ProductFormPart,
		PullOverview,
		PullCommitsTab,
		PullChecksTab,
		PullFilesTab,
		BranchPicker,
		KitIconDirective,
		KitPanel,
		KitDialog,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(document:keydown)': 'key($event)' },
	template: `
		<rc-vendor-state
			vendor="GitHub"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			@if (page(); as p) {
				@let m = merge(p);
				@let r = ring(p);
				@if (!vp.phone()) {
					<div class="g4">
						<div class="card">
							<div class="xk">
								<span class="l">
									{{ p.state === 'open' ? 'Open' : p.state === 'merged' ? 'Merged' : 'Closed' }}
								</span>
								<span class="n tc">#{{ p.number }}</span>
								<span class="d tm">into {{ p.base }}</span>
							</div>
						</div>
						<div class="card">
							<div class="xk">
								<span class="l">Checks</span>
								<span [class]="'n t' + r.tone">
									{{ count(p.checks.passed) }} / {{ count(p.checks.total) }}
								</span>
								<span [class]="'d t' + r.tone">{{ r.said }}</span>
							</div>
						</div>
						<div
							class="card"
							[class.hot]="p.review === 'required'"
							[style.border-color]="p.review === 'changes' ? 'rgba(255,79,109,.55)' : null"
						>
							<div class="xk">
								<span class="l">Review</span>
								<span [class]="'n t' + reviewTone(p)">{{ count(p.reviewers.length) }}</span>
								<span [class]="'d t' + reviewTone(p)">{{ reviewSaid(p) }}</span>
							</div>
						</div>
						<div class="card">
							<div class="xk">
								<span class="l">Size</span>
								<span class="n tv">{{ count(p.commits) }}</span>
								<span class="d tm">commits · {{ count(p.changedFiles) }} files</span>
							</div>
						</div>
					</div>
				}
				<div
					role="region"
					aria-label="The pull request"
					data-pr-head
					[class]="vp.phone() ? 'pcard' : 'card'"
				>
					@if (vp.phone()) {
						<div class="row">
							<span class="chipg c">#{{ p.number }}</span>
							<span class="grow"></span>
							<span [class]="'chipg ' + chip(m.tone)">{{ stateWord() }}</span>
						</div>
					} @else {
						<div class="ch">
							<i
								class="ic s"
								rcIc="tabler/git-pull-request"
							></i>
							Pull request #{{ p.number }}
							<span class="sp"></span>
							<span [class]="'chipg ' + chip(m.tone)">● {{ stateWord() }}</span>
						</div>
					}
					<div
						data-pr-title
						style="font: 600 16px/1.35 var(--f-body)"
					>
						{{ p.title }}
					</div>
					<div
						class="mono m"
						style="font-size: 11.5px"
					>
						<span [class]="'chipg ' + (p.state === 'open' ? 'g' : p.state === 'merged' ? 'c' : 'm')">
							{{
								p.state === 'open'
									? p.draft
										? 'Draft'
										: 'Open'
									: p.state === 'merged'
										? 'Merged'
										: 'Closed'
							}}
						</span>
						{{ p.author }} {{ p.state === 'merged' ? 'merged' : 'wants to merge' }} {{ count(p.commits) }}
						{{ p.commits === 1 ? 'commit' : 'commits' }} · opened {{ when(p.createdAt) }} · updated
						{{ when(p.updatedAt) }}
					</div>
					<div
						class="row"
						style="gap: 14px"
					>
						<ng-container
							[ngTemplateOutlet]="ringView"
							[ngTemplateOutletContext]="{ $implicit: r }"
						/>
						<div class="grow">
							<div
								[class]="'mono t' + r.tone"
								style="font-size: 12.5px"
							>
								{{ r.long }}
							</div>
							<div
								class="mono m"
								style="font-size: 11.5px; margin-top: 3px"
							>
								{{ p.head }} → {{ p.base }}
							</div>
						</div>
					</div>
					<div
						class="row mono"
						style="font-size: 12px"
					>
						<span class="m">{{ count(p.commits) }} {{ p.commits === 1 ? 'commit' : 'commits' }}</span>
						<span class="grow"></span>
						<span class="tg">+{{ count(p.additions) }}</span>
						<span class="tr">−{{ count(p.deletions) }}</span>
					</div>
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						<span
							class="mono m"
							style="font-size: 11.5px"
						>
							into
						</span>
						@if (baseOpen()) {
							<!-- The base's ▾ opens the console's branch picker in its place (brief 7Hu1SuB3A8qiJzeDwvFZLR, A2). -->
							<span
								(focusout)="baseLeft($event)"
								(keydown.escape)="baseOpen.set(false)"
							>
								<rc-branch-picker
									context="the base of this pull request"
									[branches]="baseChoices()"
									[value]="p.base"
									[defaultBranch]="bq.data()?.defaultBranch ?? null"
									[notes]="baseNotes()"
									[waitingText]="bq.data()?.note || 'loading branches…'"
									[refreshing]="bq.isFetching()"
									(picked)="changeBase($event)"
									(refresh)="bq.refetch()"
								/>
							</span>
						} @else {
							<span
								class="row"
								style="gap: 4px"
								data-pair
							>
								<button
									type="button"
									class="chipg c"
									[attr.aria-label]="'Open ' + p.base + ' in Code'"
									(click)="openBranch(p.base)"
								>
									{{ p.base }}
								</button>
								@if (p.state === 'open') {
									<button
										type="button"
										class="chipg c"
										data-tip="Change the base branch"
										aria-label="Change the base branch"
										(click)="openBase()"
									>
										▾
									</button>
								}
							</span>
						}
						<span
							class="mono m"
							style="font-size: 11.5px"
						>
							from
						</span>
						<span
							class="row"
							style="gap: 4px"
							data-pair
						>
							@if (gone(p.head)) {
								<span
									class="chipg m"
									data-head
								>
									{{ p.head }} · deleted
								</span>
							} @else {
								<button
									type="button"
									class="chipg c"
									data-head
									[attr.aria-label]="'Open ' + p.head + ' in Code'"
									(click)="openBranch(p.head)"
								>
									{{ p.head }}
								</button>
							}
							<button
								type="button"
								class="chipg c"
								aria-label="Copy the branch name"
								[attr.data-tip]="copied() ? 'Copied' : 'Copy the branch name'"
								(click)="copy(p.head)"
							>
								{{ copied() ? '✓' : '⧉' }}
							</button>
						</span>
					</div>
					<div
						[class]="vp.phone() ? '' : 'row'"
						[style]="vp.phone() ? 'display: contents' : 'flex-wrap: wrap'"
					>
						@if (p.state === 'open') {
							<button
								type="button"
								class="btn p"
								style="justify-content: center"
								[disabled]="!m.canMerge"
								[title]="m.why || 'Merge this pull request'"
								(click)="act('merge')"
							>
								Merge
							</button>
							<button
								type="button"
								class="btn"
								style="justify-content: center"
								(click)="act('review')"
							>
								Review
							</button>
						}
						<button
							type="button"
							class="btn"
							style="justify-content: center"
							(click)="act('prstate')"
						>
							Close, reopen or update
						</button>
						<a
							class="btn"
							style="justify-content: center"
							target="_blank"
							rel="noopener"
							[href]="p.url"
						>
							GitHub ↗
						</a>
					</div>
				</div>
				<rc-k-panel
					title="Merge status"
					icon="tabler/git-merge"
					[tone]="edge(m.tone)"
				>
					@if (p.state === 'open' && m.offerAuto) {
						<button
							k-ch
							type="button"
							class="btn"
							(click)="act('automerge')"
						>
							Merge when ready
						</button>
					}
					<div
						class="row"
						style="flex-wrap: wrap"
						data-merge
					>
						@for (i of m.items; track i.text) {
							<span [class]="'chipg ' + chip(i.tone)">{{ i.text }}</span>
						}
					</div>
					@if (m.why) {
						<div
							class="t m"
							style="font-size: 13px"
						>
							{{ m.why }}
						</div>
					}
				</rc-k-panel>
				@if (vp.phone()) {
					<div
						class="row"
						style="gap: 6px; flex-wrap: wrap"
						role="tablist"
						aria-label="Pull request"
					>
						@for (t of tabs; track t) {
							<span
								role="tab"
								tabindex="0"
								[class]="t === tab() ? 'chipg c' : 'chipg m'"
								[style]="t === tab() ? onChip : ''"
								[attr.aria-selected]="t === tab()"
								(click)="go(t)"
								(keydown.enter)="go(t)"
							>
								{{ label(t) }}
								@if (t !== 'overview') {
									· {{ count(tabCount(p, t)) }}
								}
							</span>
						}
					</div>
				} @else {
					<div class="row">
						<span
							class="tabsr"
							role="tablist"
							aria-label="Pull request"
						>
							@for (t of tabs; track t) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="t === tab()"
									[attr.aria-selected]="t === tab()"
									(click)="go(t)"
									(keydown.enter)="go(t)"
								>
									{{ label(t) }}
									@if (t !== 'overview') {
										<i class="n">{{ count(tabCount(p, t)) }}</i>
									}
								</span>
							}
						</span>
					</div>
				}
				@switch (tab()) {
					@case ('commits') {
						<rc-pull-commits [pull]="p" />
					}
					@case ('checks') {
						<rc-pull-checks
							[pull]="p"
							(again)="act('prstate')"
						/>
					}
					@case ('files') {
						<rc-pull-files [pull]="p" />
					}
					@default {
						<rc-pull-overview
							[pull]="p"
							[(draft)]="draft"
							(comment)="comment($event)"
						/>
					}
				}
			}
		</rc-vendor-state>
		@if (modal(); as m) {
			<rc-k-dialog
				[title]="formTitle(m)"
				[width]="560"
				(closed)="modal.set(null)"
			>
				@if (m === 'base') {
					<!-- Q1 B: what the pull request would hold against the new base, before the PIN. -->
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						<dt>Into {{ page()?.base }}, today</dt>
						<dd>{{ held(page()?.commits ?? 0, page()?.changedFiles ?? 0) }}</dd>
						<dt>Into {{ baseTo() }}</dt>
						<dd class="tc">{{ previewSaid() }}</dd>
					</dl>
				}
				<rc-vendor-state
					vendor="GitHub"
					[answer]="mq.data()"
					[pending]="mq.isPending()"
					[failed]="mq.isError()"
				>
					@if (modalForm(); as f) {
						<rc-product-form
							screen="pulls"
							[form]="f"
							[id]="modalId()"
							(sent)="sent()"
						/>
					}
				</rc-vendor-state>
			</rc-k-dialog>
		}

		<!-- Round 1's checks ring: the share passed, its colour where they stand, the count inside. -->
		<ng-template
			#ringView
			let-r
		>
			<span class="xring">
				<svg
					width="48"
					height="48"
					viewBox="0 0 48 48"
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
						[attr.stroke]="r.colour"
						[attr.stroke-dasharray]="r.dash"
						[style.filter]="'drop-shadow(0 0 4px ' + r.colour + ')'"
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
						{{ r.value }}
					</text>
					<text
						x="24"
						y="34"
						text-anchor="middle"
						font-family="IBM Plex Mono, monospace"
						font-size="6.5"
						fill="#86a7bb"
					>
						{{ r.label }}
					</text>
				</svg>
			</span>
		</ng-template>
	`,
})
export class PullPage {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	private readonly queries = injectQueryClient();
	readonly number = input.required<number>();
	protected readonly vp = inject(Viewport);
	protected readonly when = when;
	/** The open tab's chip on the phone (the screen tabs' chip, as ScreenPage draws it). */
	protected readonly onChip =
		'background:linear-gradient(135deg,rgba(94,214,255,.25),rgba(155,123,255,.2));color:var(--t)';
	/** A tone word of the console as a kit chip's tone. */
	protected chip(tone: string): string {
		return CHIP[tone] ?? 'm';
	}
	/** The merge status card's edge: amber when it waits, green when it can merge, red when something failed. */
	protected edge(tone: string): 'a' | 'g' | 'r' | '' {
		return ({ ok: 'g', amber: 'a', red: 'r' } as const)[tone as 'ok'] ?? '';
	}
	/** The checks ring: the share passed, red with a failure, amber while running, green when all passed. */
	protected ring(p: Pull) {
		const c = p.checks;
		const tone = !c.total ? 'm' : c.failed ? 'r' : c.running ? 'a' : 'g';
		const len = c.total ? (RING_C * c.passed) / c.total : 0;
		const said = !c.total
			? 'no checks'
			: c.failed
				? `${this.count(c.failed)} failed`
				: c.running
					? `${this.count(c.running)} running`
					: 'all passed';
		return {
			tone,
			colour: RING_COLOUR[tone] ?? '#86a7bb',
			dash: `${len.toFixed(1)} ${RING_C.toFixed(1)}`,
			value: this.count(c.passed),
			label: 'PASSED',
			said,
			long: c.total
				? `${this.count(c.passed)} of ${this.count(c.total)} checks passed · ${said}`
				: 'No checks ran',
		};
	}
	/** The review's tone: approved green, changes asked for red, a review needed amber. */
	protected reviewTone(p: Pull): string {
		return { approved: 'g', changes: 'r', required: 'a', none: 'm' }[p.review];
	}
	protected reviewSaid(p: Pull): string {
		return {
			approved: 'approved',
			changes: 'changes asked for',
			required: 'needs review',
			none: 'no review asked',
		}[p.review];
	}
	/** A tab's count: commits, checks or changed files. */
	protected tabCount(p: Pull, t: PullTab): number {
		return t === 'commits' ? p.commits : t === 'checks' ? p.checks.total : p.changedFiles;
	}
	protected readonly String = String;
	protected readonly tabs = PULL_TABS;
	protected readonly merge = mergeStatus;
	protected readonly count = (x: number) => x.toLocaleString('en-IN');

	private readonly query = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('tab'))), {
		initialValue: null,
	});
	/** The tab in the address; Overview when it names none of the four. */
	readonly tab = computed<PullTab>(() => PULL_TABS.find((t) => t === this.query()) ?? 'overview');

	protected readonly q = injectQuery(() => ({
		queryKey: ['pull', this.ctx.projectId(), this.ctx.repoId(), this.number()],
		queryFn: () => this.api.pull(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.number()),
		// While any check runs, the page reads again every 30 seconds, then stops.
		refetchInterval: (query: { state: { data?: unknown } }) => {
			const a = query.state.data as { state: string; data?: { checks: { running: number } } } | undefined;
			return a?.state === 'ok' && a.data?.checks.running ? 30_000 : false;
		},
	}));
	readonly page = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly status = computed(() => {
		const p = this.page();
		return p ? mergeStatus(p) : null;
	});
	/** The badge after the title: what most needs saying about where it stands. */
	readonly stateWord = computed(() => {
		const p = this.page();
		if (!p) return '';
		if (p.state !== 'open') return p.state;
		if (p.checks.failed) return 'merge blocked';
		if (p.checks.running) return 'checks running';
		return this.status()?.canMerge ? 'ready to merge' : 'not ready';
	});

	protected label(t: PullTab): string {
		return { overview: 'Overview', commits: 'Commits', checks: 'Checks', files: 'Files changed' }[t];
	}
	/** Opens a tab; the commit, check and file chosen in another tab are left behind. */
	go(t: PullTab): void {
		void this.router.navigate([], {
			queryParams: { tab: t, commit: null, check: null, file: null },
			queryParamsHandling: 'merge',
		});
	}

	/* the buttons: each opens its form (with the PIN) over the page */
	readonly modal = signal<string | null>(null);
	/** What was typed in the comment box, carried into the Comment form. */
	readonly draft = signal('');
	protected readonly mq = injectQuery(() => ({
		queryKey: ['product-form', this.ctx.projectId(), this.ctx.repoId(), 'pulls', this.modal(), this.modalId()],
		queryFn: () =>
			this.api.productForm(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				'pulls',
				// The read is on only while a form is open.
				String(this.modal()),
				this.modalId(),
			),
		enabled: !!this.modal(),
	}));
	readonly modalForm = computed<ProductForm | null>(() => {
		const a = this.mq.data();
		if (a?.state !== 'ok' || a.data.type !== 'form') return null;
		const draft = this.draft();
		return {
			...a.data.form,
			fields: a.data.form.fields.map((f) => (f.key === 'body' && draft ? { ...f, value: draft } : f)),
		};
	});
	protected formTitle(form: string): string {
		return FORM_TITLES[form] ?? form;
	}
	act(form: string): void {
		this.modal.set(form);
	}
	/** The form's id: the pull request, and for Change the base branch the branch picked ("7:staging"). */
	readonly modalId = computed(() =>
		this.modal() === 'base' ? `${this.number()}:${this.baseTo()}` : String(this.number()),
	);

	/* the base's ▾ and the head's copy button (brief 7Hu1SuB3A8qiJzeDwvFZLR, A2–A4) */
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	readonly baseOpen = signal(false);
	/** The branch picked as the new base, carried into the form and its counts. */
	readonly baseTo = signal('');
	readonly copied = signal(false);
	protected readonly bq = injectQuery(() => {
		const repository = this.ctx.repo()?.sourceCode.repository ?? '';
		return {
			queryKey: ['pull-branches', repository],
			queryFn: () => this.api.repositoryBranches(repository),
			enabled: this.baseOpen() && !!repository,
		};
	});
	/** GitHub's branches only, never the one the pull request comes from. */
	readonly baseChoices = computed(() =>
		(this.bq.data()?.branches ?? []).filter((b) => b.onGitHub && b.name !== this.page()?.head),
	);
	readonly baseNotes = computed<Record<string, string>>(() => {
		const p = this.page();
		return p ? { [p.base]: 'the base now' } : {};
	});
	protected readonly pq = injectQuery(() => ({
		queryKey: ['pull-base-preview', this.ctx.projectId(), this.ctx.repoId(), this.number(), this.baseTo()],
		queryFn: () =>
			this.api.pullBasePreview(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.number(), this.baseTo()),
		enabled: this.modal() === 'base' && !!this.baseTo(),
	}));
	/** Q1 B: the new base's commits and files, or why they could not be counted. */
	readonly previewSaid = computed(() => {
		const a = this.pq.data();
		if (!a) return this.pq.isError() ? 'could not be counted' : 'counting…';
		return a.state === 'ok' ? this.held(a.data.commits, a.data.files) : a.message;
	});
	protected held(commits: number, files: number): string {
		const c = `${this.count(commits)} ${commits === 1 ? 'commit' : 'commits'}`;
		return `${c} · ${this.count(files)} ${files === 1 ? 'file' : 'files'}`;
	}
	openBase(): void {
		this.baseOpen.set(true);
	}
	/** Whether this opening of the picker has had its focus yet. */
	private baseFocused = false;
	/**
	 * Once the branches are in (the picker's box is off until then), its box takes the focus, which opens its list:
	 * once per opening.
	 */
	private readonly focusBase = effect(() => {
		if (!this.baseOpen()) {
			this.baseFocused = false;
			return;
		}
		if (!this.baseChoices().length || this.baseFocused) return;
		this.baseFocused = true;
		setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('rc-branch-picker input')?.focus());
	});
	/** Focus leaving the picker (a click elsewhere) puts the base box back. */
	baseLeft(e: FocusEvent): void {
		if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) this.baseOpen.set(false);
	}
	changeBase(branch: string): void {
		this.baseOpen.set(false);
		this.baseTo.set(branch);
		this.act('base');
	}
	/** The repository's branches, to tell a deleted head (common after a merge) from one to open. */
	protected readonly refsQ = injectQuery(() => ({
		queryKey: ['code-refs', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.codeRefs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
	}));
	/** A branch GitHub no longer has; unknown while the branches are read, so it stays a link. */
	gone(name: string): boolean {
		const a = this.refsQ.data();
		return a?.state === 'ok' && !a.data.branches.some((b) => b.name === name);
	}
	/** A branch name opens the console's Code page on that branch (brief 7Hu1SuB3A8qiJzeDwvFZLR, Q2 C). */
	openBranch(name: string): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'code'], {
			queryParams: { tab: 'files', ref: name },
		});
	}
	/** Copies the branch's name; where the browser refuses, the name is selected for ⌘C instead. */
	copy(text: string): void {
		const done = () => {
			this.copied.set(true);
			setTimeout(() => this.copied.set(false), 1500);
		};
		const name = this.host.nativeElement.querySelector('[data-head]');
		const select = () => name && getSelection()?.selectAllChildren(name);
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, select);
		else select();
	}

	comment(text: string): void {
		this.draft.set(text);
		this.act('comment');
	}
	/** After a form went through: close it, forget the comment, and read the pull request again. */
	sent(): void {
		this.modal.set(null);
		this.draft.set('');
		void this.queries.invalidateQueries({ queryKey: ['pull'] });
		void this.queries.invalidateQueries({ queryKey: ['pulls'] });
	}

	/** 1–4 open the tabs; Esc goes back to the list. Typing in a field is left alone. */
	key(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (this.modal() || e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select')) return;
		const tab = PULL_TABS[Number(e.key) - 1];
		if (tab) this.go(tab);
		else if (e.key === 'Escape')
			void this.router.navigate([], {
				queryParams: { pr: null, tab: 'list', commit: null, check: null, file: null },
				queryParamsHandling: 'merge',
			});
	}
}
