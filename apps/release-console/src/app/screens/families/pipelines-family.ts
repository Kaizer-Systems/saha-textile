import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { laneEvent, laneHead, pipelineRings, runningCount } from './family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitRing } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/**
 * GitHub › Pipelines, live (Servers Anywhere brief R2, desktop frame 11): how many runs are going, the job lane of the
 * newest run still going (else the newest run) with each job's mark, time or progress and the meter, and a pass-rate
 * ring for each branch over the latest runs, with the run going now as a live ring. Read again every 15 seconds.
 */
@Component({
	selector: 'rc-pipelines-family',
	imports: [KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view(); as v) {
			<div style="display: grid; gap: 10px; min-width: 0">
				<div class="xtop">
					<span
						class="xtitle"
						style="font-size: 18px"
					>
						Pipelines
						<small>GitHub Actions · {{ v.repository }}</small>
					</span>
					<span class="xsp"></span>
					<span class="xpill tc">{{ v.running }} RUNNING</span>
				</div>
				@if (v.lane; as l) {
					<div class="xp">
						<div class="xh">
							{{ l.title }}
							<span class="xsp"></span>
							<span class="xm tm">{{ l.took }}</span>
						</div>
						@for (e of l.events; track $index) {
							<div class="xev">
								<time [class]="e.markTone">{{ e.mark }}</time>
								<span
									[class]="e.dot"
									[style.background]="e.pulse ? 'var(--c)' : null"
								></span>
								<span [class]="e.pulse ? 'tc' : ''">{{ e.text }}</span>
							</div>
						}
						<div class="xmeter"><i [style.width.%]="l.meter"></i></div>
					</div>
				} @else {
					<div class="xp">
						<div class="xm tm">No runs yet.</div>
					</div>
				}
				@if (v.rings.length) {
					<div
						[class]="vp.phone() ? 'xrow' : 'xrow c3'"
						style="gap: 8px"
					>
						@for (c of v.rings; track c.key) {
							<div class="xcard">
								<rc-k-ring
									[pct]="c.pct"
									[tone]="c.tone"
									[label]="c.label"
								/>
								<div>
									<div class="nm">{{ c.name }}</div>
									<div class="sub">{{ c.sub }}</div>
								</div>
							</div>
						}
					</div>
				}
			</div>
		}
	`,
})
export class PipelinesFamily {
	/** The phone draws the same pieces one per row (round 7 Dec, R2 A: P-R2a to P-R2c). */
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'pipelines', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.pipelinesView(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 15_000,
	}));
	/** The picture's pieces from the last reading. */
	protected readonly view = computed(() => {
		const a = this.q.data();
		if (a?.state !== 'ok') return null;
		const now = Date.parse(a.readAt);
		const lane = a.data.lane;
		return {
			repository: this.ctx.repo()?.name ?? '',
			running: runningCount(a.data),
			lane: lane ? { ...laneHead(lane, now), events: lane.jobs.map((j) => laneEvent(j, now)) } : null,
			rings: pipelineRings(a.data, now),
		};
	});
}
