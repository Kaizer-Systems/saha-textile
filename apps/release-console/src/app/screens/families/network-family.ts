import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { vpcDrawing } from './network-layout';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { type KitBlock, KitBlocks } from '../../kit/blocks';

/**
 * DigitalOcean › Networking's live map (Servers Anywhere brief R2, desktop frame 13): each VPC with something in it,
 * its private range and its Cloud Firewall's rule count; the load balancers, the servers with the last part of their
 * private address, the peered networks; and a moving dotted line for the traffic between them: a balancer's requests
 * a second, the connections the servers' agents see open along the links the layout sets, and the peering. Read
 * every 5 seconds (DigitalOcean's lists are kept a minute by the API). With nothing in a VPC yet, the kit's empty state.
 */
@Component({
	selector: 'rc-network-family',
	imports: [KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view(); as m) {
			<div style="display: grid; gap: 8px; min-width: 0">
				<div class="xtop">
					<span
						class="xtitle"
						style="font-size: 18px"
					>
						Networking
						<small>{{ m.line }}</small>
					</span>
					<span class="xsp"></span>
					@if (m.live) {
						<span class="xlive">LIVE</span>
					}
				</div>
				@for (v of m.drawings; track v.key) {
					<svg
						class="xsvg"
						role="img"
						style="width: 100%; height: auto; display: block"
						[attr.viewBox]="'0 0 760 ' + v.height"
						[attr.aria-label]="'VPC live map: ' + v.head"
					>
						<rect
							x="10"
							y="10"
							width="740"
							rx="14"
							fill="rgba(94,214,255,.03)"
							stroke="rgba(94,214,255,.25)"
							stroke-dasharray="5 4"
							[attr.height]="v.height - 20"
						/>
						<text
							x="24"
							y="30"
							fill="#86a7bb"
						>
							{{ v.head }}
						</text>
						<g>
							@for (b of v.boxes; track b.key) {
								<rect
									rx="10"
									[attr.x]="b.x"
									[attr.y]="b.y"
									[attr.width]="b.w"
									[attr.height]="b.h"
									[attr.fill]="b.fill"
									[attr.stroke]="b.stroke"
								>
									<title>{{ b.title }}</title>
								</rect>
								<text
									[attr.x]="b.tx"
									[attr.y]="b.ty"
									[attr.fill]="b.ink"
								>
									{{ b.text }}
								</text>
							}
						</g>
						<g
							fill="none"
							stroke-linecap="round"
						>
							@for (l of v.lines; track l.key) {
								<path
									[attr.class]="l.slow ? 'xflow slow' : 'xflow'"
									[attr.d]="l.d"
									[attr.stroke]="l.colour"
									[attr.stroke-width]="l.width"
									[attr.opacity]="l.opacity"
									[attr.stroke-dasharray]="l.dash"
								/>
							}
						</g>
						@for (l of v.lines; track l.key) {
							@if (l.label) {
								<text
									[attr.x]="l.lx"
									[attr.y]="l.ly"
									[attr.fill]="l.colour"
								>
									{{ l.label }}
								</text>
							}
						}
					</svg>
				} @empty {
					<rc-k-blocks
						icon="tabler/network"
						[blocks]="empty"
					/>
				}
			</div>
		}
	`,
})
export class NetworkFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'network', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.networkMap(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 5000,
	}));
	/** The maps from the last reading, and the line under the title: "DigitalOcean · VPC blr1 · live". */
	protected readonly view = computed(() => {
		const a = this.q.data();
		if (a?.state !== 'ok') return null;
		const vpcs = a.data.vpcs;
		const live = vpcs.some((v) => v.live);
		const regions = [...new Set(vpcs.map((v) => v.region))];
		return {
			live,
			drawings: vpcs.map(vpcDrawing),
			line: regions.length
				? `DigitalOcean · VPC ${regions.join(', ')}${live ? ' · live' : ''}`
				: 'DigitalOcean · no VPC in use yet',
		};
	});
	protected readonly empty: KitBlock[] = [
		{
			k: 'card',
			title: 'Private networks',
			empty: {
				title: 'No server in a private network yet.',
				text: 'The map draws each VPC once a droplet or a load balancer is in it: its servers, balancers and peerings, and the traffic between them.',
				act: { t: 'Create droplet', primary: true, run: () => this.create() },
			},
		},
	];
	private create(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'droplets'], {
			queryParams: { tab: 'region' },
		});
	}
}
