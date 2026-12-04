import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions, usePageNote } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** Every 5 minutes while open, and at once on opening (GitHub allows 5,000 calls an hour). */
export const CHANGES_REFRESH_MS = 5 * 60 * 1000;

/**
 * Ship › Release › Changes (brief 26gq3NbcbBESea6abRtsa3, screen 6): for each environment and the
 * next one, the commits its branch has that the next one's lacks, with database migrations and
 * secret-name changes called out, from GitHub's compare.
 */
@Component({
	selector: 'rc-changes-screen',
	imports: [Loading, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data()) {
			<rc-loading [what]="reading" />
		}
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class ChangesScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly view = injectQuery(() => ({
		queryKey: ['releases', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.releases(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
		refetchInterval: CHANGES_REFRESH_MS,
	}));
	protected readonly readAt = computed(() =>
		this.view.dataUpdatedAt()
			? `read ${new Date(this.view.dataUpdatedAt()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => void this.view.refetch() };
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => this.readAt());
	}
	protected readonly icon = 'tabler/git-compare';
	protected readonly reading = 'Asking GitHub what each environment would receive…';
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (!a) return [];
		if (a.state !== 'ok') return [{ k: 'banner', tone: 'a', t: a.message }];
		if (!a.data.comparisons.length)
			return [
				{ k: 'card', title: '', empty: { title: 'This repository has one environment: nothing to compare.' } },
			];
		return a.data.comparisons.map((c) => ({
			k: 'card' as const,
			title: `${c.from} (${c.fromBranch}) → ${c.to} (${c.toBranch})`,
			icon: 'tabler/git-compare',
			chips: c.note
				? []
				: [
						{ t: `${c.aheadBy} commits · ${c.files} files` },
						...(c.migrations ? [{ t: 'database migrations', tone: 'a' as const }] : []),
						...(c.secretNames ? [{ t: 'secret names changed', tone: 'a' as const }] : []),
					],
			items: c.note
				? [{ k: 'note' as const, t: c.note }]
				: c.commits.length
					? [
							{
								k: 'table' as const,
								head: ['Commit', 'Message', 'Who'],
								rows: c.commits.map((m) => ({
									id: m.sha,
									cells: [{ t: m.sha }, { t: m.message }, { t: m.author }],
								})),
							},
						]
					: [],
			buttons: c.url
				? [{ t: 'Open on GitHub ↗', run: () => window.open(c.url as string, '_blank', 'noopener') }]
				: [],
		}));
	});
}
