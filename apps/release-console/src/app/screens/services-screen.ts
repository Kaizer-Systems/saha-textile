import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { indiaWords } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { formatBytes } from './format';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks, type KitButton, firstCardButtons } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** Every container in the chosen environment, refreshed every 5 seconds. Local stack is live today. */
@Component({
	selector: 'rc-services-screen',
	imports: [Loading, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (onThisComputer() && services.isPending()) {
			<rc-loading what="Reading Docker on this computer…" />
		}
		<rc-k-blocks
			icon="tabler/apps"
			[blocks]="blocks()"
		/>
	`,
})
export class ServicesScreen {
	protected readonly state = inject(ConsoleState);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly repoId = computed(() => this.ctx.repoId() ?? '');
	/** An environment with no cloud runs on this computer, so Docker here is its truth. */
	protected readonly onThisComputer = computed(() => {
		const env = this.ctx.repo()?.environments.find((e) => e.name === this.state.environment());
		return !!env && env.cloudId === null;
	});
	protected readonly services = injectQuery(() => ({
		queryKey: ['local-services', this.repoId()],
		queryFn: () => this.api.localServices(this.repoId()),
		refetchInterval: 5000,
		enabled: this.onThisComputer() && !!this.repoId(),
	}));
	protected readonly rows = computed(() => this.services.data()?.services ?? []);
	protected readonly running = computed(() => this.rows().filter((s) => s.state === 'running').length);
	protected readonly unhealthy = computed(() => this.rows().filter((s) => s.health === 'unhealthy').length);
	protected readonly readAt = computed(() => {
		const at = this.services.data()?.readAt;
		return at ? indiaWords(at, { hour: '2-digit', minute: '2-digit', second: '2-digit' }, 'en-IN') : '—';
	});
	/** The repository's manifest, from the open environment's branch. */
	protected readonly branch = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.state.environment())?.branch ?? '',
	);
	protected readonly manifest = injectQuery(() => {
		const repo = this.ctx.repo();
		const repository = repo?.sourceCode.vendor === 'github' ? repo.sourceCode.repository : '';
		const ref = this.branch();
		return {
			queryKey: ['manifest', repository, ref],
			queryFn: () => this.api.repositoryFile({ vendor: 'github', repository, ...(ref ? { ref } : {}) }),
			enabled: !!repository,
			// Read on opening, then every minute while on screen (brief 26gq3NbcbBESea6abRtsa3, refresh table);
			// the containers themselves are read every 5 s above.
			refetchOnMount: 'always' as const,
			refetchInterval: 60_000,
		};
	});
	protected checkAgain(): void {
		void this.manifest.refetch();
		void this.services.refetch();
	}
	/** Each part with its container's state: joined by the compose service name (`<stack>-<service>-1`). */
	protected readonly parts = computed(() => {
		const answer = this.manifest.data();
		const manifest = answer?.state === 'ok' ? answer.data.manifest : null;
		return (manifest?.parts ?? []).map((p) => {
			const c = this.rows().find((s) => s.name === p.service || s.name.endsWith(`-${p.service}-1`));
			const tone = !c
				? 'red'
				: c.state !== 'running' || c.health === 'unhealthy'
					? 'red'
					: c.health === 'starting'
						? 'amber'
						: 'ok';
			const state = c ? `${c.state}${c.health !== 'none' ? ` · ${c.health}` : ''} · ${c.uptime}` : 'no container';
			return { id: p.id, kind: p.kind, tech: p.tech, tone, state };
		});
	});
	protected readonly partsNote = computed(() => {
		const a = this.manifest.data();
		if (this.manifest.isPending()) return 'Reading .release-console.json…';
		if (!a || a.state !== 'ok') return a && 'message' in a ? a.message : 'The manifest could not be read.';
		return a.data.found
			? 'The file lists no parts yet: add "parts" (version 2) to see each part here.'
			: 'No .release-console.json on this branch: add one (version 2) to describe this repository’s parts.';
	});
	protected readonly fmt = formatBytes;
	private readonly again: KitButton = { t: 'Check again', primary: true, run: () => this.checkAgain() };

	constructor() {
		// The approved frame shows Check again by the title.
		usePageActions(() => (this.onThisComputer() ? [this.again] : []));
	}

	/** The approved frame: four figures, the parts card, then the honeycomb, status bar and table of containers. */
	/** The frames' card button row holds the refresh too; the phone reaches it there. */
	protected readonly blocks = computed(() => firstCardButtons(this.cards(), [this.again]));
	private readonly cards = computed<KitBlock[]>(() => {
		if (!this.onThisComputer())
			return [
				{
					k: 'banner',
					tone: 'a',
					t: 'No server is linked for this environment. Its containers appear here once the console’s agent is linked on its server.',
				},
			];
		if (this.services.isError())
			return [
				{
					k: 'banner',
					tone: 'r',
					// A failed read always carries its error.
					t: `The console API is not answering. Start it with pnpm console. ${(this.services.error() as Error).message}`,
				},
			];
		if (!this.services.data()) return [];
		const rows = this.rows();
		const parts = this.parts();
		const tone = (t: string) => (t === 'ok' ? ('g' as const) : t === 'amber' ? ('a' as const) : ('r' as const));
		return [
			{ k: 'stat', label: 'Containers', value: String(rows.length), sub: `${this.repoId()} stack` },
			{ k: 'stat', label: 'Running', value: String(this.running()), sub: `of ${rows.length}` },
			{ k: 'stat', label: 'Unhealthy', value: String(this.unhealthy()), sub: 'health checks failing' },
			{ k: 'stat', label: 'Read at', value: this.readAt(), sub: 'every 5 s' },
			{
				k: 'card',
				title: `Parts · from .release-console.json${this.branch() ? ` on ${this.branch()}` : ''} · read ${this.readAt()}`,
				icon: 'tabler/sitemap',
				empty: parts.length ? undefined : { title: this.partsNote(), act: this.again },
				items: parts.length
					? [
							{
								k: 'table',
								head: ['Part', 'Kind', 'State'],
								rows: parts.map((p) => ({
									id: p.id,
									cells: [
										{ t: p.id, pill: tone(p.tone) },
										{ t: `${p.kind} · ${p.tech}` },
										{ t: p.state },
									],
								})),
							},
						]
					: [],
			},
			{
				k: 'card',
				title: 'Local stack · Docker on this computer',
				icon: 'tabler/brand-docker',
				items: [
					{
						k: 'hex',
						groups: [
							{
								name: 'this computer',
								cells: rows.map((s) => ({
									label: s.name.replace(/^saha-textile-/, '').slice(0, 14),
									value: Math.round(s.cpuPercent ?? 0),
									title: `${s.name} · CPU ${s.cpuPercent ?? 0}% · memory ${formatBytes(s.memoryBytes)}`,
								})),
							},
						],
					},
					{
						k: 'table',
						head: ['Service', 'State', 'Up', 'CPU', 'Memory', 'Image'],
						rows: rows.map((s) => {
							const ok = s.state === 'running' && s.health !== 'unhealthy';
							return {
								id: s.name,
								cells: [
									{ t: s.name, pill: ok ? ('g' as const) : ('r' as const) },
									{
										t: `${s.state}${s.health !== 'none' ? ` · ${s.health}` : ''}`,
										pill: s.state === 'running' ? ('g' as const) : ('c' as const),
									},
									{ t: s.uptime },
									{ t: s.cpuPercent === null ? '—' : `${s.cpuPercent}%` },
									{ t: formatBytes(s.memoryBytes) },
									{ t: s.image },
								],
							};
						}),
					},
				],
			},
		];
	});
}
