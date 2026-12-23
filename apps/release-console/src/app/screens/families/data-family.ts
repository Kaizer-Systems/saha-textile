import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { backupsViewAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { backupNights, hhmm, queueRings } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { KitBeats } from '../../kit/beats';
import { KitPanel } from '../../kit/panel';
import { KitRing } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/** Every minute while open, as the Queues card below reads (its brief's refresh table). */
const EVERY_MS = 60 * 1000;

/**
 * Run › Data: Job queues (round of 7 Dec, G-10): the last seven nightly backups as beats and a timeline (each server's
 * agent reports its last backup and its last failure; the console keeps every night it was told of), and each
 * background queue as a ring (done of all it holds) with a bar (waiting), from the shop API's operations address.
 * Two to a row on a desktop, one per row on the phone.
 */
@Component({
	selector: 'rc-data-family',
	imports: [KitPanel, KitBeats, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			[class]="vp.phone() ? '' : 'g2'"
			[style]="vp.phone() ? 'display: grid; gap: 12px' : null"
		>
			<rc-k-panel
				title="Nightly backups · the last 7"
				icon="tabler/history"
			>
				<span
					k-ch
					class="chipg m"
				>
					{{ label() }}
				</span>
				@if (backups.data(); as a) {
					@if (a.state === 'ok') {
						@for (s of a.data.servers; track s.server) {
							@let n = nights(s.events);
							@if (a.data.servers.length > 1) {
								<div class="xh">{{ s.server }}</div>
							}
							<rc-k-beats
								style="height: 22px"
								[beats]="n.beats"
								[seed]="8"
							/>
							@for (l of n.lines; track $index) {
								<div class="xev">
									<time>{{ l.when }}</time>
									<span [class]="l.ok ? 'xdot' : 'r xdot'"></span>
									<span>{{ l.text }}</span>
								</div>
							}
						} @empty {
							<rc-k-beats
								style="height: 22px"
								[beats]="none"
								[seed]="8"
							/>
							<div class="xm tm">{{ noBackups() }}</div>
						}
					} @else {
						<div class="xm tm">{{ a.message }}</div>
					}
				}
			</rc-k-panel>
			<rc-k-panel
				title="Job queues"
				icon="tabler/stack-2"
			>
				@if (queueRead(); as r) {
					<span
						k-ch
						class="chipg m"
					>
						read {{ r }}
					</span>
				}
				@if (queues.data(); as a) {
					@if (a.state === 'ok') {
						@for (q of rings(a.data); track q.name) {
							<div class="xcard">
								<rc-k-ring
									label="DONE"
									[pct]="q.pct"
									[text]="q.text"
									[tone]="q.tone"
								/>
								<div>
									<div class="nm">{{ q.name }}</div>
									<div class="sub">{{ q.sub }}</div>
									<div [class]="q.barTone ? 'xmeter ' + q.barTone : 'xmeter'">
										<i [style.width.%]="q.bar"></i>
									</div>
								</div>
							</div>
						} @empty {
							<div class="xm tm">Redis answered for no queue.</div>
						}
					} @else {
						<div class="xm tm">{{ a.message }}</div>
					}
				}
			</rc-k-panel>
		</div>
	`,
})
export class DataFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly vp = inject(Viewport);
	protected readonly none = Array.from({ length: 7 }, () => 'none' as const);
	private readonly env = computed(() =>
		this.ctx.repo()?.environments.find((e) => e.name === this.state.environment()),
	);
	protected readonly label = computed(() => this.env()?.label ?? this.state.environment());
	protected readonly backups = injectQuery(() => ({
		queryKey: ['families', 'backups', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'backups',
				backupsViewAnswerSchema,
				`?env=${encodeURIComponent(this.state.environment())}`,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchInterval: EVERY_MS,
	}));
	/** The same read as the Queues card below (its query), so one answer serves both. */
	protected readonly queues = injectQuery(() => ({
		queryKey: ['ops-jobs', this.ctx.projectId(), this.ctx.repoId(), this.state.environment()],
		queryFn: () =>
			this.api.opsJobs(this.ctx.projectId() as string, this.ctx.repoId() as string, this.state.environment()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchInterval: EVERY_MS,
	}));
	protected readonly nights = backupNights;
	protected readonly rings = queueRings;
	/** When the queues were read, for the card's heading (one block, so the heading takes it). */
	protected readonly queueRead = computed(() => {
		const a = this.queues.data();
		return a?.state === 'ok' ? hhmm(a.readAt) : null;
	});
	/** Why there are no beats: this computer keeps no nightly backup; a server's comes with its data server's agent. */
	protected readonly noBackups = computed(() =>
		this.env()?.cloudId
			? 'No backup reported yet: the data server’s agent sends each night’s once it is linked.'
			: 'This computer keeps no nightly backup: a server running MongoDB or Redis does, and its agent reports it.',
	);
}
