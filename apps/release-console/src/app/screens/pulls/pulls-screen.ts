import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { envOfBranch } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { PullPage } from './pull-page';
import { checksSaid, reviewSaid } from './pull-view';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { type KitBlock, KitBlocks, type KitRow, toneOf } from '../../kit/blocks';
import { when } from '../../pages/format-time';
import { injectDefaultBranch } from '../env-tag-dialog';
import { VendorState } from '../vendor-screens';

/**
 * Ship › Code › Pull requests: open pull requests (or the newest closed and merged ones) read live from GitHub,
 * each row opening that pull request's own page (`?pr=7`), as GitHub's list does (brief E5WE6RSF2AJvpxDyDA1EJt).
 */
@Component({
	selector: 'rc-pulls-screen',
	imports: [VendorState, KitBlocks, PullPage],
	host: { style: 'display: contents' },
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@if (pr(); as n) {
			<rc-pull-page [number]="n" />
		} @else {
			<rc-vendor-state
				vendor="GitHub"
				[answer]="q.data()"
				[pending]="q.isPending()"
				[failed]="q.isError()"
			>
				<rc-k-blocks
					icon="tabler/git-pull-request"
					[blocks]="blocks()"
				/>
			</rc-vendor-state>
		}
	`,
})
export class PullsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly when = when;
	protected readonly checks = checksSaid;
	protected readonly review = reviewSaid;
	protected readonly count = (x: number) => x.toLocaleString('en-IN');
	private readonly branches = injectDefaultBranch();

	private readonly params = toSignal(
		inject(ActivatedRoute).queryParamMap.pipe(map((q) => ({ pr: q.get('pr'), state: q.get('state') }))),
		{ initialValue: { pr: null, state: null } },
	);
	/** The pull request whose page is open, from `?pr=`; none shows the list. */
	readonly pr = computed(() => {
		const n = Number(this.params().pr);
		return Number.isInteger(n) && n > 0 ? n : null;
	});
	readonly state = computed<'open' | 'closed'>(() => (this.params().state === 'closed' ? 'closed' : 'open'));

	/** The environments a pull request's target branch deploys to (owner, 23 Nov). */
	protected envOfBranch(branch: string): string {
		const envs = this.ctx.repo()?.environments ?? [];
		return envOfBranch(envs, branch, this.branches.data()?.defaultBranch ?? '') ?? '—';
	}
	readonly q = injectQuery(() => ({
		queryKey: ['pulls', this.ctx.projectId(), this.ctx.repoId(), this.state()],
		queryFn: () => this.api.pulls(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.state()),
		refetchInterval: 60_000,
		enabled: this.pr() === null,
	}));
	readonly rows = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : [];
	});
	readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});

	/** The list in the approved frame: one card, its table, and chips that switch open and closed. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const open = this.state() === 'open';
		const rows: KitRow[] = this.rows().map((p) => {
			const c = this.checks(p.checks);
			const r = this.review(p.review);
			const flags = [p.draft ? 'draft' : '', p.state === 'open' ? '' : p.state].filter(Boolean).join(' · ');
			const commits = `${this.count(p.commits)} ${p.commits === 1 ? 'commit' : 'commits'}`;
			return {
				id: String(p.number),
				cells: [
					{ t: String(p.number) },
					{
						t: `${p.title}${flags ? ` (${flags})` : ''} ${p.author} · ${commits} · +${this.count(p.additions)} −${this.count(p.deletions)}`,
					},
					{ t: c.text, pill: toneOf(c.tone) },
					{ t: r.text, pill: toneOf(r.tone) },
					{ t: `${p.branch} → ${p.base}` },
					{ t: when(p.updatedAt) },
					{ t: this.envOfBranch(p.base) },
				],
			};
		});
		return [
			{
				k: 'card',
				title: `${open ? 'Open' : 'Closed and merged'} pull requests · ${rows.length} · read ${when(this.readAt())}`,
				chips: [
					{ t: 'open', tone: open ? 'c' : 'm', run: () => this.show('open') },
					{ t: 'closed and merged', tone: open ? 'm' : 'c', run: () => this.show('closed') },
				],
				items: rows.length
					? [
							{
								k: 'table',
								head: ['#', 'Title', 'Checks', 'Review', 'Branch', 'Updated', 'Environment'],
								rows,
								open: (row) => this.open(Number(row.id)),
							},
						]
					: [],
				empty: rows.length
					? undefined
					: { title: open ? 'No open pull requests.' : 'No closed or merged pull requests.' },
			},
		];
	});

	/** A row opens its pull request's own page (owner, 24 Nov: "it should be clickable"). */
	open(n: number): void {
		void this.router.navigate([], { queryParams: { pr: n, tab: 'overview' }, queryParamsHandling: 'merge' });
	}
	show(state: string): void {
		void this.router.navigate([], {
			queryParams: { state: state === 'closed' ? 'closed' : null },
			queryParamsHandling: 'merge',
		});
	}
}
