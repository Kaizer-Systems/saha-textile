import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { type DatabaseRings, databaseRingsAnswerSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { type RingCard, RingCards } from './ring-cards';
import { databaseCards } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitPanel } from '../../kit/panel';

/** How often the rings are read again while the page is open. */
export const RINGS_EVERY_MS = 60_000;

/**
 * Run › Data › Database and Watch › Database monitor (round of 7 Dec, G-08): MongoDB's connections (open against all
 * it can take), its cache's hits and its replica set's healthy members as rings. This Mac's through the helper's
 * report; a server's through its read-only monitor login, which gives no cache figure or members (their rings say —).
 */
@Component({
	selector: 'rc-database-family',
	imports: [KitPanel, RingCards],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.data(); as a) {
			<rc-k-panel
				title="Connections, cache and the replica set"
				icon="tabler/database"
			>
				@if (a.state === 'ok' && cards(a.data).chip; as c) {
					<span
						k-ch
						[class]="c === 'PRIMARY' ? 'chipg g' : 'chipg a'"
					>
						{{ c }}
					</span>
				}
				@if (a.state === 'ok') {
					<rc-ring-cards
						[cards]="rings(a.data)"
						[cols]="3"
					/>
				} @else {
					<div class="xm tm">{{ a.message }}</div>
				}
			</rc-k-panel>
		}
	`,
})
export class DatabaseFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	/** The environment whose MongoDB is read. */
	readonly environment = input.required<string>();
	protected readonly q = injectQuery(() => ({
		queryKey: ['families', 'database', this.ctx.projectId(), this.ctx.repoId(), this.environment()],
		queryFn: () =>
			this.api.familyRead(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				'database',
				databaseRingsAnswerSchema,
				`?env=${encodeURIComponent(this.environment())}`,
			),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId(),
		// A server's report is an SSH session: read once a minute while the page is in front, never in a hidden tab
		// (the console API keeps each report a minute for every page that shows it).
		staleTime: RINGS_EVERY_MS,
		refetchInterval: RINGS_EVERY_MS,
		refetchIntervalInBackground: false,
	}));
	protected readonly cards = databaseCards;
	protected rings(r: DatabaseRings): RingCard[] {
		const d = databaseCards(r);
		return [
			{ key: 'open', label: 'OPEN', tone: 'c', ...d.connections },
			{ key: 'hit', label: 'HIT', ...d.cache },
			{ key: 'up', label: 'UP', ...d.members },
		];
	}
}
