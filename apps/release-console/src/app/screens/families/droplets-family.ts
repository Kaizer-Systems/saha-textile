import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { type Droplet } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { DROPLET_MODES, type DropletMode, dropletGroups, dropletRings, dropletsLine } from './family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitHex } from '../../kit/hex';
import { KitRing } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/**
 * DigitalOcean › Droplets on the honeycomb (Servers Anywhere brief R2, desktop frame 9): every droplet the read key
 * sees, grouped by region and environment, each cell coloured by its CPU, its memory or whether its server has an
 * alert open (from its server's agent when one sends, else DigitalOcean's own monitoring), then a ring card for each
 * of the three droplets using the most memory, with its size and age. The table stays below.
 */
@Component({
	selector: 'rc-droplets-family',
	imports: [KitHex, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div style="display: grid; gap: 10px; min-width: 0">
			<div class="xtop">
				<span
					class="xtitle"
					style="font-size: 18px"
				>
					Droplets
					<small>{{ line() }}</small>
				</span>
				<span class="xsp"></span>
				<span
					class="xseg js"
					role="tablist"
					aria-label="What the colour means"
				>
					@for (m of modes; track m[0]) {
						<span
							role="tab"
							tabindex="0"
							[class.on]="mode() === m[0]"
							[attr.aria-selected]="mode() === m[0]"
							(click)="mode.set(m[0])"
							(keydown.enter)="mode.set(m[0])"
						>
							{{ m[1] }}
						</span>
					}
				</span>
			</div>
			<div class="xp">
				@if (groups().length) {
					<rc-k-hex
						[groups]="groups()"
						[size]="28"
					/>
				} @else {
					<div class="xm tm">No droplets on this account yet.</div>
				}
			</div>
			@if (rings().length) {
				<div
					[class]="vp.phone() ? 'xrow' : 'xrow c3'"
					style="gap: 8px"
				>
					@for (c of rings(); track c.id) {
						<div class="xcard">
							<rc-k-ring
								label="RAM"
								[pct]="c.ram"
								[tone]="c.tone"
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
	`,
})
export class DropletsFamily {
	/** The phone draws the same pieces one per row (round 7 Dec, R2 A: P-R2a to P-R2c). */
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** The droplets the screen read (its table's). */
	readonly droplets = input.required<Droplet[]>();
	protected readonly modes = DROPLET_MODES;
	protected readonly mode = signal<DropletMode>('cpu');
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'droplets', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.dropletFigures(this.ctx.projectId() ?? '', this.ctx.repoId() ?? ''),
		refetchInterval: 60_000,
	}));
	/** The last reading of the figures, when DigitalOcean (or the agents) answered. */
	private readonly read = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a : null;
	});
	protected readonly line = computed(() => dropletsLine(this.droplets()));
	protected readonly groups = computed(() => dropletGroups(this.droplets(), this.read()?.data ?? [], this.mode()));
	/** The ring cards, each droplet's age counted to when its figures were read. */
	protected readonly rings = computed(() => {
		const r = this.read();
		return r ? dropletRings(this.droplets(), r.data, Date.parse(r.readAt)) : [];
	});
}
