import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { type Outdated, outdatedAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { HexLegend } from './hex-legend';
import { dependencyHoneycomb, readOn } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitHex } from '../../kit/hex';
import { KitPanel } from '../../kit/panel';

/**
 * Ship › Dependencies (round of 7 Dec, G-03): dependency risk as a honeycomb, one group per distance (a major, a
 * minor, a patch behind), the twelve first of each, coloured by how far behind; hovering a cell says current → latest.
 * The versions pnpm-lock.yaml pins at the newest commit CI ran, against each package's latest on the npm registry
 * (what pnpm outdated compares), read by the console API the same way on the Mac and on its server; kept an hour,
 * read afresh by Check again.
 */
@Component({
	selector: 'rc-deps-family',
	imports: [KitPanel, KitHex, HexLegend],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<rc-k-panel
				title="Dependency risk · colour = how far behind"
				icon="tabler/hexagons"
			>
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg r"
					>
						{{ honeycomb(a.data).counts['major'] }} major
					</span>
				}
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg a"
					>
						{{ honeycomb(a.data).counts['minor'] }} minor
					</span>
				}
				@if (a.state === 'ok') {
					<span
						k-ch
						class="chipg c"
					>
						{{ honeycomb(a.data).counts['patch'] }} patch
					</span>
				}
				@if (a.state === 'ok') {
					@let h = honeycomb(a.data);
					@if (h.groups.length) {
						<rc-k-hex
							[groups]="h.groups"
							[size]="32"
							[perRow]="4"
						/>
					} @else {
						<div class="xm tm">Every package is on its latest version.</div>
					}
					<rc-hex-legend
						low="patch"
						high="major"
						[tail]="legendTail(a.data)"
					/>
				} @else {
					<div class="xm tm">{{ a.message }}</div>
				}
			</rc-k-panel>
		}
	`,
})
export class DepsFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** Set by Check again: the next read skips the hour the console API keeps. */
	private fresh = false;
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'outdated', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => {
			const fresh = this.fresh;
			this.fresh = false;
			return this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'outdated',
				outdatedAnswerSchema,
				fresh ? '?fresh=1' : '',
			);
		},
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		staleTime: 60 * 60_000,
	}));
	protected readonly honeycomb = dependencyHoneycomb;
	/** What the legend says after the scale: the hover, the branch read and when. */
	protected legendTail(o: Outdated): string {
		return `· hover a cell: current → latest · ${o.ref} against the npm registry, ${readOn(o.readAt)}`;
	}

	/** Check again: reads the registry afresh. */
	again(): void {
		this.fresh = true;
		void this.q.refetch();
	}
}
