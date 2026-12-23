import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { diskParts, wholeGb } from './g2-more-figures';
import { ConsoleApi } from '../../data/console-api';
import { KitBars } from '../../kit/bars';
import { KitDonut } from '../../kit/donut';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { injectServerSource } from '../fleet-source';
import { formatBytes } from '../format';

/** What the two cards show: each core's busy share, the CPU in all, and the disk. */
interface Reading {
	cores: number[];
	cpu: number | null;
	used: number | null;
	total: number | null;
	/** Who read it: "read from this Mac", "read by saha-textile-staging’s agent". */
	who: string;
}

/**
 * Run › Server and Infrastructure, R2 (G-13): each core's busy share as bars (red from 85%, amber from 60%) and the
 * disk as a donut. On this computer the Mac helper reads the Mac's own cores (Node's per-core times, half a second
 * apart) and its start-up disk; on a server, its agent's frame (each core from /proc/stat, the disk). Nothing read is
 * the kit's empty state: no bars, "—".
 */
@Component({
	selector: 'rc-server-cores',
	imports: [KitBars, KitDonut, KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			[class]="vp.phone() ? '' : 'g2'"
			[style.display]="vp.phone() ? 'contents' : null"
		>
			<rc-k-panel
				title="CPU per core · now"
				icon="tabler/cpu"
			>
				<span
					k-ch
					class="chipg m"
				>
					{{ r().cores.length ? r().cores.length + ' cores' : '—' }}
				</span>
				<rc-k-bars
					scale="load"
					[values]="r().cores"
					[height]="80"
				/>
				<div class="xm tm">{{ coresLine() }}</div>
			</rc-k-panel>
			<rc-k-panel
				icon="tabler/database"
				[title]="where() === 'mac' ? 'Start-up disk' : 'Disk'"
			>
				<span
					k-ch
					[class]="'chipg ' + (disk() ? disk()?.tone : 'm')"
				>
					{{ disk() ? disk()?.pct + '% full' : '—' }}
				</span>
				<rc-k-donut
					[parts]="disk()?.parts ?? []"
					[centre]="disk() ? disk()?.pct + '%' : '—'"
					[under]="under()"
				/>
				<div class="xm tm">{{ diskLine() }}</div>
			</rc-k-panel>
		</div>
	`,
})
export class ServerCores {
	protected readonly vp = inject(Viewport);
	private readonly api = inject(ConsoleApi);
	private readonly source = injectServerSource();
	/** This Mac (the helper's reading) or the environment's server (its agent's frame). */
	readonly where = input<'mac' | 'server'>('mac');
	protected readonly mac = injectQuery(() => ({
		queryKey: ['mac'],
		queryFn: () => this.api.mac(),
		refetchInterval: 5000,
		enabled: this.where() === 'mac',
	}));
	protected readonly r = computed((): Reading => {
		if (this.where() === 'mac') {
			const m = this.mac.data();
			return {
				cores: m?.cores ?? [],
				cpu: m?.cpu?.used ?? null,
				used: m?.disk?.used ?? null,
				total: m?.disk?.total ?? null,
				who: 'read from this Mac',
			};
		}
		const f = this.source.agent();
		if (!f) return { cores: [], cpu: null, used: null, total: null, who: '' };
		return {
			cores: f.host.cores,
			cpu: f.host.cpu,
			used: f.host.diskUsed,
			total: f.host.diskTotal,
			who: `read by ${f.server}’s agent`,
		};
	});
	/** "of 926 GB" under the donut's figure. */
	protected readonly under = computed(() => {
		const total = this.r().total;
		return total ? `of ${wholeGb(total)}` : '';
	});
	protected readonly disk = computed(() => {
		const { used, total } = this.r();
		return used !== null && total ? diskParts(used, total) : null;
	});
	protected readonly coresLine = computed(() => {
		const { cores, cpu } = this.r();
		if (!cores.length)
			return this.where() === 'mac'
				? 'Each core’s share comes from the Mac helper once it is restarted (pnpm console:up).'
				: 'Each core’s share comes with the server agent.';
		const all =
			cpu === null
				? ''
				: `the ${this.where() === 'mac' ? 'Server page' : 'server'} reads ${Math.round(cpu)}% in all right now · `;
		return `${all}each core ${this.r().who}`;
	});
	protected readonly diskLine = computed(() => {
		const { used, total } = this.r();
		if (used === null || !total)
			return this.where() === 'mac' ? 'The disk could not be read.' : 'The disk comes with the server agent.';
		return `${formatBytes(used)} used · ${formatBytes(total - used)} free · ${this.r().who}`;
	});
}
