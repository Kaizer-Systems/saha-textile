import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { type ChecksView, checksViewSchema, healthCheckId } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { healthName, hhmm } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitBeats } from '../../kit/beats';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';

/**
 * Watch › Health (round of 7 Dec, G-07 "and Health"): each part this screen checks (Docker, every container, the shop
 * API under pnpm dev and in the stack) as a row of its last 60 checks, the rows G-16 draws for alert policies. The
 * console checks them every minute and keeps the last 60 results of each.
 */
@Component({
	selector: 'rc-health-beats',
	imports: [KitPanel, KitBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (checks.data(); as c) {
			<rc-k-panel
				title="Checks · the last 60"
				icon="tabler/heartbeat"
			>
				<div style="display: grid; gap: 12px">
					@for (row of rows(c.checks); track row.id) {
						<div
							style="display: grid; gap: 6px 14px; align-items: center"
							[style.grid-template-columns]="
								vp.phone() ? 'minmax(0, 1fr)' : 'minmax(0, 260px) minmax(0, 1fr)'
							"
						>
							<span>
								<b style="font: 600 13.5px var(--f-body)">{{ row.name }}</b>
								<br />
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ row.sub }}
								</span>
							</span>
							<rc-k-beats
								style="height: 16px"
								[beats]="row.beats"
								[seed]="$index + 3"
							/>
						</div>
					}
				</div>
			</rc-k-panel>
		}
	`,
})
export class HealthBeats {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	private readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: 10_000,
	}));
	/** The parts: Docker, every container, the shop API under pnpm dev and in the stack. */
	private readonly ids = computed(() => [
		healthCheckId('docker'),
		...(this.docker.data()?.containers ?? []).map((c) => healthCheckId(c.name)),
		healthCheckId('shop-dev'),
		healthCheckId('shop-stack'),
	]);
	protected readonly checks = injectQuery(() => ({
		queryKey: ['families', 'checks', 'health', this.ids()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'checks',
				checksViewSchema,
				`?ids=${encodeURIComponent(this.ids().join(','))}`,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		refetchInterval: 60_000,
	}));
	protected rows(checks: ChecksView['checks']) {
		return checks.map((c) => ({
			id: c.id,
			name: healthName(c.id),
			beats: c.beats,
			sub: c.lastAt ? `last checked ${hhmm(c.lastAt)}` : 'not checked yet',
		}));
	}
}
