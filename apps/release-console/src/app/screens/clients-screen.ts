import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { BuildsFamily } from './families/shop-families';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions, usePageNote } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** Every minute while open, and at once on opening (brief's refresh table). */
export const CLIENTS_REFRESH_MS = 60 * 1000;

/** A share as a whole percent, or '—' without requests. */
export function share(part: number, whole: number): string {
	return whole ? `${Math.round((100 * part) / whole)}%` : '—';
}

/**
 * Client versions (brief 26gq3NbcbBESea6abRtsa3, screen 4): which builds of the shop and the admin
 * people are running, in the browser or as the installed app, from the build number each sends with
 * its first call after a page load (the edge logs it; the console counts it once a minute).
 */
@Component({
	selector: 'rc-clients-screen',
	imports: [Loading, KitBlocks, BuildsFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!view.data()) {
			<rc-loading [what]="reading" />
		}
		<!-- R2 (G-19): the client-version honeycomb over the build tables. -->
		<rc-builds-family />
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class ClientsScreen {
	private readonly api = inject(ConsoleApi);
	protected readonly share = share;
	protected readonly view = injectQuery(() => ({
		queryKey: ['client-builds'],
		queryFn: () => this.api.clientBuilds(24),
		refetchOnMount: 'always' as const,
		refetchInterval: CLIENTS_REFRESH_MS,
	}));
	protected readonly readAt = computed(() =>
		this.view.dataUpdatedAt()
			? `read ${new Date(this.view.dataUpdatedAt()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);
	protected when(iso: string): string {
		return new Date(iso).toLocaleString('en-IN', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
		});
	}
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => void this.view.refetch() };
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => `Last 24 hours · ${this.readAt()}`);
	}
	protected readonly icon = 'tabler/versions';
	protected readonly reading = 'Reading the request log…';
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		const v = this.view.data();
		const why: KitBlock = {
			k: 'banner',
			tone: 'c',
			t: 'Why this matters: a shopper who had the shop open, or installed it as an app, keeps running the old build until it reloads. If a release changes the API, old builds can break. This shows how many are still out there.',
		};
		if (!v) return [why];
		if (!v.apps.length)
			return [
				why,
				{
					k: 'card',
					title: '',
					empty: {
						title: 'No build has called in the last 24 hours.',
						text: `Builds made by the pipeline send their build number; a local pnpm dev run does not.${v.source === 'none' ? ' The stack’s edge is not running, so there is no request log to read.' : ''}`,
					},
				},
			];
		return [
			why,
			...v.apps.map((a) => ({
				k: 'card' as const,
				title: `${a.service === 'storefront' ? 'Shop' : a.service === 'admin' ? 'Admin' : a.service} builds`,
				icon: 'tabler/versions',
				items: [
					{
						k: 'table' as const,
						head: ['Build', 'Calls · 24 h', 'Last hour', 'Installed app', 'First seen', 'Last seen'],
						rows: a.builds.map((b, i) => ({
							id: b.build,
							cells: [
								{ t: `${b.build}${i === 0 ? ' (newest)' : ''}` },
								{ t: String(b.requests) },
								{ t: String(b.lastHour) },
								{ t: this.share(b.installed, b.requests) },
								{ t: this.when(b.firstAt) },
								{ t: this.when(b.lastAt) },
							],
						})),
					},
					{
						k: 'note' as const,
						t: 'An old build quiet for a day can be forgotten; the API may then drop what only it used.',
					},
				],
			})),
		];
	});
}
