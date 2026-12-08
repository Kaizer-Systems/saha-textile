import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	afterRenderEffect,
	computed,
	inject,
	input,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { injectInfiniteQuery } from '@tanstack/angular-query-experimental';

import { byDay } from './pull-view';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { type KitBlock, KitBlocks, type Tone } from '../../kit/blocks';
import { KitBanner } from '../../kit/panel';
import { Loading } from '../../shared/loading';

import type { PullCommit, PullCommits, PullPage, VendorAnswer } from '@saha-textile/release-console-contracts';

const CHECKS: Record<PullCommit['checks'], { tone: Tone | null; said: string }> = {
	passed: { tone: 'g', said: 'checks passed' },
	failed: { tone: 'r', said: 'a check failed' },
	running: { tone: 'a', said: 'checks running' },
	none: { tone: null, said: 'no checks' },
};

/**
 * The Commits tab: every commit, newest first, a kit card per day as GitHub groups them, 100 at a time as you scroll.
 * They come from GitHub's compare list, which pages past the 250 a pull request's own list stops at. A commit opens
 * its own changes in Files changed, with its message and checks above them.
 */
@Component({
	selector: 'rc-pull-commits',
	imports: [KitBlocks, KitBanner, Loading],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (total() > 250) {
			<rc-k-banner>
				{{ count(total()) }} commits, all from GitHub: its compare list pages past the 250 a pull request’s own
				list stops at (up to 10,000).
			</rc-k-banner>
		}
		@if (q.isPending()) {
			<rc-loading what="Reading the commits from GitHub…" />
		} @else if (failure(); as f) {
			<rc-k-banner tone="r">{{ f }}</rc-k-banner>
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
						{{
							q.isFetchingNextPage()
								? 'Reading…'
								: 'Show the next 100 · ' + count(total() - shown()) + ' more'
						}}
					</button>
				</div>
			}
		}
	`,
})
export class PullCommitsTab {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	readonly pull = input.required<PullPage>();
	protected readonly checks = CHECKS;
	protected readonly count = (x: number) => x.toLocaleString('en-IN');
	private readonly more = viewChild<ElementRef<HTMLElement>>('more');

	readonly q = injectInfiniteQuery(() => ({
		queryKey: ['pull-commits', this.ctx.projectId(), this.ctx.repoId(), this.pull().number, this.pull().headSha],
		queryFn: ({ pageParam }: { pageParam: number }) =>
			this.api.pullCommits(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.pull().number, pageParam),
		initialPageParam: 1,
		getNextPageParam: (last: VendorAnswer<PullCommits>) =>
			last.state === 'ok' && last.data.page < last.data.pages ? last.data.page + 1 : undefined,
	}));
	private readonly answers = computed(() => this.q.data()?.pages ?? []);
	readonly failure = computed(() => {
		const bad = this.answers().find(
			(a): a is Exclude<VendorAnswer<PullCommits>, { state: 'ok' }> => a.state !== 'ok',
		);
		return bad ? bad.message : null;
	});
	readonly commits = computed(() => this.answers().flatMap((a) => (a.state === 'ok' ? a.data.commits : [])));
	readonly days = computed(() => byDay(this.commits()));
	readonly total = computed(() => {
		const first = this.answers()[0];
		return first?.state === 'ok' ? first.data.total : this.pull().commits;
	});
	readonly shown = computed(() => this.commits().length);
	/** A kit card per day; a row opens the commit's changes. */
	readonly blocks = computed<KitBlock[]>(() => {
		const days = this.days();
		if (!days.length)
			return [{ k: 'card', title: 'Commits · 0', icon: 'tabler/git-commit', empty: { title: 'No commits.' } }];
		return days.map((d) => ({
			k: 'card',
			title: `${d.day} · ${d.commits.length}`,
			icon: 'tabler/git-commit',
			items: [
				{
					k: 'table',
					head: ['Message', 'Who', 'Commit', 'Checks'],
					open: (row) => this.open(d.commits.find((c) => c.sha === row.id) as PullCommit),
					rows: d.commits.map((c) => {
						const ch = this.checks[c.checks];
						return {
							id: c.sha,
							cells: [
								{ t: c.headline },
								{ t: c.author },
								{ t: c.sha.slice(0, 8) },
								ch.tone ? { t: ch.said, pill: ch.tone } : { t: ch.said },
							],
						};
					}),
				},
			],
		}));
	});

	constructor() {
		// The next 100 come as the end of the list scrolls into view.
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
	open(c: PullCommit): void {
		void this.router.navigate([], {
			queryParams: { tab: 'files', commit: c.sha, file: null },
			queryParamsHandling: 'merge',
		});
	}
}
