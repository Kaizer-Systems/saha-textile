import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { Viewport } from '../kit/viewport';
import { environmentIcon } from '../shared/icons';
import { Loading } from '../shared/loading';
import { OverviewFamily } from './families/overview-family';

/** The repository's environments at a glance. Those on this computer are live; servers appear once linked. */
@Component({
	selector: 'rc-overview-screen',
	imports: [Loading, KitBlocks, OverviewFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (readiness.isPending() || services.isPending()) {
			<rc-loading what="Checking this computer's stack…" />
		}
		@if (vp.phone()) {
			<rc-k-blocks
				icon="tabler/layout-dashboard"
				[blocks]="blocks()"
			/>
		} @else {
			<!-- G-01 (round of 7 Dec): the orb, the five figures and the environment cards take the cards' place. -->
			<rc-overview-family />
		}
	`,
})
export class OverviewScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	private readonly repoId = computed(() => this.ctx.repoId() ?? '');
	protected readonly envs = computed(() => {
		const repo = this.ctx.repo();
		return (repo?.environments ?? []).map((e) => {
			const cloud = repo?.cloud.find((c) => c.id === e.cloudId);
			return {
				name: e.name,
				label: e.label,
				local: !cloud,
				icon: environmentIcon(e.name, !cloud),
				vendor: cloud?.vendor ?? null,
				runsOnName: cloud ? VENDOR_NAMES[cloud.vendor] : 'this computer',
				domains: e.domains.length ? `Domains: ${e.domains.join(', ')}.` : '',
			};
		});
	});
	protected readonly readiness = injectQuery(() => ({
		queryKey: ['local-readiness', this.repoId()],
		queryFn: () => this.api.localReadiness(this.repoId()),
		refetchInterval: 10_000,
		enabled: !!this.repoId(),
	}));
	protected readonly services = injectQuery(() => ({
		queryKey: ['local-services', this.repoId()],
		queryFn: () => this.api.localServices(this.repoId()),
		refetchInterval: 5000,
		enabled: !!this.repoId(),
	}));
	protected readonly running = computed(
		() => this.services.data()?.services.filter((s) => s.state === 'running').length ?? 0,
	);
	/** The approved frame: a card per environment, this computer's live, the servers' waiting for their agent. */
	protected readonly blocks = computed<KitBlock[]>(() =>
		this.envs().map((env) => ({
			k: 'card' as const,
			title: env.local ? `${env.label} this computer` : env.label,
			icon: env.icon,
			items: env.local
				? this.localNotes()
				: [
						{
							k: 'note' as const,
							t: `Its servers on ${env.runsOnName} show here once the console's agent is linked on them.${env.domains ? ` ${env.domains}` : ''}`,
						},
					],
		})),
	);
	private localNotes() {
		const r = this.readiness.data();
		const s = this.services.data();
		const notes: { k: 'note'; t: string }[] = [];
		if (r && r.status !== 'unknown')
			notes.push({ k: 'note', t: `Shop API: ${r.reachable ? r.status : 'not running'}` });
		else if (this.readiness.isError())
			notes.push({ k: 'note', t: 'The console API is not answering. Start it with pnpm console.' });
		if (s) notes.push({ k: 'note', t: `Containers: ${this.running()} running of ${s.services.length}` });
		return notes;
	}
}
