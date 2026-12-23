import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { KitIconDirective } from '../kit/ic';
import { KitRing } from '../kit/ring';

import type { SecretsView } from '@saha-textile/release-console-contracts';

/** One name as a chip: green set, amber old, red missing; a name that may stay empty is grey until it is set. */
export interface NameChip {
	name: string;
	tone: 'g' | 'a' | 'r' | 'm';
}

/**
 * The names of one environment's place as chips, and the share of the names it needs that are set (round 7 December
 * brief, G-12). Names only: values never reach the console. Infisical's command line gives no change dates, so no name
 * is amber ("older than 90 days") until a date can be read; a required name that is empty counts as missing.
 */
export function nameChips(view: SecretsView | undefined): { chips: NameChip[]; pct: number } | null {
	if (!view) return null;
	const rows = view.folders.flatMap((f) => f.rows);
	if (!rows.length) return null;
	const chips = rows.map((r): NameChip => ({
		name: r.name,
		tone: r.state === 'set' ? 'g' : r.optional || r.state === 'unknown' ? 'm' : 'r',
	}));
	const needed = rows.filter((r) => !r.optional);
	const set = needed.filter((r) => r.state === 'set').length;
	return { chips, pct: needed.length ? (set / needed.length) * 100 : 100 };
}

/** G-12: the card under Run › Secrets' title, its ring and its chips, from the screen's own read. */
@Component({
	selector: 'rc-secret-names',
	imports: [KitRing, KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (names(); as n) {
			<div class="card">
				<div class="ch">
					<i
						class="ic s"
						rcIc="tabler/key"
					></i>
					Names in Infisical · {{ label() }}
					<span class="sp"></span>
					<span class="chipg m">{{ place() }}</span>
				</div>
				<div style="display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 16px; align-items: center">
					<rc-k-ring
						tone="g"
						label="SET"
						[pct]="n.pct"
						[size]="64"
					/>
					<div style="display: grid; gap: 8px">
						<div
							class="row"
							style="flex-wrap: wrap; gap: 6px"
						>
							@for (c of n.chips; track c.name) {
								<span [class]="'chipg ' + c.tone">{{ c.name }}</span>
							}
						</div>
						<div class="xm tm">
							green set · amber older than 90 days · red missing · names only, values are never read
						</div>
					</div>
				</div>
			</div>
		}
	`,
})
export class SecretNames {
	readonly view = input<SecretsView | undefined>(undefined);
	/** The environment's own words ("Staging"). */
	readonly label = input.required<string>();
	/** The place read ("saha-textile-staging · staging"). */
	readonly place = input.required<string>();
	protected readonly names = computed(() => nameChips(this.view()));
}
