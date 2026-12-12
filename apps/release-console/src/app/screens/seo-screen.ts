import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { type Job, type SitemapResult, sitemapResultSchema } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { CrawlFamily } from './families/shop-families';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks, type KitButton } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { Loading } from '../shared/loading';

/** "Page not found" answers are read again every 5 minutes while open (brief's refresh table). */
export const NOT_FOUND_REFRESH_MS = 5 * 60 * 1000;
/** A running sitemap check is followed every 2 seconds. */
export const SITEMAP_POLL_MS = 2000;

/** A sitemap check's result, from the last line of its job that carries one. */
export function sitemapResultOf(job: Job | null | undefined): SitemapResult | null {
	for (const line of [...(job?.lines ?? [])].reverse()) {
		const parsed = sitemapResultSchema.safeParse(line.event?.['result']);
		if (parsed.success) return parsed.data;
	}
	return null;
}

/** How far a running check has got, from its newest progress line. */
export function sitemapProgressOf(job: Job | null | undefined): { checked: number; total: number } | null {
	for (const line of [...(job?.lines ?? [])].reverse()) {
		const p = line.event?.['progress'] as { checked?: unknown; total?: unknown } | undefined;
		if (p && typeof p.checked === 'number' && typeof p.total === 'number')
			return { checked: p.checked, total: p.total };
	}
	return null;
}

/** Whether the sitemap lists a path: yes, no, or unknown before a check (or for a grouped route). */
export function inSitemap(route: string, result: SitemapResult | null): 'yes' | 'no' | '—' {
	if (!result || route.includes(':id') || route.endsWith('…')) return '—';
	return result.paths.includes(route) ? 'yes' : 'no';
}

/** This computer's stack: the shop and the admin on the stack's HTTPS port. */
export function localSites(port: number): { shop: string; admin: string } {
	const p = port === 443 ? '' : `:${port}`;
	return {
		shop: `https://local.saha-textile.localhost${p}`,
		admin: `https://admin-local.saha-textile.localhost${p}`,
	};
}

/**
 * The action the brief draws for a missing path: a path the sitemap still lists is a page that
 * should exist, so it opens (a product, or a page); any other gets a redirect in the admin's
 * Redirects page with the path filled in. A grouped route (`:id`, `…`) gets neither.
 */
export function missingAction(
	route: string,
	listed: 'yes' | 'no' | '—',
	sites: { shop: string; admin: string },
): { label: string; href: string } | null {
	if (route.includes(':id') || route.endsWith('…')) return null;
	if (listed === 'yes')
		return { label: route.startsWith('/product/') ? 'Open product' : 'Open page', href: `${sites.shop}${route}` };
	return { label: 'Add redirect', href: `${sites.admin}/redirect/create?source=${encodeURIComponent(route)}` };
}

/**
 * Search engines (brief 26gq3NbcbBESea6abRtsa3, screen 5), our own checks: does every page in the
 * sitemap still answer, which addresses started answering "page not found" and where those visitors
 * came from. Google's own figures come once the Search Console key is set up.
 */
