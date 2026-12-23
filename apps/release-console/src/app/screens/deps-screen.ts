import { ChangeDetectionStrategy, Component, computed, inject, viewChild } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions, usePageNote } from '../kit/page-action';
import { Loading } from '../shared/loading';
import { DepsFamily } from './families/deps-family';

/** Hourly while open (GitHub updates alerts on its own schedule), and at once on opening. */
export const DEPS_REFRESH_MS = 60 * 60 * 1000;

/** Open alerts counted by severity, most severe first. */
export function bySeverity(alerts: { severity: string }[]): { severity: string; count: number }[] {
	const order = ['critical', 'high', 'medium', 'moderate', 'low', 'warning', 'note', 'error', ''];
	const counts = new Map<string, number>();
	for (const a of alerts) counts.set(a.severity.toLowerCase(), (counts.get(a.severity.toLowerCase()) ?? 0) + 1);
	return [...counts.entries()]
		.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
		.map(([severity, count]) => ({ severity: severity || 'unrated', count }));
}

/**
 * Ship › Packages › Dependencies (brief 26gq3NbcbBESea6abRtsa3, screen 7): known security holes in
 * the packages this repository uses (Dependabot) and code-scanning findings, from GitHub (free for a
 * public repository), with a link to each alert.
 */
@Component({
	selector: 'rc-deps-screen',
	imports: [Loading, KitBlocks, DepsFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data()) {
			<rc-loading [what]="reading" />
		}
		<!-- G-03 (round of 7 Dec): dependency risk as a honeycomb, above the alerts. -->
		<rc-deps-family />
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class DepsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly view = injectQuery(() => ({
		queryKey: ['security', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.security(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
		refetchInterval: DEPS_REFRESH_MS,
	}));
	protected readonly severities = computed(() => {
		const a = this.view.data();
		return a?.state === 'ok' ? bySeverity(a.data.alerts) : [];
	});
	protected readonly readAt = computed(() =>
		this.view.dataUpdatedAt()
			? `read ${new Date(this.view.dataUpdatedAt()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);
	private readonly family = viewChild(DepsFamily);
	private readonly again: KitButton = {
		t: 'Check again',
		primary: true,
		run: () => {
			void this.view.refetch();
			this.family()?.again();
		},
	};
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => '');
	}
	protected readonly icon = 'tabler/shield-check';
	protected readonly reading = "Reading GitHub's alerts…";
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (!a) return [];
		if (a.state !== 'ok') return [{ k: 'banner', tone: 'a', t: a.message }];
		const sev = this.severities();
		return [
			{
				k: 'card',
				title: `Open alerts · ${this.readAt()}`,
				icon: 'tabler/shield-check',
				chips: sev.length
					? sev.map((s) => ({
							t: `${s.count} ${s.severity}`,
							tone:
								s.severity === 'critical' || s.severity === 'high'
									? ('r' as const)
									: s.severity === 'medium' || s.severity === 'moderate'
										? ('a' as const)
										: ('c' as const),
						}))
					: [{ t: 'no open alerts', tone: 'g' }],
				items: [
					...a.data.notes.map((t) => ({ k: 'note' as const, t })),
					...(a.data.alerts.length
						? [
								{
									k: 'table' as const,
									head: ['Package or rule', 'Where', 'Severity', 'Fixed in', ''],
									rows: a.data.alerts.map((x) => ({
										id: x.url,
										cells: [
											{ t: x.name },
											{ t: x.where },
											{ t: x.severity },
											{ t: x.fixedIn || '—' },
											{ t: 'Open on GitHub ↗', href: x.url },
										],
									})),
								},
							]
						: []),
				],
			},
		];
	});
}
