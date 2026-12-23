import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { dayMonth } from './g2-figures';
import { buildHex, costMonths, costParts, deliveryRings, emptyDeliveryRings } from './g2-more-figures';
import { HexLegend } from './hex-legend';
import { RingCards } from './ring-cards';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { KitDonut } from '../../kit/donut';
import { KitHex } from '../../kit/hex';
import { KitLogHist } from '../../kit/loghist';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';

import type { OpsMessagesView } from '@saha-textile/release-console-contracts';

/** The delivery rings' window: the last 7 days (the shop's /ops keeps counts for up to 168 hours). */
export const DELIVERY_DAYS = 7;

/**
 * Shop › Messages, R2 (G-19): each channel's messages of the last 7 days as a ring of the share that went out, from
 * the shop's outbox through its operations address (counts only, never a destination or a text).
 */
@Component({
	selector: 'rc-delivery-family',
	imports: [KitPanel, RingCards],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-panel
			title="Delivered · the last 7 days"
			icon="tabler/send"
		>
			<span
				k-ch
				class="chipg m"
			>
				{{ chip() }}
			</span>
			@if (q.data(); as a) {
				@if (a.state === 'ok') {
					<rc-ring-cards [cards]="ringsOf(a.data)" />
				} @else {
					<!-- The kit's empty rings while the shop cannot be read, and why. -->
					<rc-ring-cards [cards]="unread" />
					<div class="xm tm">{{ a.message }}</div>
				}
			} @else {
				<div class="xm tm">Reading the shop’s operations address…</div>
			}
		</rc-k-panel>
	`,
})
export class DeliveryFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly q = injectQuery(() => ({
		queryKey: ['ops-messages', this.ctx.projectId(), this.ctx.repoId(), this.state.environment(), DELIVERY_DAYS],
		queryFn: () =>
			this.api.opsMessages(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.state.environment(),
				DELIVERY_DAYS * 24,
			),
		refetchInterval: 60_000,
	}));
	protected readonly unread = emptyDeliveryRings('not read');
	protected ringsOf(view: OpsMessagesView) {
		return deliveryRings(view, DELIVERY_DAYS);
	}
	protected readonly chip = computed(() => {
		const a = this.q.data();
		if (a?.state !== 'ok') return '—';
		const n = a.data.channels.reduce((s, c) => s + c.total, 0);
		return `${n.toLocaleString('en-IN')} message${n === 1 ? '' : 's'}`;
	});
}

/**
 * Shop › Client versions, R2 (G-19): every build of the shop and the admin still calling in over the last day as a
 * honeycomb, the older the build the hotter its cell, from the edge's request log.
 */
@Component({
	selector: 'rc-builds-family',
	imports: [KitPanel, KitHex, HexLegend],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-panel
			title="Client versions · shops calling in"
			icon="tabler/device-mobile"
		>
			<span
				k-ch
				class="chipg m"
			>
				{{ chip() }}
			</span>
			@if (cells().length) {
				<rc-k-hex
					[groups]="groups()"
					[size]="30"
				/>
			} @else {
				<div class="xm tm">
					{{ q.data() ? 'No build has called in the last 24 hours.' : 'Reading the request log…' }}
				</div>
			}
			<rc-hex-legend
				low="newest"
				high="oldest"
				tail="· the hotter, the older the build still in use"
			/>
		</rc-k-panel>
	`,
})
export class BuildsFamily {
	private readonly api = inject(ConsoleApi);
	protected readonly q = injectQuery(() => ({
		queryKey: ['client-builds'],
		queryFn: () => this.api.clientBuilds(24),
		refetchInterval: 60_000,
	}));
	protected readonly groups = computed(() => {
		const v = this.q.data();
		return v ? buildHex(v) : [];
	});
	protected readonly cells = computed(() => this.groups()[0]?.cells ?? []);
	protected readonly chip = computed(() => {
		const n = this.cells().length;
		// The builds come from this Mac's request log only, whichever environment is chosen (review R7 L2).
		return this.q.data() ? `${n} build${n === 1 ? '' : 's'} · 24 h · this Mac` : '—';
	});
}

