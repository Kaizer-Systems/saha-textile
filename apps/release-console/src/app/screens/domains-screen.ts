import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { envOfHosts } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { certRings } from './families/g2-figures';
import { RingCards } from './families/ring-cards';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions, usePageNote } from '../kit/page-action';
import { KitPanel } from '../kit/panel';
import { Loading } from '../shared/loading';

/** Once a week while open, and at once on opening (owner, 21 Nov). */
export const DOMAINS_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** A certificate this close to expiry is shown amber. */
export const EXPIRY_WARNING_DAYS = 30;

/** Days from now to an ISO date, or null. */
export function daysLeft(iso: string | null, now = Date.now()): number | null {
	if (!iso) return null;
	const t = Date.parse(iso);
	return Number.isNaN(t) ? null : Math.floor((t - now) / 86_400_000);
}

/**
 * Governance › Domains (brief 26gq3NbcbBESea6abRtsa3, screen 9): each Cloudflare zone's edge
 * certificates, and a direct handshake with every server environment's domain.
 */
@Component({
	selector: 'rc-domains-screen',
	imports: [Loading, KitBlocks, KitPanel, RingCards],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (slots().length && !answer()) {
			<rc-loading what="Reading Cloudflare and the domains…" />
		}
		@if (rings().length) {
			<!-- R2 (G-15): each certificate's days left of 90 as a ring; a domain that does not answer, red. -->
			<rc-k-panel
				title="Certificates · days left of 90"
				icon="tabler/certificate"
			>
				<rc-ring-cards
					[cards]="rings()"
					[cols]="3"
				/>
			</rc-k-panel>
		}
		<rc-k-blocks
			[icon]="icon"
			[blocks]="blocks()"
		/>
	`,
})
export class DomainsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly slots = computed(() =>
		(this.ctx.repo()?.edge ?? []).filter((e) => e.vendor === 'cloudflare').map((e) => e.id),
	);
	protected readonly view = injectQuery(() => ({
		queryKey: ['domains', this.ctx.projectId(), this.ctx.repoId(), this.slots()[0]],
		queryFn: () =>
			this.api.certificates(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.slots()[0] ?? ''),
		enabled: !!this.slots()[0],
		refetchOnMount: 'always' as const,
		refetchInterval: DOMAINS_REFRESH_MS,
	}));
	protected readonly answer = computed(() => this.view.data());
	/** The certificate rings, counted to when the certificates were read. */
	protected readonly rings = computed(() => {
		const a = this.answer();
		return a?.state === 'ok' ? certRings(a.data, this.view.dataUpdatedAt()) : [];
	});
	protected readonly readAt = computed(() =>
		this.view.dataUpdatedAt()
			? `read ${new Date(this.view.dataUpdatedAt()).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);
	/** Which environments a certificate covers (owner, 23 Nov); a wildcard over several says mixed. */
	protected envOf(hosts: string[]): string {
		return envOfHosts(this.ctx.repo()?.environments ?? [], hosts) ?? '—';
	}
	protected soon(iso: string | null): boolean {
		const d = daysLeft(iso);
		return d !== null && d < EXPIRY_WARNING_DAYS;
	}
	protected when(iso: string | null): string {
		const d = daysLeft(iso);
		return d === null
			? '—'
			: `${new Date(iso as string).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · ${d} days`;
	}
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => void this.view.refetch() };
	constructor() {
		usePageActions(() => [{ ...this.again, disabled: this.view.isFetching() }]);
		usePageNote(() => '');
	}
	protected readonly icon = 'tabler/certificate';
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() =>
		firstCardButtons(this.cards(), [{ ...this.again, disabled: this.view.isFetching() }]),
	);
	private readonly cards = computed<KitBlock[]>(() => {
		if (!this.slots().length)
			return [{ k: 'card', title: '', empty: { title: 'This repository has no Cloudflare edge platform.' } }];
		const a = this.answer();
		if (!a) return [];
		if (a.state !== 'ok') return [{ k: 'banner', tone: 'a', t: a.message }];
		return [
			{
				k: 'card',
				title: `Certificates · ${this.readAt()}`,
				icon: 'tabler/certificate',
				items: [
					{
						k: 'table',
						head: ['Hosts', 'Edge certificate', 'Expires', 'Environment'],
						empty: 'No edge certificate in this zone.',
						rows: a.data.certificates.map((c, i) => ({
							id: String(i),
							cells: [
								{ t: c.hosts.join(', ') },
								{ t: `${c.issuer || '—'} · ${c.status}` },
								{
									t: this.when(c.expiresOn),
									pill: this.soon(c.expiresOn) ? ('a' as const) : undefined,
								},
								{ t: this.envOf(c.hosts) },
							],
						})),
					},
					{ k: 'note', t: 'Each server domain, checked directly' },
					{
						k: 'table',
						head: ['Domain', 'Environment', 'Answers', 'Expires'],
						empty: 'No environment runs on a server yet.',
						rows: a.data.hosts.map((h) => ({
							id: h.host,
							cells: [
								{ t: h.host },
								{ t: h.environment },
								{ t: h.ok ? h.issuer : h.error, pill: h.ok ? ('g' as const) : ('r' as const) },
								{
									t: this.when(h.expiresOn),
									pill: this.soon(h.expiresOn) ? ('a' as const) : undefined,
								},
							],
						})),
					},
				],
			},
		];
	});
}
