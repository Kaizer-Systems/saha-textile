import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { jobLogFiguresAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { jobLogView } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitLogHist } from '../../kit/loghist';
import { PageAction } from '../../kit/page-action';
import { KitPanel } from '../../kit/panel';

/**
 * Ship › Job logs (round of 7 Dec, G-02): the chosen finished job's whole log as a bar a minute, its errors in red on
 * top, then its error lines merged in colour with the step that wrote each. The job is the one picked by the title
 * (the screen's own Job pick); the log is GitHub's, read once the job has ended.
 */
@Component({
	selector: 'rc-job-log-family',
	imports: [KitPanel, KitLogHist],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<rc-k-panel
				title="Lines per minute · errors in red"
				icon="tabler/chart-bar"
			>
				<!-- One root in each block, so the panel's heading takes the chips. -->
				@if (a.state === 'ok') {
					<span
						k-ch
						[class]="'chipg ' + view(a.data).run.tone"
					>
						{{ view(a.data).run.t }}
					</span>
				}
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg m"
					>
						{{ view(a.data).lines.t }}
					</span>
				}
				@if (a.state === 'ok') {
					@let v = view(a.data);
					<rc-k-loghist
						[bins]="v.bins"
						[height]="54"
					/>
					<div
						class="row"
						style="justify-content: space-between"
					>
						@for (t of v.times; track $index) {
							<span class="xm tm">{{ t }}</span>
						}
					</div>
					@if (v.errors.length) {
						<div
							class="xlog"
							style="-webkit-mask-image: none; mask-image: none"
						>
							@for (e of v.errors; track $index) {
								<div class="e">
									<b class="k1">{{ e.step }}</b>
									&ngsp;
									<span class="lv-e">ERR</span>
									&ngsp;{{ e.at }} {{ e.text }}
								</div>
							}
						</div>
					}
				} @else {
					<div class="xm tm">{{ a.message }}</div>
				}
			</rc-k-panel>
		}
	`,
})
export class JobLogFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly page = inject(PageAction, { optional: true });
	/** The job the title's pick names. */
	protected readonly job = computed(() => {
		const p = this.page?.pick();
		return p?.label === 'Job' ? p.value : null;
	});
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'job-log', this.ctx.projectId(), this.ctx.repoId(), this.job()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'job-log',
				jobLogFiguresAnswerSchema,
				`?job=${encodeURIComponent(this.job() as string)}`,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId() && !!this.job(),
		staleTime: 5 * 60_000,
	}));
	protected readonly view = jobLogView;
}