/**
 * Shop › Messages, R2 (G-19): the delivery rings beside the client-version honeycomb. The builds are read from this
 * Mac's request log, so they sit beside the deliveries only on an environment on this Mac; on a server's the delivery
 * rings stand alone (review R7 L2).
 */
@Component({
	selector: 'rc-messages-families',
	imports: [DeliveryFamily, BuildsFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (onThisMac()) {
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-delivery-family />
				<rc-builds-family />
			</div>
		} @else {
			<rc-delivery-family />
		}
	`,
})
export class MessagesFamilies {
	protected readonly vp = inject(Viewport);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	/** The chosen environment runs on this Mac (or the repository does not list it), as the local screens read it. */
	protected readonly onThisMac = computed(() => {
		const env = this.ctx.environments().find((e) => e.name === this.state.environment());
		return !env || env.cloudId === null;
	});
}

/**
 * Governance › Costs and quotas, R2 (G-24): this month by service as a donut and month by month as bars, from
 * DigitalOcean's invoices and this month's preview. Without the key's billing read scope DigitalOcean refuses, and the
 * cards say so with the kit's empty donut.
 */
@Component({
	selector: 'rc-costs-family',
	imports: [KitPanel, KitDonut, KitLogHist],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-k-panel
					title="This month by service"
					icon="tabler/chart-donut"
				>
					<span
						k-ch
						class="chipg m"
					>
						DigitalOcean billing
					</span>
					<rc-k-donut
						under="this month"
						[parts]="donut().parts"
						[centre]="donut().centre"
					/>
					@if (a.state !== 'ok') {
						<div class="xm tm">{{ a.message }}</div>
					}
				</rc-k-panel>
				<rc-k-panel
					title="Month by month"
					icon="tabler/chart-bar"
				>
					<span
						k-ch
						class="chipg m"
					>
						DigitalOcean billing
					</span>
					@if (months().bins.length) {
						<rc-k-loghist
							[bins]="months().bins"
							[height]="90"
						/>
						<div
							class="row"
							style="justify-content: space-around"
						>
							@for (w of months().words; track $index) {
								<span class="xm tm">{{ w }}</span>
							}
						</div>
					} @else {
						<div class="xm tm">
							{{
								a.state === 'ok'
									? 'No invoice yet.'
									: 'The months show once DigitalOcean’s billing can be read.'
							}}
						</div>
					}
				</rc-k-panel>
			</div>
		}
	`,
})
export class CostsFamily {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'costs', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.billing(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 24 * 60 * 60_000,
	}));
	private readonly bill = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : { month: null, parts: [], months: [] };
	});
	protected readonly donut = computed(() => costParts(this.bill()));
	protected readonly months = computed(() => costMonths(this.bill()));
}

/**
 * Shop › Search engines, R2 (G-23): a bar a day of the pages Google crawled with its crawl errors in red. Search
 * Console's API gives no crawled-pages-a-day figure (its Crawl Stats report is not in the API), so the bars are the
 * kit's empty state, with the last seven days under them.
 */
@Component({
	selector: 'rc-crawl-family',
	imports: [KitPanel, KitLogHist],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-panel
			title="Crawled a day · crawl errors in red"
			icon="tabler/brand-google"
		>
			<span
				k-ch
				class="chipg m"
			>
				—
			</span>
			<rc-k-loghist
				[bins]="bins"
				[height]="70"
			/>
			<div
				class="row"
				style="justify-content: space-between"
			>
				@for (d of days; track d) {
					<span class="xm tm">{{ d }}</span>
				}
			</div>
			<div class="xm tm">
				pages Google crawled each day · Search Console’s API does not give this figure, so the bars stay empty
			</div>
		</rc-k-panel>
	`,
})
export class CrawlFamily {
	/** Seven empty days: nothing to draw, the place kept. */
	protected readonly bins = Array.from({ length: 7 }, () => ({ lines: 0, errors: 0 }));
	/** The last seven days, oldest first ("1 Dec" … "7 Dec"). */
	protected readonly days = Array.from({ length: 7 }, (_, i) =>
		dayMonth(new Date(Date.now() - (6 - i) * 86_400_000)),
	);
}
