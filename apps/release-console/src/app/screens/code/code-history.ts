import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	afterRenderEffect,
	computed,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';

import {
	pickedWords,
	type CodeChecks,
	type CodeHistory,
	type PullFile,
	type VendorAnswer,
} from '@saha-textile/release-console-contracts';
import { injectInfiniteQuery, injectQuery } from '@tanstack/angular-query-experimental';

import { CodeDiff } from './code-diff';
import { CodeNav } from './code-nav';
import { CodeSwitcher } from './code-switcher';
import { CodeTree } from './code-tree';
import { checkMark } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks, toneOf } from '../../kit/blocks';
import { KitBanner, KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';
import { WhenBox } from '../../shared/when-box';
import { byDay, diffRows, fileRows } from '../pulls/pull-view';

/** A commit's checks in words, for its chip. */
const CHECKS_SAID: Record<CodeChecks, string> = {
	passed: 'passed',
	failed: 'failed',
	running: 'running',
	none: 'no checks',
};

/**
 * History (brief 7Hu1SuB3A8qiJzeDwvFZLR, C7): a branch's commits, or one file's, newest first, a kit card per day as
 * GitHub groups them, 100 at a time as the end scrolls into view, with GitHub's author and date filters as kit fields.
 * A row opens the commit; Copy copies its id; Browse opens the code as it was at that commit.
 */
@Component({
	selector: 'rc-code-history',
	imports: [KitBlocks, Loading, CodeSwitcher, WhenBox],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap; align-items: end"
		>
			<rc-code-switcher
				[current]="ref()"
				[canCreate]="false"
				(picked)="nav.go({ ref: $event })"
				(viewAll)="nav.open($event)"
			/>
			@if (nav.path()) {
				<span
					class="mono"
					style="font-size: 12px"
				>
					History of
					<b>{{ nav.path() }}</b>
				</span>
				<button
					type="button"
					class="btn"
					(click)="nav.go({ path: null })"
				>
					All files
				</button>
			}
			<span class="grow"></span>
			<div class="fld">
				<label>Author</label>
				<input
					class="in"
					placeholder="any GitHub user"
					aria-label="Commits by this GitHub user"
					[value]="nav.param('author')"
					(change)="nav.go({ author: $any($event.target).value.trim() || null })"
				/>
			</div>
			<rc-when-box
				boxId="rc-commit-days"
				label="Days"
				[picks]="asked()"
				[last]="today()"
				[openEnd]="true"
				[placeholder]="anyDay()"
				kind="days"
				[today]="today()"
				(picked)="nav.go({ since: $event[0] ?? null, until: $event[1] ?? null })"
			/>
		</div>
		@if (q.isPending()) {
			<rc-loading what="Reading the commits from GitHub…" />
		} @else {
			<rc-k-blocks
				icon="tabler/git-commit"
				[blocks]="blocks()"
			/>
			@if (q.hasNextPage()) {
				<div
					#more
					class="row"
					style="justify-content: center"
				>
					<button
						type="button"
						class="btn"
						[disabled]="q.isFetchingNextPage()"
						(click)="next()"
					>
						{{ q.isFetchingNextPage() ? 'Reading…' : 'Show the next 100' }}
					</button>
				</div>
			}
		}
	`,
})
export class CodeHistoryTab {
	private readonly api = inject(ConsoleApi);
	protected readonly nav = inject(CodeNav);
	readonly ref = input.required<string>();
	protected readonly when = when;
	protected readonly mark = checkMark;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	readonly copied = signal('');
	private readonly more = viewChild<ElementRef<HTMLElement>>('more');

	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	/** Today in India by the console's API: no commit is later. */
	protected readonly today = computed(() => this.mode.data()?.today ?? null);
	/** The days in the address: from the first on, or a first and a last. */
	protected readonly asked = computed(() =>
		this.nav.param('since') ? [this.nav.param('since'), this.nav.param('until')].filter(Boolean) : [],
	);
	/** An address with a last day alone still counts, and the empty box says so. */
	protected readonly anyDay = computed(() => {
		const until = this.nav.param('until');
		return until ? `up to ${pickedWords(until)}` : 'any day';
	});

	readonly q = injectInfiniteQuery(() => {
		const filters = {
			ref: this.ref(),
			path: this.nav.path(),
			author: this.nav.param('author'),
			since: this.nav.param('since'),
			until: this.nav.param('until'),
		};
		return {
			queryKey: ['code-history', this.nav.p(), this.nav.r(), filters],
			queryFn: ({ pageParam }: { pageParam: string }) =>
				this.api.codeHistory(this.nav.p(), this.nav.r(), { ...filters, after: pageParam }),
			initialPageParam: '',
			getNextPageParam: (last: VendorAnswer<CodeHistory>) =>
				last.state === 'ok' && last.data.next ? last.data.next : undefined,
		};
	});
	private readonly answers = computed(() => this.q.data()?.pages ?? []);
	readonly failure = computed(() => {
		const bad = this.answers().find(
			(a): a is Exclude<VendorAnswer<CodeHistory>, { state: 'ok' }> => a.state !== 'ok',
		);
		return bad ? bad.message : null;
	});
	readonly commits = computed(() => this.answers().flatMap((a) => (a.state === 'ok' ? a.data.commits : [])));
	readonly days = computed(() => byDay(this.commits()));
	readonly total = computed(() => {
		const first = this.answers()[0];
		return first?.state === 'ok' ? first.data.total : 0;
	});
	/** A kit card per day, as GitHub groups commits; the first carries the count. */
	readonly blocks = computed<KitBlock[]>(() => {
		const bad = this.failure();
		if (bad) return [{ k: 'banner', tone: 'r', t: bad }];
		const days = this.days();
		const total = `${this.count(this.total())} ${this.total() === 1 ? 'commit' : 'commits'}`;
		if (!days.length) return [{ k: 'card', title: total, wide: true, empty: { title: 'No commits match.' } }];
		return days.map((d, n) => ({
			k: 'card',
			title: `Commits on ${d.day} · ${d.commits.length}`,
			icon: 'tabler/git-commit',
			chips: n ? [] : [{ t: total }],
			items: [
				{
					k: 'table',
					head: ['Commit', 'Checks', 'Who', 'When', 'Id', '', ''],
					open: (row) => this.nav.go({ sha: row.id }),
					rows: d.commits.map((c) => {
						const m = this.mark(c.checks);
						return {
							id: c.sha,
							cells: [
								{ t: c.headline },
								m.text ? { t: CHECKS_SAID[c.checks], pill: toneOf(m.tone) } : { t: 'no checks' },
								{ t: c.author },
								{ t: when(c.date) },
								{ t: c.sha.slice(0, 7) },
								{ t: this.copied() === c.sha ? '✓ Copied' : '⧉ Copy id', act: () => this.copy(c.sha) },
								{ t: '‹› Browse', act: () => this.nav.at(c.sha, '', 'tree') },
							],
						};
					}),
				},
			],
		}));
	});

	constructor() {
		let seen: IntersectionObserver | null = null;
		afterRenderEffect(() => {
			const el = this.more()?.nativeElement;
			seen?.disconnect();
			if (!el || typeof IntersectionObserver === 'undefined') return;
			seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && this.next());
			seen.observe(el);
		});
		inject(DestroyRef).onDestroy(() => seen?.disconnect());
	}

	next(): void {
		if (this.q.hasNextPage() && !this.q.isFetchingNextPage()) void this.q.fetchNextPage();
	}
	copy(sha: string): void {
		const done = () => {
			this.copied.set(sha);
			setTimeout(() => this.copied.set(''), 1500);
		};
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(sha).then(done, () => undefined);
	}
}

/**
 * One commit (a history row, a file's last commit): its whole message, author, checks and its changed files with their
 * lines, from the pull request routes, which read a commit by its id alone (the number in their address is unused).
 * Drawn with the Files changed tab's tree and changed lines, in kit cards.
 */
@Component({
	selector: 'rc-code-commit',
	imports: [KitPanel, KitBanner, Loading, CodeTree, CodeDiff],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (cq.isPending()) {
			<rc-loading what="Reading the commit from GitHub…" />
		} @else if (commit(); as c) {
			<rc-k-panel
				icon="tabler/git-commit"
				[title]="'Commit ' + c.sha.slice(0, 7) + ' · ' + c.author + ' · ' + when(c.date)"
			>
				<button
					k-ch
					type="button"
					class="btn"
					(click)="nav.at(c.sha, '', 'tree')"
				>
					Browse files
				</button>
				<button
					k-ch
					type="button"
					class="btn"
					(click)="nav.go({ sha: null })"
				>
					Back to the history
				</button>
				<div class="t">
					<b>{{ headline() }}</b>
				</div>
				@for (para of body(); track $index) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ para }}
					</div>
				}
				<div
					class="t m"
					style="font-size: 13px"
				>
					Checks: {{ c.checks.total }} ·
					<span class="tg">{{ c.checks.passed }} passed</span>
					·
					<span [class]="c.checks.failed ? 'tr' : 'm'">{{ c.checks.failed }} failed</span>
				</div>
			</rc-k-panel>
			@if (c.files.note) {
				<rc-k-banner tone="a">{{ c.files.note }}</rc-k-banner>
			}
			<div
				[class]="vp.phone() ? '' : 'g12'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-k-panel
					icon="tabler/files"
					[title]="'Changed files · ' + c.files.files.length"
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
		} @else {
			<rc-k-banner tone="r">{{ commitError() }}</rc-k-banner>
		}
	`,
})
export class CodeCommit {
	private readonly api = inject(ConsoleApi);
	protected readonly nav = inject(CodeNav);
	protected readonly vp = inject(Viewport);
	readonly sha = input.required<string>();
	protected readonly when = when;
	readonly chosenPath = signal('');
	/** Folders the person closed; every folder of a commit starts open. */
	readonly closed = signal(new Set<string>());
	protected readonly cq = injectQuery(() => ({
		queryKey: ['code-commit', this.nav.p(), this.nav.r(), this.sha()],
		queryFn: () => this.api.pullCommit(this.nav.p(), this.nav.r(), 1, this.sha()),
	}));
	readonly commit = computed(() => {
		const a = this.cq.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly commitError = computed(() => {
		const a = this.cq.data();
		return a && a.state !== 'ok' ? a.message : 'The commit could not be read.';
	});
	readonly headline = computed(() => this.commit()?.message.split('\n')[0] ?? '');
	readonly body = computed(() =>
		(this.commit()?.message ?? '')
			.split('\n')
			.slice(1)
			.join('\n')
			.split(/\n\s*\n/)
			.map((p) => p.trim())
			.filter(Boolean),
	);
	private readonly files = computed<PullFile[]>(() => this.commit()?.files.files ?? []);
	/** The chosen file, or the first one. */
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
		queryKey: ['code-commit-diff', this.nav.p(), this.nav.r(), this.sha(), this.chosen()],
		queryFn: () => this.api.pullDiff(this.nav.p(), this.nav.r(), 1, this.chosen(), false, this.sha()),
		enabled: !!this.chosen(),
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
}
