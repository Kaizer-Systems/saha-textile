import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { checkIcon, tookSaid } from './pull-view';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { type KitBlock, KitBlocks, type KitCell, toneOf } from '../../kit/blocks';
import { KitPanel } from '../../kit/panel';
import { Loading } from '../../shared/loading';
import { CODE_BOX, CODE_LINE, CODE_NUM } from '../code/code-view';

import type { PullCheck, PullPage } from '@saha-textile/release-console-contracts';

/**
 * The Checks tab: every check on the newest commit as a kit card with its table (a status chip each, its tone bar
 * above), and a failed GitHub Actions check's log right here in the kit's log look (its last 200 lines, errors in the
 * log's red rows). A check from another tool links to that tool.
 */
@Component({
	selector: 'rc-pull-checks',
	imports: [KitBlocks, KitPanel, Loading],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-blocks
			icon="tabler/checks"
			[blocks]="blocks()"
		/>
		@if (openCheck(); as c) {
			<rc-k-panel
				icon="tabler/file-text"
				[title]="'Log of ' + c.name + ' · last 200 lines, errors red'"
			>
				<a
					k-ch
					class="btn"
					target="_blank"
					rel="noopener"
					[href]="c.url"
				>
					GitHub ↗
				</a>
				@if (log.isPending()) {
					<rc-loading what="Reading the log from GitHub…" />
				} @else if (lines(); as ls) {
					<div
						class="xlog"
						role="log"
						[style]="box"
					>
						@for (l of ls; track l.n) {
							<div
								[class]="l.bad ? 'e' : ''"
								[style]="line"
							>
								<span
									class="lv-i"
									[style]="num"
									[textContent]="l.n || ''"
								></span>
								<span
									[class]="l.bad ? 'lv-e' : ''"
									[textContent]="l.text"
								></span>
							</div>
						}
					</div>
				} @else {
					<div
						class="t tr"
						style="font-size: 13px"
					>
						{{ logError() }}
					</div>
				}
			</rc-k-panel>
		}
	`,
})
export class PullChecksTab {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	readonly pull = input.required<PullPage>();
	readonly again = output<void>();
	protected readonly icon = checkIcon;
	protected readonly took = (c: PullCheck) => tookSaid(c);
	protected readonly box = CODE_BOX;
	protected readonly line = CODE_LINE;
	protected readonly num = CODE_NUM;

	/** The checks as a kit card with its table; none ran: the kit's empty state. */
	readonly blocks = computed<KitBlock[]>(() => {
		const p = this.pull();
		const title = `Checks on ${p.headSha.slice(0, 8)} · ${p.checkList.length}`;
		const buttons =
			p.checks.failed && p.state === 'open'
				? [{ t: 'Run failed checks again', run: () => this.again.emit() }]
				: [];
		if (!p.checkList.length)
			return [{ k: 'card', title, icon: 'tabler/checks', empty: { title: 'No checks ran on this commit.' } }];
		return [
			{
				k: 'card',
				title,
				icon: 'tabler/checks',
				buttons,
				items: [
					{
						k: 'table',
						head: ['Check', 'Status', 'App', 'Took', ''],
						open: (row) => {
							const c = p.checkList.find((x) => String(x.id) === row.id);
							if (c?.status === 'failed' && c.actionsJob) this.show(c);
						},
						rows: p.checkList.map((c) => ({
							id: String(c.id),
							sel: c.id === this.openCheck()?.id,
							cells: [
								{ t: c.name },
								{ t: c.status, pill: toneOf(this.icon(c.status).tone) },
								{ t: c.app },
								{ t: this.took(c) },
								this.link(c),
							],
						})),
					},
				],
			},
		];
	});
	/** A failed Actions check opens its log here; another tool's check links to that tool. */
	private link(c: PullCheck): KitCell {
		if (c.status === 'failed' && c.actionsJob) return { t: 'Open its log ›', act: () => this.show(c) };
		if (!c.actionsJob && c.url) return { t: `open on ${c.app} ↗`, href: c.url };
		return { t: '' };
	}

	readonly open = toSignal(
		inject(ActivatedRoute).queryParamMap.pipe(map((q) => (q.get('check') ? Number(q.get('check')) : null))),
		{ initialValue: null },
	);
	readonly openCheck = computed(
		() => this.pull().checkList.find((c) => c.id === this.open() && c.actionsJob) ?? null,
	);
	readonly log = injectQuery(() => ({
		queryKey: ['pull-log', this.ctx.projectId(), this.ctx.repoId(), this.openCheck()?.id],
		queryFn: () =>
			this.api.pullLog(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.pull().number,
				// The read is on only while a check is open.
				(this.openCheck() as PullCheck).id,
			),
		enabled: !!this.openCheck(),
	}));
	readonly lines = computed(() => {
		const a = this.log.data();
		return a?.state === 'ok' ? a.data.lines : null;
	});
	readonly logError = computed(() => {
		const a = this.log.data();
		return a && a.state !== 'ok' ? a.message : 'The console API is not answering.';
	});

	show(c: PullCheck): void {
		void this.router.navigate([], { queryParams: { check: c.id }, queryParamsHandling: 'merge' });
	}
}
