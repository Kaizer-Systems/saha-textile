import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { certRings } from './g2-figures';
import { auditTimeline, bucketRings, countryHex, eventLine, eventsChip, spacesTotal } from './g2-more-figures';
import { HexLegend } from './hex-legend';
import { type RingCard, RingCards } from './ring-cards';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitBeats } from '../../kit/beats';
import { KitHex } from '../../kit/hex';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';

import type { DomainsView, PoliciesView, SecurityEvent, VendorAnswer } from '@saha-textile/release-console-contracts';

/**
 * DigitalOcean › Spaces, R2 (G-14): each bucket's size in GB in the middle of its ring, filled by its share of the
 * 250 GB the Spaces subscription includes. The sizes are the buckets' lists added up (read at most hourly).
 */
@Component({
	selector: 'rc-spaces-family',
	imports: [KitPanel, RingCards],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state === 'ok') {
				<rc-k-panel
					title="Spaces · usage against the plan"
					icon="tabler/bucket"
				>
					<span
						k-ch
						class="chipg m"
					>
						{{ totalOf(a.data) }}
					</span>
					<rc-ring-cards [cards]="ringsOf(a.data)" />
				</rc-k-panel>
			} @else if (a.state === 'error') {
				<rc-k-panel
					title="Spaces · usage against the plan"
					icon="tabler/bucket"
				>
					<span
						k-ch
						class="chipg m"
					>
						—
					</span>
					<div class="xm tm">{{ a.message }}</div>
				</rc-k-panel>
			}
		}
	`,
})
export class SpacesFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'spaces', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.spacesUsage(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 10 * 60_000,
	}));
	protected readonly ringsOf = bucketRings;
	protected readonly totalOf = spacesTotal;
}

/**
 * DigitalOcean › Monitoring, R2 (G-16): each alert policy as a row of its last 60 checks, measured from DigitalOcean's
 * monitoring against its threshold (red over it, amber near it, grey where nothing was measured). With no policy, one
 * grey row says so.
 */
@Component({
	selector: 'rc-policies-family',
	imports: [KitPanel, KitBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state !== 'not-connected') {
				<rc-k-panel
					title="Alert policies · the last 60 checks"
					icon="tabler/heartbeat"
				>
					<span
						k-ch
						class="chipg m"
					>
						{{ chipOf(a) }}
					</span>
					<div style="display: grid; gap: 12px">
						@for (p of rowsOf(a); track p.key) {
							<div
								[style]="
									vp.phone()
										? 'display: grid; gap: 6px'
										: 'display: grid; grid-template-columns: minmax(0, 260px) minmax(0, 1fr); gap: 14px; align-items: center'
								"
							>
								<span>
									<b style="font: 600 13.5px var(--f-body)">{{ p.name }}</b>
									<br />
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ p.sub }}
									</span>
								</span>
								<rc-k-beats
									style="height: 16px"
									[beats]="p.beats"
									[seed]="p.seed"
								/>
							</div>
						}
					</div>
				</rc-k-panel>
			}
		}
	`,
})
export class PoliciesFamily {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'policies', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.alertPolicies(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 60_000,
	}));
	/** "2 policies"; "—" when they could not be read. */
	protected chipOf(a: VendorAnswer<PoliciesView>): string {
		if (a.state !== 'ok') return '—';
		const n = a.data.policies.length;
		return `${n} polic${n === 1 ? 'y' : 'ies'}`;
	}
	/** A row per policy; with none (or a failed read), one grey row that says why. */
	protected rowsOf(a: VendorAnswer<PoliciesView>) {
		const none = Array<'none'>(60).fill('none');
		if (a.state !== 'ok') return [{ key: 'failed', name: 'Not read', sub: a.message, beats: none, seed: 1 }];
		if (!a.data.policies.length)
			return [
				{
					key: 'none',
					name: 'No alert policy yet',
					sub: 'each policy shows here as a row of its last 60 checks',
					beats: none,
					seed: 1,
				},
			];
		return a.data.policies.map((p, i) => ({
			key: p.uuid,
			name: p.description || p.rule,
			sub: [p.on, p.tell, p.enabled ? '' : 'off', p.note].filter(Boolean).join(' · '),
			beats: p.beats,
			seed: i + 2,
		}));
	}
}

/**
 * Cloudflare › Security, R2 (G-17): the zone's security events of the last day as a stream, like the log screen
 * (block red, a challenge amber), and the countries they came from as a honeycomb with Cloudflare's threats count.
 */
