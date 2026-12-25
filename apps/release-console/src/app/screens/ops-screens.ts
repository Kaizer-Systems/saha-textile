import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { DataFamily } from './families/data-family';
import { MessagesFamilies } from './families/shop-families';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions, usePageNote } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** Both screens read every minute while open, and at once on opening (brief's refresh table). */
export const OPS_REFRESH_MS = 60 * 1000;

/** A channel's delivered-or-sent share, as a whole percent; '—' without messages. */
export function reachedShare(c: { total: number; sent: number; delivered: number }): string {
	return c.total ? `${Math.round((100 * (c.sent + c.delivered)) / c.total)}%` : '—';
}

const CHANNEL_NAMES: Record<string, string> = { sms: 'Texts (SMS)', email: 'Emails', whatsapp: 'WhatsApp' };
export const channelName = (c: string): string => CHANNEL_NAMES[c] ?? c;

/** A message's result: green when it went, red when it never arrived (counted as failed in the totals), else grey. */
export function resultTone(status: string): 'g' | 'r' | 'c' {
	if (status === 'sent' || status === 'delivered') return 'g';
	return status === 'failed' || status === 'undelivered' ? 'r' : 'c';
}

const readAt = (at: number) =>
	at ? `read ${new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'reading…';

/**
 * Run › Job queues (brief 26gq3NbcbBESea6abRtsa3, screen 8): each background queue's waiting,
 * running, delayed and failed jobs, from the shop API's read-only `/ops` address.
 */
@Component({
	selector: 'rc-jobs-screen',
	imports: [Loading, KitBlocks, DataFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data()) {
			<rc-loading what="Reading the shop API's operations address…" />
		}
		<!-- R2 (G-10): the nightly backups' beats and timeline beside each queue's ring and bar. -->
		<rc-data-family />
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class JobsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly view = injectQuery(() => ({
		queryKey: ['ops-jobs', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () => this.api.opsJobs(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.state.environment()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
		refetchInterval: OPS_REFRESH_MS,
	}));
	protected readonly read = computed(() => readAt(this.view.dataUpdatedAt()));
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => void this.view.refetch() };
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => '');
	}
	protected readonly icon = 'tabler/stack-2';
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (!a) return [];
		// A failed read keeps the Queues card (view 103): its words, then Check again, on the phone too.
		if (a.state !== 'ok')
			return [
				{
					k: 'card',
					title: `Queues · ${this.read()}`,
					icon: 'tabler/stack-2',
					items: [{ k: 'note', t: a.message }],
				},
			];
		return [
			{
				k: 'card',
				title: `Queues · ${this.read()}`,
				icon: 'tabler/stack-2',
				items: [
					{
						k: 'table',
						head: ['Queue', 'Waiting', 'Running', 'Delayed', 'Failed', 'Done (kept)'],
						empty: 'Redis answered for no queue.',
						rows: a.data.queues.map((q) => ({
							id: q.queue,
							cells: [
								{ t: q.queue },
								{ t: String(q.waiting), pill: q.waiting > 10 ? ('a' as const) : undefined },
								{ t: String(q.active) },
								{ t: String(q.delayed) },
								{ t: String(q.failed), pill: q.failed > 0 ? ('r' as const) : undefined },
								{ t: String(q.completed) },
							],
						})),
					},
					{
						k: 'note',
						t: "Counts only, never a job's data. The jobs that run by the clock, and their runs, are on Schedules.",
					},
				],
			},
		];
	});
}

/**
 * Messages (brief 26gq3NbcbBESea6abRtsa3, screen 3): every text and email the shop sent in the last
 * 24 hours per channel and how each ended, from the API's outbox through `/ops`. Never a destination
 * or a message's text.
 */
@Component({
	selector: 'rc-messages-screen',
	imports: [Loading, KitBlocks, MessagesFamilies],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data()) {
			<rc-loading what="Reading the shop API's operations address…" />
		}
		<!-- R2 (G-19): delivery rings per channel beside the client-version honeycomb. -->
		<rc-messages-families />
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class MessagesScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly name = channelName;
	protected readonly reached = reachedShare;
	protected readonly view = injectQuery(() => ({
		queryKey: ['ops-messages', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () =>
			this.api.opsMessages(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.state.environment()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchOnMount: 'always' as const,
		refetchInterval: OPS_REFRESH_MS,
	}));
	protected readonly read = computed(() => readAt(this.view.dataUpdatedAt()));
	protected when(iso: string): string {
		return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
	}
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => void this.view.refetch() };
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => `Last 24 hours · ${this.read()}`);
	}
	protected readonly icon = 'tabler/send';
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		const a = this.view.data();
		if (!a) return [];
		if (a.state !== 'ok') return [{ k: 'banner', tone: 'a', t: a.message }];
		const channels = a.data.channels.length
			? a.data.channels.map((c) => ({
					k: 'stat' as const,
					label: this.name(c.channel),
					value: String(c.total),
					tone: c.failed === 0 ? ('g' as const) : ('c' as const),
					sub: `${this.reached(c)} sent or delivered · ${c.failed} failed · ${c.suppressed} held back`,
				}))
			: [{ k: 'stat' as const, label: 'Messages', value: '0', sub: 'nothing sent in 24 hours' }];
		return [
			...channels,
			{ k: 'stat', label: 'Sign-in codes', value: '—', sub: 'success needs a counter the API does not keep yet' },
			{ k: 'stat', label: 'MSG91 balance', value: '—', sub: 'after MSG91 onboarding (MSG91_AUTH_KEY)' },
			{
				k: 'card',
				title: 'Newest messages',
				icon: 'tabler/list',
				items: [
					{
						k: 'table',
						head: ['When', 'Kind', 'Template', 'Result'],
						empty: 'No messages in the last 24 hours.',
						rows: a.data.recent.map((m, i) => ({
							id: String(i),
							cells: [
								{ t: this.when(m.at) },
								{ t: this.name(m.channel) },
								{ t: m.template },
								{
									t: m.status,
									pill: resultTone(m.status),
								},
							],
						})),
					},
					{
						k: 'note',
						t: "The console never shows a phone number, an email address, a message's text or a code.",
					},
				],
			},
		];
	});
}
