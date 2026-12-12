import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { edgeChart, edgeFigures, originBeats } from './family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitArea } from '../../kit/area';
import { KitBeats } from '../../kit/beats';
import { KIT_COLOURS } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/**
 * Cloudflare › Analytics, live (Servers Anywhere brief R2, desktop frame 10): the three figures that matter over the
 * last 24 hours (requests, the share served from cache, threats), the requests and cached requests per hour over the
 * last 48 hours, and the origin's heartbeat over the last 60 hours (each hour's 5xx answers at the edge). All from
 * Cloudflare's hourly analytics, read again every minute.
 */
@Component({
	selector: 'rc-analytics-family',
	imports: [KitArea, KitBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view(); as v) {
			@let f = v.figures;
			<div style="display: grid; gap: 10px; min-width: 0">
				<div class="xtop">
					<span
						class="xtitle"
						style="font-size: 18px"
					>
						Analytics
						<small>Cloudflare · {{ v.zone }} · 24 h</small>
					</span>
					<span class="xsp"></span>
					<span class="xlive">LIVE</span>
				</div>
				<div
					[class]="vp.phone() ? 'xrow' : 'xrow c3'"
					style="gap: 8px"
				>
					<div class="xp">
						<div class="xk">
							<span class="l">Requests</span>
							<span
								class="n tc"
								style="font-size: 22px"
							>
								{{ f.requests.n }}
							</span>
							<span class="d tm">{{ f.requests.unit ? f.requests.unit + ' ' : '' }}/ 24 h</span>
						</div>
					</div>
					<div class="xp">
						<div class="xk">
							<span class="l">Cached</span>
							<span
								class="n tg"
								style="font-size: 22px"
							>
								{{ f.cached }}
								@if (f.cached !== '—') {
									<small>%</small>
								}
							</span>
						</div>
					</div>
					<div class="xp">
						<div class="xk">
							<span class="l">Threats</span>
							<span
								class="n tp"
								style="font-size: 22px"
							>
								{{ f.threats.n }}
								@if (f.threats.unit) {
									<small>{{ f.threats.unit }}</small>
								}
							</span>
						</div>
					</div>
				</div>
				<div class="xp">
					<div class="xh">
						Requests and cached
						<small>per hour</small>
					</div>
					<rc-k-area
						[series]="v.series"
						[height]="110"
						[max]="v.max"
					/>
				</div>
				<div class="xp">
					<div class="xh">
						Origin health
						<small>last 60 hours</small>
					</div>
					<rc-k-beats
						[beats]="v.beats"
						[seed]="203"
					/>
				</div>
			</div>
		}
	`,
})
export class AnalyticsFamily {
	/** The phone draws the same pieces one per row (round 7 Dec, R2 A: P-R2a to P-R2c). */
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'analytics', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.edgeHours(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 60_000,
	}));
	/** The picture's pieces from the last reading, counted back from when it was read. */
	protected readonly view = computed(() => {
		const a = this.q.data();
		if (a?.state !== 'ok') return null;
		const at = Date.parse(a.readAt);
		const chart = edgeChart(a.data.hours, at);
		return {
			zone: a.data.zone,
			figures: edgeFigures(a.data.hours, at),
			max: chart.max,
			series: [
				{ colour: KIT_COLOURS['c'] as string, values: chart.requests },
				{ colour: KIT_COLOURS['g'] as string, values: chart.cached },
			],
			beats: originBeats(a.data.hours, at),
		};
	});
}