@Component({
	selector: 'rc-security-family',
	imports: [KitPanel, KitHex, HexLegend],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state === 'ok') {
				<div
					[class]="vp.phone() ? '' : 'g2'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					<rc-k-panel
						title="Security events · live"
						icon="tabler/shield"
					>
						<span
							k-ch
							class="chipg m"
						>
							{{ chipOf(a.data.events.length) }}
						</span>
						<div
							class="xlog"
							style="-webkit-mask-image: none; mask-image: none"
						>
							@for (e of linesOf(a.data.events); track $index) {
								<div [class]="e.cls">
									<!-- The spaces between the parts are the picture's own (Angular drops spaces between elements). -->
									<b class="k3">{{ e.country }}</b>
									{{ ' ' }}
									<span [class]="e.lv">{{ e.word }}</span>
									{{ e.time }} {{ e.text }}
								</div>
							} @empty {
								<div>No security events in the last 24 hours.</div>
							}
						</div>
					</rc-k-panel>
					<rc-k-panel
						title="Blocks by country · the last 24 hours"
						icon="tabler/world"
					>
						<span
							k-ch
							class="chipg m"
						>
							{{ a.data.threats === null ? '—' : a.data.threats }} threats · Cloudflare
						</span>
						@let blocks = countriesOf(a.data.events);
						@if (blocks[0]?.cells?.length) {
							<rc-k-hex
								[groups]="blocks"
								[size]="30"
								[perRow]="6"
							/>
						} @else {
							<div class="xm tm">No country blocked anything in the last 24 hours.</div>
						}
						<rc-hex-legend
							low="few"
							high="many"
							tail="· the split by country and the total are Cloudflare’s"
						/>
					</rc-k-panel>
				</div>
			} @else if (a.state === 'error') {
				<rc-k-panel
					title="Security events · live"
					icon="tabler/shield"
				>
					<div class="xm tm">{{ a.message }}</div>
				</rc-k-panel>
			}
		}
	`,
})
export class SecurityFamily {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'security', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.securityEvents(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 30_000,
	}));
	/** The newest 50 events, newest first, in the log screen's words. */
	protected linesOf(events: SecurityEvent[]) {
		return events.slice(0, 50).map(eventLine);
	}
	protected readonly countriesOf = countryHex;
	protected readonly chipOf = eventsChip;
}

/**
 * Governance › Audit, R2 (G-20): the latest actions as an event timeline under their day, as the incident timeline
 * draws its lines; the table of every action stays below.
 */
@Component({
	selector: 'rc-audit-family',
	imports: [KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as entries) {
			<rc-k-panel
				title="What changed · as a timeline"
				icon="tabler/timeline"
			>
				<span
					k-ch
					class="chipg c"
				>
					{{ entries.length }} action{{ entries.length === 1 ? '' : 's' }}
				</span>
				@for (d of timelineOf(entries); track d.day) {
					<div class="xm tm">{{ d.day }}</div>
					@for (r of d.rows; track r.key) {
						<div class="xev">
							<time>{{ r.time }}</time>
							<span [class]="r.tone + ' xdot'"></span>
							<span>{{ r.text }}</span>
						</div>
					}
				} @empty {
					<div class="xm tm">Nothing recorded yet.</div>
				}
			</rc-k-panel>
		}
	`,
})
export class AuditFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** The project's own entries, as the table below lists them (the store's audit for this project). */
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'audit', this.ctx.projectId()],
		queryFn: () => this.api.audit(this.ctx.projectId()),
		refetchInterval: 60_000,
	}));
	protected readonly timelineOf = auditTimeline;
}

/**
 * Certificates · days left of 90 (G-15) on Cloudflare › SSL/TLS › Edge certificates (the zone's edge certificates, as
 * Governance › Domains reads them) and DigitalOcean › Certificates (DigitalOcean's own): a ring of days left each.
 */
@Component({
	selector: 'rc-cert-family',
	imports: [KitPanel, RingCards],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			@if (a.state !== 'not-connected') {
				<rc-k-panel
					title="Certificates · days left of 90"
					icon="tabler/certificate"
				>
					@if (a.state === 'ok') {
						<rc-ring-cards
							[cards]="ringsOf(a.data, a.readAt)"
							[cols]="3"
						/>
					} @else {
						<div class="xm tm">{{ a.message }}</div>
					}
				</rc-k-panel>
			}
		}
	`,
})
export class CertFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** Cloudflare's edge certificates (the repository's first Cloudflare slot) or DigitalOcean's own. */
	readonly from = input<'cloudflare' | 'digitalocean'>('cloudflare');
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'certificates', this.from(), this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => {
			const p = this.ctx.projectId() ?? '';
			const r = this.ctx.repoId() ?? '';
			if (this.from() === 'digitalocean') return this.api.doCertificates(p, r);
			const slot = this.ctx.repo()?.edge.find((e) => e.vendor === 'cloudflare')?.id ?? '';
			return this.api.certificates(p, r, slot);
		},
		refetchInterval: 24 * 60 * 60_000,
	}));
	/** A ring per certificate; with none, one empty ring that says so. */
	protected ringsOf(view: DomainsView, readAt: string): RingCard[] {
		const rings = certRings(view, Date.parse(readAt));
		return rings.length
			? rings
			: [
					{
						key: 'none',
						pct: 0,
						tone: 'm',
						label: 'NONE',
						text: '—',
						name: 'No certificate here',
						sub: 'none to count down',
					},
				];
	}
}

/**
 * The R2 cards over a product screen's own panels (round of 7 December), on the tab each picture draws: Spaces ›
 * Buckets (G-14), Monitoring › Alert policies (G-16), Cloudflare › Security › Custom rules (G-17), Governance › Audit
 * (G-20), and the certificate rings on SSL/TLS › Edge certificates and DigitalOcean › Certificates (G-15). On the phone the
 * same pieces, one per row (decision Q5 A).
 */
@Component({
	selector: 'rc-product-families',
	imports: [SpacesFamily, PoliciesFamily, SecurityFamily, AuditFamily, CertFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@switch (screen() + ' ' + tab()) {
			@case ('spaces buckets') {
				<rc-spaces-family />
			}
			@case ('domonitoring list') {
				<rc-policies-family />
			}
			@case ('cfwaf custom') {
				<rc-security-family />
			}
			@case ('audit list') {
				<rc-audit-family />
			}
			@case ('cfssl edge') {
				<rc-cert-family from="cloudflare" />
			}
			@case ('certificates list') {
				<rc-cert-family from="digitalocean" />
			}
		}
	`,
})
export class ProductFamilies {
	readonly screen = input('');
	readonly tab = input('');
}