@Component({
	selector: 'rc-seo-screen',
	imports: [Loading, KitBlocks, CrawlFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (!missing.data()) {
			<rc-loading what="Reading the request log…" />
		}
		<!-- R2 (G-23): the crawled-a-day bars (no source yet: Search Console's API gives no such figure). -->
		<rc-crawl-family />
		<rc-k-blocks
			icon="tabler/world-search"
			[blocks]="blocks()"
		/>
	`,
})
export class SeoScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly starting = signal(false);
	protected readonly message = signal('');

	protected readonly onThisComputer = computed(() => {
		const env = this.ctx.repo()?.environments.find((e) => e.name === this.state.environment());
		return !env || env.cloudId === null;
	});
	protected readonly missing = injectQuery(() => ({
		queryKey: ['not-found'],
		queryFn: () => this.api.notFound(24),
		refetchOnMount: 'always' as const,
		refetchInterval: NOT_FOUND_REFRESH_MS,
	}));
	/** The newest sitemap check the helper knows, followed closely while it runs. */
	protected readonly latest = injectQuery(() => ({
		queryKey: ['sitemap-check'],
		queryFn: async () => {
			const seo = (await this.api.jobs()).filter((j) => j.kind === 'seo');
			const newest = seo.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
			return newest ? this.api.job(newest.id) : null;
		},
		refetchOnMount: 'always' as const,
		refetchInterval: (q: { state: { data?: Job | null } }) =>
			q.state.data?.status === 'running' ? SITEMAP_POLL_MS : false,
	}));
	protected readonly running = computed(() => this.latest.data()?.status === 'running');
	protected readonly result = computed(() => sitemapResultOf(this.latest.data()));
	protected readonly progress = computed(() => sitemapProgressOf(this.latest.data()));
	protected readonly sitemapLabel = computed(() => {
		const r = this.result();
		return r ? `${r.origin}${r.sitemap}` : 'every page it lists, one at a time';
	});
	protected readonly readAt = computed(() =>
		this.missing.dataUpdatedAt()
			? `read ${new Date(this.missing.dataUpdatedAt()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
			: 'reading…',
	);

	/** The stack's HTTPS port, for links to this computer's shop and admin. */
	private readonly health = injectQuery(() => ({
		queryKey: ['shop-health'],
		queryFn: () => this.api.shopHealth(),
		staleTime: 60_000,
	}));
	protected actionOf(route: string): { label: string; href: string } | null {
		return missingAction(route, this.sitemapOf(route), localSites(this.health.data()?.stackPort ?? 443));
	}
	protected sitemapOf(route: string): 'yes' | 'no' | '—' {
		return inSitemap(route, this.result());
	}
	protected when(iso: string): string {
		return new Date(iso).toLocaleString('en-IN', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
		});
	}

	protected async check(): Promise<void> {
		this.starting.set(true);
		this.message.set('');
		try {
			await this.api.sitemapCheck({
				projectId: this.ctx.projectId() ?? '',
				repositoryId: this.ctx.repoId() ?? '',
				environment: this.state.environment(),
			});
			await this.latest.refetch();
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.starting.set(false);
		}
	}
	/** The sitemap check: in the Sitemap card's button row, and repeated by the title (approved frame). */
	protected readonly checkButton = computed<KitButton>(() => ({
		t: this.running() ? 'Checking…' : 'Check the sitemap',
		primary: true,
		disabled: this.running() || this.starting(),
		run: () => void this.check(),
	}));
	constructor() {
		usePageActions(() => [this.checkButton()]);
	}
	/** The approved frame: four figures, the sitemap card, and the shop's "page not found" answers. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const r = this.result();
		const m = this.missing.data();
		const p = this.progress();
		const checked: KitBlock = r
			? {
					k: 'stat',
					label: 'Sitemap check',
					value: `${r.ok} / ${r.checked}`,
					tone: r.ok === r.checked && r.checked > 0 ? 'g' : r.ok < r.checked ? 'a' : 'c',
					sub: `pages answer 200 · ${this.when(r.at)}`,
				}
			: {
					k: 'stat',
					label: 'Sitemap check',
					value: this.running() ? `${p?.checked ?? 0} / ${p?.total ?? '…'}` : '—',
					sub: this.running() ? 'checking, 4 pages a second' : 'not checked yet',
				};
		return [
			checked,
			{
				k: 'stat',
				label: 'New “page not found”',
				value: String(m?.total ?? '—'),
				tone: (m?.total ?? 0) > 0 ? 'a' : 'c',
				sub: `last 24 h · ${m?.paths?.length ?? 0} paths`,
			},
			{
				k: 'stat',
				label: 'Redirects',
				value: String(r?.redirects ?? '—'),
				sub: 'sitemap pages that redirect',
			},
			{ k: 'stat', label: 'Google · 28 days', value: '—', sub: 'needs the Search Console key' },
			{
				k: 'card',
				title: `Sitemap · ${this.sitemapLabel()}`,
				icon: 'tabler/sitemap',
				buttons: [this.checkButton()],
				chips: r
					? [
							{ t: `${r.ok} answer 200`, tone: 'g' },
							{ t: `${r.redirects} redirect`, tone: r.redirects > 0 ? 'a' : 'c' },
							{ t: `${r.notFound} not found`, tone: r.notFound > 0 ? 'r' : 'c' },
							{ t: `${r.other} other`, tone: r.other > 0 ? 'r' : 'c' },
							{ t: `${r.listed} listed`, tone: 'm' },
						]
					: [],
				items: [
					...(this.message() ? [{ k: 'note' as const, t: this.message() }] : []),
					...(r
						? [
								...(r.note ? [{ k: 'note' as const, t: r.note }] : []),
								...(r.failures.length
									? [
											{
												k: 'table' as const,
												head: ['Path in the sitemap', 'Answered'],
												rows: r.failures.map((f) => ({
													id: f.path,
													cells: [
														{ t: f.path },
														{
															t: String(f.status || 'no answer'),
															pill:
																f.status === 0 || f.status >= 400
																	? ('r' as const)
																	: f.status >= 300 && f.status < 400
																		? ('a' as const)
																		: ('c' as const),
														},
													],
												})),
											},
										]
									: []),
							]
						: [
								{
									k: 'note' as const,
									t: `Reads ${this.onThisComputer() ? 'this computer’s stack' : 'the environment’s site'}, then asks for every page the sitemap lists, at most four a second, without following redirects. Run it after a release.`,
								},
							]),
				],
			},
			{
				k: 'card',
				title: `“Page not found” in the shop · last 24 h · ${this.readAt()}`,
				icon: 'tabler/file-x',
				items: [
					...(!this.onThisComputer()
						? [
								{
									k: 'note' as const,
									t: 'These come from this computer’s stack. A server’s own log is read once its server is linked.',
								},
							]
						: []),
					...(m && m.source === 'none' && !m.total
						? [
								{
									k: 'note' as const,
									t: 'The stack’s edge is not running, so there is no request log to read.',
								},
							]
						: []),
					{
						k: 'table',
						head: ['Path', 'Times', 'Came from', 'In the sitemap', 'Last', ''],
						empty: 'No “page not found” answers in the last 24 hours.',
						rows: (m?.paths ?? []).map((x) => {
							const a = this.actionOf(x.route);
							return {
								id: x.route,
								cells: [
									{ t: x.route },
									{ t: String(x.count) },
									{ t: x.from.length ? x.from.join(', ') : '—' },
									{
										t: this.sitemapOf(x.route),
										pill: this.sitemapOf(x.route) === 'yes' ? ('r' as const) : undefined,
									},
									{ t: this.when(x.lastAt) },
									a
										? { t: a.label, act: () => window.open(a.href, '_blank', 'noopener') }
										: { t: '' },
								],
							};
						}),
					},
					{
						k: 'note',
						t: 'Paths only: query strings and visitor details are never kept, and “came from” is the referring site’s name. A path the sitemap lists but the shop cannot find is shown red.',
					},
				],
				buttons: [
					{ t: 'Check again', disabled: this.missing.isFetching(), run: () => void this.missing.refetch() },
				],
			},
		];
	});
}
