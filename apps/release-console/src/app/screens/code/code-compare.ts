import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { CodeDiff } from './code-diff';
import { CodeNav } from './code-nav';
import { CodeSwitcher } from './code-switcher';
import { CodeTree } from './code-tree';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks } from '../../kit/blocks';
import { KitBanner, KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';
import { byDay, diffRows, fileRows } from '../pulls/pull-view';

import type { RepoInfo } from '@saha-textile/release-console-contracts';

/**
 * Compare (brief 7Hu1SuB3A8qiJzeDwvFZLR, C12), in the kit: two refs, where they stand, the open pull request for them
 * or the Create pull request form (with the PIN) as a banner, and their commits (a kit card per day) and changed files
 * (the tree and changed lines of a pull request's Files changed), switched with chips.
 */
@Component({
	selector: 'rc-code-compare',
	imports: [KitBlocks, KitBanner, KitPanel, Loading, CodeChange, CodeSwitcher, CodeTree, CodeDiff],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap"
		>
			<span
				class="mono m"
				style="font-size: 12px"
			>
				base
			</span>
			<rc-code-switcher
				[current]="base()"
				[canCreate]="false"
				(picked)="nav.go({ base: $event })"
				(viewAll)="nav.open($event)"
			/>
			<span class="m">←</span>
			<span
				class="mono m"
				style="font-size: 12px"
			>
				compare
			</span>
			<rc-code-switcher
				[current]="head()"
				[canCreate]="false"
				(picked)="nav.go({ head: $event })"
				(viewAll)="nav.open($event)"
			/>
			<button
				type="button"
				class="btn"
				aria-label="Swap the two"
				data-tip="Swap"
				(click)="nav.go({ base: head(), head: base() })"
			>
				⇄
			</button>
		</div>
		@if (base() === head()) {
			<rc-k-banner>Choose two different branches, tags or commits to compare.</rc-k-banner>
		} @else if (q.isPending()) {
			<rc-loading what="Comparing on GitHub…" />
		} @else if (c(); as cmp) {
			<div
				class="mono"
				style="font-size: 12px"
			>
				@switch (cmp.status) {
					@case ('identical') {
						<span class="m">These are identical.</span>
					}
					@case ('behind') {
						<span class="ta">
							{{ head() }} is {{ count(cmp.behind) }} commits behind {{ base() }}, with nothing new.
						</span>
					}
					@default {
						<span class="tg">{{ count(cmp.ahead) }} commits ahead</span>
						@if (cmp.behind) {
							<span class="ta">· {{ count(cmp.behind) }} behind</span>
						}
						· {{ count(cmp.files.total) }} files changed
					}
				}
			</div>
			@if (cmp.pull; as pr) {
				<rc-k-banner [hasAct]="true">
					These branches already have a pull request:
					<b>#{{ pr.number }}</b>
					{{ pr.title }}
					<button
						k-act
						type="button"
						class="btn"
						(click)="openPull(pr.number)"
					>
						Open #{{ pr.number }}
					</button>
				</rc-k-banner>
			} @else if (cmp.ahead) {
				<rc-k-banner [hasAct]="true">
					Discuss and review the changes in this comparison with others.
					<button
						k-act
						type="button"
						class="btn p"
						(click)="startPull(cmp.commits[0]?.headline ?? head())"
					>
						Create pull request
					</button>
				</rc-k-banner>
			}
			<div
				class="row"
				style="gap: 6px; flex-wrap: wrap"
				role="tablist"
			>
				<span
					role="tab"
					tabindex="0"
					[class]="part() === 'commits' ? 'chipg c' : 'chipg m'"
					[attr.aria-selected]="part() === 'commits'"
					(click)="nav.go({ part: null })"
					(keydown.enter)="nav.go({ part: null })"
				>
					Commits · {{ count(cmp.ahead) }}
				</span>
				<span
					role="tab"
					tabindex="0"
					[class]="part() === 'files' ? 'chipg c' : 'chipg m'"
					[attr.aria-selected]="part() === 'files'"
					(click)="nav.go({ part: 'files' })"
					(keydown.enter)="nav.go({ part: 'files' })"
				>
					Files changed · {{ count(cmp.files.total) }}
				</span>
			</div>
			@if (part() === 'commits') {
				@if (cmp.ahead > cmp.commits.length) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						The newest {{ cmp.commits.length }} of {{ count(cmp.ahead) }} commits, as GitHub's compare shows
						them.
					</div>
				}
				<rc-k-blocks
					icon="tabler/git-commit"
					[blocks]="commitBlocks()"
				/>
			} @else {
				@if (cmp.files.note) {
					<rc-k-banner tone="a">{{ cmp.files.note }}</rc-k-banner>
				}
				<div
					[class]="vp.phone() ? '' : 'g12'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					<rc-k-panel
						icon="tabler/files"
						[title]="'Changed files · ' + count(cmp.files.total)"
					>
						<rc-code-tree
							label="Changed files"
							[counts]="true"
							[rows]="rows()"
							[selected]="chosen()"
							(picked)="pick($event.path, $event.folder)"
						/>
					</rc-k-panel>
					<rc-k-panel
						icon="tabler/file-diff"
						title="Changes"
					>
						@if (chosen()) {
							<div
								class="mono tc"
								style="font-size: 12px"
							>
								{{ chosen() }}
							</div>
						}
						@if (!chosen()) {
							<div
								class="t m"
								style="font-size: 13px"
							>
								Choose a file.
							</div>
						} @else if (dq.isPending()) {
							<rc-loading what="Reading the changes…" />
						} @else if (lines(); as ls) {
							<rc-code-diff [rows]="ls" />
						} @else {
							<div
								class="t tr"
								style="font-size: 13px"
							>
								{{ diffError() }}
							</div>
						}
					</rc-k-panel>
				</div>
			}
		} @else {
			<rc-k-banner tone="r">{{ error() }}</rc-k-banner>
		}
		@if (pulling()) {
			<rc-code-change
				title="Open a pull request"
				submit="Create pull request"
				[width]="560"
				[ready]="!!pullTitle().trim()"
				[run]="pullRun"
				(closed)="pulling.set(false)"
				(finished)="pulled()"
			>
				<div class="t">
					<b>{{ head() }}</b>
					into
					<b>{{ base() }}</b>
				</div>
				<div class="fld">
					<label>Title</label>
					<input
						class="in"
						aria-label="Title"
						[value]="pullTitle()"
						(input)="pullTitle.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Description (Markdown, @names, #numbers)</label>
					<textarea
						class="in"
						rows="6"
						aria-label="Description"
						[value]="pullBody()"
						(input)="pullBody.set($any($event.target).value)"
					></textarea>
				</div>
				<div
					class="row"
					role="switch"
					tabindex="0"
					[attr.aria-checked]="pullDraft()"
					(click)="pullDraft.set(!pullDraft())"
					(keydown.enter)="pullDraft.set(!pullDraft())"
				>
					<span [class]="pullDraft() ? 'chipg c' : 'chipg m'">{{ pullDraft() ? 'on' : 'off' }}</span>
					<span class="t">Open as a draft</span>
				</div>
			</rc-code-change>
		}
	`,
})
export class CodeCompare {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	private readonly queries = injectQueryClient();
	protected readonly nav = inject(CodeNav);
	protected readonly vp = inject(Viewport);
	readonly info = input.required<RepoInfo>();
	protected readonly when = when;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	readonly chosenPath = signal('');
	readonly closed = signal(new Set<string>());
	readonly pulling = signal(false);
	readonly pullTitle = signal('');
	readonly pullBody = signal('');
	readonly pullDraft = signal(false);

	readonly base = computed(() => this.nav.param('base') || this.info().defaultBranch);
	readonly head = computed(() => this.nav.param('head') || this.info().defaultBranch);
	readonly part = computed(() => (this.nav.param('part') === 'files' ? 'files' : 'commits'));
	protected readonly q = injectQuery(() => ({
		queryKey: ['code-compare', this.nav.p(), this.nav.r(), this.base(), this.head()],
		queryFn: () => this.api.codeCompare(this.nav.p(), this.nav.r(), this.base(), this.head()),
		enabled: this.base() !== this.head(),
	}));
	readonly c = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly error = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'GitHub could not compare them.';
	});
	readonly days = computed(() => byDay(this.c()?.commits ?? []));
	/** The commits as a kit card per day, as GitHub groups them; a row opens the commit. */
	readonly commitBlocks = computed<KitBlock[]>(() => {
		const days = this.days();
		if (!days.length) return [{ k: 'card', title: 'Commits · 0', wide: true, empty: { title: 'No commits.' } }];
		return days.map((d) => ({
			k: 'card',
			title: `Commits on ${d.day} · ${d.commits.length}`,
			icon: 'tabler/git-commit',
			items: [
				{
					k: 'table',
					head: ['Commit', 'Who', 'Id'],
					open: (row) => this.nav.open('commits', { sha: row.id }),
					rows: d.commits.map((x) => ({
						id: x.sha,
						cells: [{ t: x.headline }, { t: x.author }, { t: x.sha.slice(0, 7) }],
					})),
				},
			],
		}));
	});
	private readonly files = computed(() => this.c()?.files.files ?? []);
	readonly chosen = computed(() => this.chosenPath() || this.files()[0]?.path || '');
	readonly rows = computed(() => {
		const open = new Set<string>();
		for (const f of this.files()) {
			const parts = f.path.split('/').slice(0, -1);
			parts.forEach((_, i) => open.add(parts.slice(0, i + 1).join('/')));
		}
		for (const folder of this.closed()) open.delete(folder);
		return fileRows(this.files(), open, '');
	});
	protected readonly dq = injectQuery(() => ({
		queryKey: ['code-compare-diff', this.nav.p(), this.nav.r(), this.base(), this.head(), this.chosen()],
		queryFn: () =>
			this.api.codeCompareDiff(this.nav.p(), this.nav.r(), {
				base: this.base(),
				head: this.head(),
				path: this.chosen(),
				whole: false,
			}),
		enabled: this.part() === 'files' && !!this.chosen(),
	}));
	readonly lines = computed(() => {
		const a = this.dq.data();
		return a?.state === 'ok' ? diffRows(a.data.lines, a.data.path) : null;
	});
	readonly diffError = computed(() => {
		const a = this.dq.data();
		return a && a.state !== 'ok' ? a.message : 'The changes could not be read.';
	});

	pick(path: string, folder: boolean): void {
		if (!folder) {
			this.chosenPath.set(path);
			return;
		}
		const next = new Set(this.closed());
		if (next.has(path)) next.delete(path);
		else next.add(path);
		this.closed.set(next);
	}
	openPull(n: number): void {
		void this.router.navigate(['/p', this.nav.p(), 'r', this.nav.r(), 'pulls'], {
			queryParams: { tab: 'overview', pr: n },
		});
	}
	/** GitHub's form starts with the newest commit's headline as the title. */
	startPull(title: string): void {
		this.pullTitle.set(title);
		this.pullBody.set('');
		this.pullDraft.set(false);
		this.pulling.set(true);
	}
	readonly pullRun = (pin: string) =>
		this.api.codeChange(this.nav.p(), this.nav.r(), 'pull', {
			pin,
			base: this.base(),
			head: this.head(),
			title: this.pullTitle().trim(),
			body: this.pullBody(),
			draft: this.pullDraft(),
		});
	pulled(): void {
		this.pulling.set(false);
		void this.queries.invalidateQueries({ queryKey: ['code-compare'] });
	}
}
